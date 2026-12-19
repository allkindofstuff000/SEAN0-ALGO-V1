"""Rule (before costs, pick years only): 1-6 trades a day; win >= 40 % at 2R or >= 30 % at 3R; >= 75 % of the years up;
neighbours up; best t-value per market. Pick years: gold 2019 - Dec 2024, BTC 2021 - Dec 2024. Last 2 years read afterwards."""
import json
from pathlib import Path
import numpy as np
O = Path(__file__).with_name("out"); A = [r for f in sorted(O.glob("free_*.json")) for r in json.loads(f.read_text())]
g = lambda s: f"win {s['win']:.1f}% PF {s['pf']:.2f} {s['net']:+.0f}R t{s['t']:+.1f}"; P = {}
for mk in ("XAU", "BTC"):
    R = [r for r in A if r["mk"] == mk]; ok = []
    for r in R:
        nb = [q["pick"]["free"]["avg"] for q in R if q["p"]["fam"] == r["p"]["fam"] and sum(q["p"][k] != r["p"][k] for k in r["p"]) == 1]
        if 1 <= r["per_day"] and r["pick"]["free"]["win"] >= (40 if r["p"]["rr"] == 2 else 30) and np.mean([y > 0 for y in r["years"]]) >= .75 and np.median(nb or [-1]) > 0: ok.append(r)
    ok.sort(key=lambda r: -r["pick"]["free"]["t"]); up = [r["test"]["free"]["net"] > 0 for r in R]
    print(f"\n== {mk}: {len(R)} settings, pass {len(ok)} | before costs: up in pick years {np.mean([r['pick']['free']['net'] > 0 for r in R]):.0%}, last 2y {np.mean(up):.0%}" + (f" | of those that passed, up in last 2y {np.mean([r['test']['free']['net'] > 0 for r in ok]):.0%} before, {np.mean([r['test']['net']['net'] > 0 for r in ok]):.0%} after costs" if ok else ""))
    for r in ok[:10]: print(" ", list(r["p"].values()), f"{r['per_day']:.1f}/day TP {r['pick']['tp']:.0%} | PICK {g(r['pick']['free'])} (after costs {r['pick']['net']['net']:+.0f}R) {[round(y) for y in r['years']]} || LAST 2Y n{r['test']['free']['n']} TP {r['test']['tp']:.0%} {g(r['test']['free'])} (after costs {r['test']['net']['net']:+.0f}R)")
    if ok: P[mk] = ok[0]["p"]
(O / "picks_free.json").write_text(json.dumps(P)); print(P)
