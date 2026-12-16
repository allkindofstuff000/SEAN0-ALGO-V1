"""Print the tables of the liquidity ranking study (run study.py first)."""
import os

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
ev = pd.read_pickle(os.path.join(HERE, "out", "events.pkl"))
ORDER = ["M15 swing", "H1 swing", "Asia", "London", "Day", "Week", "Month"]
pd.set_option("display.width", 220)
pd.set_option("display.max_columns", 40)


def ci(x):
    x = x.dropna()
    return 1.96 * x.std() / np.sqrt(len(x)) if len(x) > 1 else np.nan


def table(df, by="kind", order=ORDER):
    out = []
    for key, g in df.groupby(by):
        s = g[g["sweep"]]
        r = dict(group=key, takes=len(g), sweep_pct=100 * len(s) / len(g), n=len(s),
                 risk_med=s["risk"].median(), cost_med=s["cost_r"].median(),
                 p1=100 * (s["mfe24"] >= 1).mean(), p2=100 * (s["mfe24"] >= 2).mean(),
                 p3=100 * (s["mfe72"] >= 3).mean(), p5=100 * (s["mfe72"] >= 5).mean(),
                 e1=s["r1_24"].mean(), e2=s["r2_24"].mean(), e3=s["r3_72"].mean(), e5=s["r5_72"].mean(),
                 e3_ci=ci(s["r3_72"]))
        if "rr_opp" in s:
            o = s.dropna(subset=["rr_opp"])
            r.update(opp_n=len(o), opp_rr_med=o["rr_opp"].median(), opp_hit=100 * o["opp_hit72"].mean() if len(o) else np.nan,
                     e_opp=o["r_opp_72"].mean() if len(o) else np.nan)
        out.append(r)
    t = pd.DataFrame(out).set_index("group")
    if order:
        t = t.reindex([o for o in order if o in t.index])
    return t.round(2)


print("=== ALL YEARS, by biggest pool taken ===")
print(table(ev))
print("\n=== first half (<=2021) ===")
print(table(ev[ev["year"] <= 2021]))
print("\n=== second half (>=2022) ===")
print(table(ev[ev["year"] >= 2022]))
print("\n=== by side ===")
for side in ("BSL", "SSL"):
    print(side)
    print(table(ev[ev["side"] == side]))

s = ev[ev["sweep"]].copy()
# premium / discount: sell after a BSL sweep in premium (loc > 0.5), buy after SSL sweep in discount (loc < 0.5)
s["right_end20"] = np.where(s["side"] == "BSL", s["loc20"] > 0.5, s["loc20"] < 0.5)
s["right_endpd"] = np.where(s["side"] == "BSL", s["locpd"] > 0.5, s["locpd"] < 0.5)
ev2 = ev.copy()
ev2.loc[s.index, "right_end20"] = s["right_end20"]
ev2.loc[s.index, "right_endpd"] = s["right_endpd"]
for col in ("right_end20", "right_endpd"):
    print(f"\n=== location {col}: True = sell in premium / buy in discount ===")
    for flag in (True, False):
        sub = ev2[(ev2["sweep"]) & (ev2[col] == flag)]
        print("right end" if flag else "WRONG end")
        print(table(sub)[["n", "p2", "p3", "p5", "e1", "e2", "e3", "e5", "e3_ci", "opp_hit", "e_opp"]])

print("\n=== by session of the take (sweeps only, all kinds) ===")
print(table(ev, by="session", order=["Asia", "London", "New York", "Break"]))
print("\n=== HTF pools (Day/Week/Month) by session ===")
print(table(ev[ev["kind"].isin(["Day", "Week", "Month"])], by="session", order=["Asia", "London", "New York", "Break"]))
print("\n=== Asia pools by session of the take ===")
print(table(ev[ev["kind"] == "Asia"], by="session", order=["Asia", "London", "New York", "Break"]))

# Asia pools: which side taken first, and did the other side follow the same day?
print("\n=== yearly e3 for Day+ pools vs M15 swings ===")
for k in (["M15 swing"], ["H1 swing"], ["Asia", "London"], ["Day", "Week", "Month"]):
    sub = s[s["kind"].isin(k)]
    print(k, sub.groupby("year")["r3_72"].mean().round(2).to_dict())
