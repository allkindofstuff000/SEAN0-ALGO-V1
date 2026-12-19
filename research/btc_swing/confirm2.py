"""confirm2.py <dataset> <tf> [shift minutes]: breakout + thrust on data that did not choose it.
The H2 setting is locked from 2021-24 (BTC + ETH) only: best t among the H2 settings that pass the pick2 rule.
Prints that setting and the WHOLE 288-setting grid (so one lucky setting cannot carry the result)."""
import json, sys
import numpy as np
from run3 import *
model.TFS["H3"] = 180; model.HTF["H3"] = "D1"; model.HOLD["H3"] = 95
out = Path(__file__).with_name("out"); K = ("tf", "N", "x", "vf", "filt", "sl")
def locked():
    R = [r for r in json.loads((out / "g3_H2.json").read_text())]; ok = []
    for r in R:
        if r["btc"]["n"] < 80 or r["btc"]["win"] < 40 or sum(y > 0 for y in r["years"]) < 3 or r["eth"]["net"] <= 0: continue
        if np.median([q["both"]["avg"] for q in R if sum(q[k] != r[k] for k in K) == 1]) > 0: ok.append(r)
    ok.sort(key=lambda r: -r["both"]["t"]); return ok[0], len(ok)
g = lambda s: f"n{s['n']:4d} win {s['win']:4.1f}% PF {s['pf']:.2f} {s['net']:+6.1f}R avg {s['avg']:+.3f} t {s['t']:+.2f} DD {s['dd']:.0f}"
if __name__ == "__main__":
    name, tf = sys.argv[1:3]; sh = int(sys.argv[3]) if len(sys.argv) > 3 else 0
    L, npass = locked(); D = load(name); D.t = D.t + sh * MIN
    spans = {"2018-20": (ms("2018-03-01"), ms("2021-01-01"))} if name == "BTCUSDT_OLD" else {"2021-24": PICK, "last 2y": TEST}
    tag = f"{name} {tf}" + (f" shifted {sh}m" if sh else ""); txt = []; res = {}
    for lab, sp in spans.items():
        s = sig3(D, tf, L["N"], L["x"], L["vf"], L["filt"], L["sl"])
        a, b = simulate(D, tf, s, RR, sp), simulate(D, tf, s, RR, sp, cost=0.0006)
        G = [stats(simulate(D, tf, sig3(D, tf, N, x, vf, f, sl), RR, sp)) for N in (20, 50, 100) for x in (.8, 1.2, 1.6, 2.0) for vf in (0, 1) for f in FILT for sl in SLS]
        G = [q for q in G if q["n"] >= 25]
        res[lab] = dict(locked=stats(a), cost6=stats(b), trades=[(q["t_in"], q["r"]) for q in a])
        txt.append(f"{tag:26s} {lab:8s} LOCKED {g(stats(a))} | at 0.06% {stats(b)['net']:+.1f}R | GRID median win {np.median([q['win'] for q in G]):.1f}% avg {np.median([q['avg'] for q in G]):+.3f} makes money {np.mean([q['net'] > 0 for q in G]):.0%}")
    (out / f"c2_{name}_{tf}_{sh}.json").write_text(json.dumps(res, default=float))
    print("\n".join(txt))
