"""Check one candidate on data that was never used to choose it, against higher cost and random entries.
Usage: confirm.py <candidate name>   (candidates below were fixed BEFORE the old-BTC and ETH runs)"""
import json, sys
from pathlib import Path
from model import *

CAND = {
    "macd_h1":  ("macd",  dict(tf="H1", trend=50, zone="pullback", sl_atr=1.5), 1.0),            # rule pick
    "macd_h1_2r": ("macd", dict(tf="H1", trend=50, zone="pullback", sl_atr=1.5), 2.0),
    "macd_h4":  ("macd",  dict(tf="H4", trend=200, zone="any", sl_atr=1.5), 2.0),                # the Gold MACD rules on H4
    "macd_d1":  ("macd",  dict(tf="D1", trend=50, zone="any", sl_atr=1.5), 3.0),                 # best D1 of 2021-24
    "macd_gold_h1": ("macd", dict(tf="H1", trend=200, zone="any", sl_atr=1.5), 2.0),             # exact Gold MACD rules
    "sweep_h4": ("sweep", dict(tf="H4", days=3, disp=0.8, trend=0, entry="market"), 1.5),        # rule pick
    "bos_h1":   ("bos",   dict(tf="H1", sw=4, disp=1.2, trend=1, stop_at="swing"), 3.0),         # rule pick
    "bos_h4":   ("bos",   dict(tf="H4", sw=4, disp=1.2, trend=0, stop_at="swing"), 1.5),         # 2nd in the rule, seen good on TEST
}
name = sys.argv[1]
fam, p, rr = CAND[name]
tf = p["tf"]
Y1 = (ms("2025-12-19"), TEST[1])
old = (ms("2018-03-01"), ms("2021-01-01"))
f = lambda s: f"n{s['n']:4d} win {s['win']:4.1f}% PF {s['pf']:.2f} {s['net']:+6.1f}R avg {s['avg']:+.3f} t {s['t']:+.2f} DD {s['dd']:.1f}R"
res, L = {}, [f"=== {name}  {p} {rr}R"]

def run(D, sg, span, label, **k):
    tr = simulate(D, tf, sg, rr, span, **k)
    res[label] = stats(tr)
    L.append(f"  {label:26s} {f(res[label])}")
    return tr

B = Data(); sb = signals(B, fam, p)
run(Data("BTCUSDT_OLD"), signals(O := Data("BTCUSDT_OLD"), fam, p), old, "BTC 2018-20 (fresh)")
run(B, sb, PICK, "BTC 2021-24 (picked on)")
te = run(B, sb, TEST, "BTC last 2 years")
run(B, sb, Y1, "BTC last 1 year")
run(B, sb, TEST, "BTC last 2y, cost 0.06%", cost=0.0006)
run(B, sb, TEST, "BTC last 2y, no costs", cost=0, swap=0)
E = Data("ETHUSDT"); se = signals(E, fam, p)
run(E, se, PICK, "ETH 2021-24 (fresh)")
run(E, se, TEST, "ETH last 2 years (fresh)")
for sd, nm in ((1, "buys"), (-1, "sells")):
    L.append(f"  last 2y {nm:5s} {f(stats([x for x in te if x['side'] == sd]))}")
hy = [ms(x) for x in ("2024-12-19", "2025-06-19", "2025-12-19", "2026-06-19", "2026-12-19")]
L.append("  half-years R: " + str([round(float(sum(x["r"] for x in te if hy[k] <= x["t_in"] < hy[k + 1])), 1) for k in range(4)]))
for w in ("target", "stop", "time"):
    h = np.array([x["hours"] for x in te if x["why"] == w])
    if len(h):
        L.append(f"  exit {w:6s} {len(h):3d} ({len(h) / len(te):.0%}) hours: median {np.median(h):.1f}, 25-75% {np.percentile(h, 25):.1f}-{np.percentile(h, 75):.1f}, 90% {np.percentile(h, 90):.1f}")
rp = np.array([x["risk_pct"] for x in te])
L.append(f"  stop distance % of price: median {np.median(rp):.2f} | target median {np.median(rp) * rr:.2f}")
# random entries: same side, same stop size in ATR, same target / hold / cost, random bar of the same 2 years
b = B.tf(tf); rng = np.random.default_rng(7)
bars = np.flatnonzero((b["t"] >= TEST[0]) & (b["t"] < TEST[1] - HOLD[tf] * TFS[tf] * MIN))
k = [(x["side"], x["risk_pct"] / 100 * x["entry"] / b["atr"][x["bar"]]) for x in te]
runs = 600 if tf in ("H1", "D1") else 800
rnd = []
for _ in range(runs):
    pick = rng.choice(bars, len(k))
    rnd.append(stats(simulate(B, tf, [(i, sd, np.nan, np.nan, q * b["atr"][i]) for i, (sd, q) in zip(pick, k)], rr, TEST, one_at_a_time=False))["avg"])
rnd = np.array(rnd); me = res["BTC last 2 years"]["avg"]
res["p_random"] = float((rnd >= me).mean())
L.append(f"  random entries last 2y: avg {rnd.mean():+.3f}R, ours {me:+.3f}R -> random does as well in {res['p_random']:.0%} of runs")
Path(__file__).with_name("out").joinpath(f"confirm_{name}.json").write_text(json.dumps({"p": p, "rr": rr, "res": res, "trades": te}, default=float))
print("\n".join(L))
