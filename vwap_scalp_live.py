"""BTC VWAP-cross scalp: live ALERTS ONLY (Telegram + Mongo tracking, never an order). Added 2026-12-19.

Rules and backtest numbers: strategies/vwap_cross/engine.py, research/btc_scalp/RESULTS.md. On every 30-minute close
(Binance mirror, BTCUSDT) the last closed candle is checked with the backtest's own function. A signal is sent to the
group and saved with the tag `vwap-btc`; the resolver scores it on BTC M5 candles and posts WIN / LOSS. The signal
carries `flat_at_utc` (entry + 12 h). The tag is not in the auto trader's list, so it can never place an order.

Runs as `vwap-scalp.service`, log /var/log/vwap-scalp.log, state state_vwap_btc.json, heartbeat `vwap-btc`.
"""
from __future__ import annotations

import asyncio
import logging
import os
import signal as _signal
import time
from pathlib import Path

import pandas as pd
from dotenv import load_dotenv

from core.bot_state_file import load_state, save_state
from core.btc_fetcher import BtcFetcher
from core.heartbeat import beat as _heartbeat
from core.signal_guard import check_signal
from strategies.vwap_cross import engine as vx

ROOT = Path(__file__).resolve().parent
TAG = "vwap-btc"
NAME = "BTC VWAP Scalp"
STATE_PATH = ROOT / "state_vwap_btc.json"
BAR = pd.Timedelta(minutes=vx.TF_MIN)
BARS = 600               # 30-minute candles per check (ATR fully settled, > WARMUP)
RETRY_SECS = 5           # while a new candle is due
IDLE_SECS = 15           # otherwise
BEAT_SECS = 120          # light feed check between candles, so a dead feed shows up
LATE_MAX_MIN = 5         # bot was down / feed late: never alert an old cross

LOG = logging.getLogger("vwap-scalp.live")


def _bd(ts: pd.Timestamp, fmt: str = "%d %b %H:%M") -> str:
    return (ts + pd.Timedelta(hours=6)).strftime(fmt)


def message(side: int, entry: float, sl: float, tp: float, vwap: float, at: pd.Timestamp, flat: pd.Timestamp) -> str:
    """Plain text: the notifier sends no parse mode, so markdown would show as symbols."""
    buy = side == 1
    return (
        f"📏 {NAME} — {'🟢 BUY' if buy else '🔴 SELL'}\n"
        f"Symbol: BTCUSD  ·  M30  ·  Binance\n"
        f"🕒 Signal (BD): {_bd(at)}  ·  enter now\n"
        f"Entry: {entry:.2f}\n"
        f"SL:    {sl:.2f}  ({abs(entry - sl):.0f} away)\n"
        f"TP:    {tp:.2f}  ({abs(tp - entry):.0f} away, RR 1:{vx.TP_R:g})\n"
        f"⏰ Close by {_bd(flat)} BD if neither hits\n"
        f"Why: price closed back {'above' if buy else 'below'} the daily VWAP ({vwap:.2f})\n"
        f"Signal only, no auto order. Wins about 1 in 3, so keep the risk small."
    )


def decide(m30: pd.DataFrame, at: pd.Timestamp) -> "dict | None":
    """The signal of the candle that closed at `at`, or None. `m30` = the mirror's answer, forming candle included.
    Raises while that candle is not final yet (the caller tries again in a few seconds)."""
    if m30.empty or m30["timestamp"].iloc[-1] < at:
        # no candle has opened at `at` yet, so the last one may still be missing its final trades
        raise RuntimeError(f"the {at:%H:%M} UTC candle is not final on the mirror yet")
    df = m30[m30["timestamp"] < at]
    if len(df) <= vx.WARMUP or df["timestamp"].iloc[-1] != at - BAR:
        raise RuntimeError("30-minute candles incomplete")
    t = (df["timestamp"] - pd.Timestamp("1970-01-01", tz="UTC")) // pd.Timedelta(milliseconds=1)
    s = vx.signals(t.values, df["high"].values, df["low"].values, df["close"].values, df["volume"].values)
    bar = df.iloc[-1]
    return {"side": int(s["side"][-1]), "vwap": float(s["vwap"][-1]), "atr": float(s["atr"][-1]),
            "close": float(bar["close"]), "high": float(bar["high"]), "low": float(bar["low"])}


async def check_candle(fetcher, state: dict, at: pd.Timestamp, send, save, now=None) -> "dict | None":
    """Handle the 30-minute close `at` once. Returns the alerted trade, or None. Raises to be called again."""
    now = now or (lambda: pd.Timestamp.now(tz="UTC"))
    key = str(at)[:19]
    m30 = await asyncio.to_thread(fetcher.fetch_klines, "30m", BARS, False)
    s = decide(m30, at)
    word = "BUY" if s["side"] == 1 else "SELL"

    def done(why: str) -> None:
        state["last_bar"] = key
        save_state(STATE_PATH, state)
        LOG.info("%s close %.2f vwap %.2f atr %.1f: %s", key[:16], s["close"], s["vwap"], s["atr"], why)

    if s["side"] == 0:
        done("no signal")
        return None
    if now() - at > pd.Timedelta(minutes=LATE_MAX_MIN):
        done(f"{word} missed (seen {(now() - at).total_seconds() / 60:.0f} min late)")
        return None
    last = state.get("trade")
    if last:
        m5 = await asyncio.to_thread(fetcher.fetch_klines, "5m", vx.HOLD_H * 12 + 12, False)
        if vx.trade_open(last, m5, at):
            done(f"{word} skipped, the last trade is still open (one at a time, as in the backtest)")
            return None
    px = await asyncio.to_thread(fetcher.fetch_live_price)
    entry = float(px["price"])
    sl, tp = vx.levels(s["side"], entry, s["atr"])
    ok, why = check_signal(direction=word, entry=entry, stop_loss=sl, take_profit=tp, atr=s["atr"], ref_price=s["close"],
                           recent_high=s["high"], recent_low=s["low"])
    if not ok:
        done(f"{word} REJECTED by the sanity guard: {why}")
        return None
    flat = at + pd.Timedelta(hours=vx.HOLD_H)
    trade = {"side": s["side"], "entry": entry, "sl": sl, "tp": tp, "entry_time": key + "+00:00"}
    state["trade"] = trade
    done(f"SIGNAL {word} entry {entry:.2f} sl {sl:.2f} tp {tp:.2f}")     # on disk BEFORE sending: never sent twice
    sent = await send(message(s["side"], entry, sl, tp, s["vwap"], at, flat))
    await asyncio.to_thread(
        save, symbol="BTCUSD", direction=word, entry_price=entry, stop_loss=sl, take_profit=tp, atr=s["atr"],
        score=1, score_threshold=1, session="24/7", market_regime="vwap_cross", regime_confidence=1.0,
        trend_alignment=None, price_trigger=True, rsi_filter=None, atr_expansion=None, reason="vwap_cross_m30",
        strategy=TAG, strategyName=NAME, signal_kind="vwap-cross", telegram_sent=sent, alerts_only=True,
        candle_time_utc=str(at - BAR)[:19], entry_time_utc=key, flat_at_utc=str(flat)[:19], tp_r=vx.TP_R,
        cost_pct=vx.COST_PCT, vwap=s["vwap"], timestamp=int(time.time()),
    )
    return trade


async def run() -> None:
    logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    load_dotenv(ROOT / ".env")
    from core.mongo_store import configure_pending_queue, flush_pending_signals, save_live_signal_queued  # noqa: PLC0415
    from core.telegram_bot import TelegramNotifier  # noqa: PLC0415

    configure_pending_queue(TAG)
    tg = TelegramNotifier(token=os.getenv("TELEGRAM_BOT_TOKEN", "").strip(), chat_id=os.getenv("TELEGRAM_CHAT_ID", "").strip())

    async def send(text: str) -> bool:
        for n in range(3):
            if await tg.send_message(text):
                return True
            await asyncio.sleep(3 * (n + 1))
        LOG.warning("telegram: not delivered after 3 tries")
        return False

    fetcher = BtcFetcher("BTC", max_retries=2, retry_base_seconds=2.0, timeout=12)
    state = load_state(STATE_PATH)
    LOG.info("started; %s, alerts only: M30 VWAP cross, %.3g ATR away in %d candles, SL %.3g ATR, TP %.3gR, flat after %d h; telegram %s; last bar %s",
             NAME, vx.FAR_ATR, vx.LOOKBACK, vx.SL_ATR, vx.TP_R, vx.HOLD_H, "ready" if tg.enabled else "DISABLED", state.get("last_bar"))
    stop = asyncio.Event()
    for s in (_signal.SIGINT, _signal.SIGTERM):
        try:
            asyncio.get_running_loop().add_signal_handler(s, stop.set)
        except NotImplementedError:
            _signal.signal(s, lambda *_: stop.set())
    beat_at = warn_at = 0.0
    while not stop.is_set():
        wait = IDLE_SECS
        at = pd.Timestamp.now(tz="UTC").floor(BAR)
        try:
            if state.get("last_bar") != str(at)[:19]:
                wait = RETRY_SECS
                await check_candle(fetcher, state, at, send, save_live_signal_queued)
                _heartbeat(TAG)
                beat_at, wait = time.time(), IDLE_SECS
            elif time.time() - beat_at >= BEAT_SECS:
                k = await asyncio.to_thread(fetcher.fetch_klines, "30m", 2, False)
                if k["timestamp"].iloc[-1] >= at:
                    _heartbeat(TAG)
                beat_at = time.time()
                await asyncio.to_thread(flush_pending_signals)
        except Exception as e:  # noqa: BLE001
            if time.time() - warn_at > 60:
                LOG.warning("check failed, trying again: %s", e)
                warn_at = time.time()
        to_next = (at + BAR - pd.Timestamp.now(tz="UTC")).total_seconds() + 1      # be there when the next candle closes
        try:
            await asyncio.wait_for(stop.wait(), timeout=max(1.0, min(wait, to_next)))
        except asyncio.TimeoutError:
            pass
    LOG.info("stopped")


if __name__ == "__main__":
    asyncio.run(run())
