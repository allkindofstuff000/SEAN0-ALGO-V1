"""Order-flow sweep: the owner's 4-point checklist (slide "Two setups, one half hour"), COMEX gold futures (GC), M5.

Built from REAL trades with the aggressor side (Databento TBBO / trades: side B = a buyer lifted the ask,
side A = a seller hit the bid, N = no side; N counts in volume only). Closed candles only.

A SELL (a BUY is the mirror):
  1 SWEEP         candle j trades above a level and CLOSES back below it. Levels: the previous candle's high
                  ("20:10 takes the 20:05 high") or equal highs (two confirmed M5 swing highs, 2 candles each side,
                  inside the last 4 h, within 0.10 ATR of each other and not taken since: "takes the equal lows").
  2 ABSORPTION    on candle j: delta > 0 and a red close ("delta +126, and a red close"), or |delta| <= 10% of
                  the candle's volume at the new extreme ("delta -1 at a new low").
  3 DISPLACEMENT  the NEXT candle (j+1) closes our way with body >= 1.0 ATR14 (simple mean of the true range),
                  closes in its outer 30%, does not trade beyond the sweep extreme, and is one-sided:
                  the other side <= 30% of aggressive volume ("zero buyers") OR 3+ stacked imbalances our way
                  (diagonal, $0.10 rows: sell at p >= 3 x buy at p + 0.10; buy at p >= 3 x sell at p - 0.10)
                  ("stacked buy imbalances").
  4 ENTRY         limit at 50% of the displacement candle (zone 40-60% shown in alerts), stop beyond the sweep
                  extreme + 0.05 ATR ("stop over 3,755.6"), target 2R. Order valid 30 min, time exit after 2 h,
                  risk must be 0.25-4 ATR, one trade at a time.
Signal time = close of the displacement candle. Tested on 6 months of real GC: see
research/orderflow_sweep/RESULTS.md ("4-point checklist").
"""
from __future__ import annotations

import numpy as np
import pandas as pd

TF = "5min"
ATR_N = 14
SWING = 2
EQ_LOOKBACK = 48            # 4 h of M5 candles
EQ_TOL_ATR = 0.10
ABSORB_FLAT = 0.10
DISP_BODY_ATR = 1.0
DISP_CLOSE_ZONE = 0.30
ONE_SIDED_OPP = 0.30
STACK_ROWS, STACK_X, TICK = 3, 3.0, 0.10
STOP_BUF_ATR = 0.05
MIN_RISK_ATR, MAX_RISK_ATR = 0.25, 4.0
R_TARGET = 2.0
ORDER_VALID_MIN = 30
MAX_HOLD_MIN = 120
COMMISSION_PER_OZ = 0.05    # $5 per 100-oz contract round trip


def prepare_trades(df: pd.DataFrame) -> pd.DataFrame:
    """Databento TBBO/trades frame -> time (naive UTC), price, sz, buy, sell, bid, ask, instrument_id."""
    out = pd.DataFrame({"time": df["ts_event"].dt.tz_convert("UTC").dt.tz_localize(None),
                        "price": df["price"].astype(float), "sz": df["size"].astype(float)})
    side = df["side"].to_numpy()
    out["buy"] = np.where(side == "B", out["sz"], 0.0)
    out["sell"] = np.where(side == "A", out["sz"], 0.0)
    out["bid"] = df["bid_px_00"].astype(float) if "bid_px_00" in df else np.nan
    out["ask"] = df["ask_px_00"].astype(float) if "ask_px_00" in df else np.nan
    out["instrument_id"] = df["instrument_id"].to_numpy() if "instrument_id" in df else 0
    return out.sort_values("time", kind="stable").reset_index(drop=True)


def build_bars(tr: pd.DataFrame, tf: str = TF) -> pd.DataFrame:
    g = tr.set_index("time").resample(tf, label="left", closed="left")
    b = pd.DataFrame({"o": g["price"].first(), "h": g["price"].max(), "l": g["price"].min(),
                      "c": g["price"].last(), "v": g["sz"].sum(), "buy": g["buy"].sum(), "sell": g["sell"].sum(),
                      "inst": g["instrument_id"].last()}).dropna(subset=["o"]).reset_index()
    b["delta"] = b["buy"] - b["sell"]
    tr_ = np.maximum(b.h - b.l, np.maximum((b.h - b.c.shift()).abs(), (b.l - b.c.shift()).abs()))
    b["atr"] = tr_.rolling(ATR_N).mean()
    return b


def build_m1_bidask(tr: pd.DataFrame) -> pd.DataFrame:
    g = tr.set_index("time").resample("1min", label="left", closed="left")
    m1 = pd.DataFrame({"bh": g["bid"].max(), "bl": g["bid"].min(), "bc": g["bid"].last(),
                       "ah": g["ask"].max(), "al": g["ask"].min(), "ac": g["ask"].last()}).dropna().reset_index()
    return m1


def _slice(tr: pd.DataFrame, t0: pd.Timestamp, minutes: int = 5) -> pd.DataFrame:
    tt = tr["time"].to_numpy()
    a, b = np.searchsorted(tt, [np.datetime64(t0), np.datetime64(t0 + pd.Timedelta(minutes=minutes))])
    return tr.iloc[a:b]


def stacked_run(bar_tr: pd.DataFrame, side: int) -> int:
    """Longest run of diagonal imbalances our way inside one candle ($0.10 rows)."""
    if bar_tr.empty:
        return 0
    tick = np.round(bar_tr["price"].to_numpy() / TICK).astype(np.int64)
    bv = pd.Series(bar_tr["buy"].to_numpy()).groupby(tick).sum()
    sv = pd.Series(bar_tr["sell"].to_numpy()).groupby(tick).sum()
    run = best = 0
    for p in range(int(tick.min()), int(tick.max()) + 1):
        ours, other = (sv.get(p, 0.0), bv.get(p + 1, 0.0)) if side < 0 else (bv.get(p, 0.0), sv.get(p - 1, 0.0))
        hit = (ours >= STACK_X * other) if other > 0 else (ours >= STACK_X)
        run = run + 1 if hit and ours > 0 else 0
        best = max(best, run)
    return best


def _swings(h: np.ndarray, l: np.ndarray):
    n = len(h)
    sh = np.zeros(n, bool)
    sl = np.zeros(n, bool)
    for s in range(SWING, n - SWING):
        if h[s] > h[s - SWING:s].max() and h[s] >= h[s + 1:s + SWING + 1].max():
            sh[s] = True
        if l[s] < l[s - SWING:s].min() and l[s] <= l[s + 1:s + SWING + 1].min():
            sl[s] = True
    return sh, sl


def find_signals(bars: pd.DataFrame, tr: pd.DataFrame, start=None, end=None, levels=("PREV", "EQ"),
                 require_flow: bool = True) -> list[dict]:
    """All 4-check signals whose displacement candle closes inside [start, end)."""
    t = bars["time"]
    tt = t.to_numpy()
    o, h, l, c = (bars[k].to_numpy() for k in ("o", "h", "l", "c"))
    v, buy, sell, d, atr = (bars[k].to_numpy() for k in ("v", "buy", "sell", "delta", "atr"))
    inst = bars["inst"].to_numpy()
    n = len(bars)
    five = np.timedelta64(5, "m")
    sh, sl = _swings(h, l)
    lo_i = 0 if start is None else int(np.searchsorted(tt, np.datetime64(start)))
    hi_i = n if end is None else int(np.searchsorted(tt, np.datetime64(end)))
    out = []
    for j in range(max(lo_i, EQ_LOOKBACK + ATR_N), min(hi_i, n - 1)):
        a = atr[j]
        k = j + 1
        if not np.isfinite(a) or a <= 0 or tt[k] - tt[j] != five:
            continue
        if inst[j - EQ_LOOKBACK] != inst[k] or inst[min(k + 30, n - 1)] != inst[k]:   # contract roll nearby: skip
            continue
        for side in (-1, 1):
            ext = h if side < 0 else l
            pools = []
            if "PREV" in levels and tt[j] - tt[j - 1] == five:
                pools.append((ext[j - 1], "PREV"))
            if "EQ" in levels:
                sw = sh if side < 0 else sl
                cand = [s for s in range(j - EQ_LOOKBACK, j - SWING) if sw[s]]
                for x in range(len(cand)):
                    for y in range(x + 1, len(cand)):
                        s1, s2 = cand[x], cand[y]
                        if abs(ext[s1] - ext[s2]) > EQ_TOL_ATR * a:
                            continue
                        lvl = max(ext[s1], ext[s2]) if side < 0 else min(ext[s1], ext[s2])
                        between = ext[s1 + 1:j]
                        if between.size and ((between.max() > lvl) if side < 0 else (between.min() < lvl)):
                            continue
                        pools.append((lvl, "EQ"))
            # 1. sweep: through the level, close back inside
            swept = [p for p in pools if (h[j] > p[0] and c[j] < p[0])] if side < 0 else \
                    [p for p in pools if (l[j] < p[0] and c[j] > p[0])]
            if not swept:
                continue
            eq = [p for p in swept if p[1] == "EQ"]
            level, kind = (max(eq) if side < 0 else min(eq)) if eq else swept[0]
            # 2. absorption / exhaustion
            flat = abs(d[j]) <= ABSORB_FLAT * v[j]
            absorb = (d[j] > 0 and c[j] < o[j]) if side < 0 else (d[j] < 0 and c[j] > o[j])
            if require_flow and not (flat or absorb):
                continue
            # 3. displacement = the next candle
            rng = h[k] - l[k]
            if rng <= 0 or ((h[k] > h[j]) if side < 0 else (l[k] < l[j])):
                continue
            way = (c[k] < o[k] and c[k] - l[k] <= DISP_CLOSE_ZONE * rng) if side < 0 else \
                  (c[k] > o[k] and h[k] - c[k] <= DISP_CLOSE_ZONE * rng)
            if not (way and abs(c[k] - o[k]) >= DISP_BODY_ATR * a):
                continue
            agg = buy[k] + sell[k]
            opp = ((buy[k] if side < 0 else sell[k]) / agg) if agg > 0 else 1.0
            stacked = stacked_run(_slice(tr, t.iloc[k]), side)
            if require_flow and not (opp <= ONE_SIDED_OPP or stacked >= STACK_ROWS):
                continue
            # 4. entry on the pullback, stop beyond the sweep
            entry = (h[k] + l[k]) / 2
            stop = h[j] + STOP_BUF_ATR * a if side < 0 else l[j] - STOP_BUF_ATR * a
            risk = (stop - entry) * -side
            if not (MIN_RISK_ATR * a <= risk <= MAX_RISK_ATR * a):
                continue
            sw_tr = _slice(tr, t.iloc[j])
            ext_row = (sw_tr["price"] >= h[j] - 0.5) if side < 0 else (sw_tr["price"] <= l[j] + 0.5)
            out.append({
                "time": t.iloc[k] + pd.Timedelta(minutes=5), "side": side, "kind": kind, "level": float(level),
                "sweep_time": t.iloc[j], "disp_time": t.iloc[k], "sweep_ext": float(h[j] if side < 0 else l[j]),
                "sweep_delta": float(d[j]), "sweep_close_red": bool(c[j] < o[j]),
                "at_extreme_buy": float(sw_tr.loc[ext_row, "buy"].sum()),
                "at_extreme_sell": float(sw_tr.loc[ext_row, "sell"].sum()),
                "disp_opp_share": round(float(opp), 3), "disp_stacked": int(stacked),
                "entry": float(entry), "zone": (float(l[k] + 0.4 * rng), float(l[k] + 0.6 * rng)),
                "stop": float(stop), "risk": float(risk), "tp": float(entry + side * R_TARGET * risk),
                "atr": float(a), "hour": int(t.iloc[k].hour)})
    return out


def describe(s: dict) -> str:
    """The signal in the slide's own words (times UTC)."""
    up = s["side"] > 0
    lvl = "THE EQUAL LOWS" if (s["kind"] == "EQ" and up) else "THE EQUAL HIGHS" if s["kind"] == "EQ" else \
        f"THE {(s['sweep_time'] - pd.Timedelta(minutes=5)):%H:%M} {'LOW' if up else 'HIGH'}"
    absorb = (f"DELTA {s['sweep_delta']:+.0f} AT A NEW LOW, {s['at_extreme_buy']:.0f} BUYERS" if up else
              f"DELTA {s['sweep_delta']:+.0f}, AND A {'RED' if s['sweep_close_red'] else 'GREEN'} CLOSE")
    other = "SELLERS" if up else "BUYERS"
    disp = (f"{s['disp_time']:%H:%M} {'UP' if up else 'DOWN'}, {s['disp_opp_share']:.0%} {other}, "
            f"{s['disp_stacked']} STACKED {'BUY' if up else 'SELL'} IMBALANCES")
    return "\n".join([
        f"{'BUY' if up else 'SELL'} SIDE · OFF {s['sweep_time']:%H:%M}",
        f"1 SWEEP · {s['sweep_time']:%H:%M} TAKES {lvl}, {s['level']:,.1f}",
        f"2 ABSORPTION · {absorb}",
        f"3 DISPLACEMENT · {disp}",
        f"4 ENTRY {s['zone'][0]:,.1f} - {s['zone'][1]:,.1f} · STOP {'UNDER' if up else 'OVER'} {s['stop']:,.1f} · "
        f"TARGET {s['tp']:,.1f} (2R)"])


def simulate(signals: list[dict], m1: pd.DataFrame, r_target: float = R_TARGET) -> pd.DataFrame:
    """Limit fill on the real bid/ask (a sell fills when the bid reaches the entry, exits on the ask)."""
    tm = m1["time"].to_numpy()
    bh, bl, bc, ah, al, ac = (m1[k].to_numpy() for k in ("bh", "bl", "bc", "ah", "al", "ac"))
    res_rows, busy = [], np.datetime64("1970-01-01")
    for s in signals:
        t0 = np.datetime64(s["time"])
        if t0 < busy:
            continue
        i0 = int(np.searchsorted(tm, t0))
        side, entry, stop, risk = s["side"], s["entry"], s["stop"], s["risk"]
        tp = entry + side * r_target * risk
        valid_to = t0 + np.timedelta64(ORDER_VALID_MIN, "m")
        fill = None
        i = i0
        while i < len(tm) and tm[i] < valid_to:
            hit_entry = bh[i] >= entry if side < 0 else al[i] <= entry
            gone = (ah[i] >= stop or al[i] <= tp) if side < 0 else (bl[i] <= stop or bh[i] >= tp)
            if hit_entry:
                fill = i
                break
            if gone:
                break
            i += 1
        if fill is None:
            busy = valid_to
            continue
        hold_to = tm[fill] + np.timedelta64(MAX_HOLD_MIN, "m")
        r, ex, kind = None, fill, "TIME"
        i = fill
        while i < len(tm) and tm[i] < hold_to:
            if (ah[i] >= stop) if side < 0 else (bl[i] <= stop):
                r, ex, kind = -1.0, i, "SL"
                break
            if i > fill and ((al[i] <= tp) if side < 0 else (bh[i] >= tp)):
                r, ex, kind = r_target, i, "TP"
                break
            ex = i
            i += 1
        if r is None:
            px = ac[ex] if side < 0 else bc[ex]
            r = (px - entry) * side / risk
        r -= COMMISSION_PER_OZ / risk
        busy = tm[ex]
        res_rows.append({**{k: s[k] for k in ("time", "side", "kind", "entry", "stop", "risk", "hour")},
                         "tp": tp, "r": r, "exit": kind, "exit_time": pd.Timestamp(tm[ex])})
    return pd.DataFrame(res_rows)


def metrics(tr: pd.DataFrame) -> dict:
    if tr.empty:
        return {"n": 0}
    r = tr["r"].to_numpy()
    cum = np.cumsum(r)
    gp, gl = r[r > 0].sum(), -r[r < 0].sum()
    return {"n": int(len(r)), "win": round(100 * float((r > 0).mean()), 1), "sumR": round(float(r.sum()), 1),
            "avgR": round(float(r.mean()), 3), "pf": round(float(gp / gl), 2) if gl else None,
            "ddR": round(float((cum - np.maximum.accumulate(cum)).min()), 1)}
