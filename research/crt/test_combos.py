"""Two CRT follow-ups on 10 years of OANDA gold. Rules fixed BEFORE any result was seen (2026-12-07).

TEST 1 - Daily CRT bias + intraday entry
  Bias  : a Daily CRT setup (strategies/crt/engine.py rules) in the direction of the Daily EMA trend
          (close > EMA50 > EMA200 = up, mirror = down).
          'day' = the bias lives only during C3 (the next trading day, 17:00 -> 17:00 New York).
          'run' = the bias lives from C3's open for up to 10 days.
          Both end early once price (M5 mid) touches the CRT target (C1 far side) or the C2 sweep wick.
  Entry : the tested sweep -> OB -> FVG model, video rules as written (research/smc_sweep/model.py): M5, 8-hour swing
          pool swept and closed back inside, a body >= 1.2 ATR within 6 bars, limit at the FVG else the OB, live
          3 hours, SL beyond the sweep + 0.1 ATR + spread. Only setups in the bias direction, confirmed while the
          bias lives. One trade at a time, max hold 1 day.
  Target: '2R' (the model's own) | 'crt' = the Daily C1 far side (skipped if that is < 1R at the planned entry).
  Controls (same entry, same 10 years): no bias / H1 trend bias (the original model) / Daily EMA trend alone.

TEST 2 - H4 CRT at key times and levels
  H4 candles on New York time (17/21/01/05/09/13 NY). C2 must START at 01:00, 05:00 or 09:00 NY.
  Level : C2's sweep must also take the previous day's low (BUY) / high (SELL) and C2 closes back beyond it
          (and inside C1, as every CRT).
  Trend : the last closed Daily candle vs its EMA50, trade only with it.
  Trade : engine rules (entry C3 open, stop C2 wick, target C1 far side), hold C3 only | up to 3 candles.
  Shown also: time only / level only / neither, to see what each filter adds.

Both tests: OANDA bid/ask and an Exness-like flat 0.25 spread; 2017-2022 and 2023-2026 shown apart."""
import os
import sys
import time

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.abspath(os.path.join(HERE, "..", "..")))
sys.path.insert(0, os.path.abspath(os.path.join(HERE, "..", "smc_sweep")))
from strategies.crt import engine as E  # noqa: E402
from model import Data, find_setups  # noqa: E402

D = os.path.join(HERE, "data")
L = lambda g: pd.read_pickle(f"{D}/XAU_USD_{g}.pkl.gz")  # noqa: E731
START, SPLIT = np.datetime64("2017-01-01"), np.datetime64("2023-01-01")
SLIP = 0.05
pd.set_option("display.width", 250, "display.max_columns", 40, "display.max_rows", 200)


def stats(name: str, t: np.ndarray, r: np.ndarray, side: np.ndarray) -> dict:
    keep = t >= START
    t, r, side = t[keep], r[keep], side[keep]
    if len(r) == 0:
        return {"test": name, "n": 0}
    eq = np.cumsum(r)
    dd = float((np.maximum.accumulate(np.r_[0, eq])[1:] - eq).max())
    pf = lambda x: round(x[x > 0].sum() / -x[x < 0].sum(), 2) if (x < 0).any() else np.nan  # noqa: E731
    yrs = pd.Series(r).groupby(pd.to_datetime(t).year).sum()
    a, b = r[t < SPLIT], r[t >= SPLIT]
    months = max(1.0, (t.max() - t.min()) / np.timedelta64(30, "D"))
    return {"test": name, "n": len(r), "/mo": round(len(r) / months, 1), "win%": round(100 * (r > 0).mean(), 1),
            "pf": pf(r), "net_r": round(r.sum(), 1), "avg_r": round(r.mean(), 3),
            "t": round(r.mean() / r.std(ddof=1) * np.sqrt(len(r)), 2) if len(r) > 2 else np.nan, "max_dd": round(dd, 1),
            "17-22 n": len(a), "17-22 R": round(a.sum(), 1), "17-22 pf": pf(a),
            "23-26 n": len(b), "23-26 R": round(b.sum(), 1), "23-26 pf": pf(b),
            "long R": round(r[side == 1].sum(), 1), "short R": round(r[side == -1].sum(), 1),
            "yrs+": f"{int((yrs > 0).sum())}/{len(yrs)}"}


# ── TEST 1 ────────────────────────────────────────────────────────────────────────────────────────────────────────
def sim(d: Data, setups: list, bias: np.ndarray, tgt: np.ndarray | None, rr=2.0, E_=36, hold=288, min_risk_atr=0.5):
    """research/smc_sweep/model.simulate with an outside bias array and an optional fixed target level per bar."""
    rows, busy, n = [], -1, d.n
    for s in setups:
        m, side = s["m"], s["side"]
        if m < busy or m + 2 >= n or bias[m] != side:
            continue
        fvg = s["fvg"]
        if side == -1:
            P = fvg[0] if fvg is not None else s["ob"]
            SL = s["ext"] + 0.1 * d.atr[m] + d.spread[m]
        else:
            P = fvg[1] if fvg is not None else s["ob"]
            SL = s["ext"] - 0.1 * d.atr[m] - d.spread[m]
        risk_plan = (SL - P) * (-side)
        if risk_plan < min_risk_atr * d.atr[m]:
            continue
        if tgt is None:
            tp_plan = P + side * rr * risk_plan
        else:
            tp_plan = tgt[m]
            if not np.isfinite(tp_plan) or (tp_plan - P) * side < 1.0 * risk_plan:
                continue
        f, last = -1, min(m + E_, n - 2)
        stop_at = last
        for j in range(m + 1, last + 1):
            stop_at = j
            if side == -1:
                if d.l[j] <= tp_plan and d.bh[j] < P:
                    break
                if d.bh[j] >= P:
                    f, fill = j, max(P, d.bo[j])
                    break
            else:
                if d.h[j] >= tp_plan and d.al[j] > P:
                    break
                if d.al[j] <= P:
                    f, fill = j, min(P, d.ao[j])
                    break
        if f < 0:
            busy = stop_at + 1
            continue
        risk = (SL - fill) * (-side)
        if risk <= 0:
            busy = f + 1
            continue
        TP = fill + side * rr * risk if tgt is None else tp_plan
        if (side == -1 and d.ah[f] >= SL) or (side == 1 and d.bl[f] <= SL):
            rows.append((d.t[m], side, -1.0 - SLIP / risk))
            busy = f + 1
            continue
        end = min(f + hold, n - 1)
        if side == -1:
            slh, tph = np.flatnonzero(d.ah[f + 1:end + 1] >= SL), np.flatnonzero(d.al[f + 1:end + 1] <= TP)
        else:
            slh, tph = np.flatnonzero(d.bl[f + 1:end + 1] <= SL), np.flatnonzero(d.bh[f + 1:end + 1] >= TP)
        a = slh[0] if len(slh) else 10 ** 9
        b = tph[0] if len(tph) else 10 ** 9
        if a == b == 10 ** 9:
            x = end
            r = side * ((d.ac[x] if side == -1 else d.bc[x]) - fill) / risk
        elif a <= b:
            x, r = f + 1 + a, -1.0 - SLIP / risk
        else:
            x, r = f + 1 + b, side * (TP - fill) / risk
        rows.append((d.t[m], side, r))
        busy = x + 1
    if not rows:
        return np.array([], "datetime64[ns]"), np.array([]), np.array([])
    t, sd, r = zip(*rows)
    return np.array(t), np.array(r, float), np.array(sd)


def daily_bias(m5t: np.ndarray, m5h: np.ndarray, m5l: np.ndarray, dfD: pd.DataFrame, mode: str):
    """Per M5 bar: +1 / -1 while a with-trend Daily CRT bias lives, else 0; and the CRT target level."""
    st = E.find_setups(dfD, "D")
    tr = E.trend_ema(dfD)[st["i"].values]
    st = st[tr == st["side"].values].reset_index(drop=True)
    ends = E.bar_end(dfD["time"], "D").values
    bias = np.zeros(len(m5t), np.int8)
    tgt = np.full(len(m5t), np.nan)
    for _, s in st.iterrows():
        i = int(s["i"])
        last = i + 1 if mode == "day" else min(i + 10, len(dfD) - 1)
        s0 = np.searchsorted(m5t, pd.Timestamp(s["entry_time"]).to_datetime64(), "left")
        s1 = np.searchsorted(m5t, ends[last], "left")
        if s1 <= s0:
            continue
        if s["side"] == 1:
            hit = np.flatnonzero((m5h[s0:s1] >= s["tp"]) | (m5l[s0:s1] <= s["sl"]))
        else:
            hit = np.flatnonzero((m5l[s0:s1] <= s["tp"]) | (m5h[s0:s1] >= s["sl"]))
        e = s0 + hit[0] if len(hit) else s1
        bias[s0:e] = s["side"]
        tgt[s0:e] = s["tp"]
    return bias, tgt


def trend_only_bias(m5t: np.ndarray, dfD: pd.DataFrame) -> np.ndarray:
    tr = E.trend_ema(dfD)
    ends = E.bar_end(dfD["time"], "D").values
    idx = np.searchsorted(ends, m5t + np.timedelta64(5, "m"), side="right") - 1
    return np.where(idx >= 0, tr[np.clip(idx, 0, None)], 0).astype(np.int8)


def test1():
    t0 = time.time()
    m5 = L("M5")
    dfD = L("D")
    d_oa = Data(m5)
    ex = m5.copy()
    for side, sgn in (("b", -1), ("a", 1)):
        for k in "ohlc":
            ex[side + k] = ex[k] + sgn * 0.125
    d_ex = Data(ex)
    setups = find_setups(d_oa, 3, 96, 6, 1.2, False)
    print(f"[test1] M5 bars {d_oa.n}, sweep setups {len(setups)}, {time.time() - t0:.0f}s", flush=True)
    t = d_oa.t
    b_day, g_day = daily_bias(t, d_oa.h, d_oa.l, dfD, "day")
    b_run, g_run = daily_bias(t, d_oa.h, d_oa.l, dfD, "run")
    b_tr = trend_only_bias(t, dfD)
    ones = np.ones(d_oa.n, np.int8)
    rows = []
    for cost, d in (("oanda", d_oa), ("0.25", d_ex)):
        cases = [("control: no bias, 2R", np.where(True, 0, 0), None, "both"),
                 ("control: H1 trend (original model), 2R", d.h1_up, None, None),
                 ("control: Daily trend only, 2R", b_tr, None, None),
                 ("CRT day bias, 2R", b_day, None, None),
                 ("CRT day bias, CRT target", b_day, g_day, None),
                 ("CRT run bias (<=10d), 2R", b_run, None, None),
                 ("CRT run bias (<=10d), CRT target", b_run, g_run, None)]
        for name, bias, tgt, special in cases:
            if special == "both":
                tl, rl, sl_ = sim(d, setups, ones, None)
                ts, rs, ss = sim(d, setups, -ones, None)
                tt = np.r_[tl, ts]
                o = np.argsort(tt)
                tt, rr_, sd = tt[o], np.r_[rl, rs][o], np.r_[sl_, ss][o]
            else:
                tt, rr_, sd = sim(d, setups, bias, tgt)
            rows.append({"cost": cost, **stats(name, tt, rr_, sd)})
        print(f"[test1] {cost} done {time.time() - t0:.0f}s", flush=True)
    return pd.DataFrame(rows)


# ── TEST 2 ────────────────────────────────────────────────────────────────────────────────────────────────────────
def test2():
    h4, dfD, m5 = L("H4"), L("D"), L("M5")
    st = E.find_setups(h4, "H4")
    ny_hour = pd.to_datetime(st["c2_time"]).dt.tz_localize("UTC").dt.tz_convert("America/New_York").dt.hour.values
    dend = E.bar_end(dfD["time"], "D").values
    j = np.searchsorted(dend, st["c2_time"].values, side="right") - 1
    pdh, pdl = dfD["h"].values[j], dfD["l"].values[j]
    c2h, c2l, c2c = h4["h"].values[st["i"]], h4["l"].values[st["i"]], st["c2_close"].values
    level = np.where(st["side"] == 1, (c2l < pdl) & (c2c > pdl), (c2h > pdh) & (c2c < pdh))
    timing = np.isin(ny_hour, [1, 5, 9])
    trend = E.trend_htf(st["entry_time"], dfD, "D")
    rows = []
    for cost in ("oanda", 0.25):
        mm = E.M5(m5, cost)
        for hold in (1, 3):
            we = E.window_end(h4, "H4", st["i"].values, hold)
            for name, mask in (("time + level (main)", timing & level), ("time only", timing), ("level only", level),
                               ("neither", np.ones(len(st), bool))):
                for tmode in ("with", "all"):
                    sub = st[mask].reset_index(drop=True)
                    t = E.simulate(sub, we[mask], mm, trend[mask], tmode)
                    lbl = f"H4 CRT, {name}, {'with trend' if tmode == 'with' else 'no trend filter'}, hold {hold}"
                    rows.append({"cost": str(cost), **stats(lbl, t["entry_time"].values, t["r"].values, t["side"].values)})
    return pd.DataFrame(rows)


if __name__ == "__main__":
    out = os.path.join(HERE, "out")
    os.makedirs(out, exist_ok=True)
    r2 = test2()
    r2.to_csv(f"{out}/test2_h4_time_level.csv", index=False)
    print(r2.to_string(index=False), flush=True)
    r1 = test1()
    r1.to_csv(f"{out}/test1_daily_bias_intraday.csv", index=False)
    print(r1.to_string(index=False), flush=True)
