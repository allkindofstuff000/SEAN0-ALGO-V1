"""Gold only: the same rules on the OLDER year (2024-12-20 -> 2025-12-09), never looked at before. THETA from PRIOR."""
import json, sys
from pathlib import Path
import numpy as np, pandas as pd
sys.path.insert(0, str(Path(__file__).parent))
import model as M, run_test as R
OLD = (pd.Timestamp("2024-12-20"), pd.Timestamp("2025-12-09"))
mk = R.load("XAU"); m5 = M.build_m5(mk.m1)
cal = m5[(m5.time >= R.PRIOR[0]) & (m5.time < R.PRIOR[1])]
r = M.one_sided_ratio(cal); th70, th50 = np.percentile(r, 70), np.percentile(r, 50)
out = {}
for local in (False, True):
    ss = M.find_setups(mk, m5, local, OLD[0], OLD[1])
    for k, sub in {"PA": ss, "absorption only": [s for s in ss if s["absorb"]],
                   "ALL 7 (top 30%)": [s for s in ss if s["absorb"] and s["flow"] >= th70 and s["cvd_ok"]],
                   "ALL 7 (top 50%)": [s for s in ss if s["absorb"] and s["flow"] >= th50 and s["cvd_ok"]]}.items():
        tr = M.simulate(mk, sub, 2.0)
        h1 = tr[tr.time < pd.Timestamp("2025-06-09")] if not tr.empty else tr
        h2 = tr[tr.time >= pd.Timestamp("2025-06-09")] if not tr.empty else tr
        key = f"{'LOCAL' if local else 'MAP'} | {k}"
        out[key] = {"YEAR": M.metrics(tr), "Dec24-Jun25": M.metrics(h1), "Jun25-Dec25": M.metrics(h2)}
        print(f"{key:28s}", out[key])
(Path(__file__).parent / "out" / "older_check_XAU.json").write_text(json.dumps(out, indent=1), encoding="utf-8")
