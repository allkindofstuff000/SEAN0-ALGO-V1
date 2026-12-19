"""BTC swing strategies: rules and simulator (see RESULTS.md).

Three families, all on BTCUSDT bars built from M5:
  macd   MACD(12,26,9) signal-line cross with an EMA trend filter (the Gold MACD rules) on H1 / H4 / D1.
  sweep  SMC sweep: swing high / low taken + closed back, strong candle away, limit in the gap (FVG) or market.
  bos    SMC break + retest: a strong candle closes beyond the last swing and leaves a gap, limit at the gap edge.

Fills: signals are known at the bar CLOSE, orders start on the next M5 bar, exits are walked on M5 bars, the stop
counts first when one bar holds both, gaps through the stop fill at the open, on a limit's fill bar only the stop
counts, a limit is cancelled if the target trades first. One position (or pending order) at a time.
Costs: round-trip cost in % of price + Exness BTCUSDm night swap on BUYS (0.0228 % a day; sells 0), 19 Dec 2026.
"""
import sys
from pathlib import Path
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from strategies.smc_sweep.engine import atr14, find_setups, pivots  # noqa: E402

MIN = 60_000
TFS = {"M15": 15, "H1": 60, "H4": 240, "D1": 1440}
HTF = {"M15": "H1", "H1": "H4", "H4": "D1", "D1": "D1"}
HOLD = {"M15": 96, "H1": 72, "H4": 60, "D1": 40}         # max bars in a trade
VALID = {"M15": 24, "H1": 12, "H4": 6, "D1": 3}           # bars a limit order lives
COST, SWAP_LONG_DAY = 0.0002, 0.000228
ms = lambda s: int(pd.Timestamp(s, tz="UTC").timestamp() * 1000)
PICK = (ms("2021-01-01"), ms("2024-12-19"))               # settings are chosen here only
TEST = (ms("2024-12-19"), ms("2026-12-19"))               # the last 2 years: judged once


class Data:
    def __init__(self, name="BTCUSDT"):
        a = np.load(Path(__file__).parent / "data" / f"{name}_M5.npz")["a"]
        self.t = a[:, 0].astype(np.int64)
        self.o, self.h, self.l, self.c = (a[:, k] for k in range(1, 5))
        self.step = int(np.median(np.diff(self.t[:1000])))     # base candle: M5 (M15 for the extra coins)
        self._tf, self._cache = {}, {}

    def tf(self, name):
        if name in self._tf:
            return self._tf[name]
        step = TFS[name] * MIN
        g = self.t // step
        s = np.flatnonzero(np.r_[True, g[1:] != g[:-1]])
        e = np.r_[s[1:], len(g)]
        if (g[-1] + 1) * step > self.t[-1] + self.step:      # last bar not complete
            s, e = s[:-1], e[:-1]
        b = {"t": g[s] * step, "o": self.o[s], "h": np.maximum.reduceat(self.h, s)[:len(s)],
             "l": np.minimum.reduceat(self.l, s)[:len(s)], "c": self.c[e - 1], "next": e}   # next = first M5 bar after the close
        b["atr"] = atr14(b["h"], b["l"], b["c"])
        self._tf[name] = b
        return b

    def ema(self, name, n):
        k = ("ema", name, n)
        if k not in self._cache:
            self._cache[k] = pd.Series(self.tf(name)["c"]).ewm(span=n, adjust=False).mean().values
        return self._cache[k]

    def htf_trend(self, name):
        """+1 / -1 from the last CLOSED higher-timeframe bar (EMA50 vs EMA200), per bar of `name`, known at its close."""
        k = ("trend", name)
        if k not in self._cache:
            H = HTF[name]
            b, hb = self.tf(name), self.tf(H)
            tr = np.where(self.ema(H, 50) > self.ema(H, 200), 1, -1)
            i = np.searchsorted(hb["t"] + TFS[H] * MIN, b["t"] + TFS[name] * MIN, side="right") - 1
            self._cache[k] = np.where(i >= 0, tr[np.maximum(i, 0)], 0)
        return self._cache[k]


# ---------------------------------------------------------------- signals: (bar, side, limit or nan, stop, risk)
def sig_macd(D, tf, trend, zone, sl_atr):
    b = D.tf(tf)
    c, a = b["c"], b["atr"]
    s = pd.Series(c)
    m = (s.ewm(span=12, adjust=False).mean() - s.ewm(span=26, adjust=False).mean())
    g = m.ewm(span=9, adjust=False).mean().values
    m = m.values
    up = np.r_[False, (m[:-1] <= g[:-1]) & (m[1:] > g[1:])]
    dn = np.r_[False, (m[:-1] >= g[:-1]) & (m[1:] < g[1:])]
    if trend:
        e = D.ema(tf, trend)
        up, dn = up & (c > e), dn & (c < e)
    if zone == "pullback":                                  # buy crosses under zero, sell crosses above zero
        up, dn = up & (m < 0), dn & (m > 0)
    return [(i, 1 if up[i] else -1, np.nan, np.nan, sl_atr * a[i]) for i in np.flatnonzero(up | dn) if i >= 200]


def sig_sweep(D, tf, N, disp, trend, entry):
    b = D.tf(tf)
    k = ("setups", tf, N, disp)
    if k not in D._cache:
        D._cache[k] = find_setups(b["o"], b["h"], b["l"], b["c"], 2, N, 6, disp)
    tr, out, seen = D.htf_trend(tf), [], set()
    for s in D._cache[k]:
        i, sd = s["m"], s["side"]
        if i < 200 or (trend and tr[i] != sd) or (sd, s["dd"]) in seen:
            continue
        stop = s["ext"] - sd * 0.1 * s["atr"]
        if entry == "gap":
            if s["fvg"] is None:
                continue
            lim = s["fvg"][1] if sd == 1 else s["fvg"][0]   # the near edge of the gap
        else:
            lim = np.nan
        ref = b["c"][i] if np.isnan(lim) else lim
        if sd * (ref - stop) <= 0:
            continue
        seen.add((sd, s["dd"]))
        out.append((i, sd, lim, stop, sd * (ref - stop)))
    return out


def sig_bos(D, tf, sw, disp, trend, stop_at):
    b = D.tf(tf)
    o, h, l, c, a = b["o"], b["h"], b["l"], b["c"], b["atr"]
    k = ("piv", tf, sw)
    if k not in D._cache:
        D._cache[k] = pivots(h, l, sw)
    _, _, ph, pl = D._cache[k]
    tr, out, used = D.htf_trend(tf), [], set()
    body = np.abs(c - o)
    for i in np.flatnonzero(body >= disp * a):
        if i < 200 or i + 1 >= len(c):
            continue
        sd = 1 if c[i] > o[i] else -1
        p = ph[i - 1] if sd == 1 else pl[i - 1]
        if p < 0 or (sd, p) in used or (trend and tr[i + 1] != sd):
            continue
        lvl = h[p] if sd == 1 else l[p]
        if not (sd * (c[i] - lvl) > 0 and sd * (c[i - 1] - lvl) <= 0):
            continue                                        # this candle must be the one that breaks the swing
        near, far = (l[i + 1], h[i - 1]) if sd == 1 else (h[i + 1], l[i - 1])
        if sd * (near - far) <= 0:
            continue                                        # no gap left behind
        used.add((sd, p))
        if stop_at == "candle":
            stop = (min(l[i], l[i - 1]) if sd == 1 else max(h[i], h[i - 1])) - sd * 0.1 * a[i]
        else:
            q = pl[i] if sd == 1 else ph[i]
            if q < 0:
                continue
            stop = (l[q] if sd == 1 else h[q]) - sd * 0.1 * a[i]
        if sd * (near - stop) <= 0:
            continue
        out.append((i + 1, sd, near, stop, sd * (near - stop)))
    return out


# ---------------------------------------------------------------- simulator
def simulate(D, tf, sigs, rr, span, cost=COST, swap=SWAP_LONG_DAY, one_at_a_time=True):
    """-> list of dict (t_in, t_out, side, entry, stop, target, r, gross, why, hours)."""
    b, out, busy = D.tf(tf), [], -1
    per = TFS[tf] * MIN // D.step
    n = len(D.t)
    for i, sd, lim, stop, risk in sigs:
        j = b["next"][i]
        if j >= n or not (span[0] <= D.t[j] < span[1]) or (one_at_a_time and j < busy):
            continue
        if np.isnan(lim):
            f, entry = j, D.o[j]
            stop_ = entry - sd * risk if np.isnan(stop) else stop
            rk = sd * (entry - stop_)
            if rk <= 0:
                continue
            tp, market = entry + sd * rr * rk, True
        else:
            stop_, tp, market = stop, lim + sd * rr * risk, False
            e = min(n, j + VALID[tf] * per)
            hit = np.flatnonzero(D.l[j:e] <= lim) if sd == 1 else np.flatnonzero(D.h[j:e] >= lim)
            tgt = np.flatnonzero(D.h[j:e] >= tp) if sd == 1 else np.flatnonzero(D.l[j:e] <= tp)
            fk, tk = (hit[0] if len(hit) else 1 << 30), (tgt[0] if len(tgt) else 1 << 30)
            if fk == 1 << 30 or tk < fk:
                busy = j + min(tk, e - j)                  # never filled / target first
                continue
            f = j + fk
            entry = min(lim, D.o[f]) if sd == 1 else max(lim, D.o[f])
            if sd * (entry - stop_) <= 0:
                busy = f
                continue
        e = min(n, f + HOLD[tf] * per)
        adv, fav = (D.l[f:e] <= stop_, D.h[f:e] >= tp) if sd == 1 else (D.h[f:e] >= stop_, D.l[f:e] <= tp)
        if not market:
            fav = fav.copy()
            fav[0] = False
        s = int(adv.argmax()) if adv.any() else 1 << 30
        g = int(fav.argmax()) if fav.any() else 1 << 30
        if s == g == 1 << 30:
            x, px, why = e - 1, D.c[e - 1], "time"
        elif s <= g:
            x = f + s
            px = (min(stop_, D.o[x]) if sd == 1 else max(stop_, D.o[x])) if s else stop_
            why = "stop"
        else:
            x, px, why = f + g, tp, "target"
        rk = risk if not np.isnan(lim) else sd * (entry - stop_)
        nights = D.t[x] // 86_400_000 - D.t[f] // 86_400_000
        gross = sd * (px - entry) / rk
        fee = (cost * entry + (swap * entry * nights if sd == 1 else 0)) / rk
        out.append({"t_in": int(D.t[f]), "t_out": int(D.t[x]), "side": sd, "entry": entry, "stop": stop_, "target": tp,
                    "r": gross - fee, "gross": gross, "why": why, "hours": (D.t[x] - D.t[f]) / 3.6e6 + D.step / 3.6e6,
                    "risk_pct": rk / entry * 100, "bar": int(i)})
        busy = x + 1
    return out


def stats(tr):
    r = np.array([x["r"] for x in tr])
    if not len(r):
        return dict(n=0, win=0, pf=0, net=0, avg=0, t=0, dd=0)
    eq = np.r_[0, r.cumsum()]
    loss = -r[r < 0].sum()
    return dict(n=len(r), win=float((r > 0).mean() * 100), pf=float(r[r > 0].sum() / loss) if loss else 99.0,
                net=float(r.sum()), avg=float(r.mean()), t=float(r.mean() / (r.std(ddof=1) / len(r) ** .5)) if len(r) > 2 else 0.0,
                dd=float((np.maximum.accumulate(eq) - eq).max()))


GRID = {
    "macd": dict(tf=["H1", "H4", "D1"], trend=[0, 50, 200], zone=["any", "pullback"], sl_atr=[1.5, 2.5], rr=[1.0, 1.5, 2.0, 3.0]),
    "sweep": dict(tf=["M15", "H1", "H4"], days=[1, 3, 7], disp=[0.8, 1.2], trend=[0, 1], entry=["gap", "market"], rr=[1.5, 2.0, 3.0]),
    "bos": dict(tf=["M15", "H1", "H4"], sw=[2, 4], disp=[0.8, 1.2], trend=[0, 1], stop_at=["candle", "swing"], rr=[1.5, 2.0, 3.0]),
}


def signals(D, fam, p):
    if fam == "macd":
        return sig_macd(D, p["tf"], p["trend"], p["zone"], p["sl_atr"])
    if fam == "sweep":
        return sig_sweep(D, p["tf"], p["days"] * 1440 // TFS[p["tf"]], p["disp"], p["trend"], p["entry"])
    return sig_bos(D, p["tf"], p["sw"], p["disp"], p["trend"], p["stop_at"])
