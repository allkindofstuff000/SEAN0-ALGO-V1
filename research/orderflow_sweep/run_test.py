"""Run the order-flow sweep model (model.py) on gold (proxy delta) and BTC / ETH (real taker delta).

Periods: LAST = the 6 months the owner asked for (2026-06-09 -> 2026-12-09); PRIOR = the 6 months before
(2025-12-09 -> 2026-06-09) = the unseen check. THETA is calibrated on PRIOR only.
Main spec (fixed before running): FULL (all 7), MAP pools, 2R. Everything else is shown as a variant.
Usage: python run_test.py   -> out/results.json, out/trades_<market>.pkl, prints the tables.
"""
from __future__ import annotations

import json
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
import model as M  # noqa: E402

PRIOR = (pd.Timestamp("2025-12-09"), pd.Timestamp("2026-06-09"))
LAST = (pd.Timestamp("2026-06-09"), pd.Timestamp("2026-12-09 21:00"))
TARGETS = (1.0, 1.5, 2.0, 3.0)
THETA_PCT = 70


def load(name: str) -> M.Market:
    if name == "XAU":
        a = pd.read_pickle(HERE.parent / "smc_sweep" / "data" / "XAU_USD_M1.pkl.gz")
        b = pd.read_pickle(HERE / "data" / "XAU_USD_M1_topup.pkl.gz")
        m1 = pd.concat([a, b]).drop_duplicates("time", keep="last").sort_values("time").reset_index(drop=True)
        rng = (m1.h - m1.l).replace(0, np.nan)
        m1["delta"] = (m1.v * (m1.c - m1.o) / rng).fillna(0.0)          # PROXY (no gold footprint history)
        return M.Market("XAU", m1, day_offset_h=2, cost_frac=0.0, bidask=True)
    m1 = pd.read_pickle(HERE / "data" / f"{name}USDT_M1.pkl.gz")
    m1["delta"] = 2 * m1["tb"] - m1["v"]                                 # REAL taker buy - taker sell
    return M.Market(name, m1, day_offset_h=0, cost_frac=0.0006, bidask=False)


def period_split(tr: pd.DataFrame) -> dict:
    if tr.empty:
        return {"PRIOR": {"n": 0}, "LAST": {"n": 0}}
    t = tr["time"]
    mid = LAST[0] + (LAST[1] - LAST[0]) / 2
    out = {"PRIOR": M.metrics(tr[(t >= PRIOR[0]) & (t < PRIOR[1])]),
           "LAST": M.metrics(tr[(t >= LAST[0]) & (t < LAST[1])]),
           "LAST_1st_half": M.metrics(tr[(t >= LAST[0]) & (t < mid)]),
           "LAST_2nd_half": M.metrics(tr[(t >= mid) & (t < LAST[1])])}
    return out


def run_market(name: str) -> dict:
    mk = load(name)
    m5 = M.build_m5(mk.m1)
    cal = m5[(m5.time >= PRIOR[0]) & (m5.time < PRIOR[1])]
    theta = float(np.percentile(M.one_sided_ratio(cal), THETA_PCT))
    res = {"market": name, "theta": round(theta, 3), "variants": {}}
    trades_main = None
    for local in (False, True):
        setups = M.find_setups(mk, m5, local, PRIOR[0], LAST[1])
        full = [s for s in setups if s["absorb"] and s["flow"] >= theta and s["cvd_ok"]]
        for vname, ss in (("PA", setups), ("FULL", full)):
            for r in TARGETS:
                tr = M.simulate(mk, ss, r)
                key = f"{vname}_{'LOCAL' if local else 'MAP'}_{r:g}R"
                res["variants"][key] = {"setups": len(ss), **period_split(tr)}
                if key == "FULL_MAP_2R":
                    trades_main = tr
                if key in ("FULL_MAP_2R", "PA_MAP_2R", "FULL_LOCAL_2R"):
                    tr.to_pickle(HERE / "out" / f"trades_{name}_{key}.pkl")
    # breakdowns for the main spec, LAST period
    if trades_main is not None and not trades_main.empty:
        t = trades_main[(trades_main.time >= LAST[0]) & (trades_main.time < LAST[1])].copy()
        if not t.empty:
            t["month"] = t.time.dt.strftime("%Y-%m")
            t["sess"] = pd.cut(t.hour, [-1, 6, 11, 20, 24], labels=["ASIA 00-07", "LONDON 07-12", "NY 12-21", "LATE 21-24"])
            res["main_by_month"] = {k: M.metrics(g) for k, g in t.groupby("month")}
            res["main_by_pool"] = {k: M.metrics(g) for k, g in t.groupby("pool")}
            res["main_by_session"] = {str(k): M.metrics(g) for k, g in t.groupby("sess", observed=True)}
            res["main_by_side"] = {("BUY" if k > 0 else "SELL"): M.metrics(g) for k, g in t.groupby("side")}
            res["main_exits"] = t["exit"].value_counts().to_dict()
    return res


if __name__ == "__main__":
    (HERE / "out").mkdir(exist_ok=True)
    names = sys.argv[1:] or ["XAU", "BTC", "ETH"]
    with ProcessPoolExecutor(len(names)) as ex:
        results = list(ex.map(run_market, names))
    (HERE / "out" / "results.json").write_text(json.dumps(results, indent=1, default=str), encoding="utf-8")
    for r in results:
        print(f"\n===== {r['market']}  theta={r['theta']}")
        for k, v in r["variants"].items():
            print(f"{k:18s} setups={v['setups']:5d}  LAST={v['LAST']}  PRIOR={v['PRIOR']}")
        for sec in ("main_by_month", "main_by_pool", "main_by_session", "main_by_side", "main_exits"):
            if sec in r:
                print(sec, json.dumps(r[sec]))
