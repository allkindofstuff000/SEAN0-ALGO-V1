"""CRT with the trend on 10 years of OANDA gold, every timeframe H1 -> W. Fixed rules (strategies/crt/engine.py),
small grid: trend filter (none / with / counter, two trend types) x hold (C3 only / up to 10 candles) x cost.
Usage: python run_test.py  ->  out/grid.csv, out/years.csv, out/trades_*.pkl"""
import os
import sys
import time

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))
from strategies.crt import engine as E  # noqa: E402

D = os.path.join(os.path.dirname(__file__), "data")
OUT = os.path.join(os.path.dirname(__file__), "out")
os.makedirs(OUT, exist_ok=True)
START = np.datetime64("2017-01-01")
SPLIT = np.datetime64("2023-01-01")
TFS = ["H1", "H2", "H4", "H6", "H8", "H12", "D", "W"]
HOLDS = [1, 10]
COSTS = ["oanda", 0.25]
TARGET = sys.argv[1] if len(sys.argv) > 1 else "range"


def load(g):
    return pd.read_pickle(f"{D}/XAU_USD_{g}.pkl.gz")


def stats(tr: pd.DataFrame) -> dict:
    if tr.empty:
        return {"n": 0}
    r = tr["r"].values
    pos, neg = r[r > 0].sum(), -r[r < 0].sum()
    eq = np.cumsum(r)
    dd = float((np.maximum.accumulate(np.r_[0, eq])[1:] - eq).max())
    months = max(1.0, (tr["entry_time"].max() - tr["entry_time"].min()) / np.timedelta64(30, "D"))
    yr = tr.groupby(pd.to_datetime(tr["entry_time"]).dt.year)["r"].sum()
    a, b = tr[tr["entry_time"] < SPLIT], tr[tr["entry_time"] >= SPLIT]

    def pf(x):
        p, q = x[x > 0].sum(), -x[x < 0].sum()
        return round(p / q, 2) if q > 0 else np.nan
    lg, sh = tr[tr["side"] == 1], tr[tr["side"] == -1]
    return {
        "n": len(r), "per_month": round(len(r) / months, 1), "win%": round(100 * (r > 0).mean(), 1),
        "pf": round(pos / neg, 2) if neg > 0 else np.nan, "net_r": round(r.sum(), 1), "avg_r": round(r.mean(), 3),
        "t": round(r.mean() / r.std(ddof=1) * np.sqrt(len(r)), 2) if len(r) > 2 else np.nan,
        "max_dd": round(dd, 1), "tp%": round(100 * (tr["why"] == "TP").mean(), 1),
        "sl%": round(100 * (tr["why"] == "SL").mean(), 1), "time%": round(100 * (tr["why"] == "TIME").mean(), 1),
        "rr_plan": round(float(tr["rr_plan"].median()), 2),
        "long_n": len(lg), "long_r": round(lg["r"].sum(), 1), "short_n": len(sh), "short_r": round(sh["r"].sum(), 1),
        "A_n": len(a), "A_r": round(a["r"].sum(), 1), "A_pf": pf(a["r"].values),
        "B_n": len(b), "B_r": round(b["r"].sum(), 1), "B_pf": pf(b["r"].values),
        "years_pos": f"{int((yr > 0).sum())}/{len(yr)}", "spread": round(float(tr["spread"].median()), 2),
    }, yr


t0 = time.time()
m5raw = load("M5")
M5S = {c: E.M5(m5raw, c) for c in COSTS}
rows, years = [], []
for tf in TFS:
    df = load(tf)
    st = E.find_setups(df, tf, TARGET)
    st = st[st["entry_time"] >= START].reset_index(drop=True)
    tr_ema = E.trend_ema(df)[st["i"].values]
    htf = E.HTF_OF[tf]
    tr_htf = E.trend_htf(st["entry_time"], load(htf), htf)
    for hold in HOLDS:
        wend = E.window_end(df, tf, st["i"].values, hold)
        for cost in COSTS:
            for name, trend, mode in (("none", None, "all"), ("ema", tr_ema, "with"), ("ema", tr_ema, "counter"),
                                      ("htf", tr_htf, "with"), ("htf", tr_htf, "counter")):
                tr = E.simulate(st, wend, M5S[cost], trend, mode)
                s, yr = stats(tr) if len(tr) else ({"n": 0}, pd.Series(dtype=float))
                key = dict(tf=tf, trend=name if mode != "all" else "none", mode=mode, hold=hold, cost=str(cost))
                rows.append({**key, **s})
                years.append({**key, **{int(k): round(v, 1) for k, v in yr.items()}})
                if cost == "oanda":
                    tr.to_pickle(f"{OUT}/trades_{TARGET}_{tf}_{key['trend']}_{mode}_{hold}.pkl")
    print(tf, "setups", len(st), f"{time.time() - t0:.0f}s", flush=True)

g = pd.DataFrame(rows)
g.to_csv(f"{OUT}/grid_{TARGET}.csv", index=False)
pd.DataFrame(years).to_csv(f"{OUT}/years_{TARGET}.csv", index=False)
pd.set_option("display.width", 250, "display.max_columns", 40, "display.max_rows", 400)
print(g[g.cost == "oanda"].drop(columns=["cost"]).to_string(index=False))
