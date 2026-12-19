"""run3.py <tf>: breakout + thrust. First close beyond the N-bar range, made by a candle with body >= x ATR closing in its
outer 20 %, optional volume >= 1.5 x average. 2R target. Same PICK rule as pick2.py (pick3.py)."""
import json, sys
from model2 import *
def sig3(D, tf, N, x, vf, filt, sl):
    k = ("r3", tf, N, x, vf)
    if k not in D._cache:
        b = D.tf(tf); o, h, l, c, a = b["o"], b["h"], b["l"], b["c"], b["atr"]
        up, dn = raw(D, "donch", tf, N); v = vol(D, tf); rg = np.maximum(h - l, 1e-9)
        big = np.abs(c - o) >= x * a
        if vf: big &= v >= 1.5 * pd.Series(v).rolling(20).mean().shift(1).values
        D._cache[k] = up & big & (c > o) & (h - c <= .2 * rg), dn & big & (c < o) & (c - l <= .2 * rg)
    up, dn = D._cache[k]
    if filt != "none":
        t = D.htf_trend(tf) if filt == "htf" else mom(D, tf); up, dn = up & (t == 1), dn & (t == -1)
    a = D.tf(tf)["atr"]
    return [(i, 1 if up[i] else -1, np.nan, np.nan, sl * a[i]) for i in np.flatnonzero(up | dn) if i >= 210]
if __name__ == "__main__":
    tf = sys.argv[1]; B, E, rows = load("BTCUSDT"), load("ETHUSDT"), []
    Y = [ms(f"{y}-01-01") for y in range(2021, 2025)] + [PICK[1]]
    for N in (20, 50, 100):
        for x in (0.8, 1.2, 1.6, 2.0):
            for vf in (0, 1):
                for f in FILT:
                    for sl in SLS:
                        sb, se = sig3(B, tf, N, x, vf, f, sl), sig3(E, tf, N, x, vf, f, sl)
                        a, e = simulate(B, tf, sb, RR, PICK), simulate(E, tf, se, RR, PICK)
                        rows.append(dict(tf=tf, N=N, x=x, vf=vf, filt=f, sl=sl, btc=stats(a), eth=stats(e), both=stats(a + e),
                            years=[sum(q["r"] for q in a if Y[k] <= q["t_in"] < Y[k + 1]) for k in range(4)], test=stats(simulate(B, tf, sb, RR, TEST))))
    Path(__file__).with_name("out").joinpath(f"g3_{tf}.json").write_text(json.dumps(rows)); print(tf, len(rows))
