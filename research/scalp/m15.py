import numpy as np, pandas as pd
from engine import Bars, simulate, metrics
import strategies as S
SPLIT=np.datetime64("2026-08-01")
def rs(df):
    d=df.set_index("time").resample("15min",label="left",closed="left").agg({"open":"first","high":"max","low":"min","close":"last","tick_volume":"sum"}).dropna().reset_index()
    return d
for name,f,cost,sess,opens in [("NASDAQ","USTECm_M5.pkl",2.0,["all","us_cash","ny_am"],[570]),("OIL","USOILm_M5.pkl",0.03,["all","nymex","lon_ny"],[540,180]),("LTC","LTCUSDT_M5.pkl",0.0012,["all","us_cash","lon_ny"],[570,180])]:
    b=Bars(rs(pd.read_pickle("data/"+f)),cost,name); b.next_ok=np.concatenate([(b.t[1:]-b.t[:-1])<=np.timedelta64(20,"m"),[False]])
    out=[]
    for p,idx,side,sl,rr,hold,cap in S.all_configs(b,sess,opens):
        if cap is not None: cap=np.maximum(cap//3,1)
        tr=simulate(b,idx,side,sl,rr,hold,cap); ti=b.t[tr.i.values]
        a,z=metrics(tr[ti<SPLIT],b),metrics(tr[ti>=SPLIT],b)
        out.append((a,z,p))
    good=[(a,z,p) for a,z,p in out if a['n']>=40 and a['net']>0 and a['pf']>=1.1]
    print(f"\n{name} M15: {len(out)} configs; train-pass {len(good)}; of those test-positive {sum(z['net']>0 for a,z,p in good)}; all-config both-halves positive {sum(a['net']>0 and z['net']>0 for a,z,p in out)}")
    good.sort(key=lambda x:-x[0]['exp']*np.sqrt(x[0]['n']))
    for a,z,p in good[:6]: print("  ",p,"| train",a['n'],a['win'],a['pf'],a['net'],"| test",z['n'],z['win'],z['pf'],z['net'],z['dd'])
