"""Pick ONE setting per family on PICK (2021 - Dec 2024) only. The rule was written before any result was seen:
  1. at least 60 trades in the 4 years (D1: 25), PF >= 1.10, profit in at least 3 of the 4 years;
  2. its neighbours (one knob changed) make money on average (median avg R > 0);
  3. of those, the highest t-value. Then look at TEST (the last 2 years) once."""
import json
from pathlib import Path
import numpy as np

out = Path(__file__).with_name("out")
rows = [r for f in sorted(out.glob("grid_*.json")) for r in json.loads(f.read_text())]
def near(a, b):
    return sum(a["p"][k] != b["p"][k] for k in a["p"]) == 1
picks = {}
for fam in ("macd", "sweep", "bos"):
    R = [r for r in rows if r["fam"] == fam]
    ok = []
    for r in R:
        s = r["pick"]
        if s["n"] < (25 if r["p"]["tf"] == "D1" else 60) or s["pf"] < 1.10 or sum(y > 0 for y in r["years"]) < 3:
            continue
        nb = np.median([q["pick"]["avg"] for q in R if near(r, q)])
        if nb > 0:
            ok.append((s["t"], nb, r))
    ok.sort(key=lambda x: -x[0])
    pk, te = [np.array([r[k]["avg"] for r in R if r[k]["n"] >= 15]) for k in ("pick", "test")]
    print(f"\n== {fam}: {len(R)} settings | make money 2021-24: {(pk > 0).mean():.0%} | last 2 years: {(te > 0).mean():.0%} | pass the rule: {len(ok)}")
    for tf in dict.fromkeys(r["p"]["tf"] for r in R):
        T = [r for r in R if r["p"]["tf"] == tf and r["pick"]["n"] >= 15 and r["test"]["n"] >= 8]
        if T:
            print(f"   {tf}: settings that make money {np.mean([r['pick']['net'] > 0 for r in T]):.0%} -> {np.mean([r['test']['net'] > 0 for r in T]):.0%}, "
                  f"median avg R {np.median([r['pick']['avg'] for r in T]):+.3f} -> {np.median([r['test']['avg'] for r in T]):+.3f}")
    for t, nb, r in ok[:6]:
        a, b = r["pick"], r["test"]
        print(f"  {r['p']}\n     PICK n{a['n']} win{a['win']:.0f} PF{a['pf']:.2f} {a['net']:+.1f}R t{t:.2f} DD{a['dd']:.0f} yrs{[round(y, 1) for y in r['years']]} nb{nb:+.3f}"
              f"  || TEST n{b['n']} win{b['win']:.0f} PF{b['pf']:.2f} {b['net']:+.1f}R DD{b['dd']:.0f}")
    if ok:
        picks[fam] = ok[0][2]["p"]
(out / "picks.json").write_text(json.dumps(picks, indent=1))
