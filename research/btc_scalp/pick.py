"""Rule written before any result. 2021-24 only: BTC 0.7-3 trades a day, win >= 40 %, PF >= 1.1, >= 3 of 4 years up, ETH makes
money with the same setting, neighbours (one knob changed) make money on BTC + ETH. Best = highest t of BTC + ETH."""
import json
from pathlib import Path
import numpy as np
O = Path(__file__).with_name("out"); R = [r for f in sorted(O.glob("g_*.json")) for r in json.loads(f.read_text())]
g = lambda s: f"n{s['n']} win{s['win']:.1f} PF{s['pf']:.2f} {s['net']:+.0f}R t{s['t']:+.1f}"
def nb(r): return [q["both"]["avg"] for q in R if q["p"]["fam"] == r["p"]["fam"] and sum(q["p"][k] != r["p"][k] for k in r["p"]) == 1]
print(len(R), "settings with a fitting trade count"); ok = []
for r in R:
    r["ok40"] = r["btc"]["win"] >= 40
    if .7 <= r["per_day"] <= 3 and r["ok40"] and r["btc"]["pf"] >= 1.1 and sum(y > 0 for y in r["years"]) >= 3 and r["eth"]["net"] > 0 and np.median(nb(r) or [-1]) > 0: ok.append(r)
print("win >= 40 % on 2021-24:", sum(r["ok40"] for r in R), "| pass everything:", len(ok))
for fam in dict.fromkeys(r["p"]["fam"] for r in R):
    for tf in ("M5", "M15", "M30"):
        F = [r for r in R if r["p"]["fam"] == fam and r["p"]["tf"] == tf]
        if F: md = lambda k, j: np.median([r[k][j] for r in F]); print(f"  {fam:8s} {tf:3s} {len(F):3d} set | 2021-24 win {md('btc','win'):.1f}% (best {max(r['btc']['win'] for r in F):.1f}) avg {md('btc','avg'):+.3f} before costs {np.median([r['gross'] for r in F]):+.3f} up {np.mean([r['btc']['net'] > 0 for r in F]):.0%} | last 2y win {md('test','win'):.1f}% avg {md('test','avg'):+.3f} up {np.mean([r['test']['net'] > 0 for r in F]):.0%}")
show = sorted(ok, key=lambda r: -r["both"]["t"])[:6] or sorted([r for r in R if .7 <= r["per_day"] <= 3], key=lambda r: -r["both"]["t"])[:8]
print("PASSED:" if ok else "NOTHING PASSED. Closest by t:")
for r in show: print(" ", list(r["p"].values()), f"{r['per_day']:.1f}/day BTC", g(r["btc"]), [round(y) for y in r["years"]], "| ETH", g(r["eth"]), "|| LAST 2Y", g(r["test"]))
