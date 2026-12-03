"""SCALP version of the sweep -> displacement -> OB/FVG model, last 3 months of OANDA gold (Sep 1 - Dec 1 2026).
Same rules and fills as model.py, on M1 and on M5 with short liquidity pools (30 min - 8 h) and short holds.
PICK = Sep + Oct 2026 (settings chosen here only), UNSEEN = Nov 2026.
Costs: "exness" = mid +/- 0.125 (Exness XAUUSDm spread ~0.24), "oanda" = OANDA's own bid/ask (median 0.63).
Usage: python scalp_test.py"""
from __future__ import annotations

import itertools
import pathlib
import pickle
import time
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandas as pd

from model import Data, find_setups, metrics, simulate

HERE = pathlib.Path(__file__).parent
START, SPLIT, END = np.datetime64("2026-09-01"), np.datetime64("2026-11-01"), np.datetime64("2026-12-02")
WARM = pd.Timestamp("2026-08-10")            # indicator warm-up (EMA50 H1, ATR)
TF = {
    "M1": {"N": [30, 60, 120, 240], "D": [5, 10], "E": [15, 45], "hold": 240},
    "M5": {"N": [12, 24, 48, 96], "D": [3, 6], "E": [6, 12], "hold": 96},
}
SIM = list(itertools.product(["fvg_edge", "fvg_ce", "fvg_or_ob"], [1.5, 2.0, 3.0], ["none", "h1"], ["all", "ln"]))
_DATA: dict = {}


def load(tf: str, cost: str) -> Data:
    m1 = pd.read_pickle(HERE / "data" / "XAU_USD_M1.pkl.gz")
    m1 = m1[m1.time >= WARM].reset_index(drop=True)
    if tf == "M5":
        g = m1.set_index("time").resample("5min", label="left", closed="left")
        df = pd.DataFrame({"o": g.o.first(), "h": g.h.max(), "l": g.l.min(), "c": g.c.last(),
                           "bo": g.bo.first(), "bh": g.bh.max(), "bl": g.bl.min(), "bc": g.bc.last(),
                           "ao": g.ao.first(), "ah": g.ah.max(), "al": g.al.min(), "ac": g.ac.last()}).dropna().reset_index()
    else:
        df = m1
    if cost == "exness":
        df = df.copy()
        for k in ("o", "h", "l", "c"):
            df["b" + k] = df[k] - 0.125
            df["a" + k] = df[k] + 0.125
    return Data(df)


def _init():
    for tf in TF:
        for cost in ("exness", "oanda"):
            _DATA[(tf, cost)] = load(tf, cost)


def work(job):
    tf, sw, N, D, disp, choch = job
    out = []
    for cost in ("exness", "oanda"):
        d = _DATA[(tf, cost)]
        setups = [s for s in find_setups(d, sw, N, D, disp, choch) if START <= d.t[s["m"]] < END]
        for entry, rr, bias, sess in SIM:
            for E in TF[tf]["E"]:
                tr = simulate(d, setups, entry, rr, E, bias, sess, hold=TF[tf]["hold"])
                t = d.t[tr["m"].values] if len(tr) else np.array([], "datetime64[ns]")
                pick, uns = tr[t < SPLIT], tr[t >= SPLIT]
                out.append({"cost": cost, "tf": tf, "sw": sw, "N": N, "D": D, "disp": disp, "choch": choch, "entry": entry,
                            "rr": rr, "E": E, "bias": bias, "sess": sess, "pick": metrics(pick), "unseen": metrics(uns),
                            "all": metrics(tr), "risk_med": float(tr["risk"].median()) if len(tr) else None,
                            "per_month": round(len(tr) / 3, 1)})
    return out


if __name__ == "__main__":
    t0 = time.time()
    jobs = [(tf, sw, N, D, disp, ch) for tf in TF for sw in (2, 3) for N in TF[tf]["N"] for D in TF[tf]["D"]
            for disp in (1.0, 1.5, 2.0) for ch in (False, True)]
    res = []
    with ProcessPoolExecutor(max_workers=12, initializer=_init) as ex:
        for k, part in enumerate(ex.map(work, jobs)):
            res += part
            if (k + 1) % 24 == 0:
                print(f"{k + 1}/{len(jobs)} ({time.time() - t0:.0f}s)", flush=True)
    pickle.dump(res, open(HERE / "results_scalp.pkl", "wb"))
    print("configs", len(res), f"{time.time() - t0:.0f}s")
