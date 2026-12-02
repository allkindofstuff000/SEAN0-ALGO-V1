"""Opening-range breakout live signal bot for CFDs: NASDAQ 100 or WTI crude (env ORB_MARKET=NAS|OIL).

Every 30 s: pull the newest closed OANDA M5 bars (mid + bid/ask), build today's New York opening
range with the SAME `signals()` the backtester uses (strategies/orb_cfd/engine.py), and fire on the
FIRST M5 close beyond it, either side, one trade per New York day:

  NAS  range 09:30-10:30 NY, entries until 13:30 NY, stop = far side of the range, target 1R, flat 15:30 NY
  OIL  range 03:00-04:00 NY, entries until 07:00 NY, stop = middle of the range,  target 2R, flat 09:00 NY

Entry = the live price now (the backtest enters at the next bar's open: BUY at the ask, SELL at the bid).
A first break that happened while the bot was down is marked missed for the day (never chased late).
The signal carries `flat_at_utc` so the resolver (and the MT5 PC program) close it flat at that time.

Runs as the systemd template instance `orb-cfd@nas.service` / `orb-cfd@oil.service`.
"""
from __future__ import annotations

import asyncio
import datetime as dt
import json
import logging
import os
import signal as _signal
from pathlib import Path

import pandas as pd
from dotenv import load_dotenv

from core.heartbeat import beat as _heartbeat
from core.signal_guard import check_signal
from strategies.orb_cfd import engine as orb

try:
    from core.telegram_bot import TelegramNotifier
    _TG_OK = True
except Exception:  # pragma: no cover
    _TG_OK = False
    TelegramNotifier = None  # type: ignore

try:
    from core.mongo_store import save_live_signal_queued as _save_live_signal
    from core.mongo_store import flush_pending_signals as _flush_pending
    from core.mongo_store import configure_pending_queue as _configure_pending_queue
    _MONGO_OK = True
except Exception:  # pragma: no cover
    _MONGO_OK = False

    def _save_live_signal(**_):
        return None

    def _flush_pending():
        return 0

    def _configure_pending_queue(_tag):
        return None


ROOT = Path(__file__).resolve().parent
MK = orb.market(os.getenv("ORB_MARKET", "NAS"))
KEY = MK["key"]                       # NAS / OIL
TAG = MK["tag"]                       # orb-nas / orb-oil
DEC = int(MK["decimals"])
STATE_PATH = ROOT / f"state_orb_{KEY.lower()}.json"
POLL_SECS = 30
STALE_BAR_MAX_MIN = int(os.getenv("ORB_STALE_BAR_MAX_MIN", "10"))
MAX_CHASE = float(os.getenv("ORB_MAX_CHASE", "0.25"))   # skip if price ran > this x range beyond the signal close
# Round-trip cost the research charged (NAS 2.0 points, oil 0.03): a flat-time exit that only
# beats zero by less than this is scored a LOSS by the resolver.
COST_POINTS = {"NAS": 2.0, "OIL": 0.03}[KEY]
NY = orb.NY

LOG = logging.getLogger(f"{TAG}.live")


def _load_state() -> dict:
    try:
        if STATE_PATH.exists():
            d = json.loads(STATE_PATH.read_text())
            if isinstance(d, dict):
                return d
    except Exception as e:  # noqa: BLE001
        LOG.warning("state file %s unreadable (%s), starting fresh", STATE_PATH.name, e)
    return {}


def _save_state(state: dict) -> None:
    try:
        tmp = STATE_PATH.with_name(STATE_PATH.name + ".tmp")
        tmp.write_text(json.dumps(state))
        os.replace(tmp, STATE_PATH)
    except Exception as e:  # noqa: BLE001
        LOG.warning("state save failed: %s", e)


def _hm(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def _times() -> tuple[int, int, int, int]:
    o = MK["open"][0] * 60 + MK["open"][1]
    return o, o + int(MK["range_min"]), o + int(MK["entry_hours"]) * 60, o + int(MK["flat_hours"]) * 60


def _format_message(direction: str, entry: float, sl: float, tp: float, s: dict, flat_utc: pd.Timestamp) -> str:
    o, r_end, _last, flat = _times()
    arrow = "🟢 BUY" if direction == "BUY" else "🔴 SELL"
    bd = (pd.Timestamp(s["timestamp"]).tz_convert("UTC") + pd.Timedelta(minutes=5, hours=6)).strftime("%Y-%m-%d %H:%M")
    flat_bd = (flat_utc + pd.Timedelta(hours=6)).strftime("%H:%M")
    stop_txt = "middle of the range" if MK["stop"] == "mid" else "other side of the range"
    f = f"{{:.{DEC}f}}"
    return (
        f"📐 *{MK['name']} Open Range Breakout* — {arrow}\n"
        f"Symbol: {MK['display']}  ·  M5  ·  OANDA\n"
        f"Range {_hm(o)}-{_hm(r_end)} New York: `{f.format(s['range_low'])}` – `{f.format(s['range_high'])}`\n"
        f"🕒 Signal (BD): `{bd}`  ·  enter now\n"
        f"Entry: `{f.format(entry)}`\n"
        f"SL:    `{f.format(sl)}`  ({stop_txt})\n"
        f"TP:    `{f.format(tp)}`  (RR 1:{float(MK['tp_r']):g})\n"
        f"⏰ FLAT at {_hm(flat)} New York ({flat_bd} BD) if neither hits"
    )


async def _cycle(tg, state: dict, last_log: dict) -> None:
    now = pd.Timestamp.now(tz="UTC")
    now_ny = now.tz_convert(NY)
    key_day = str(now_ny.date())

    def _log_once(msg: str, every_min: int = 15) -> None:
        last = last_log.get(msg)
        if last is None or (now - last) >= pd.Timedelta(minutes=every_min):
            LOG.info(msg)
            last_log[msg] = now
        for k in [k for k, v in last_log.items() if (now - v) > pd.Timedelta(days=1)]:
            last_log.pop(k, None)

    df = await asyncio.to_thread(orb.fetch_recent_m5, MK["instrument"], 300)
    _heartbeat(TAG)                                  # the feed answered: the bot is alive (market may be shut)
    cur = df.iloc[-1]
    cur_ts = pd.Timestamp(cur["timestamp"])
    bar_age_min = (now - (cur_ts + pd.Timedelta(minutes=5))).total_seconds() / 60.0
    if bar_age_min > STALE_BAR_MAX_MIN:
        _log_once(f"market quiet: newest closed bar {str(cur_ts)[:16]} UTC is {bar_age_min:.0f} min old, not evaluating", 60)
        return

    o, r_end, last_entry, _flat = _times()
    mins_ny = now_ny.hour * 60 + now_ny.minute
    if state.get(key_day):
        _log_once(f"{key_day}: done ({state[key_day]})", 60)
        return
    if mins_ny < r_end:
        _log_once(f"waiting for the {_hm(o)}-{_hm(r_end)} New York range ({key_day})", 30)
        return

    sigs = [s for s in orb.signals(df, MK) if str(pd.Timestamp(s["timestamp"]).tz_convert(NY).date()) == key_day]
    if not sigs:
        if mins_ny >= last_entry + 5:                # +5: the last entry bar has closed and been read
            _log_once(f"{key_day}: entry window closed, no breakout", 60)
            state[key_day] = "no breakout"
            _save_state(state)
        else:
            _log_once(f"no break yet @ {cur_ts.tz_convert(NY):%H:%M} NY close {float(cur['close']):.{DEC}f}", 15)
        return

    s = sigs[0]
    s_ts = pd.Timestamp(s["timestamp"])
    if s_ts < cur_ts:
        LOG.info("missed the first %s break @ %s UTC (range %.*f-%.*f): no trade for %s",
                 s["dir"], str(s_ts)[:16], DEC, s["range_low"], DEC, s["range_high"], key_day)
        state[key_day] = f"missed {s['dir']}"
        _save_state(state)
        return
    if s_ts != cur_ts:
        return

    direction = s["dir"]
    c = float(cur["close"])
    height = float(s["range_high"]) - float(s["range_low"])
    entry = float(cur["ask_c"] if direction == "BUY" else cur["bid_c"])
    try:
        q = await asyncio.to_thread(orb.fetch_quote, MK["instrument"])
        entry = float(q["ask"] if direction == "BUY" else q["bid"])
    except Exception as e:  # noqa: BLE001
        LOG.warning("live quote failed (%s); using the signal bar's close", e)
    chased = (entry - c) if direction == "BUY" else (c - entry)
    if chased > MAX_CHASE * height:
        LOG.info("skip %s: price already %.*f beyond the breakout close (> %.0f%% of the range)", direction, DEC, chased, MAX_CHASE * 100)
        state[key_day] = f"skipped {direction} (ran away)"
        _save_state(state)
        return

    sl = float(s["sl"])
    risk = (entry - sl) if direction == "BUY" else (sl - entry)
    if risk <= 0:
        LOG.info("skip %s: live price back past the stop", direction)
        state[key_day] = f"skipped {direction} (price back past the stop)"
        _save_state(state)
        return
    tp = entry + float(MK["tp_r"]) * risk if direction == "BUY" else entry - float(MK["tp_r"]) * risk
    entry, sl, tp = round(entry, DEC), round(sl, DEC), round(tp, DEC)
    flat_utc = pd.Timestamp(s["flat_at"]).tz_convert("UTC")

    ok, why = check_signal(direction=direction, entry=entry, stop_loss=sl, take_profit=tp, atr=height,
                           ref_price=c, recent_high=float(cur["high"]), recent_low=float(cur["low"]))
    if not ok:
        LOG.warning("signal REJECTED by sanity guard: %s (%s @ %s)", why, direction, str(s_ts)[:16])
        state[key_day] = f"rejected {direction}"
        _save_state(state)
        return

    LOG.info("SIGNAL %s @ %s UTC entry=%.*f sl=%.*f tp=%.*f range=%.*f-%.*f flat=%s UTC",
             direction, str(s_ts)[:16], DEC, entry, DEC, sl, DEC, tp, DEC, s["range_low"], DEC, s["range_high"], f"{flat_utc:%H:%M}")
    state[key_day] = f"fired {direction}"        # saved BEFORE sending: a crash never double-fires
    for k in [k for k in state if k < str((now_ny - pd.Timedelta(days=3)).date())]:
        state.pop(k, None)
    _save_state(state)

    telegram_sent = False
    if tg is not None:
        try:
            telegram_sent = bool(await tg.send_message(_format_message(direction, entry, sl, tp, s, flat_utc)))
            LOG.info("telegram: %s", "sent" if telegram_sent else "not_sent")
        except Exception as e:  # noqa: BLE001
            LOG.warning("telegram failed: %s", e)

    if _MONGO_OK:
        try:
            await asyncio.to_thread(
                _save_live_signal,
                symbol=MK["display"], direction=direction, entry_price=entry, stop_loss=sl, take_profit=tp,
                atr=round(height, DEC), score=1, score_threshold=1,
                session=f"{_hm(o)}-{_hm(_flat)} New York", market_regime="breakout",
                regime_confidence=1.0, trend_alignment=True, price_trigger=True, rsi_filter=None, atr_expansion=None,
                reason="open_range_breakout", strategy=TAG, strategyName=f"{MK['name']} Open Range",
                signal_kind="orb", telegram_sent=telegram_sent, candle_time_utc=str(s_ts)[:19],
                entry_time_utc=str(s_ts + pd.Timedelta(minutes=5))[:19],
                flat_at_utc=str(flat_utc)[:19],
                range_high=float(s["range_high"]), range_low=float(s["range_low"]), tp_r=float(MK["tp_r"]),
                stop_rule=MK["stop"], instrument=MK["instrument"],
                cost_pct=round(COST_POINTS / entry, 8), paper=False,
                timestamp=int(dt.datetime.now(dt.timezone.utc).timestamp()),
            )
            LOG.info("mongo: saved")
        except Exception as e:  # noqa: BLE001
            LOG.warning("mongo save failed: %s", e)


async def run() -> None:
    logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    load_dotenv(ROOT / ".env")
    _configure_pending_queue(TAG)
    tg = None
    if _TG_OK:
        try:
            tg = TelegramNotifier(token=os.getenv("TELEGRAM_BOT_TOKEN", "").strip(), chat_id=os.getenv("TELEGRAM_CHAT_ID", "").strip())
            LOG.info("telegram: ready")
        except Exception as e:  # noqa: BLE001
            LOG.warning("telegram init failed: %s -- running signal-silent", e)
    o, r_end, last_entry, flat = _times()
    LOG.info("started; %s (%s) open-range breakout: range %s-%s NY, entries until %s NY, flat %s NY, stop=%s, TP %gR; poll %ds",
             MK["name"], MK["instrument"], _hm(o), _hm(r_end), _hm(last_entry), _hm(flat), MK["stop"], float(MK["tp_r"]), POLL_SECS)
    state = _load_state()
    last_log: dict = {}
    stop = asyncio.Event()
    for sg in (_signal.SIGINT, _signal.SIGTERM):
        try:
            asyncio.get_event_loop().add_signal_handler(sg, stop.set)
        except NotImplementedError:
            _signal.signal(sg, lambda *_: stop.set())
    while not stop.is_set():
        try:
            await _cycle(tg, state, last_log)
            if _MONGO_OK:
                await asyncio.to_thread(_flush_pending)
        except Exception as e:  # noqa: BLE001
            LOG.warning("cycle error: %s", e)
        try:
            await asyncio.wait_for(stop.wait(), timeout=POLL_SECS)
        except asyncio.TimeoutError:
            pass
    LOG.info("stopped")


if __name__ == "__main__":
    asyncio.run(run())
