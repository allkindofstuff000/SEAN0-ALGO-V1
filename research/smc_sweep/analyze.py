"""Read results.pkl from run_test.py and print the honest summary."""
import pathlib
import pickle
import sys

import numpy as np
import pandas as pd

HERE = pathlib.Path(__file__).parent
COST = "_exness_cost" if "exness" in sys.argv[1:] else ""
res = pickle.load(open(HERE / f"results{COST}.pkl", "rb"))
rows = []
for r in res:
    row = {k: r[k] for k in ("sw", "N", "D", "disp", "choch", "entry", "rr", "E", "bias", "sess", "setups")}
    for part in ("train", "test", "all", "long_test", "short_test"):
        for k, v in r[part].items():
            row[f"{part}_{k}"] = v
    row["quarters"] = r["quarters"]
    row["q_pos"] = sum(1 for x in r["quarters"] if x > 0)
    rows.append(row)
df = pd.DataFrame(rows)
KEYS = ["sw", "N", "D", "disp", "choch", "entry", "rr", "E", "bias", "sess"]
pd.set_option("display.width", 250)
pd.set_option("display.max_columns", 40)


def show(d, title):
    cols = KEYS + ["train_n", "train_win", "train_pf", "train_exp", "test_n", "test_win", "test_pf", "test_exp", "test_net", "test_dd", "q_pos"]
    print(f"\n== {title}")
    print(d[cols].to_string(index=False))


video = df[(df.sw == 3) & (df.N == 96) & (df.D == 6) & (df.disp == 1.2) & (df.choch == False) & (df.entry == "fvg_or_ob")
           & (df.rr == 2.0) & (df.E == 36) & (df.bias == "h1")]
show(video, "VIDEO RULES AS WRITTEN (sweep of the 8h high/low on a real swing, strong candle, FVG else OB, SL beyond sweep, 2R, H1 bias)")

ok = df[df.train_n >= 120]
print(f"\nconfigs: {len(df)}, with >=120 train trades: {len(ok)}")
top = ok.sort_values("train_exp", ascending=False).head(15)
show(top, "TOP 15 BY TRAIN EXPECTANCY (picked on train only) -> their UNSEEN test")

print("\n== HOW MANY SETTINGS WORK ON THE UNSEEN TEST (configs with >=40 test trades)")
t = df[df.test_n >= 40]
print(f"test PF > 1: {(t.test_pf > 1).mean() * 100:.0f}%   test PF > 1.2: {(t.test_pf > 1.2).mean() * 100:.0f}%   "
      f"median test PF {t.test_pf.median():.2f}   median test exp {t.test_exp.median():+.3f}R")
print("train PF > 1:", f"{(ok.train_pf > 1).mean() * 100:.0f}%", " median train PF", f"{ok.train_pf.median():.2f}")

print("\n== WHICH CHOICES MATTER (mean test expectancy R per trade, configs with >=40 test trades)")
for k in KEYS:
    print(f"{k:6s}", t.groupby(k)["test_exp"].mean().round(3).to_dict())

best = top.iloc[0]
print("\n== NEIGHBOURS OF THE TRAIN PICK (one setting changed at a time) - unseen test")
alts = {"sw": [2, 3], "N": [48, 96, 288], "D": [3, 6], "disp": [0.8, 1.2, 1.6], "choch": [True, False],
        "entry": ["fvg_edge", "fvg_ce", "fvg_or_ob", "ob"], "rr": [1.5, 2.0, 3.0], "E": [12, 36], "bias": ["none", "h1"], "sess": ["all", "ln"]}
nb = []
for k, vals in alts.items():
    for v in vals:
        if v == best[k]:
            continue
        m = np.ones(len(df), bool)
        for kk in KEYS:
            m &= (df[kk] == (v if kk == k else best[kk])).values
        if m.any():
            nb.append(df[m].iloc[0])
nbd = pd.DataFrame(nb)
show(nbd, "neighbours")
print(f"neighbours with test PF > 1: {(nbd.test_pf > 1).sum()}/{len(nbd)}")
print("\npick quarters (R):", best["quarters"])
