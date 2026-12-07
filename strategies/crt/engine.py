"""Candle Range Theory (CRT) with the trend, for gold (research 2026-12-07, results in research/crt/RESULTS.md).

Rules (fixed before any result was seen):
  C1 = range candle, C2 = the next candle (both closed, same timeframe), C3 = the candle we trade in.
  BUY  setup: C2 low < C1 low (sweeps the range low), C2 closes back inside C1 (C1 low < close < C1 high)
              and C2 high < C1 high (a candle that took BOTH sides is skipped).
  SELL setup: the mirror (C2 sweeps the C1 high, closes back inside, C2 low > C1 low).
  Entry  = open of C3 (BUY at the ask, SELL at the bid).
  Stop   = the C2 sweep wick, checked on the side the trade closes on (BUY -> bid, SELL -> ask), + slippage.
  Target = the far side of C1 (C1 high for a BUY, C1 low for a SELL); target="half" = middle of C1.
  Exit   = stop or target, else at the close of the hold window (hold=1: C3 only; hold=N: up to N candles).
  Trend  = trade only in its direction:
           "ema": close > EMA50 > EMA200 on the same timeframe = up, close < EMA50 < EMA200 = down, else none;
           "htf": the last CLOSED higher-timeframe candle's close vs its EMA50 (H1->H4, H4->D, D->W, W->M ...).
  Stop and target inside the same M5 bar count as the stop. One trade at a time. If C3 opens beyond the
  stop or the target, there is no trade.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

TF_HOURS = {"H1": 1, "H2": 2, "H4": 4, "H6": 6, "H8": 8, "H12": 12, "D": 24, "W": 168, "M": 744}
HTF_OF = {"H1": "H4", "H2": "H8", "H4": "D", "H6": "D", "H8": "D", "H12": "W", "D": "W", "W": "M"}


def bar_end(times: pd.Series, tf: str) -> pd.Series:
    """When each candle is finished: the next candle's start, or start + length + 1 h across a gap
    (weekend / daily break). Never earlier than the real close, so nothing is seen too soon."""
    dur = pd.Timedelta(hours=TF_HOURS[tf])
    times = pd.Series(pd.to_datetime(times).values)
    nxt = times.shift(-1)
    end = times + dur + pd.Timedelta(hours=1)
    ok = nxt.notna() & ((nxt - times) <= dur + pd.Timedelta(hours=1))
    end[ok] = nxt[ok]
    return end


def ema(x: pd.Series, n: int) -> pd.Series:
    e = x.ewm(span=n, adjust=False).mean()
    e.iloc[:n] = np.nan
    return e


def trend_ema(df: pd.DataFrame) -> np.ndarray:
    c = df["c"]
    e50, e200 = ema(c, 50), ema(c, 200)
    up = (c > e50) & (e50 > e200)
    dn = (c < e50) & (e50 < e200)
    return np.where(up, 1, np.where(dn, -1, 0))


def trend_htf(at: pd.Series, hdf: pd.DataFrame, htf: str) -> np.ndarray:
    """Higher-timeframe trend known at the times `at`: last closed HTF candle close vs its EMA50."""
    e = ema(hdf["c"], 50)
    sign = np.sign((hdf["c"] - e).fillna(0.0).values)
    hend = bar_end(hdf["time"], htf).values
    idx = np.searchsorted(hend, pd.to_datetime(at).values, side="right") - 1
    out = np.where(idx >= 0, sign[np.clip(idx, 0, None)], 0)
    return out.astype(int)


def find_setups(df: pd.DataFrame, tf: str, target: str = "range") -> pd.DataFrame:
    """CRT setups on closed candles of one timeframe (mid prices). Row i = C2; entry at the start of C3."""
    h1, l1 = df["h"].shift(1), df["l"].shift(1)
    buy = (df["l"] < l1) & (df["c"] > l1) & (df["c"] < h1) & (df["h"] < h1)
    sell = (df["h"] > h1) & (df["c"] < h1) & (df["c"] > l1) & (df["l"] > l1)
    i = np.flatnonzero((buy | sell).values)
    i = i[i + 1 < len(df)]                      # C3 must exist
    side = np.where(buy.values[i], 1, -1)
    c1h, c1l = h1.values[i], l1.values[i]
    tp = np.where(side == 1, c1h, c1l) if target == "range" else (c1h + c1l) / 2
    sl = np.where(side == 1, df["l"].values[i], df["h"].values[i])
    return pd.DataFrame({
        "i": i, "c2_time": df["time"].values[i], "entry_time": df["time"].values[i + 1],
        "side": side, "c1_high": c1h, "c1_low": c1l, "c2_close": df["c"].values[i],
        "sl": sl, "tp": tp,
    })


def window_end(df: pd.DataFrame, tf: str, i: np.ndarray, hold: int) -> np.ndarray:
    """End of the hold window for C2 at row i: the end of candle i + hold (C3 = i + 1)."""
    ends = bar_end(df["time"], tf).values
    j = np.minimum(i + hold, len(df) - 1)
    return ends[j]


class M5:
    """M5 bid/ask arrays for walking a trade. cost='oanda' = real bid/ask; a number = mid +/- half that spread."""

    def __init__(self, m5: pd.DataFrame, cost: str | float = "oanda"):
        self.t = pd.to_datetime(m5["time"]).values.astype("datetime64[ns]")
        if cost == "oanda":
            cols = ["bo", "bh", "bl", "bc", "ao", "ah", "al", "ac"]
            self.bo, self.bh, self.bl, self.bc, self.ao, self.ah, self.al, self.ac = (m5[c].values for c in cols)
        else:
            hs = float(cost) / 2
            o, h, l, c = (m5[k].values for k in ("o", "h", "l", "c"))
            self.bo, self.bh, self.bl, self.bc = o - hs, h - hs, l - hs, c - hs
            self.ao, self.ah, self.al, self.ac = o + hs, h + hs, l + hs, c + hs


def simulate(setups: pd.DataFrame, wend: np.ndarray, m5: M5, trend: np.ndarray | None = None,
             mode: str = "with", slip: float = 0.05) -> pd.DataFrame:
    """Walk each setup on M5. trend: +1/-1/0 per setup; mode 'with' | 'counter' | 'all'."""
    out = []
    busy = np.datetime64("1970-01-01")
    t = m5.t
    for k in range(len(setups)):
        side = int(setups["side"].values[k])
        if mode != "all":
            tr = int(trend[k])
            if tr == 0 or (mode == "with" and tr != side) or (mode == "counter" and tr != -side):
                continue
        et = setups["entry_time"].values[k]
        if et < busy:
            continue
        k0 = np.searchsorted(t, et, side="left")
        k1 = np.searchsorted(t, wend[k], side="left")
        if k0 >= len(t) or k1 <= k0:
            continue
        sl, tp = float(setups["sl"].values[k]), float(setups["tp"].values[k])
        if side == 1:
            entry = m5.ao[k0]
            if not (sl < entry < tp):
                continue
            hs = np.flatnonzero(m5.bl[k0:k1] <= sl)
            ht = np.flatnonzero(m5.bh[k0:k1] >= tp)
            a = hs[0] if len(hs) else 10**9
            b = ht[0] if len(ht) else 10**9
            if a <= b and a < 10**9:
                kx, px, why = k0 + a, min(m5.bo[k0 + a], sl) - slip, "SL"
            elif b < 10**9:
                kx, px, why = k0 + b, tp, "TP"
            else:
                kx, px, why = k1 - 1, m5.bc[k1 - 1], "TIME"
            r = (px - entry) / (entry - sl)
        else:
            entry = m5.bo[k0]
            if not (tp < entry < sl):
                continue
            hs = np.flatnonzero(m5.ah[k0:k1] >= sl)
            ht = np.flatnonzero(m5.al[k0:k1] <= tp)
            a = hs[0] if len(hs) else 10**9
            b = ht[0] if len(ht) else 10**9
            if a <= b and a < 10**9:
                kx, px, why = k0 + a, max(m5.ao[k0 + a], sl) + slip, "SL"
            elif b < 10**9:
                kx, px, why = k0 + b, tp, "TP"
            else:
                kx, px, why = k1 - 1, m5.ac[k1 - 1], "TIME"
            r = (entry - px) / (sl - entry)
        busy = t[kx] + np.timedelta64(5, "m")
        out.append((et, t[kx], side, entry, sl, tp, px, why, r, abs(tp - entry) / abs(entry - sl),
                    m5.ao[k0] - m5.bo[k0]))
    return pd.DataFrame(out, columns=["entry_time", "exit_time", "side", "entry", "sl", "tp", "exit", "why",
                                      "r", "rr_plan", "spread"])


def evaluate_last(df: pd.DataFrame, tf: str, trend_now: int, target: str = "range") -> dict | None:
    """Live helper: is the LAST closed candle of df (C2) a CRT setup in the trend direction?"""
    if len(df) < 2:
        return None
    c1, c2 = df.iloc[-2], df.iloc[-1]
    buy = c2["l"] < c1["l"] and c1["l"] < c2["c"] < c1["h"] and c2["h"] < c1["h"]
    sell = c2["h"] > c1["h"] and c1["l"] < c2["c"] < c1["h"] and c2["l"] > c1["l"]
    side = 1 if buy else -1 if sell else 0
    if side == 0 or side != int(trend_now):
        return None
    far = float(c1["h"] if side == 1 else c1["l"])
    tp = far if target == "range" else (float(c1["h"]) + float(c1["l"])) / 2
    return {"side": "BUY" if side == 1 else "SELL", "sl": float(c2["l"] if side == 1 else c2["h"]), "tp": tp,
            "c1_high": float(c1["h"]), "c1_low": float(c1["l"]), "c2_close": float(c2["c"])}
