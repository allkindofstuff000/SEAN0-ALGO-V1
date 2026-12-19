"""Run every setting of one (family, timeframe) on PICK and TEST. Usage: run_grid.py macd H1
The TEST numbers are stored but `pick.py` chooses on PICK only."""
import itertools, json, sys
from pathlib import Path
from model import *

fam, tf = sys.argv[1:3]
D, g, rows = Data(), dict(GRID[fam]), []
g["tf"] = [tf]
rrs = g.pop("rr")
YEARS = [ms(f"{y}-01-01") for y in range(2021, 2025)] + [PICK[1]]
for vals in itertools.product(*g.values()):
    p = dict(zip(g, vals))
    sg = signals(D, fam, p)
    for rr in rrs:
        a, b = simulate(D, tf, sg, rr, PICK), simulate(D, tf, sg, rr, TEST)
        yr = [sum(x["r"] for x in a if YEARS[k] <= x["t_in"] < YEARS[k + 1]) for k in range(4)]
        rows.append({"fam": fam, "p": {**p, "rr": rr}, "pick": stats(a), "years": yr, "test": stats(b)})
Path(__file__).with_name("out").joinpath(f"grid_{fam}_{tf}.json").write_text(json.dumps(rows))
print(fam, tf, len(rows), "settings")
