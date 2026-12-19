"""BTC VWAP-cross scalp (research/btc_scalp/RESULTS.md, candidate C1). Alerts only, no orders.

30-minute candles. Price was at least 1 x ATR(14) on the other side of the daily VWAP (reset 00:00 UTC) in the last
12 candles, then a candle closes back across it: BUY above, SELL below. Market entry, SL 1 x ATR, TP 3 x ATR, closed
after 12 h. One trade at a time: a new signal is skipped while the last trade is still open.

Backtest (after costs): last 2 years 31 % wins, +43R; 2018-20 -82R. Thin edge, not proven.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

TF_MIN = 30
LOOKBACK = 12            # candles in which price must have been on the other side
FAR_ATR = 1.0            # ... by at least this many ATR
SL_ATR = 1.0
TP_R = 3.0
HOLD_H = 12
WARMUP = 210             # bars needed before the first signal (as in the backtest)
COST_PCT = 0.0002        # round trip, used only to call a time exit a WIN or a LOSS


def atr14(h: np.ndarray, l: np.ndarray, c: np.ndarray) -> np.ndarray:
    pc = np.r_[c[0], c[:-1]]
    tr = np.maximum.reduce([h - l, np.abs(h - pc), np.abs(l - pc)])
    return pd.Series(tr).ewm(alpha=1 / 14, adjust=False).mean().values


def daily_vwap(t_ms: np.ndarray, h: np.ndarray, l: np.ndarray, c: np.ndarray, v: np.ndarray) -> np.ndarray:
    day = np.asarray(t_ms) // 86_400_000
    first = np.searchsorted(day, day)                 # first bar of each bar's UTC day

    def cum(x: np.ndarray) -> np.ndarray:
        s = np.cumsum(x)
        return s - np.r_[0.0, s][first]

    return cum((h + l + c) / 3 * v) / np.maximum(cum(v), 1e-9)


def signals(t_ms, h, l, c, v) -> dict[str, np.ndarray]:
    """Per CLOSED 30-minute bar (oldest first): side (+1 buy, -1 sell, 0 none), vwap, atr. Uses no later bar."""
    h, l, c, v = (np.asarray(x, dtype=float) for x in (h, l, c, v))
    a, w = atr14(h, l, c), daily_vwap(np.asarray(t_ms, dtype=np.int64), h, l, c, v)
    with np.errstate(divide="ignore", invalid="ignore"):
        d = pd.Series((c - w) / a)
    was_below = d.rolling(LOOKBACK).min().shift(1).values <= -FAR_ATR
    was_above = d.rolling(LOOKBACK).max().shift(1).values >= FAR_ATR
    pc, pw = np.r_[c[0], c[:-1]], np.r_[w[0], w[:-1]]
    side = np.where((c > w) & (pc <= pw) & was_below, 1, np.where((c < w) & (pc >= pw) & was_above, -1, 0))
    side[:WARMUP] = 0
    side[~(a > 0)] = 0
    return {"side": side, "vwap": w, "atr": a}


def levels(side: int, entry: float, atr: float) -> tuple[float, float]:
    """(stop loss, take profit) for a market entry."""
    risk = SL_ATR * atr
    return entry - side * risk, entry + side * TP_R * risk


def trade_open(trade: dict | None, m5: pd.DataFrame, at: pd.Timestamp) -> bool:
    """Is the last alerted trade still running at `at`? `m5` = M5 candles covering it (timestamp, high, low).
    Same rule as the backtest: closed by the first M5 candle that touches SL or TP, or after HOLD_H hours."""
    if not trade:
        return False
    start = pd.Timestamp(trade["entry_time"])
    if at >= start + pd.Timedelta(hours=HOLD_H):
        return False
    b = m5[(m5["timestamp"] >= start) & (m5["timestamp"] < at)]
    if b.empty or b["timestamp"].iloc[0] > start:
        raise RuntimeError("M5 candles do not reach back to the open trade")
    sl, tp = float(trade["sl"]), float(trade["tp"])
    if int(trade["side"]) == 1:
        hit = (b["low"] <= sl) | (b["high"] >= tp)
    else:
        hit = (b["high"] >= sl) | (b["low"] <= tp)
    return not bool(hit.any())
