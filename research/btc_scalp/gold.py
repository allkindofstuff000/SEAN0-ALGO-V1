"""gold.py <family> <tf>: the same scalp grid (+ a daily-VWAP side filter) on 10 years of OANDA gold.
Costs = Exness XAUUSDm on 19 Dec 2026: spread 0.24 (0.0066 %) -> 0.01 % with slippage, buys pay 0.0128 % a night."""
from scalp import *
GCOST, GSWAP = 0.0001, 0.000128
GP, GO, GT = (ms("2019-01-01"), ms("2024-12-19")), (ms("2017-01-01"), ms("2019-01-01")), (ms("2024-12-19"), ms("2026-12-07"))
WD = lambda sp: DAYS(sp) * 5 / 7
def gsim(D, p, sp, s=None, cost=GCOST): return simulate(D, p["tf"], s or sigs(D, p), RR, sp, cost=cost, swap=GSWAP)
def loadg(): D = load("XAU"); D.gold = True; return D
if __name__ == "__main__":
    fam, tf = sys.argv[1:3]; D, rows, skipped = loadg(), [], 0; Y = [ms(f"{y}-01-01") for y in range(2019, 2025)] + [GP[1]]; t = D.tf(tf)["t"]
    for p in settings(fam, tf, FILT2 + ["vwap"]):
        s = sigs(D, p); n = sum(GP[0] <= t[q[0]] < GP[1] for q in s) / WD(GP)
        if not 0.5 <= n <= 8: skipped += 1; continue
        a = gsim(D, p, GP, s); pd_ = len(a) / WD(GP)
        if not 0.5 <= pd_ <= 3.5: skipped += 1; continue
        rows.append(dict(p=p, per_day=pd_, pick=stats(a), gross=float(np.mean([q["gross"] for q in a])), tp=float(np.mean([q["why"] == "target" for q in a])),
                         years=[float(sum(q["r"] for q in a if Y[k] <= q["t_in"] < Y[k + 1])) for k in range(6)], test=stats(gsim(D, p, GT, s)), old=stats(gsim(D, p, GO, s))))
    (OUT / f"gold_{fam}_{tf}.json").write_text(json.dumps(rows)); print(f"gold {fam:8s} {tf:3s} kept {len(rows):3d} skipped {skipped}")
