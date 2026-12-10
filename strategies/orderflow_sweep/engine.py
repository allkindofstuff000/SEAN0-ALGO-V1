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

Versions (levels for check 1, everything else identical):
  V1  = LEVELS_V1  : the previous candle's high/low + equal highs/lows (exactly the slide).
  V2  = LEVELS_MAP : map levels only, each one still untaken: equal highs/lows, previous trading day high/low
        (CME day = 18:00 New York), Asia high/low (00-07 UTC, usable from 07:00 UTC), London high/low (07-12 UTC,
        usable from 12:00 UTC), and the most extreme M5 swing of the last 2 h (local liquidity).
  Control = the same sweeps with require_flow=False (no absorption / one-sided checks).
Fills: build_m1_trades() = strict trade-based fills, the same rule on every data set (orders need a trade 1 tick
through, stops count 1 tick early, exits pay 1 tick). build_m1_bidask() = fills on the TBBO bid/ask (stricter still,
because a quote can flicker through a stop without any trade there). With trades-only data, prepare_trades() rebuilds
the quote from the aggressor side (buyer prints on the ask -> bid = price - 0.10; seller on the bid -> ask = price + 0.10).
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
LOCAL_LOOKBACK = 24         # 2 h of M5 candles for the local swing level
LEVELS_V1 = ("PREV", "EQ")
LEVELS_MAP = ("EQ", "PD", "ASIA", "LONDON", "LOCAL")


def prepare_trades(df: pd.DataFrame) -> pd.DataFrame:
    """Databento TBBO/trades frame -> time (naive UTC), price, sz, buy, sell, bid, ask, instrument_id."""
    ts = df["ts_event"]
    ts = ts.dt.tz_convert("UTC").dt.tz_localize(None) if ts.dt.tz is not None else ts   # naive = already UTC
    out = pd.DataFrame({"time": ts,
                        "price": df["price"].astype(float), "sz": df["size"].astype(float)})
    is_b = (df["side"] == "B").to_numpy()
    is_a = (df["side"] == "A").to_numpy()
    out["buy"] = np.where(is_b, out["sz"], 0.0)
    out["sell"] = np.where(is_a, out["sz"], 0.0)
    if "bid_px_00" in df:
        out["bid"] = df["bid_px_00"].astype(float).to_numpy()
        out["ask"] = df["ask_px_00"].astype(float).to_numpy()
    else:   # trades only: rebuild the quote from the aggressor side (1-tick spread), no-side prints ignored
        px = out["price"].to_numpy()
        out["bid"] = np.where(is_b, px - TICK, np.where(is_a, px, np.nan))
        out["ask"] = np.where(is_b, px, np.where(is_a, px + TICK, np.nan))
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


def build_m1_trades(tr: pd.DataFrame) -> pd.DataFrame:
    """Strict TRADE-based fills (same columns as build_m1_bidask, used with the same simulate()).
    Only real aggressor trades count (B or A side). Bid = trade - 1 tick, ask = trade + 1 tick, so: a limit order
    fills only when price trades 1 tick THROUGH it, a stop counts as hit when a trade prints 1 tick BEFORE it
    (CME stops trigger on trades, not on quotes), targets need a trade 1 tick through, time exits pay 1 tick."""
    tx = tr.loc[(tr["buy"] > 0) | (tr["sell"] > 0), ["time", "price"]]
    g = tx.set_index("time").resample("1min", label="left", closed="left")["price"]
    mx, mn, last = g.max(), g.min(), g.last()
    m1 = pd.DataFrame({"bh": mx - TICK, "bl": mn - TICK, "bc": last - TICK,
                       "ah": mx + TICK, "al": mn + TICK, "ac": last + TICK}).dropna().reset_index()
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


def _map_levels(bars: pd.DataFrame) -> dict:
    """Per-candle map levels: previous CME day high/low, today's Asia / London high/low (UTC date)."""
    t = bars["time"]
    h, l = bars["h"].to_numpy(), bars["l"].to_numpy()
    inst = bars["inst"].to_numpy()
    n = len(bars)
    ny = t.dt.tz_localize("UTC").dt.tz_convert("America/New_York").dt.tz_localize(None)
    tday = (ny + pd.Timedelta(hours=6)).dt.floor("D").to_numpy()          # CME day starts 18:00 New York
    idx = np.arange(n)
    f = pd.DataFrame({"d": tday, "h": h, "l": l, "i": idx})
    g = f.groupby("d")
    dmax, dmin = g["h"].max(), g["l"].min()
    imax = f.loc[g["h"].idxmax().to_numpy(), "i"].to_numpy()
    imin = f.loc[g["l"].idxmin().to_numpy(), "i"].to_numpy()
    days = dmax.index.to_numpy()
    pos = np.searchsorted(days, tday)                                        # index of today in days
    prev_ok = pos > 0
    pp = np.where(prev_ok, pos - 1, 0)
    pdh = np.where(prev_ok, dmax.to_numpy()[pp], np.nan)
    pdl = np.where(prev_ok, dmin.to_numpy()[pp], np.nan)
    pdh_i, pdl_i = imax[pp], imin[pp]
    hi_before = pd.Series(h).groupby(tday).cummax().groupby(tday).shift(1).to_numpy()
    lo_before = pd.Series(l).groupby(tday).cummin().groupby(tday).shift(1).to_numpy()
    hour = t.dt.hour.to_numpy()
    cal = t.dt.floor("D").to_numpy()
    sess = {}
    for name, lo_h, hi_h in (("ASIA", 0, 7), ("LONDON", 7, 12)):
        m = (hour >= lo_h) & (hour < hi_h)
        q = pd.DataFrame({"c": cal[m], "h": h[m], "l": l[m], "i": idx[m]})
        gg = q.groupby("c")
        sess[name] = dict(ready=hi_h, h=gg["h"].max(), l=gg["l"].min(), end=gg["i"].max(),
                          ih=q.loc[gg["h"].idxmax().to_numpy(), "i"].set_axis(gg["h"].max().index),
                          il=q.loc[gg["l"].idxmin().to_numpy(), "i"].set_axis(gg["l"].min().index))
    return dict(pdh=pdh, pdl=pdl, pdh_i=pdh_i, pdl_i=pdl_i, hi_before=hi_before, lo_before=lo_before,
                hour=hour, cal=cal, sess=sess, inst=inst)


def find_candidates(bars: pd.DataFrame, tr: pd.DataFrame, start=None, end=None, levels=LEVELS_V1,
                    body_min: float = DISP_BODY_ATR) -> list[dict]:
    """Every sweep (check 1) + displacement-shaped next candle (check 3 shape, body >= body_min ATR) + valid risk
    (check 4), with the order-flow facts recorded (checks 2 and 3 flow). select() applies the flow rules."""
    t = bars["time"]
    tt = t.to_numpy()
    o, h, l, c = (bars[k].to_numpy() for k in ("o", "h", "l", "c"))
    v, buy, sell, d, atr = (bars[k].to_numpy() for k in ("v", "buy", "sell", "delta", "atr"))
    inst = bars["inst"].to_numpy()
    n = len(bars)
    five = np.timedelta64(5, "m")
    sh, sl = _swings(h, l)
    mp = _map_levels(bars) if any(x in levels for x in ("PD", "ASIA", "LONDON")) else None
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
            sw = sh if side < 0 else sl
            pools = []
            if "PREV" in levels and tt[j] - tt[j - 1] == five:
                pools.append((ext[j - 1], "PREV"))
            if "EQ" in levels:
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
            if mp is not None and "PD" in levels:
                lvl = mp["pdh"][j] if side < 0 else mp["pdl"][j]
                si = mp["pdh_i"][j] if side < 0 else mp["pdl_i"][j]
                before = mp["hi_before"][j] if side < 0 else mp["lo_before"][j]
                if np.isfinite(lvl) and inst[si] == inst[k] and \
                        (not np.isfinite(before) or ((before <= lvl) if side < 0 else (before >= lvl))):
                    pools.append((lvl, "PDH" if side < 0 else "PDL"))
            if mp is not None:
                cj = mp["cal"][j]
                for name in ("ASIA", "LONDON"):
                    ss = mp["sess"][name]
                    if name not in levels or mp["hour"][j] < ss["ready"] or cj not in ss["end"].index:
                        continue
                    lvl = ss["h"].loc[cj] if side < 0 else ss["l"].loc[cj]
                    si = int(ss["ih"].loc[cj] if side < 0 else ss["il"].loc[cj])
                    if inst[si] != inst[k]:
                        continue
                    after = ext[int(ss["end"].loc[cj]) + 1:j]
                    if after.size and ((after.max() > lvl) if side < 0 else (after.min() < lvl)):
                        continue
                    pools.append((lvl, name + ("H" if side < 0 else "L")))
            if "LOCAL" in levels:
                lc = [s for s in range(j - LOCAL_LOOKBACK, j - SWING) if sw[s]]
                if lc:
                    s0 = max(lc, key=lambda q: ext[q]) if side < 0 else min(lc, key=lambda q: ext[q])
                    after = ext[s0 + 1:j]
                    if not (after.size and ((after.max() > ext[s0]) if side < 0 else (after.min() < ext[s0]))):
                        pools.append((ext[s0], "LOCAL"))
            # 1. sweep: through the level, close back inside
            swept = [p for p in pools if (h[j] > p[0] and c[j] < p[0])] if side < 0 else \
                    [p for p in pools if (l[j] < p[0] and c[j] > p[0])]
            if not swept:
                continue
            if levels == LEVELS_V1:
                eq = [p for p in swept if p[1] == "EQ"]
                level, kind = (max(eq) if side < 0 else min(eq)) if eq else swept[0]
            else:   # the most outside pool that was swept
                level, kind = max(swept) if side < 0 else min(swept)
            # 3. displacement shape = the next candle
            rng = h[k] - l[k]
            if rng <= 0 or ((h[k] > h[j]) if side < 0 else (l[k] < l[j])):
                continue
            way = (c[k] < o[k] and c[k] - l[k] <= DISP_CLOSE_ZONE * rng) if side < 0 else \
                  (c[k] > o[k] and h[k] - c[k] <= DISP_CLOSE_ZONE * rng)
            body_atr = abs(c[k] - o[k]) / a
            if not (way and body_atr >= body_min):
                continue
            # 4. entry on the pullback, stop beyond the sweep
            entry = (h[k] + l[k]) / 2
            stop = h[j] + STOP_BUF_ATR * a if side < 0 else l[j] - STOP_BUF_ATR * a
            risk = (stop - entry) * -side
            if not (MIN_RISK_ATR * a <= risk <= MAX_RISK_ATR * a):
                continue
            # order-flow facts (checks 2 and 3)
            agg = buy[k] + sell[k]
            opp = ((buy[k] if side < 0 else sell[k]) / agg) if agg > 0 else 1.0
            stacked = stacked_run(_slice(tr, t.iloc[k]), side)
            sw_tr = _slice(tr, t.iloc[j])
            ext_row = (sw_tr["price"] >= h[j] - 0.5) if side < 0 else (sw_tr["price"] <= l[j] + 0.5)
            out.append({
                "time": t.iloc[k] + pd.Timedelta(minutes=5), "side": side, "kind": kind, "level": float(level),
                "sweep_time": t.iloc[j], "disp_time": t.iloc[k], "sweep_ext": float(h[j] if side < 0 else l[j]),
                "sweep_delta": float(d[j]), "sweep_vol": float(v[j]), "sweep_close_red": bool(c[j] < o[j]),
                "absorb_against": bool((d[j] > 0 and c[j] < o[j]) if side < 0 else (d[j] < 0 and c[j] > o[j])),
                "flat_share": float(abs(d[j]) / v[j]) if v[j] > 0 else 1.0,
                "at_extreme_buy": float(sw_tr.loc[ext_row, "buy"].sum()),
                "at_extreme_sell": float(sw_tr.loc[ext_row, "sell"].sum()),
                "body_atr": round(float(body_atr), 3),
                "disp_opp_share": round(float(opp), 3), "disp_stacked": int(stacked),
                "entry": float(entry), "zone": (float(l[k] + 0.4 * rng), float(l[k] + 0.6 * rng)),
                "stop": float(stop), "risk": float(risk), "tp": float(entry + side * R_TARGET * risk),
                "atr": float(a), "hour": int(t.iloc[k].hour)})
    return out


def select(cands: list[dict], flow: bool = True, body: float = DISP_BODY_ATR, opp: float = ONE_SIDED_OPP,
           stack: int = STACK_ROWS, flat: float = ABSORB_FLAT) -> list[dict]:
    """Apply checks 2 and 3 (flow) with the given settings to find_candidates() output."""
    out = []
    for s in cands:
        if s["body_atr"] < body:
            continue
        if flow:
            if not (s["absorb_against"] or s["flat_share"] <= flat):
                continue
            if not (s["disp_opp_share"] <= opp or s["disp_stacked"] >= stack):
                continue
        out.append(s)
    return out


def find_signals(bars: pd.DataFrame, tr: pd.DataFrame, start=None, end=None, levels=LEVELS_V1,
                 require_flow: bool = True) -> list[dict]:
    """All 4-check signals whose displacement candle closes inside [start, end)."""
    return select(find_candidates(bars, tr, start, end, levels), flow=require_flow)


def describe(s: dict) -> str:
    """The signal in the slide's own words (times UTC)."""
    up = s["side"] > 0
    hl = "LOW" if up else "HIGH"
    names = {"EQ": f"THE EQUAL {hl}S", "PDH": "YESTERDAY'S HIGH", "PDL": "YESTERDAY'S LOW",
             "ASIAH": "THE ASIA HIGH", "ASIAL": "THE ASIA LOW", "LONDONH": "THE LONDON HIGH",
             "LONDONL": "THE LONDON LOW", "LOCAL": f"THE 2-HOUR SWING {hl}"}
    lvl = names.get(s["kind"], f"THE {(s['sweep_time'] - pd.Timedelta(minutes=5)):%H:%M} {hl}")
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


def simulate(signals: list[dict], m1: pd.DataFrame, r_target: float = R_TARGET, slip_ticks: float = 0.0) -> pd.DataFrame:
    """Limit fill on the bid/ask (a sell fills when the bid reaches the entry, exits on the ask).
    slip_ticks = stress test: that many extra ticks lost on every entry and again on every stop exit."""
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
        if slip_ticks:
            r -= slip_ticks * TICK * (2 if kind == "SL" else 1) / risk
        busy = tm[ex]
        res_rows.append({**{k: s[k] for k in ("time", "side", "kind", "entry", "stop", "risk", "hour", "atr")},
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
