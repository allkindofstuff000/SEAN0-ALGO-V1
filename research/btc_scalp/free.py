"""free.py <XAU|BTC> <family> <tf>: the scalp grid judged BEFORE costs (owner, 19 Dec 2026: good RR + fires very often, do not
worry about cost). 2R and 3R targets. Every row also keeps the after-cost numbers of the same trades."""
from gold import *
import sys
SP = {"XAU": dict(pick=GP, old=GO, test=GT, cost=GCOST, swap=GSWAP, wd=5 / 7), "BTC": dict(pick=PICK, old=None, test=TEST, cost=COST, swap=SWAP_LONG_DAY, wd=1)}
def both(tr): return dict(free=stats([{"r": q["gross"]} for q in tr]), net=stats(tr), tp=float(np.mean([q["why"] == "target" for q in tr])) if tr else 0)
def run(D, p, rr, sp, c, s=None): return simulate(D, p["tf"], s or sigs(D, p), rr, sp, cost=c["cost"], swap=c["swap"])
if __name__ == "__main__":
    mk, fam, tf = sys.argv[1:4]; c = SP[mk]; D = loadg() if mk == "XAU" else load("BTCUSDT"); rows = []; t = D.tf(tf)["t"]
    y0, y1 = (2019, 2025) if mk == "XAU" else (2021, 2025); Y = [ms(f"{y}-01-01") for y in range(y0, y1)] + [c["pick"][1]]
    for p in settings(fam, tf, FILT2 + ["vwap"]):
        s = sigs(D, p); wd = DAYS(c["pick"]) * c["wd"]
        if not .8 <= sum(c["pick"][0] <= t[q[0]] < c["pick"][1] for q in s) / wd <= 12: continue
        for rr in (2.0, 3.0):
            a = run(D, p, rr, c["pick"], c, s); n = len(a) / wd
            if not .8 <= n <= 6: continue
            rows.append(dict(mk=mk, p={**p, "rr": rr}, per_day=n, pick=both(a), test=both(run(D, p, rr, c["test"], c, s)),
                             years=[float(sum(q["gross"] for q in a if Y[k] <= q["t_in"] < Y[k + 1])) for k in range(len(Y) - 1)]))
    (OUT / f"free_{mk}_{fam}_{tf}.json").write_text(json.dumps(rows)); print(mk, fam, tf, len(rows))
