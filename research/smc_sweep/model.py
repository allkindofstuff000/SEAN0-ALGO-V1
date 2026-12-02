"""Liquidity sweep -> order block -> FVG entry model (Brad Goh, youtu.be/MypSrcfiqtM) as exact rules, on OANDA
gold M5 (mid for the pattern, bid/ask for every fill). No look-ahead: a setup is known only at the CLOSE of its
confirmation bar m, the pending limit order lives from bar m+1.

Bearish setup (bullish is the mirror):
  1. pool    = the highest high of the previous N bars, and that bar is a confirmed swing high (sw bars each side)
  2. sweep   = bar k trades above the pool but CLOSES back below it
  3. CHoCH   = within D bars (k..k+D) a bar closes below the last confirmed internal swing low; no close back
               above the pool before that (else the sweep failed = accepted above)
  4. displacement = a bearish candle in k..m with body >= disp x ATR14 (disp 0 = the CHoCH alone is enough)
  5. OB      = from the low of the candle just before the displacement candle up to the sweep high
  6. FVG     = first 3-candle gap inside the displacement leg (bar i+1 high < bar i-1 low), complete by bar m
  7. entry   = sell limit at the FVG bottom ("fvg_edge"), the FVG middle ("fvg_ce"), the FVG else the OB
               ("fvg_or_ob") or the OB bottom ("ob"); pending for E bars; cancelled if price reaches the
               target first (move gone)
  8. SL      = sweep high + 0.1 ATR + spread;  TP = rr x risk from the real fill
Fills: sell limit fills when the BID high reaches the level (at the level, or the bid open if it opened past it);
SL / TP are checked on the ASK. Same-bar ambiguity is always resolved against us (fill bar: only the stop is
checked; stop and target in one bar = stop). Stop exits pay 0.05 extra slippage. Max hold 288 bars (1 day).
One position or pending order at a time.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

SLIP = 0.05


def rma(x: np.ndarray, n: int) -> np.ndarray:
    return pd.Series(x).ewm(alpha=1.0 / n, adjust=False).mean().values


class Data:
    def __init__(self, df: pd.DataFrame):
        df = df.sort_values("time").reset_index(drop=True)
        self.df = df
        self.t = df["time"].values
        for k in ("o", "h", "l", "c", "bo", "bh", "bl", "bc", "ao", "ah", "al", "ac"):
            setattr(self, k, df[k].values.astype(float))
        self.n = len(df)
        pc = np.concatenate([[self.c[0]], self.c[:-1]])
        tr = np.maximum.reduce([self.h - self.l, np.abs(self.h - pc), np.abs(self.l - pc)])
        self.atr = rma(tr, 14)
        self.spread = self.ac - self.bc
        self.hour = df["time"].dt.hour.values
        # H1 bias: EMA50 of completed H1 closes, known at the close of each M5 bar
        h1 = df.set_index("time")["c"].resample("1h", label="right", closed="right").last().dropna()
        ema = h1.ewm(span=50, adjust=False).mean()
        bar_end = df["time"] + pd.Timedelta(minutes=5)
        pos = np.searchsorted(h1.index.values, bar_end.values, side="right") - 1
        ok = pos >= 0
        self.h1_up = np.zeros(self.n, dtype=np.int8)
        self.h1_up[ok] = np.where(h1.values[pos[ok]] > ema.values[pos[ok]], 1, -1)
        self._piv: dict = {}

    def pivots(self, sw: int):
        if sw in self._piv:
            return self._piv[sw]
        h, l, n = self.h, self.l, self.n
        ph = np.zeros(n, bool)
        pl = np.zeros(n, bool)
        for j in range(sw, n - sw):
            if h[j] >= h[j - sw:j].max() and h[j] > h[j + 1:j + sw + 1].max():
                ph[j] = True
            if l[j] <= l[j - sw:j].min() and l[j] < l[j + 1:j + sw + 1].min():
                pl[j] = True
        # last pivot confirmed by the close of bar t (pivot at p is confirmed at p + sw)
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
        self._piv[sw] = (ph, pl, last_ph, last_pl)
        return self._piv[sw]


def _bear(h, l, o, c, atr, ph, last_pl, sw, N, D, disp, choch):
    """Bearish setups on (possibly mirrored) arrays. choch=True: a close below the last confirmed swing low within
    D bars after the sweep, and the displacement candle must sit between the sweep and that close.
    choch=False: the first strong bearish candle (body >= disp x ATR) within D bars is enough; confirmed one bar
    later so its FVG is complete."""
    n = len(h)
    hmax = pd.Series(h).rolling(N).max().shift(1).values      # max of bars k-N .. k-1
    out = []
    for k in np.where((h > hmax) & (c < hmax))[0]:
        if k < N + 2 or k + D + 3 >= n:
            continue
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
            for q in range(k, k + D + 1):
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
            for q in range(k, k + D + 1):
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
        out.append({"m": int(m), "side": -1, "ext": float(sh), "ob": float(ob_lo), "fvg": fvg, "k": int(k)})
    return out


def find_setups(d: Data, sw: int, N: int, D: int, disp: float, choch: bool = True) -> list[dict]:
    """All sweep -> displacement setups, both sides, known at the close of bar m."""
    ph, pl, last_ph, last_pl = d.pivots(sw)
    out = _bear(d.h, d.l, d.o, d.c, d.atr, ph, last_pl, sw, N, D, disp, choch)
    # bullish = bearish on the mirrored series (h' = -l, l' = -h, o' = -o, c' = -c)
    for s in _bear(-d.l, -d.h, -d.o, -d.c, d.atr, pl, last_ph, sw, N, D, disp, choch):
        f = s["fvg"]
        out.append({"m": s["m"], "side": 1, "ext": -s["ext"], "ob": -s["ob"],
                    "fvg": None if f is None else (-f[1], -f[0]), "k": s["k"]})
    out.sort(key=lambda s: s["m"])
    return out


def simulate(d: Data, setups: list[dict], entry: str, rr: float, E: int, bias: str, sess: str,
             hold: int = 288, min_risk_atr: float = 0.5) -> pd.DataFrame:
    rows = []
    busy = -1
    n = d.n
    for s in setups:
        m, side = s["m"], s["side"]
        if m < busy or m + 2 >= n:
            continue
        if bias == "h1" and d.h1_up[m] != side:
            continue
        if sess == "ln" and not (7 <= d.hour[m] < 20):
            continue
        fvg = s["fvg"]
        if entry in ("fvg_edge", "fvg_ce") and fvg is None:
            continue
        if side == -1:
            if entry == "fvg_edge" or (entry == "fvg_or_ob" and fvg is not None):
                P = fvg[0]
            elif entry == "fvg_ce":
                P = (fvg[0] + fvg[1]) / 2
            else:
                P = s["ob"]
            SL = s["ext"] + 0.1 * d.atr[m] + d.spread[m]
        else:
            if entry == "fvg_edge" or (entry == "fvg_or_ob" and fvg is not None):
                P = fvg[1]
            elif entry == "fvg_ce":
                P = (fvg[0] + fvg[1]) / 2
            else:
                P = s["ob"]
            SL = s["ext"] - 0.1 * d.atr[m] - d.spread[m]
        risk_plan = (SL - P) * (-side)
        if risk_plan < min_risk_atr * d.atr[m]:
            continue
        tp_plan = P + side * rr * risk_plan
        # pending order
        f = -1
        last = min(m + E, n - 2)
        stop_at = last
        for j in range(m + 1, last + 1):
            stop_at = j
            if side == -1:
                if d.l[j] <= tp_plan and d.bh[j] < P:      # target reached without a fill: move gone
                    break
                if d.bh[j] >= P:
                    f = j
                    fill = max(P, d.bo[j])
                    break
            else:
                if d.h[j] >= tp_plan and d.al[j] > P:
                    break
                if d.al[j] <= P:
                    f = j
                    fill = min(P, d.ao[j])
                    break
        if f < 0:
            busy = stop_at + 1                              # the order was live until here
            continue
        risk = (SL - fill) * (-side)
        if risk <= 0:
            busy = f + 1
            continue
        TP = fill + side * rr * risk
        # fill bar: only the stop counts (worst case)
        if (side == -1 and d.ah[f] >= SL) or (side == 1 and d.bl[f] <= SL):
            rows.append((m, f, f, side, -1.0 - SLIP / risk, "sl_fillbar", risk))
            busy = f + 1
            continue
        end = min(f + hold, n - 1)
        if side == -1:
            slh = np.flatnonzero(d.ah[f + 1:end + 1] >= SL)
            tph = np.flatnonzero(d.al[f + 1:end + 1] <= TP)
        else:
            slh = np.flatnonzero(d.bl[f + 1:end + 1] <= SL)
            tph = np.flatnonzero(d.bh[f + 1:end + 1] >= TP)
        a = slh[0] if len(slh) else 10 ** 9
        b = tph[0] if len(tph) else 10 ** 9
        if a == b == 10 ** 9:
            x = end
            px = d.ac[x] if side == -1 else d.bc[x]
            r = side * (px - fill) / risk
            how = "time"
        elif a <= b:
            x = f + 1 + a
            r = -1.0 - SLIP / risk
            how = "sl"
        else:
            x = f + 1 + b
            r = rr
            how = "tp"
        rows.append((m, f, x, side, r, how, risk))
        busy = x + 1
    return pd.DataFrame(rows, columns=["m", "f", "x", "side", "r", "how", "risk"])


def metrics(tr: pd.DataFrame) -> dict:
    if len(tr) == 0:
        return {"n": 0, "win": 0.0, "pf": 0.0, "exp": 0.0, "net": 0.0, "dd": 0.0}
    r = tr["r"].values
    eq = np.concatenate([[0], np.cumsum(r)])
    dd = float(np.max(np.maximum.accumulate(eq) - eq))
    gp, gl = r[r > 0].sum(), -r[r < 0].sum()
    return {"n": int(len(r)), "win": round(float((r > 0).mean() * 100), 1), "pf": round(float(gp / gl) if gl else 99.0, 2),
            "exp": round(float(r.mean()), 3), "net": round(float(r.sum()), 1), "dd": round(dd, 1)}
