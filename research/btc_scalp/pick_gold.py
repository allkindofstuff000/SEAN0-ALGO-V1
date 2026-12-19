"""Gold, same rule on 2019 - Dec 2024 only: 0.7-3 trades a weekday, win >= 40 %, PF >= 1.1, >= 5 of 6 years up, neighbours up. Best t."""
import json
from pathlib import Path
import numpy as np
O = Path(__file__).with_name("out"); R = [r for f in sorted(O.glob("gold_*.json")) for r in json.loads(f.read_text())]
g = lambda s: f"n{s['n']} win{s['win']:.1f} PF{s['pf']:.2f} {s['net']:+.0f}R t{s['t']:+.1f}"
nb = lambda r: np.median([q["pick"]["avg"] for q in R if q["p"]["fam"] == r["p"]["fam"] and sum(q["p"][k] != r["p"][k] for k in r["p"]) == 1] or [-1])
ok = [r for r in R if .7 <= r["per_day"] <= 3 and r["pick"]["win"] >= 40 and r["pick"]["pf"] >= 1.1 and sum(y > 0 for y in r["years"]) >= 5 and nb(r) > 0]
print(len(R), "settings | win >= 40 %:", sum(r["pick"]["win"] >= 40 for r in R), "| pass:", len(ok))
for fam in dict.fromkeys(r["p"]["fam"] for r in R):
    for tf in ("M5", "M15", "M30"):
        F = [r for r in R if r["p"]["fam"] == fam and r["p"]["tf"] == tf]
        if F: md = lambda k, j: np.median([r[k][j] for r in F]); print(f"  {fam:8s} {tf:3s} {len(F):3d} set | 2019-24 win {md('pick','win'):.1f}% (best {max(r['pick']['win'] for r in F):.1f}) avg {md('pick','avg'):+.3f} before costs {np.median([r['gross'] for r in F]):+.3f} up {np.mean([r['pick']['net'] > 0 for r in F]):.0%} | 2017-18 avg {md('old','avg'):+.3f} | last 2y win {md('test','win'):.1f}% avg {md('test','avg'):+.3f} up {np.mean([r['test']['net'] > 0 for r in F]):.0%}")
L = sorted(ok, key=lambda r: -r["pick"]["t"])[:8] or sorted([r for r in R if .7 <= r["per_day"] <= 3], key=lambda r: -r["pick"]["t"])[:8]
print("PASSED:" if ok else "NOTHING PASSED. Closest by t:")
for r in L: print(" ", list(r["p"].values()), f"{r['per_day']:.1f}/day", g(r["pick"]), f"TP hit {r['tp']:.0%}", [round(y) for y in r["years"]], "| 2017-18", g(r["old"]), "|| LAST 2Y", g(r["test"]))
print("Live VWAP+ST rules in this grid:"); 
for r in R:
    p = r["p"]
    if p["fam"] == "stflip" and p["tf"] == "M5" and p["x"] == 3 and p["filt"] == "vwap" and p["sl"] == 1.5: print(" ", list(p.values()), f"{r['per_day']:.1f}/day", g(r["pick"]), [round(y) for y in r["years"]], "| 2017-18", g(r["old"]), "|| LAST 2Y", g(r["test"]))
