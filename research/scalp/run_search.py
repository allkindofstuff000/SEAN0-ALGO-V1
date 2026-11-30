"""Search scalping strategies on 1 year of M5 data. Train = before 2026-08-01, test = 2026-08-01 onward.
Pick on TRAIN only, report TEST (unseen). Costs: cost >= 0.01 is price units; < 0.01 is a fraction of price."""
from __future__ import annotations

import json
import pathlib
import sys
import time

import numpy as np
import pandas as pd

from engine import Bars, metrics, simulate
from strategies import all_configs

HERE = pathlib.Path(__file__).parent
SPLIT = np.datetime64("2026-08-01")
MARKETS = {
    # name: (file, cost, sessions, ORB opens in NY minutes)
    "NASDAQ": ("USTECm_M5.pkl", 2.0, ["all", "us_cash", "ny_am"], [570]),
    "OIL": ("USOILm_M5.pkl", 0.03, ["all", "nymex", "lon_ny"], [540, 180]),
    "LTC": ("LTCUSDT_M5.pkl", 0.0012, ["all", "us_cash", "lon_ny"], [570, 180]),
}


def blocks(tr: pd.DataFrame, b: Bars, edges) -> list[float]:
    t = b.t[tr["i"].values] if len(tr) else np.array([], "datetime64[ns]")
    out = []
    for a, z in zip(edges[:-1], edges[1:]):
        m = (t >= a) & (t < z)
        out.append(round(float(tr["r"].values[m].sum()), 1))
    return out


def run(name: str):
    f, cost, sessions, opens = MARKETS[name]
    df = pd.read_pickle(HERE / "data" / f)
    b = Bars(df, cost, name)
    t0 = b.t[0]
    edges_tr = [np.datetime64("2025-11-24"), np.datetime64("2026-02-01"), np.datetime64("2026-04-01"),
                np.datetime64("2026-06-01"), SPLIT]
    edges_te = [SPLIT, np.datetime64("2026-09-01"), np.datetime64("2026-10-01"), np.datetime64("2026-11-01"),
                np.datetime64("2026-12-01")]
    rows = []
    st = time.time()
    for params, idx, side, sl_dist, rr, hold, cap in all_configs(b, sessions, opens):
        tr = simulate(b, idx, side, sl_dist, rr, hold, cap)
        ti = b.t[tr["i"].values] if len(tr) else np.array([], "datetime64[ns]")
        trn, tst = tr[ti < SPLIT], tr[ti >= SPLIT]
        mt, ms = metrics(trn, b), metrics(tst, b)
        rows.append({**params, **{f"tr_{k}": v for k, v in mt.items()}, **{f"te_{k}": v for k, v in ms.items()},
                     "tr_blocks": blocks(trn, b, edges_tr), "te_months": blocks(tst, b, edges_te),
                     "full_net": round(float(tr["r"].sum()), 1), "full_n": len(tr)})
    res = pd.DataFrame(rows)
    res["tr_pos_blocks"] = res["tr_blocks"].apply(lambda x: sum(v > 0 for v in x))
    res["te_pos_months"] = res["te_months"].apply(lambda x: sum(v > 0 for v in x))
    res.to_pickle(HERE / f"results_{name}.pkl")
    print(f"\n===== {name}  ({len(res)} configs, {time.time() - st:.0f}s, data {str(t0)[:10]} -> {str(b.t[-1])[:10]}, cost {cost})")
    # selection on TRAIN only
    sel = res[(res.tr_n >= 60) & (res.tr_exp > 0) & (res.tr_pf >= 1.1) & (res.tr_pos_blocks >= 3)].copy()
    sel["score"] = sel.tr_exp * np.sqrt(sel.tr_n)
    sel = sel.sort_values("score", ascending=False)
    print(f"configs passing train filter: {len(sel)} / {len(res)};  of those positive on TEST: "
          f"{(sel.te_net > 0).sum()}")
    fam = res.groupby("fam").apply(lambda g: pd.Series({"configs": len(g), "train_pos%": round((g.tr_net > 0).mean() * 100),
                                                        "test_pos%": round((g.te_net > 0).mean() * 100),
                                                        "best_test_net": g.te_net.max()}))
    print(fam.to_string())
    cols = [c for c in ["fam", "ema", "rsi", "st", "th", "n", "line", "open", "rng", "stop", "sl", "rr", "sess", "dirs",
                        "tr_n", "tr_win", "tr_pf", "tr_net", "tr_blocks", "te_n", "te_win", "te_pf", "te_exp", "te_net",
                        "te_dd", "te_months"] if c in sel.columns]
    with pd.option_context("display.width", 250, "display.max_columns", 40):
        print(sel[cols].head(15).to_string(index=False))
    return res


if __name__ == "__main__":
    for nm in (sys.argv[1:] or list(MARKETS)):
        run(nm)
