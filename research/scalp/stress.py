import numpy as np, pandas as pd, itertools as it
from engine import Bars, simulate, metrics
import strategies as S
SPLIT=np.datetime64("2026-08-01")
def orb_one(b, open_ny, rng, rr, stop, dirs, last_h=4, flat_h=6):
    # reuse the generator with single values
    S_orig=it.product
    for p, idx, side, sl, r, hold, cap in S.orb(b, [open_ny]):
        if p["rng"]==rng and p["rr"]==rr and p["stop"]==stop and p["dirs"]==dirs:
            return simulate(b, idx, side, sl, r, hold, cap)
def months(tr,b):
    t=pd.to_datetime(b.t[tr.i.values]); return tr.r.groupby(t.to_period("M")).sum().round(1)
def show(name,f,costs,open_ny,variants):
    for cost in costs:
        b=Bars(pd.read_pickle("data/"+f),cost,name)
        print(f"\n--- {name} cost {cost}")
        for rng,rr,stop,dirs in variants:
            tr=orb_one(b,open_ny,rng,rr,stop,dirs)
            ti=b.t[tr.i.values]; a,z=metrics(tr[ti<SPLIT],b),metrics(tr[ti>=SPLIT],b); full=metrics(tr,b)
            print(f"rng{rng} rr{rr} {stop} {dirs}: FULL n{full['n']} win{full['win']} pf{full['pf']} net{full['net']} dd{full['dd']} | train net{a['net']} pf{a['pf']} | test net{z['net']} pf{z['pf']}")
        tr=orb_one(b,open_ny,*variants[0]); print("months:",months(tr,b).to_dict())
V=lambda dirs:[(r,rr,s,dirs) for r in (30,60) for rr in (1.0,1.5,2.0) for s in ("far","mid")]
show("NASDAQ","USTECm_M5.pkl",[2.0,3.0],570,[(60,1.0,"far","both")]+V("both"))
show("OIL","USOILm_M5.pkl",[0.03,0.05],180,[(60,2.0,"mid","both")]+V("both")+[(60,2.0,"mid","long")])
# LTC edge before costs
for cost in (1e-9,0.0004,0.0008):
    b=Bars(pd.read_pickle("data/LTCUSDT_M5.pkl"),cost,"LTC")
    best=[]
    for p,idx,side,sl,rr,hold,cap in S.all_configs(b,["all","us_cash","lon_ny"],[570,180]):
        tr=simulate(b,idx,side,sl,rr,hold,cap); ti=b.t[tr.i.values]
        best.append((metrics(tr[ti<SPLIT],b)['net'],metrics(tr[ti>=SPLIT],b)['net'],p))
    pos=sum(1 for a,z,p in best if a>0 and z>0)
    best.sort(key=lambda x:-min(x[0],x[1]))
    print(f"\nLTC cost {cost}: configs positive in BOTH halves: {pos}/{len(best)}; top3:",[(a,z,p) for a,z,p in best[:3]])
