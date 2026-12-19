"""Rule written before any result: on 2021-24 only, BTC >= 80 trades with >= 40 % wins, BTC profit in >= 3 of 4 years,
ETH makes money with the same setting, the neighbours (one knob changed) make money on BTC + ETH (median avg R > 0).
Best = highest t of BTC + ETH together. One pick per family and one overall; then the last 2 years are read once."""
import json
from pathlib import Path
import numpy as np
out = Path(__file__).with_name("out"); K = ("tf", "x", "filt", "sl")
R = [r for f in sorted(out.glob("g2_*.json")) for r in json.loads(f.read_text())]
g = lambda s: f"n{s['n']} win{s['win']:.1f} PF{s['pf']:.2f} {s['net']:+.1f}R t{s['t']:.2f}"
print(len(R), "settings | BTC win >= 40 % on 2021-24:", sum(r["btc"]["win"] >= 40 and r["btc"]["n"] >= 80 for r in R))
P = []
for fam in dict.fromkeys(r["fam"] for r in R):
    F = [r for r in R if r["fam"] == fam]; ok = []
    for r in F:
        nb = np.median([q["both"]["avg"] for q in F if sum(q[k] != r[k] for k in K) == 1])
        if r["btc"]["n"] >= 80 and r["btc"]["win"] >= 40 and sum(y > 0 for y in r["years"]) >= 3 and r["eth"]["net"] > 0 and nb > 0: ok.append(r)
    ok.sort(key=lambda r: -r["both"]["t"])
    G = [r for r in F if r["btc"]["n"] >= 40]
    print(f"\n== {fam}: {len(F)} settings, pass {len(ok)} | BTC median win {np.median([r['btc']['win'] for r in G]):.1f}% avg {np.median([r['btc']['avg'] for r in G]):+.3f} -> last 2y win {np.median([r['test']['win'] for r in G]):.1f}% avg {np.median([r['test']['avg'] for r in G]):+.3f}, makes money {np.mean([r['test']['net'] > 0 for r in G]):.0%}")
    for r in ok[:4]: print("  ", [r[k] for k in K], "BTC", g(r["btc"]), "| ETH", g(r["eth"]), "|| BTC LAST 2Y", g(r["test"]))
    if ok: P.append({"fam": fam, **{k: ok[0][k] for k in K}, "t": ok[0]["both"]["t"]})
P.sort(key=lambda p: -p["t"]); (out / "picks2.json").write_text(json.dumps(P, indent=1)); print("\npicks, best first:", P)
