"""Which order-flow item (if any) improves the price-action skeleton? LOCAL pools, 2R, both periods."""
import json, sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).parent))
import model as M, run_test as R


def one(name):
    mk = R.load(name)
    m5 = M.build_m5(mk.m1)
    cal = m5[(m5.time >= R.PRIOR[0]) & (m5.time < R.PRIOR[1])]
    ratios = M.one_sided_ratio(cal)
    th70, th50 = float(np.percentile(ratios, 70)), float(np.percentile(ratios, 50))
    out = {}
    for local in (False, True):
        ss = M.find_setups(mk, m5, local, R.PRIOR[0], R.LAST[1])
        subsets = {"PA (no order flow)": ss,
                   "+ item 3 absorption only": [s for s in ss if s["absorb"]],
                   "+ item 4 one-sided (top 30%) only": [s for s in ss if s["flow"] >= th70],
                   "+ item 4 one-sided (top 50%) only": [s for s in ss if s["flow"] >= th50],
                   "+ item 5 CVD only": [s for s in ss if s["cvd_ok"]],
                   "ALL 7 (top 50% one-sided)": [s for s in ss if s["absorb"] and s["flow"] >= th50 and s["cvd_ok"]]}
        for k, sub in subsets.items():
            tr = M.simulate(mk, sub, 2.0)
            sp = R.period_split(tr)
            out[f"{'LOCAL' if local else 'MAP'} | {k}"] = {"LAST": sp["LAST"], "PRIOR": sp["PRIOR"]}
    return name, out


if __name__ == "__main__":
    with ProcessPoolExecutor(3) as ex:
        res = dict(ex.map(one, ["XAU", "BTC", "ETH"]))
    (Path(__file__).parent / "out" / "ablation.json").write_text(json.dumps(res, indent=1), encoding="utf-8")
    for name, rows in res.items():
        print("=====", name)
        for k, v in rows.items():
            L, P = v["LAST"], v["PRIOR"]
            print(f"{k:45s} LAST n={L.get('n',0):3d} win={L.get('win','-'):>5} R={L.get('sumR','-'):>6} avg={L.get('avgR','-'):>7} | "
                  f"PRIOR n={P.get('n',0):3d} win={P.get('win','-'):>5} R={P.get('sumR','-'):>6} avg={P.get('avgR','-'):>7}")
