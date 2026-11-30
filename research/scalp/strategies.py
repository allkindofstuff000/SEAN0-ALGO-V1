"""Scalping strategy families. Each generator yields (params, idx, side, sl_dist, rr, hold, cap)."""
from __future__ import annotations

import itertools as it

import numpy as np

from engine import Bars

# session windows in NY local minutes (DST-correct): name -> (start, end)
SESSIONS = {
    "all": None,
    "us_cash": (9 * 60 + 30, 16 * 60),       # NY cash session
    "ny_am": (9 * 60 + 30, 12 * 60),
    "lon_ny": (3 * 60, 12 * 60),              # London open -> NY lunch
    "nymex": (9 * 60, 14 * 60 + 30),          # crude oil pit hours
}


def in_sess(b: Bars, name: str) -> np.ndarray:
    w = SESSIONS[name]
    if w is None:
        return np.ones(b.n, bool)
    return (b.ny_min >= w[0]) & (b.ny_min < w[1])


def _emit(mask_long, mask_short, dirs):
    li = np.flatnonzero(mask_long) if dirs in ("both", "long") else np.array([], int)
    si = np.flatnonzero(mask_short) if dirs in ("both", "short") else np.array([], int)
    idx = np.concatenate([li, si])
    side = np.concatenate([np.ones(len(li), int), -np.ones(len(si), int)])
    o = np.argsort(idx, kind="stable")
    return idx[o], side[o]


def prev(x):
    return np.concatenate([[x[0]], x[:-1]])


# 1) EMA trend + RSI cross + break of prior candle (our RSI EMA family)
def ema_rsi(b: Bars, sessions):
    a = b.atr14()
    for (f, s), lvl, slm, rr, sess, dirs in it.product([(50, 200), (20, 100)], [50, 55], [1.0, 1.5], [1.0, 1.5, 2.0],
                                                      sessions, ["both", "long"]):
        ef, es, r = b.ema(f), b.ema(s), b.rsi(14)
        ss = in_sess(b, sess)
        up = (ef > es) & (r > lvl) & (prev(r) <= lvl) & (b.c > prev(b.h)) & ss
        dn = (ef < es) & (r < 100 - lvl) & (prev(r) >= 100 - lvl) & (b.c < prev(b.l)) & ss
        idx, side = _emit(up, dn, dirs)
        yield dict(fam="ema_rsi", ema=f"{f}/{s}", rsi=lvl, sl=slm, rr=rr, sess=sess, dirs=dirs), idx, side, a[idx] * slm, rr, 24, None


# 2) VWAP + Supertrend flip (our VWAP+ST family)
def vwap_st(b: Bars, sessions):
    a, vw = b.atr14(), b.vwap()
    for (p, m), slm, rr, sess, dirs in it.product([(10, 3.0), (10, 2.0), (14, 3.0)], [1.0, 1.5], [1.5, 2.0], sessions,
                                                  ["both", "long"]):
        d = b.st(p, m)
        ss = in_sess(b, sess)
        up = (d == 1) & (prev(d) == -1) & (b.c > vw) & ss
        dn = (d == -1) & (prev(d) == 1) & (b.c < vw) & ss
        idx, side = _emit(up, dn, dirs)
        yield dict(fam="vwap_st", st=f"{p}/{m}", sl=slm, rr=rr, sess=sess, dirs=dirs), idx, side, a[idx] * slm, rr, 24, None


# 3) Opening-range breakout: range from open_ny for `rng` minutes, first M5 close beyond it, stop = far side
def orb(b: Bars, opens):
    for open_ny, rng, rr, stop, dirs in it.product(opens, [15, 30, 60], [1.0, 1.5, 2.0], ["far", "mid"], ["both", "long"]):
        start, end_rng = open_ny, open_ny + rng
        last_entry, flat = open_ny + 4 * 60, open_ny + 6 * 60
        m = b.ny_min
        in_rng = (m >= start) & (m < end_rng)
        day = b.ny_day
        # range high/low per day (only bars inside the range window)
        import pandas as pd
        g = pd.DataFrame({"d": day, "h": np.where(in_rng, b.h, np.nan), "l": np.where(in_rng, b.l, np.nan)})
        hi = g.groupby("d")["h"].transform("max").values
        lo = g.groupby("d")["l"].transform("min").values
        cnt = g.assign(x=in_rng).groupby("d")["x"].transform("sum").values
        ok = (m >= end_rng) & (m < last_entry) & (cnt >= rng // 5 * 0.8) & np.isfinite(hi)
        up_raw = ok & (b.c > hi)
        dn_raw = ok & (b.c < lo)
        # first breakout of the day only (either side)
        anyb = up_raw | dn_raw
        first = anyb & (pd.Series(anyb).groupby(day).cumsum().values == 1)
        up, dn = first & up_raw, first & dn_raw
        idx, side = _emit(up, dn, dirs)
        mid = (hi + lo) / 2
        far = np.where(side == 1, lo[idx], hi[idx]) if len(idx) else np.array([])
        ref = far if stop == "far" else mid[idx]
        entry_est = b.o[np.minimum(idx + 1, b.n - 1)]
        sl_dist = np.abs(entry_est - ref)
        cap = ((flat - m[idx]) // 5).astype(int) if len(idx) else None
        yield dict(fam="orb", open=f"{open_ny // 60:02d}:{open_ny % 60:02d}NY", rng=rng, rr=rr, stop=stop, dirs=dirs), \
            idx, side, sl_dist, rr, 72, cap


# 4) RSI(2) mean reversion inside the trend (buy dips above EMA200 / sell rips below)
def rsi2_mr(b: Bars, sessions):
    a, r2, e200 = b.atr14(), b.rsi(2), b.ema(200)
    for th, slm, rr, sess, dirs in it.product([5, 10, 15], [1.0, 1.5, 2.0], [0.5, 1.0, 1.5], sessions, ["both", "long"]):
        ss = in_sess(b, sess)
        up = (b.c > e200) & (r2 < th) & ss
        dn = (b.c < e200) & (r2 > 100 - th) & ss
        idx, side = _emit(up, dn, dirs)
        yield dict(fam="rsi2_mr", th=th, sl=slm, rr=rr, sess=sess, dirs=dirs), idx, side, a[idx] * slm, rr, 24, None


# 5) Donchian breakout with EMA200 trend filter (momentum scalp)
def donchian(b: Bars, sessions):
    import pandas as pd
    a, e200 = b.atr14(), b.ema(200)
    for n, slm, rr, sess, dirs in it.product([20, 48], [1.0, 1.5, 2.0], [1.0, 1.5, 2.0], sessions, ["both", "long"]):
        hh = pd.Series(b.h).rolling(n).max().shift(1).values
        ll = pd.Series(b.l).rolling(n).min().shift(1).values
        ss = in_sess(b, sess)
        up = (b.c > hh) & (prev(b.c) <= prev(hh)) & (b.c > e200) & ss
        dn = (b.c < ll) & (prev(b.c) >= prev(ll)) & (b.c < e200) & ss
        idx, side = _emit(up, dn, dirs)
        yield dict(fam="donchian", n=n, sl=slm, rr=rr, sess=sess, dirs=dirs), idx, side, a[idx] * slm, rr, 24, None


# 6) EMA20 / VWAP pullback in trend: trend up, bar dips to the line and closes back above it
def pullback(b: Bars, sessions):
    a, e50, e200, vw = b.atr14(), b.ema(50), b.ema(200), b.vwap()
    for line, slm, rr, sess, dirs in it.product(["ema20", "vwap"], [1.0, 1.5], [1.0, 1.5, 2.0], sessions, ["both", "long"]):
        x = b.ema(20) if line == "ema20" else vw
        ss = in_sess(b, sess)
        up = (e50 > e200) & (b.c > vw if line == "ema20" else e50 > e200) & (b.l <= x) & (b.c > x) & (b.c > b.o) & ss
        dn = (e50 < e200) & (b.c < vw if line == "ema20" else e50 < e200) & (b.h >= x) & (b.c < x) & (b.c < b.o) & ss
        idx, side = _emit(up, dn, dirs)
        yield dict(fam="pullback", line=line, sl=slm, rr=rr, sess=sess, dirs=dirs), idx, side, a[idx] * slm, rr, 24, None


def all_configs(b: Bars, sessions, opens):
    for gen in (ema_rsi, vwap_st, rsi2_mr, donchian, pullback):
        yield from gen(b, sessions)
    yield from orb(b, opens)
