"""Gold SMC setup ALERTS + tracking (no orders).

Every 30 s: pull the newest closed OANDA XAU_USD M5 bars and look for the liquidity-sweep model
(strategies/smc_sweep/engine.py): a 4 h or 8 h swing high / low is swept and the candle closes back inside, a
strong candle (body >= 1.2 x ATR14) moves away within 10 bars, and its FVG / order block is the pullback zone.
When a setup is confirmed by the newest closed bar, one Telegram message describes it: pool swept, displacement,
OB, FVG, H1 trend, a suggested entry / SL / 2R target, the next liquidity pools, and a grade.

Why alerts only: the scalp version of this model failed its backtest on 21 older months
(research/smc_sweep/RESULTS.md section 4). The owner judges each alert by hand with the checklist.

Tracking (since 2026-12-10, the owner's choice): every sent idea is also saved as a live signal (strategy tag
`smc-gold`) so the resolver scores it WIN / LOSS with the SMC backtest's own rules: a pullback LIMIT lives 3 h
(36 M5 bars) and is cancelled if the 2R target comes first; a fill is held at most 1 day. Never-filled ideas close as
EXPIRED (not in the win rate). The MT5 auto trader ignores this tag, so no order can ever be placed from it.

Runs as `smc-alert.service`; log /var/log/smc-alert.log; state state_smc_alert.json; heartbeat tag smc-alert.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import signal as _signal
from pathlib import Path

import numpy as np
import pandas as pd
import requests
from dotenv import load_dotenv

from core.heartbeat import beat as _heartbeat
from core.market_calendar import gold_add_open_hours

try:
    from core.mongo_store import configure_pending_queue as _configure_pending_queue
    from core.mongo_store import flush_pending_signals as _flush_pending
    from core.mongo_store import save_live_signal_queued as _save_live_signal
    _MONGO_OK = True
except Exception:  # pragma: no cover
    _MONGO_OK = False

    def _save_live_signal(**_):
        return None

    def _flush_pending():
        return 0

    def _configure_pending_queue(_tag):
        return None
from strategies.orb_cfd.engine import _base_url, _hdr
from strategies.smc_sweep.engine import find_setups, pivots

try:
    from core.telegram_bot import TelegramNotifier
    _TG_OK = True
except Exception:  # pragma: no cover
    _TG_OK = False
    TelegramNotifier = None  # type: ignore

ROOT = Path(__file__).resolve().parent
STATE_PATH = ROOT / "state_smc_alert.json"
TAG = "smc-alert"
INSTRUMENT = "XAU_USD"
POLL_SECS = 30
STALE_MIN = 10
POOLS = {48: "4h", 96: "8h"}          # pool lookback in M5 bars -> label
SW, D, DISP = 3, 10, 1.2
SIGNAL_TAG = "smc-gold"               # Mongo strategy tag (tracking only; not in the auto trader's STRATS)
ORDER_VALID_H = 3                     # pullback limit life = the backtest's 36 M5 bars
HOLD_H = 24                           # max hold after the fill = the backtest's 288 M5 bars
LOG = logging.getLogger("smc-alert")


def candles(gran: str, count: int) -> pd.DataFrame:
    r = requests.get(f"{_base_url()}/v3/instruments/{INSTRUMENT}/candles", headers=_hdr(), timeout=20,
                     params={"granularity": gran, "price": "MBA", "count": int(count)})
    r.raise_for_status()
    rows = []
    for c in r.json().get("candles", []):
        if not c.get("complete"):
            continue
        m, b, a = c["mid"], c["bid"], c["ask"]
        rows.append({"time": c["time"], "o": float(m["o"]), "h": float(m["h"]), "l": float(m["l"]), "c": float(m["c"]),
                     "spread": float(a["c"]) - float(b["c"])})
    df = pd.DataFrame(rows)
    if df.empty:
        raise RuntimeError(f"no {gran} candles")
    df["time"] = pd.to_datetime(df["time"], utc=True)
    return df.sort_values("time").reset_index(drop=True)


def _load_state() -> dict:
    try:
        if STATE_PATH.exists():
            d = json.loads(STATE_PATH.read_text())
            if isinstance(d, dict):
                return d
    except Exception as e:  # noqa: BLE001
        LOG.warning("state unreadable (%s), starting fresh", e)
    return {}


def _save_state(state: dict) -> None:
    try:
        tmp = STATE_PATH.with_name(STATE_PATH.name + ".tmp")
        tmp.write_text(json.dumps(state))
        os.replace(tmp, STATE_PATH)
    except Exception as e:  # noqa: BLE001
        LOG.warning("state save failed: %s", e)


def bd(ts) -> str:
    return (pd.Timestamp(ts).tz_convert("UTC") + pd.Timedelta(hours=6)).strftime("%H:%M")


def next_pools(m5: pd.DataFrame, side: int, entry: float, upto: int) -> list[str]:
    """Nearest untaken M5 swing highs above (buy) / lows below (sell), known by bar `upto`."""
    h, l = m5.h.values, m5.l.values
    ph, pl, _, _ = pivots(h, l, SW)
    out = []
    if side == 1:
        for j in np.flatnonzero(ph[: upto - SW + 1])[::-1]:
            if h[j] > entry and h[j + 1: upto + 1].max(initial=-np.inf) < h[j]:
                out.append((h[j], m5.time[j]))
        out = sorted(out)[:3]
    else:
        for j in np.flatnonzero(pl[: upto - SW + 1])[::-1]:
            if l[j] < entry and l[j + 1: upto + 1].min(initial=np.inf) > l[j]:
                out.append((l[j], m5.time[j]))
        out = sorted(out, reverse=True)[:3]
    return [f"{p:.2f} ({bd(t)})" for p, t in out]


def build_message(m5: pd.DataFrame, h1: pd.DataFrame, s: dict, label: str) -> tuple[str | None, str, dict | None]:
    side = s["side"]
    buy = side == 1
    o, c = m5.o.values, m5.c.values
    dd, k, m = s["dd"], s["k"], s["m"]
    spread = float(m5.spread.iloc[m])
    body = abs(c[dd] - o[dd])
    fvg = s["fvg"]
    if fvg:
        entry = fvg[1] if buy else fvg[0]
        zone_txt = f"FVG `{fvg[0]:.2f} – {fvg[1]:.2f}`"
    else:
        entry = s["ob"]
        zone_txt = "no FVG — order block only"
    ob_lo, ob_hi = (s["ext"], s["ob"]) if buy else (s["ob"], s["ext"])
    sl = s["ext"] - (0.1 * s["atr"] + spread) if buy else s["ext"] + (0.1 * s["atr"] + spread)
    # Price can already be past the planned entry when the setup is confirmed (2026-12-07 19:55 BD alert: buy limit
    # 3765.07 printed while the ask was 3758.69). A limit on the wrong side of price cannot be placed, so the idea
    # becomes a market entry with the risk and the 2R target measured from the market price, like the backtest fill.
    px = float(c[-1])
    mkt = px + spread / 2 if buy else px - spread / 2
    passed = mkt <= entry if buy else mkt >= entry
    if passed and (mkt <= sl if buy else mkt >= sl):
        return None, (f"SKIP {'BUY' if buy else 'SELL'} {label} pool {s['pool']:.2f}: price {px:.2f} already past "
                      f"the stop {sl:.2f}"), None
    planned = entry
    if passed:
        entry = mkt
    risk = abs(entry - sl)
    tp = entry + 2 * risk if buy else entry - 2 * risk
    # H1 trend: last completed H1 close vs EMA50
    ema = h1.c.ewm(span=50, adjust=False).mean()
    up = bool(h1.c.iloc[-1] > ema.iloc[-1])
    with_trend = up == buy
    pools = next_pools(m5, side, entry, m)
    ticks = [("Sweep", True), ("Displacement", True), ("FVG", bool(fvg)), ("H1 trend", with_trend)]
    missing = sum(1 for _, ok in ticks if not ok)
    grade = "A" if missing == 0 else ("B" if missing == 1 else "C")
    arrow = "🟢 BUY idea" if buy else "🔴 SELL idea"
    pool_word = "low" if buy else "high"
    msg = (
        f"🔔 *SMC SETUP — GOLD* · {arrow} · grade *{grade}*\n"
        f"_Alert only — no order. Tracked: the result is posted when it closes._\n\n"
        f"💧 Sweep: {label} {pool_word} `{s['pool']:.2f}` ({bd(m5.time[s['pool_i']])}) taken → `{s['ext']:.2f}` at {bd(m5.time[k])}, closed back {'above' if buy else 'below'}\n"
        f"⚡ Displacement: {bd(m5.time[dd])} candle `{o[dd]:.2f} → {c[dd]:.2f}` ({body / s['atr']:.1f}× ATR)\n"
        f"🧱 OB `{ob_lo:.2f} – {ob_hi:.2f}` · {zone_txt}\n"
        f"🧭 H1 trend: {'UP' if up else 'DOWN'} {'✅ with trend' if with_trend else '⚠️ AGAINST trend'}\n\n"
        + (f"⚠️ Price is already {'under' if buy else 'over'} the planned entry `{planned:.2f}`, so no limit is possible.\n"
           f"Idea (now): {'buy' if buy else 'sell'} at market ≈ `{entry:.2f}` · SL `{sl:.2f}` ({risk:.1f} pts) · "
           f"TP 2R `{tp:.2f}` (from the market price)\n"
           if passed else
           f"Idea (pullback): {'buy' if buy else 'sell'} limit `{entry:.2f}` · SL `{sl:.2f}` ({risk:.1f} pts) · "
           f"TP 2R `{tp:.2f}`\n") +
        f"🎯 Next pools {'above' if buy else 'below'}: {', '.join(pools) if pools else 'none in the last 33 h'}\n"
        f"Checklist: " + " · ".join(f"{n} {'✅' if ok else '❌'}" for n, ok in ticks) + "\n"
        f"Price now `{c[-1]:.2f}` · M5 · times Dhaka"
    )
    log = (f"SETUP {'BUY' if buy else 'SELL'} grade {grade} {label} pool {s['pool']:.2f} sweep {s['ext']:.2f} "
           f"disp {o[dd]:.2f}->{c[dd]:.2f} fvg {fvg} ob {s['ob']:.2f} entry {entry:.2f}{' (market, planned ' + format(planned, '.2f') + ')' if passed else ''} sl {sl:.2f} tp {tp:.2f} "
           f"h1 {'up' if up else 'down'}")
    idea = {"side": side, "entry": float(entry), "sl": float(sl), "tp": float(tp), "market": bool(passed),
            "planned": float(planned), "grade": grade, "label": label, "pool": float(s["pool"]), "ext": float(s["ext"]),
            "fvg": [float(fvg[0]), float(fvg[1])] if fvg else None, "ob": [float(ob_lo), float(ob_hi)],
            "atr": float(s["atr"]), "with_trend": bool(with_trend), "h1_up": bool(up), "spread": spread,
            "bar_time": m5.time[m]}
    return msg, log, idea


def save_signal(idea: dict, telegram_sent: bool) -> None:
    """Store the idea as a live signal so the resolver can score it (tracking only, never an order)."""
    if not _MONGO_OK:
        return
    buy = idea["side"] == 1
    bar = pd.Timestamp(idea["bar_time"])
    entry_at = bar + pd.Timedelta(minutes=5)              # the order lives from the close of the confirming bar
    fields = dict(
        symbol="XAUUSD", direction="BUY" if buy else "SELL", entry_price=round(idea["entry"], 2),
        stop_loss=round(idea["sl"], 2), take_profit=round(idea["tp"], 2), atr=round(idea["atr"], 2),
        score={"A": 3, "B": 2, "C": 1}[idea["grade"]], score_threshold=1, session="", market_regime="sweep",
        regime_confidence=1.0, trend_alignment=idea["with_trend"], price_trigger=True, rsi_filter=None,
        atr_expansion=None, reason="liquidity_sweep_fvg", strategy=SIGNAL_TAG, strategyName="Gold SMC Sweep",
        signal_kind="smc", telegram_sent=telegram_sent, candle_time_utc=str(bar.tz_convert("UTC"))[:19],
        entry_time_utc=str(entry_at.tz_convert("UTC"))[:19],
        entry_type="market" if idea["market"] else "limit", hold_h=HOLD_H, grade=idea["grade"],
        pool_label=idea["label"], pool=round(idea["pool"], 2), sweep_ext=round(idea["ext"], 2),
        fvg=idea["fvg"], ob=idea["ob"], h1_trend="UP" if idea["h1_up"] else "DOWN",
        planned_entry=round(idea["planned"], 2), instrument=INSTRUMENT, paper=False,
        timestamp=int(pd.Timestamp.now(tz="UTC").timestamp()),
    )
    if not idea["market"]:
        # market hours, like the backtest's 36 M5 bars (a Friday-evening limit used to expire after
        # about 2 h of trading because the weekend counted)
        valid = pd.Timestamp(gold_add_open_hours(entry_at.tz_convert("UTC").to_pydatetime(), ORDER_VALID_H))
        fields["order_valid_until_utc"] = str(valid.tz_convert("UTC"))[:19]
    try:
        sid = _save_live_signal(**fields)
        LOG.info("saved signal %s (%s %s %s)", sid, fields["direction"], fields["entry_type"], fields["entry_price"])
    except Exception as e:  # noqa: BLE001
        LOG.warning("signal save failed: %s", e)


async def cycle(tg, state: dict) -> None:
    m5 = await asyncio.to_thread(candles, "M5", 400)
    _heartbeat(TAG)
    now = pd.Timestamp.now(tz="UTC")
    last_close = m5.time.iloc[-1] + pd.Timedelta(minutes=5)
    if (now - last_close).total_seconds() / 60 > STALE_MIN:
        return                                            # market shut / feed paused
    last_key = str(m5.time.iloc[-1])
    if state.get("last_bar") == last_key:
        return
    # last_bar is marked only after the bar was fully handled (end of this function): if the H1 fetch below
    # fails, the next cycle tries the same bar again instead of losing the setup. `sent` stops double sends.
    n = len(m5)
    found: dict = {}
    for N, label in POOLS.items():
        for s in find_setups(m5.o.values, m5.h.values, m5.l.values, m5.c.values, SW, N, D, DISP, False):
            if s["m"] == n - 1:
                # one alert per displacement candle: two sweep bars (or both pool sizes) can lead to the same
                # move; keep the earliest sweep (widest stop), the 8h label wins
                key = f"{s['side']}|{m5.time[s['dd']]}"
                old = found.get(key)
                if old is None or s["k"] < old[0]["k"]:
                    found[key] = (s, "8h" if (old is not None and old[1] == "8h") else label)
                elif label == "8h":
                    found[key] = (old[0], "8h")
    sent = state.setdefault("sent", {})
    if found:
        h1 = await asyncio.to_thread(candles, "H1", 150)
        for key, (s, label) in found.items():
            if key in sent:
                continue
            msg, log, idea = build_message(m5, h1, s, label)
            LOG.info(log)
            if msg is None:                               # setup already broken: nothing to send
                sent[key] = str(now)
                continue
            ok = False
            if tg is not None:
                try:
                    ok = bool(await tg.send_message(msg))
                except Exception as e:  # noqa: BLE001
                    LOG.warning("telegram failed: %s", e)
            LOG.info("telegram: %s", "sent" if ok else "not sent")
            if idea is not None:
                await asyncio.to_thread(save_signal, idea, ok)
            sent[key] = str(now)
    cutoff = now - pd.Timedelta(days=3)
    for k in [k for k, v in sent.items() if pd.Timestamp(v) < cutoff]:
        sent.pop(k, None)
    state["last_bar"] = last_key
    _save_state(state)


async def run() -> None:
    logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    load_dotenv(ROOT / ".env")
    tg = None
    if _TG_OK:
        try:
            tg = TelegramNotifier(token=os.getenv("TELEGRAM_BOT_TOKEN", "").strip(), chat_id=os.getenv("TELEGRAM_CHAT_ID", "").strip())
            LOG.info("telegram: ready")
        except Exception as e:  # noqa: BLE001
            LOG.warning("telegram init failed: %s", e)
    LOG.info("started; gold SMC alerts (M5, pools %s, displacement >= %.1f ATR within %d bars) — alerts + tracking, no orders",
             "/".join(POOLS.values()), DISP, D)
    _configure_pending_queue(TAG)
    state = _load_state()
    stop = asyncio.Event()
    for sg in (_signal.SIGINT, _signal.SIGTERM):
        try:
            asyncio.get_event_loop().add_signal_handler(sg, stop.set)
        except NotImplementedError:
            _signal.signal(sg, lambda *_: stop.set())
    while not stop.is_set():
        try:
            await asyncio.to_thread(_flush_pending)
        except Exception as e:  # noqa: BLE001
            LOG.warning("pending queue flush failed: %s", e)
        try:
            await cycle(tg, state)
        except Exception as e:  # noqa: BLE001
            LOG.warning("cycle error: %s", e)
        try:
            await asyncio.wait_for(stop.wait(), timeout=POLL_SECS)
        except asyncio.TimeoutError:
            pass
    LOG.info("stopped")


if __name__ == "__main__":
    asyncio.run(run())
