"""Grid test of the sweep -> OB -> FVG model on OANDA gold M5 (Dec 2024 - Dec 2026).
TRAIN = setups before 2026-04-01 (pick settings here only). TEST = 2026-04-01 onward (never seen while picking).
Usage: python run_test.py [exness]   (data/XAU_USD_M5.pkl.gz from fetch_oanda.py; "exness" = the copy with a
fixed 0.25 spread, data/XAU_USD_M5_exness_cost.pkl.gz, results_exness_cost.pkl)"""
from __future__ import annotations

import itertools
import pathlib
import pickle
import sys
import time
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandas as pd

from model import Data, find_setups, metrics, simulate

HERE = pathlib.Path(__file__).parent
COST = "_exness_cost" if "exness" in sys.argv[1:] else ""
SPLIT = np.datetime64("2026-04-01")
QUARTERS = [np.datetime64(x) for x in ("2024-12-01", "2025-03-01", "2025-06-01", "2025-09-01", "2025-12-01",
                                       "2026-03-01", "2026-06-01", "2026-09-01", "2026-12-02")]
DETECT = list(itertools.product([2, 3], [48, 96, 288], [3, 6], [0.8, 1.2, 1.6], [True, False]))  # sw, N, D, disp, choch
SIM = list(itertools.product(["fvg_edge", "fvg_ce", "fvg_or_ob", "ob"], [1.5, 2.0, 3.0], [12, 36],
                             ["none", "h1"], ["all", "ln"]))                          # entry, rr, E, bias, sess
_D = None


def _init():
    global _D
    _D = Data(pd.read_pickle(HERE / "data" / f"XAU_USD_M5{COST}.pkl.gz"))


def work(det):
    sw, N, D, disp, choch = det
    setups = find_setups(_D, sw, N, D, disp, choch)
    out = []
    for entry, rr, E, bias, sess in SIM:
        tr = simulate(_D, setups, entry, rr, E, bias, sess)
        t = _D.t[tr["m"].values] if len(tr) else np.array([], "datetime64[ns]")
        tr_train, tr_test = tr[t < SPLIT], tr[t >= SPLIT]
        q = [round(float(tr["r"].values[(t >= a) & (t < z)].sum()), 1) for a, z in zip(QUARTERS[:-1], QUARTERS[1:])]
        out.append({"sw": sw, "N": N, "D": D, "disp": disp, "choch": choch, "entry": entry, "rr": rr, "E": E, "bias": bias, "sess": sess,
                    "setups": len(setups), "train": metrics(tr_train), "test": metrics(tr_test), "all": metrics(tr),
                    "long_test": metrics(tr_test[tr_test.side == 1]), "short_test": metrics(tr_test[tr_test.side == -1]),
                    "quarters": q, "how_test": tr_test["how"].value_counts().to_dict()})
    return out


if __name__ == "__main__":
    t0 = time.time()
    res = []
    with ProcessPoolExecutor(max_workers=12, initializer=_init) as ex:
        for k, part in enumerate(ex.map(work, DETECT)):
            res += part
            print(f"{k + 1}/{len(DETECT)} detector combos done ({time.time() - t0:.0f}s)", flush=True)
    pickle.dump(res, open(HERE / f"results{COST}.pkl", "wb"))
    print("configs:", len(res), f"in {time.time() - t0:.0f}s")
