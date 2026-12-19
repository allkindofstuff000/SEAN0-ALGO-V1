"""Same rule as pick2.py on the breakout + thrust grid."""
import json
from pathlib import Path
import numpy as np
out = Path(__file__).with_name("out"); K = ("tf", "N", "x", "vf", "filt", "sl")
R = [r for f in sorted(out.glob("g3_*.json")) for r in json.loads(f.read_text())]
g = lambda s: f"n{s['n']} win{s['win']:.1f} PF{s['pf']:.2f} {s['net']:+.1f}R t{s['t']:.2f}"
ok = []
for r in R:
    if r["btc"]["n"] < 80 or r["btc"]["win"] < 40 or sum(y > 0 for y in r["years"]) < 3 or r["eth"]["net"] <= 0: continue
    if np.median([q["both"]["avg"] for q in R if sum(q[k] != r[k] for k in K) == 1]) > 0: ok.append(r)
ok.sort(key=lambda r: -r["both"]["t"])
for tf in ("H1", "H2", "H4"):
    G = [r for r in R if r["tf"] == tf and r["btc"]["n"] >= 40]
    print(tf, f"{len(G)} settings with 40+ trades: BTC median win {np.median([r['btc']['win'] for r in G]):.1f}% avg {np.median([r['btc']['avg'] for r in G]):+.3f} -> last 2y {np.median([r['test']['win'] for r in G]):.1f}% {np.median([r['test']['avg'] for r in G]):+.3f}, makes money {np.mean([r['test']['net'] > 0 for r in G]):.0%}")
print(len(R), "settings, pass", len(ok))
for r in ok[:8]: print([r[k] for k in K], "BTC", g(r["btc"]), [round(y, 1) for y in r["years"]], "| ETH", g(r["eth"]), "|| BTC LAST 2Y", g(r["test"]))
(out / "pick3.json").write_text(json.dumps({k: ok[0][k] for k in K}) if ok else "{}")
