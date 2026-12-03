"""Liquidity sweep -> displacement -> OB / FVG detector (same rules as research/smc_sweep/model.py, which was
tested on 2 years of OANDA gold M5; see research/smc_sweep/RESULTS.md). Used by smc_alert_live.py for
ALERTS ONLY: the scalp version failed its backtest, so nothing here places or scores trades.

A bearish setup (bullish = mirror): bar k trades above the N-bar high (a confirmed swing high, sw bars each side)
and closes back below it; within D bars a bearish candle with body >= disp x ATR14 follows (no close back above
the pool before it); confirmed one bar later (bar m) so its FVG is complete. OB = low of the candle before the
displacement up to the sweep high; FVG = first 3-candle gap in the move (bottom, top)."""
from __future__ import annotations

import numpy as np
import pandas as pd


def atr14(h: np.ndarray, l: np.ndarray, c: np.ndarray) -> np.ndarray:
    pc = np.concatenate([[c[0]], c[:-1]])
    tr = np.maximum.reduce([h - l, np.abs(h - pc), np.abs(l - pc)])
    return pd.Series(tr).ewm(alpha=1 / 14, adjust=False).mean().values


def pivots(h: np.ndarray, l: np.ndarray, sw: int):
    n = len(h)
    ph = np.zeros(n, bool)
    pl = np.zeros(n, bool)
    for j in range(sw, n - sw):
        if h[j] >= h[j - sw:j].max() and h[j] > h[j + 1:j + sw + 1].max():
            ph[j] = True
        if l[j] <= l[j - sw:j].min() and l[j] < l[j + 1:j + sw + 1].min():
            pl[j] = True
    last_ph = np.full(n, -1)
    last_pl = np.full(n, -1)
    cur_h = cur_l = -1
    for t in range(n):
        p = t - sw
        if p >= 0 and ph[p]:
            cur_h = p
        if p >= 0 and pl[p]:
            cur_l = p
        last_ph[t], last_pl[t] = cur_h, cur_l
    return ph, pl, last_ph, last_pl


def _bear(h, l, o, c, atr, ph, last_pl, sw, N, D, disp, choch):
    """Bearish setups on (possibly mirrored) arrays. choch=True: a close below the last confirmed swing low within
    D bars after the sweep, and the displacement candle must sit between the sweep and that close.
    choch=False: the first strong bearish candle (body >= disp x ATR) within D bars is enough; confirmed one bar
    later so its FVG is complete."""
    n = len(h)
    hmax = pd.Series(h).rolling(N).max().shift(1).values      # max of bars k-N .. k-1
    out = []
    for k in np.where((h > hmax) & (c < hmax))[0]:
        if k < N + 2 or k >= n - 1:
            continue                                            # live: the sweep may be the newest bars
        lvl = hmax[k]
        j = k - N + int(np.flatnonzero(h[k - N:k] == lvl)[-1])
        if not (ph[j] and j + sw <= k - 1):
            continue                                            # the pool must be a real (confirmed) swing high
        m = dd = -1
        if choch:
            p = last_pl[k - 1]
            if p < 0:
                continue
            il = l[p]
            for q in range(k, min(k + D, n - 1) + 1):
                if q > k and c[q] > lvl:
                    break                                       # closed back above: accepted, not swept
                if c[q] < il:
                    m = q
                    break
            if m < 0:
                continue
            for q in range(k, m + 1):
                if c[q] < o[q] and (o[q] - c[q]) >= disp * atr[q]:
                    dd = q
                    break
        else:
            for q in range(k, min(k + D, n - 2) + 1):          # m = dd + 1 must exist
                if q > k and c[q] > lvl:
                    break
                if c[q] < o[q] and (o[q] - c[q]) >= disp * atr[q]:
                    dd = q
                    break
            if dd >= 0:
                m = dd + 1
                if c[m] > lvl:
                    continue
        if dd < 0 or m < 0:
            continue
        sh = h[k:m + 1].max()
        ob_lo = l[dd - 1]
        if ob_lo >= sh:
            continue
        fvg = None
        for i in range(max(dd, 1), m):
            if h[i + 1] < l[i - 1]:
                fvg = (h[i + 1], l[i - 1])                      # (bottom, top)
                break
        out.append({"m": int(m), "side": -1, "ext": float(sh), "ob": float(ob_lo), "fvg": fvg, "k": int(k), "dd": int(dd),
                    "pool": float(lvl), "pool_i": int(j)})
    return out


def find_setups(o: np.ndarray, h: np.ndarray, l: np.ndarray, c: np.ndarray, sw: int, N: int, D: int, disp: float,
                choch: bool = False) -> list[dict]:
    """All sweep -> displacement setups, both sides (side -1 sell / +1 buy), known at the close of bar m."""
    atr = atr14(h, l, c)
    ph, pl, last_ph, last_pl = pivots(h, l, sw)
    out = _bear(h, l, o, c, atr, ph, last_pl, sw, N, D, disp, choch)
    for s in _bear(-l, -h, -o, -c, atr, pl, last_ph, sw, N, D, disp, choch):
        f = s["fvg"]
        out.append({"m": s["m"], "side": 1, "ext": -s["ext"], "ob": -s["ob"],
                    "fvg": None if f is None else (-f[1], -f[0]), "k": s["k"], "dd": s["dd"],
                    "pool": -s["pool"], "pool_i": s["pool_i"]})
    for s in out:
        s["atr"] = float(atr[s["m"]])
    out.sort(key=lambda s: s["m"])
    return out
