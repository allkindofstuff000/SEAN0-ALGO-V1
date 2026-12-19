"""Scalp search (owner, 19 Dec 2026): 1-2 trades a day, 2R target, about 40 % wins. M5 / M15 / M30 on BTC, checked on ETH.
Simulator, costs and data come from ../btc_swing (stop first, next-open entry, 0.02 % + night swap, one trade at a time).
Families (target always 2R, closed after 12 h at the latest):
  bthrust  first close beyond the N-bar range by a candle with body >= x ATR that closes in its outer 20 %
  pullback RSI(14) dipped under x (over 100-x) in the last 5 bars in an EMA50 > EMA200 trend, close back over EMA20
  squeeze  Bollinger(20) width in its lowest 20 % of 120 bars, then a close outside the x-sigma band
  stflip   Supertrend(10, x) flip
  flag     strong candle (body >= x ATR), limit at N % pullback of that candle, stop behind the candle
  sess     first close beyond a session range (Asia 00-07, London 07-08, New York 13:30-14:30 UTC or all three)
  vwapx    close back over the daily VWAP after being x ATR on the other side in the last 12 bars"""
import itertools, json, sys
from pathlib import Path
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "btc_swing"))
import model
from model2 import *                                          # noqa: F401,F403  raw(), mom(), vol(), load(), RR = 2.0
model.TFS.update(M5=5, M30=30); model.HTF.update(M5="H1", M15="H1", M30="H4")
model.HOLD.update(M5=144, M15=48, M30=24); model.VALID.update(M5=12, M15=8, M30=6)
OUT = HERE / "out"; DAYS = lambda sp: (sp[1] - sp[0]) / 86_400_000
OLD = (ms("2018-03-01"), ms("2021-01-01"))
GRID = {"bthrust": dict(x=[0.8, 1.2, 1.6, 2.0], N=[20, 50, 100]), "pullback": dict(x=[35, 40, 45], N=[0]),
        "squeeze": dict(x=[1.5, 2.0, 2.5], N=[0]), "stflip": dict(x=[2.0, 3.0, 4.0, 5.0], N=[0]),
        "flag": dict(x=[1.2, 1.6, 2.0, 2.5], N=[30, 50, 70]), "sess": dict(x=["asia", "lon", "ny", "all"], N=["mid", "far"]),
        "vwapx": dict(x=[0.5, 1.0, 2.0], N=[0])}
FILT2, SESS, SL2 = ["none", "htf", "mom"], ["all", "12-21"], [1.0, 1.5, 2.0, 3.0]

def dst(t):
    """1 in New York winter time, 0 in summer (2nd Sunday of March - 1st Sunday of November)."""
    d = pd.to_datetime(t, unit="ms"); out = np.ones(len(t), int)
    for y in range(d.year.min(), d.year.max() + 1):
        a, b = pd.Timestamp(y, 3, 8), pd.Timestamp(y, 11, 1); a += pd.Timedelta(days=(6 - a.weekday()) % 7); b += pd.Timedelta(days=(6 - b.weekday()) % 7)
        out[(d >= a) & (d < b)] = 0
    return out

def vwap(D, tf):
    b = D.tf(tf)
    if "vw" not in b:
        v = vol(D, tf); tp = (b["h"] + b["l"] + b["c"]) / 3; day = b["t"] // 86_400_000
        cs = lambda z: (lambda q: q - np.r_[0, q][np.searchsorted(day, day)])(np.cumsum(z))
        b["vw"] = cs(tp * v) / np.maximum(cs(v), 1e-9)
    return b["vw"]

def base(D, fam, tf, x, N):
    """-> (bar, side, limit, stop) arrays; stop nan = ATR stop."""
    k = ("base", fam, tf, x, N)
    if k in D._cache: return D._cache[k]
    b = D.tf(tf); o, h, l, c, a = b["o"], b["h"], b["l"], b["c"], b["atr"]; lim = stop = None
    if fam == "bthrust":
        up, dn = raw(D, "donch", tf, N); rg = np.maximum(h - l, 1e-9); big = np.abs(c - o) >= x * a
        up, dn = up & big & (c > o) & (h - c <= .2 * rg), dn & big & (c < o) & (c - l <= .2 * rg)
    elif fam in ("pullback", "squeeze", "stflip"):
        up, dn = raw(D, fam, tf, x)
    elif fam == "flag":
        rg = np.maximum(h - l, 1e-9); big = np.abs(c - o) >= x * a
        up, dn = big & (c > o) & (h - c <= .25 * rg), big & (c < o) & (c - l <= .25 * rg)
        lim = np.where(up, c - N / 100 * (c - l), c + N / 100 * (h - c)); stop = np.where(up, l - .1 * a, h + .1 * a)
    elif fam == "vwapx":
        w = vwap(D, tf); S = pd.Series; d = (c - w) / a
        lo, hi = S(d).rolling(12).min().shift(1).values <= -x, S(d).rolling(12).max().shift(1).values >= x
        pc, pw = np.r_[c[0], c[:-1]], np.r_[w[0], w[:-1]]
        up, dn = (c > w) & (pc <= pw) & lo, (c < w) & (pc >= pw) & hi
    elif fam == "sess":
        up, dn, stop = np.zeros(len(c), bool), np.zeros(len(c), bool), np.full(len(c), np.nan)
        R = {"asia": (0, 420, 780), "lon": (420, 480, 780), "ny": (810, 870, 1200)}; step = TFS[tf]
        tod = ((b["t"] - dst(b["t"]) * 60 * MIN) // MIN) % 1440 if getattr(D, "gold", False) else (b["t"] // MIN) % 1440   # gold: summer clock
        day = b["t"] // 86_400_000
        ds = np.flatnonzero(np.r_[True, day[1:] != day[:-1]]); de = np.r_[ds[1:], len(c)]
        for nm in (R if x == "all" else [x]):
            s0, s1, s2 = R[nm]
            for s, e in zip(ds, de):
                i0, i1, i2 = (s + np.searchsorted(tod[s:e], q) for q in (s0, s1, s2))
                if i1 - i0 < (s1 - s0) // step - 1 or i2 <= i1 or i1 == i0: continue
                H, L = h[i0:i1].max(), l[i0:i1].min(); z = np.flatnonzero((c[i1:i2] > H) | (c[i1:i2] < L))
                if not len(z) or (tod[i1 + z[0]] + step > s2): continue
                j = i1 + z[0]; sd = c[j] > H; up[j], dn[j] = sd, not sd
                stop[j] = (H + L) / 2 if N == "mid" else (L if sd else H)
    i = np.flatnonzero(up ^ dn); i = i[(i >= 210) & (a[i] > 0)]
    D._cache[k] = (i, np.where(up[i], 1, -1), None if lim is None else lim[i], None if stop is None else stop[i]); return D._cache[k]

def sigs(D, p):
    tf = p["tf"]; b = D.tf(tf); i, sd, lim, stop = base(D, p["fam"], tf, p["x"], p["N"]); ok = np.ones(len(i), bool)
    if p["filt"] == "vwap": ok &= np.sign(b["c"] - vwap(D, tf))[i] == sd
    elif p["filt"] != "none": ok &= (D.htf_trend(tf) if p["filt"] == "htf" else mom(D, tf))[i] == sd
    if p["sess"] != "all":
        q = ((b["t"][i] // MIN + TFS[tf]) % 1440) // 60; ok &= (q >= 12) & (q < 21)
    out = []; a, c = b["atr"], b["c"]
    for k in np.flatnonzero(ok):
        j, s = int(i[k]), int(sd[k])
        if lim is not None: r = s * (lim[k] - stop[k]); out.append((j, s, lim[k], stop[k], r)) if r > 0 else None
        elif stop is not None: r = s * (c[j] - stop[k]); out.append((j, s, np.nan, stop[k], r)) if r > 0 else None
        else: out.append((j, s, np.nan, np.nan, p["sl"] * a[j]))
    return out

def settings(fam, tf, filts=None):
    sl = SL2 if fam not in ("flag", "sess") else [0]; se = SESS if fam != "sess" else ["all"]
    for x, N, f, s, k in itertools.product(GRID[fam]["x"], GRID[fam]["N"], filts or FILT2, se, sl):
        yield dict(fam=fam, tf=tf, x=x, N=N, filt=f, sess=s, sl=k)

if __name__ == "__main__":
    fam, tf = sys.argv[1:3]; only = sys.argv[3:]             # extra filter names, e.g. vwap
    B, E, rows, skipped = load("BTCUSDT"), load("ETHUSDT"), [], 0
    Y = [ms(f"{y}-01-01") for y in range(2021, 2025)] + [PICK[1]]
    for p in settings(fam, tf, only):
        sb = sigs(B, p); t = B.tf(tf)["t"]; n = sum(PICK[0] <= t[s[0]] < PICK[1] for s in sb) / DAYS(PICK)
        if not 0.5 <= n <= 8: skipped += 1; continue          # cannot give 1-3 trades a day
        a = simulate(B, tf, sb, RR, PICK); pd_ = len(a) / DAYS(PICK)
        if not 0.5 <= pd_ <= 3.5: skipped += 1; continue
        e = simulate(E, tf, sigs(E, p), RR, PICK)
        rows.append(dict(p=p, per_day=pd_, btc=stats(a), gross=float(np.mean([q["gross"] for q in a])), eth=stats(e), both=stats(a + e),
                         years=[float(sum(q["r"] for q in a if Y[k] <= q["t_in"] < Y[k + 1])) for k in range(4)], test=stats(simulate(B, tf, sb, RR, TEST))))
    (OUT / f"g_{fam}_{tf}{'_' + only[0] if only else ''}.json").write_text(json.dumps(rows)); print(f"{fam:8s} {tf:3s} kept {len(rows):3d} skipped {skipped}")
