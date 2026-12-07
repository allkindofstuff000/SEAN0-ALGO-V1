"""Sanity checks for the CRT grid: zero-cost edge, exit types, hand-checked trades, delayed daily entry."""
import os, sys
import numpy as np, pandas as pd
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))
from strategies.crt import engine as E
D = os.path.join(os.path.dirname(__file__), "data")
L = lambda g: pd.read_pickle(f"{D}/XAU_USD_{g}.pkl.gz")
m5 = L("M5"); Z = E.M5(m5, 0.0)
START = np.datetime64("2017-01-01")
print("== zero cost (mid prices, no spread, no slippage): does the pattern itself move price the right way? ==")
for tf in ["H1", "H4", "D", "W"]:
    df = L(tf); st = E.find_setups(df, tf); st = st[st.entry_time >= START].reset_index(drop=True)
    tr_ema = E.trend_ema(df)[st.i.values]
    for hold in (1, 10):
        we = E.window_end(df, tf, st.i.values, hold)
        for name, mode in (("all", "all"), ("with", "with"), ("counter", "counter")):
            t = E.simulate(st, we, Z, tr_ema, mode, slip=0.0)
            tp = (t.why == "TP").mean(); sl = (t.why == "SL").mean()
            # break-even win rate for the planned RR if every trade hit TP or SL
            be = (1 / (1 + t.rr_plan)).mean()
            print(f"{tf:3} hold {hold:2} {name:7} n {len(t):5}  avgR {t.r.mean():+.3f}  TP {tp:5.1%}  SL {sl:5.1%}  TIME {1-tp-sl:5.1%}"
                  f"  TP/(TP+SL) {tp/(tp+sl):5.1%} vs needed {be:5.1%}  time-exit avgR {t[t.why=='TIME'].r.mean():+.3f}")
print()
print("== hand check: 2 random H4 trades re-walked bar by bar ==")
df = L("H4"); t = pd.read_pickle("out/trades_range_H4_ema_with_1.pkl")
for _, x in t.sample(2, random_state=7).iterrows():
    i = int(np.flatnonzero(df.time.values == x.entry_time)[0])
    c1, c2, c3 = df.iloc[i - 2], df.iloc[i - 1], df.iloc[i]
    print(f"C1 {c1.time} H {c1.h} L {c1.l} | C2 {c2.time} H {c2.h} L {c2.l} C {c2.c} | side {x.side} entry {x.entry} sl {x.sl} tp {x.tp} -> {x.why} {x.exit} at {x.exit_time} R {x.r:+.2f}")
    w = m5[(m5.time >= x.entry_time) & (m5.time <= x.exit_time)]
    if x.side == 1:
        print("   M5 bars:", len(w), " lowest bid", w.bl.min(), " highest bid", w.bh.max(), " first ask", w.ao.iloc[0], " C3 mid H/L", c3.h, c3.l)
    else:
        print("   M5 bars:", len(w), " highest ask", w.ah.max(), " lowest ask", w.al.min(), " first bid", w.bo.iloc[0], " C3 mid H/L", c3.h, c3.l)
print()
print("== Daily, with-trend: entry at the reopen vs 30 / 60 min later (spread is wide at the reopen) ==")
df = L("D"); st = E.find_setups(df, "D"); st = st[st.entry_time >= START].reset_index(drop=True)
O = E.M5(m5, "oanda")
for trn, tr in (("ema", E.trend_ema(df)[st.i.values]), ("htf", E.trend_htf(st.entry_time, L("W"), "W"))):
    for hold in (1, 10):
        we = E.window_end(df, "D", st.i.values, hold)
        for delay in (0, 30, 60):
            s2 = st.copy(); s2["entry_time"] = s2.entry_time + pd.Timedelta(minutes=60 + delay)  # reopen = 1 h after 17:00 NY
            t = E.simulate(s2, we, O, tr, "with")
            pf = t.r[t.r > 0].sum() / -t.r[t.r < 0].sum()
            print(f"D {trn} hold {hold:2} reopen+{delay:2}m  n {len(t)}  win {100*(t.r>0).mean():.1f}%  PF {pf:.2f}  net {t.r.sum():+.1f}R  avg {t.r.mean():+.3f}  spread {t.spread.median():.2f}"
                  f"  long {t[t.side==1].r.sum():+.1f} ({(t.side==1).sum()})  short {t[t.side==-1].r.sum():+.1f} ({(t.side==-1).sum()})")
