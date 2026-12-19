"""Second search (owner, 19 Dec 2026): a BTC signal with a 2R target and about 40 % wins. Six entry families, target
always 2R, stop = k x ATR(14) of the signal candle, market entry at the next M5 open. Simulator and costs: model.py.
  donch     first close beyond the N-bar high / low
  squeeze   Bollinger(20,2) width in its lowest 20 % of 120 bars within the last 5 bars, then a close outside the band
  pullback  RSI(14) dipped under 40 (over 60) in the last 5 bars inside an EMA50 > EMA200 trend, close back over EMA20
  thrust    body >= k x ATR, close in the outer 20 % of the candle, volume >= 1.5 x its 20-bar average
  stflip    Supertrend(10, m) flip
  pday      first close of the day beyond yesterday's (UTC) high / low
Filters: none | htf (EMA50 vs EMA200 one timeframe up) | mom (last daily close vs the one 20 days before)."""
import model
from model import *
model.HOLD.update({"H1": 120, "H2": 100, "H4": 90, "D1": 40})
model.TFS["H2"] = 120; model.HTF["H2"] = "H4"
RR = 2.0

def vol(D, tf):
    b = D.tf(tf)
    if "v" not in b:
        step = TFS[tf] * MIN; g = D.t // step
        s = np.flatnonzero(np.r_[True, g[1:] != g[:-1]])
        b["v"] = np.add.reduceat(D.v, s)[:len(b["c"])]
    return b["v"]

def mom(D, tf):
    k = ("mom", tf)
    if k not in D._cache:
        d, b = D.tf("D1"), D.tf(tf)
        m = np.r_[np.zeros(20), np.sign(d["c"][20:] - d["c"][:-20])].astype(int)
        i = np.searchsorted(d["t"] + 1440 * MIN, b["t"] + TFS[tf] * MIN, side="right") - 1
        D._cache[k] = np.where(i >= 0, m[np.maximum(i, 0)], 0)
    return D._cache[k]

def rsi(c, n=14):
    d = np.diff(c, prepend=c[0]); w = lambda x: pd.Series(x).ewm(alpha=1 / n, adjust=False).mean().values
    up, dn = w(np.maximum(d, 0)), w(np.maximum(-d, 0))
    return 100 - 100 / (1 + up / np.maximum(dn, 1e-12))

def raw(D, fam, tf, x):
    b = D.tf(tf); o, h, l, c, a = b["o"], b["h"], b["l"], b["c"], b["atr"]; S = pd.Series
    first = lambda z: z & ~np.r_[False, z[:-1]]
    if fam == "donch":
        return first(c > S(h).rolling(x).max().shift(1).values), first(c < S(l).rolling(x).min().shift(1).values)
    if fam == "squeeze":
        m, sd = S(c).rolling(20).mean(), S(c).rolling(20).std(ddof=0)
        w = 4 * sd / m; q = (w <= w.rolling(120).quantile(0.2)).rolling(5).max().shift(1).fillna(0).values > 0
        return first((c > (m + x * sd).values)) & q, first((c < (m - x * sd).values)) & q
    if fam == "pullback":
        r, e = S(rsi(c)), D.ema(tf, 20); e5, e2 = D.ema(tf, 50), D.ema(tf, 200)
        lo, hi = r.rolling(5).min().values < x, r.rolling(5).max().values > 100 - x
        return first(c > e) & lo & (e5 > e2), first(c < e) & hi & (e5 < e2)
    if fam == "thrust":
        v = vol(D, tf); big = (np.abs(c - o) >= x * a) & (v >= 1.5 * S(v).rolling(20).mean().shift(1).values)
        rg = np.maximum(h - l, 1e-9)
        return big & (c > o) & ((h - c) <= 0.2 * rg), big & (c < o) & ((c - l) <= 0.2 * rg)
    if fam == "stflip":
        at = S(np.maximum.reduce([h - l, np.abs(h - np.r_[c[0], c[:-1]]), np.abs(l - np.r_[c[0], c[:-1]])])).ewm(alpha=.1, adjust=False).mean().values
        ub, lb = (h + l) / 2 + x * at, (h + l) / 2 - x * at; n = len(c); d = np.ones(n, int); fu, fl = ub.copy(), lb.copy()
        for i in range(1, n):
            fu[i] = ub[i] if ub[i] < fu[i - 1] or c[i - 1] > fu[i - 1] else fu[i - 1]
            fl[i] = lb[i] if lb[i] > fl[i - 1] or c[i - 1] < fl[i - 1] else fl[i - 1]
            d[i] = 1 if c[i] > fu[i - 1] else -1 if c[i] < fl[i - 1] else d[i - 1]
        p = np.r_[d[0], d[:-1]]
        return (d == 1) & (p == -1), (d == -1) & (p == 1)
    if fam == "pday":
        d = D.tf("D1"); i = np.searchsorted(d["t"] + 1440 * MIN, b["t"], side="right") - 1; k = np.maximum(i, 0)
        day = b["t"] // (1440 * MIN); up, dn = c > d["h"][k], c < d["l"][k]
        def once(z):
            idx = np.flatnonzero(z); _, f = np.unique(day[idx], return_index=True); m = np.zeros(len(c), bool); m[idx[f]] = True; return m
        return once(up), once(dn)

def signals2(D, fam, tf, x, filt, sl):
    k = ("raw", fam, tf, x)
    if k not in D._cache:
        D._cache[k] = raw(D, fam, tf, x)
    up, dn = D._cache[k]
    if filt != "none":
        t = D.htf_trend(tf) if filt == "htf" else mom(D, tf)
        up, dn = up & (t == 1), dn & (t == -1)
    a = D.tf(tf)["atr"]
    return [(i, 1 if up[i] else -1, np.nan, np.nan, sl * a[i]) for i in np.flatnonzero(up ^ dn) if i >= 210]

GRID2 = {"donch": [20, 50, 100], "squeeze": [1.5, 2.0], "pullback": [35, 40, 45], "thrust": [1.0, 1.5, 2.0], "stflip": [2.0, 3.0, 4.0], "pday": [0]}
FILT, SLS, TF2 = ["none", "htf", "mom"], [1.0, 1.5, 2.0, 3.0], ["H1", "H2", "H4"]

def load(name):
    D = Data(name); D.v = np.load(Path(__file__).parent / "data" / f"{name}_M5.npz")["a"][:, 5]; return D
