"""Scalping research engine (M5): vectorised signals + exits, results in R after costs.

Rules (honest by design):
- signal on the CLOSE of bar i, entry at the OPEN of bar i+1 (no look-ahead)
- stop and target fixed at entry; if both are inside the same bar the STOP counts (worst case)
- time exit at the close of the last bar of the hold window (or the session flat time)
- one trade at a time per strategy (signals during an open trade are skipped)
- a fixed round-trip cost in price units is charged on every trade (spread + slippage / fees)
- no entry when the next bar starts more than 10 minutes later (weekend / daily break gap)
"""
from __future__ import annotations

import numpy as np
import pandas as pd
from numpy.lib.stride_tricks import sliding_window_view

NY = "America/New_York"


# ── indicators ────────────────────────────────────────────────────────────
def ema(x: np.ndarray, n: int) -> np.ndarray:
    return pd.Series(x).ewm(span=n, adjust=False).mean().values


def rma(x: np.ndarray, n: int) -> np.ndarray:
    return pd.Series(x).ewm(alpha=1.0 / n, adjust=False).mean().values


def atr(h, l, c, n=14):
    pc = np.concatenate([[c[0]], c[:-1]])
    tr = np.maximum.reduce([h - l, np.abs(h - pc), np.abs(l - pc)])
    return rma(tr, n)


def rsi(c, n=14):
    d = np.diff(c, prepend=c[0])
    up = rma(np.where(d > 0, d, 0.0), n)
    dn = rma(np.where(d < 0, -d, 0.0), n)
    return 100 - 100 / (1 + up / np.where(dn == 0, 1e-12, dn))


def supertrend_dir(h, l, c, period, mult):
    """Same maths as strategies/vwap_supertrend/backtester.add_supertrend."""
    n = len(c)
    hl2 = (h + l) / 2.0
    a = atr(h, l, c, period)
    ub, lb = hl2 + mult * a, hl2 - mult * a
    upper, lower = ub.copy(), lb.copy()
    trend = np.ones(n, dtype=np.int8)
    for i in range(1, n):
        upper[i] = ub[i] if (ub[i] < upper[i - 1] or c[i - 1] > upper[i - 1]) else upper[i - 1]
        lower[i] = lb[i] if (lb[i] > lower[i - 1] or c[i - 1] < lower[i - 1]) else lower[i - 1]
        if trend[i - 1] == 1:
            trend[i] = -1 if c[i] < lower[i] else 1
        else:
            trend[i] = 1 if c[i] > upper[i] else -1
    return trend


def day_vwap(df: pd.DataFrame, anchor_tz: str = "UTC") -> np.ndarray:
    t = df["time"].dt.tz_localize("UTC").dt.tz_convert(anchor_tz)
    day = t.dt.floor("1D").dt.tz_localize(None) if anchor_tz != "UTC" else df["time"].dt.floor("1D")
    tp = (df["high"] + df["low"] + df["close"]) / 3.0
    v = df["tick_volume"].astype(float).where(df["tick_volume"] > 0, 1.0)
    g = pd.DataFrame({"d": day.values, "tpv": (tp * v).values, "v": v.values})
    return (g.groupby("d")["tpv"].cumsum() / g.groupby("d")["v"].cumsum()).values


class Bars:
    """Arrays + cached indicators for one symbol."""

    def __init__(self, df: pd.DataFrame, cost: float, name: str):
        df = df.sort_values("time").reset_index(drop=True)
        self.df, self.name = df, name
        self.cost = cost * df["close"].values if isinstance(cost, str) is False and cost < 0.01 else cost
        self.t = df["time"].values
        self.o, self.h, self.l, self.c = (df[k].values.astype(float) for k in ("open", "high", "low", "close"))
        self.n = len(df)
        ny = df["time"].dt.tz_localize("UTC").dt.tz_convert(NY)
        self.ny_min = (ny.dt.hour * 60 + ny.dt.minute).values          # minutes after NY midnight
        self.ny_day = ny.dt.tz_localize(None).dt.floor("1D").values
        self.utc_min = (df["time"].dt.hour * 60 + df["time"].dt.minute).values
        nxt = np.concatenate([self.t[1:], self.t[-1:]])
        self.next_ok = (nxt - self.t) <= np.timedelta64(10, "m")
        self.next_ok[-1] = False
        self._cache: dict = {}

    def get(self, key, fn):
        if key not in self._cache:
            self._cache[key] = fn()
        return self._cache[key]

    def atr14(self):
        return self.get("atr14", lambda: atr(self.h, self.l, self.c, 14))

    def ema(self, n):
        return self.get(("ema", n), lambda: ema(self.c, n))

    def rsi(self, n):
        return self.get(("rsi", n), lambda: rsi(self.c, n))

    def st(self, p, m):
        return self.get(("st", p, m), lambda: supertrend_dir(self.h, self.l, self.c, p, m))

    def vwap(self):
        return self.get("vwap", lambda: day_vwap(self.df))


# ── exits ─────────────────────────────────────────────────────────────────
def simulate(b: Bars, idx: np.ndarray, side: np.ndarray, sl_dist: np.ndarray, rr: float,
             hold: int, cap: np.ndarray | None = None) -> pd.DataFrame:
    """idx = signal bars (decision at close), side = +1/-1, sl_dist in price.
    cap = optional per-signal max bars (session flat). Returns one row per TAKEN trade."""
    if len(idx) == 0:
        e = np.array([], int)
        return pd.DataFrame({"i": e, "side": e, "r": e.astype(float), "exit_i": e, "entry": e.astype(float)})
    ok = (idx + 1 + hold < b.n) & b.next_ok[idx] & (sl_dist > 0) & np.isfinite(sl_dist)
    idx, side, sl_dist = idx[ok], side[ok], sl_dist[ok]
    capv = np.full(len(idx), hold) if cap is None else np.minimum(cap[ok], hold)
    capv = np.maximum(capv, 1)
    entry = b.o[idx + 1]
    sl = entry - side * sl_dist
    tp = entry + side * sl_dist * rr
    H = sliding_window_view(b.h, hold)[idx + 1]       # bars idx+1 .. idx+hold
    L = sliding_window_view(b.l, hold)[idx + 1]
    C = sliding_window_view(b.c, hold)[idx + 1]
    col = np.arange(hold)[None, :]
    live = col < capv[:, None]
    long = (side == 1)[:, None]
    hit_sl = np.where(long, L <= sl[:, None], H >= sl[:, None]) & live
    hit_tp = np.where(long, H >= tp[:, None], L <= tp[:, None]) & live
    big = hold + 1
    f_sl = np.where(hit_sl.any(1), hit_sl.argmax(1), big)
    f_tp = np.where(hit_tp.any(1), hit_tp.argmax(1), big)
    exit_k = np.minimum(np.minimum(f_sl, f_tp), capv - 1)
    r = np.where(f_sl <= f_tp, -1.0, rr)                       # same bar -> stop (worst case)
    timed = (f_sl == big) & (f_tp == big) | (np.minimum(f_sl, f_tp) > capv - 1)
    px_t = C[np.arange(len(idx)), exit_k]
    r = np.where(timed, side * (px_t - entry) / sl_dist, r)
    cst = b.cost[idx] if np.ndim(b.cost) else b.cost
    r = r - cst / sl_dist
    exit_i = idx + 1 + exit_k
    # one trade at a time
    keep = np.zeros(len(idx), bool)
    busy = -1
    for j in range(len(idx)):
        if idx[j] >= busy:
            keep[j] = True
            busy = exit_i[j]
    return pd.DataFrame({"i": idx[keep], "side": side[keep], "r": r[keep], "exit_i": exit_i[keep], "entry": entry[keep]})


def metrics(tr: pd.DataFrame, b: Bars) -> dict:
    if len(tr) == 0:
        return {"n": 0, "win": 0, "pf": 0, "exp": 0, "net": 0, "dd": 0}
    r = tr["r"].values
    eq = np.cumsum(r)
    dd = float(np.max(np.maximum.accumulate(np.concatenate([[0], eq])) - np.concatenate([[0], eq])))
    gp, gl = r[r > 0].sum(), -r[r < 0].sum()
    return {"n": len(r), "win": round(float((r > 0).mean() * 100), 1), "pf": round(float(gp / gl) if gl else 99, 2),
            "exp": round(float(r.mean()), 3), "net": round(float(r.sum()), 1), "dd": round(dd, 1)}
