"""Order-flow sweep model: the owner's 7-point checklist as exact, fixed rules (2026-12-10).

Source: two slides ("Two setups, one half hour" + "All seven, or no trade"). Rules fixed BEFORE testing:

  Bars: M5 signal bars built from M1. ATR = simple mean of the M5 true range over 14 bars.
  1. LEVEL FROM THE MAP   pools that were not taken yet:
       - equal highs / lows: two confirmed M5 swing points (2 bars each side) inside the last 4 hours whose
         prices are within 0.10 ATR of each other
       - previous day high / low (gold day starts 22:00 UTC, crypto 00:00 UTC)
       - Asia high / low (00-07 UTC, usable from 07:00), London high / low (07-12 UTC, usable from 12:00)
       variant LOCAL also adds the highest swing high / lowest swing low of the last 2 hours (internal liquidity)
  2. SWEEP                the bar trades through the pool and CLOSES back inside it (high > level, close < level)
  3. ABSORPTION / EXHAUSTION on the sweep bar:
       sell: (delta > 0 and red close)  or  |delta| <= 0.10 x volume   (buyers hit it but price fell / buyers ran out)
       buy:  (delta < 0 and green close) or |delta| <= 0.10 x volume
  4. DISPLACEMENT         the first of the next 3 bars that moves our way with body >= 1.0 ATR and closes in the
                          outer 30% of its range; with order flow it must also be one-sided:
                          |delta| / volume >= THETA in our direction ("one side almost missing").
                          THETA = 70th percentile of that ratio on all such bars in the calibration period.
                          The sweep extreme must not be broken before it.
  5. CVD                  agrees (sum of delta from the sweep bar to the displacement bar is our way) OR diverges our
                          way (sweep made the new price extreme while running CVD is weaker than at the pool's swing bar)
  6. NOT NEWS / NOT FORMING  skip if the sweep or displacement bar starts at 08:30, 10:00 or 14:00 New York time
                          (US data / FOMC minutes; no historical calendar). Only closed bars are used.
  7. ENTRY ON THE PULLBACK  limit at 50% of the displacement bar; stop beyond the sweep extreme + 0.05 ATR;
                          valid 30 min; cancelled if price reaches the target or the stop first. Risk must be
                          0.25-4 ATR. Target = R x risk (main 2R). Time exit after 2 hours. One trade at a time.

  Variants: FULL = all 7. PA = price action only (items 3, 5 and the delta part of 4 removed).
  Fills: gold on OANDA M1 bid/ask (sell fills on bid, exits on ask; stop first when one M1 bar touches both).
  Crypto on Binance mid + 0.06% round-trip cost. Delta: crypto = REAL taker buy - taker sell volume;
  gold = PROXY (M1 tick volume x (close - open) / (high - low)), because no historical gold footprint exists.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

SWING = 2              # bars each side for a swing point
EQ_LOOKBACK = 48       # 4 h of M5 bars for equal highs / lows
LOCAL_LOOKBACK = 24    # 2 h for the LOCAL variant
EQ_TOL_ATR = 0.10
ABSORB_FLAT = 0.10
DISP_BARS = 3
DISP_BODY_ATR = 1.0
DISP_CLOSE_ZONE = 0.30
STOP_BUF_ATR = 0.05
ORDER_VALID_M1 = 30
MAX_HOLD_M1 = 120
MIN_RISK_ATR, MAX_RISK_ATR = 0.25, 4.0
NEWS_NY = {(8, 30), (10, 0), (14, 0)}


@dataclass
class Market:
    name: str
    m1: pd.DataFrame            # time, o, h, l, c, v, delta  (+ bo bh bl bc ao ah al ac for gold)
    day_offset_h: int           # trading day starts at 24 - offset UTC (gold 2 -> 22:00 UTC)
    cost_frac: float            # round-trip cost as a fraction of price (crypto); 0 for bid/ask data
    bidask: bool


def build_m5(m1: pd.DataFrame) -> pd.DataFrame:
    g = m1.set_index("time").resample("5min", label="left", closed="left")
    m5 = pd.DataFrame({"o": g["o"].first(), "h": g["h"].max(), "l": g["l"].min(), "c": g["c"].last(),
                       "v": g["v"].sum(), "delta": g["delta"].sum()}).dropna(subset=["o"])
    m5 = m5.reset_index()
    tr = np.maximum(m5.h - m5.l, np.maximum((m5.h - m5.c.shift()).abs(), (m5.l - m5.c.shift()).abs()))
    m5["atr"] = tr.rolling(14).mean()
    m5["cvd"] = m5["delta"].cumsum()
    return m5


def one_sided_ratio(m5: pd.DataFrame) -> np.ndarray:
    """|delta|/volume in the bar's own direction for displacement-shaped bars (for THETA calibration)."""
    body = (m5.c - m5.o).abs()
    rng = (m5.h - m5.l).replace(0, np.nan)
    down = (m5.c < m5.o) & ((m5.c - m5.l) <= DISP_CLOSE_ZONE * rng)
    up = (m5.c > m5.o) & ((m5.h - m5.c) <= DISP_CLOSE_ZONE * rng)
    ok = (body >= DISP_BODY_ATR * m5.atr) & (down | up) & (m5.v > 0)
    sgn = np.where(m5.c > m5.o, 1.0, -1.0)
    r = (m5.delta * sgn / m5.v.replace(0, np.nan))[ok]
    return r.dropna().to_numpy()


def _ny_hm(times: pd.Series) -> list[tuple[int, int]]:
    ny = times.dt.tz_localize("UTC").dt.tz_convert("America/New_York")
    return list(zip(ny.dt.hour, ny.dt.minute))


def find_setups(mk: Market, m5: pd.DataFrame, local: bool, start: pd.Timestamp, end: pd.Timestamp) -> list[dict]:
    """Every price-action setup (items 1, 2, 4-shape, 6, 7) with the order-flow checks recorded as flags
    (absorb = item 3, flow = one-sided ratio of the displacement bar for item 4, cvd_ok = item 5)."""
    t = m5["time"]
    o, h, l, c = (m5[k].to_numpy() for k in ("o", "h", "l", "c"))
    v, d, atr, cvd = (m5[k].to_numpy() for k in ("v", "delta", "atr", "cvd"))
    n = len(m5)
    hm = _ny_hm(t)
    news = np.array([x in NEWS_NY for x in hm])
    hour = t.dt.hour.to_numpy()
    day = (t + pd.Timedelta(hours=mk.day_offset_h)).dt.floor("D").to_numpy()
    cal = t.dt.floor("D").to_numpy()

    # confirmed swing points (index s usable from bar s + SWING + 1)
    sh = np.zeros(n, bool)
    sl = np.zeros(n, bool)
    for s in range(SWING, n - SWING):
        if h[s] > h[s - SWING:s].max() and h[s] >= h[s + 1:s + SWING + 1].max():
            sh[s] = True
        if l[s] < l[s - SWING:s].min() and l[s] <= l[s + 1:s + SWING + 1].min():
            sl[s] = True

    # previous-day and session extremes (+ the bar where they were made)
    dfp = pd.DataFrame({"day": day, "h": h, "l": l, "i": np.arange(n)})
    dh = dfp.groupby("day")["h"].agg(["max", "idxmax"])
    dl = dfp.groupby("day")["l"].agg(["min", "idxmin"])
    days = list(dh.index)
    prev_of = {days[i]: days[i - 1] for i in range(1, len(days))}

    def sess(lo_h, hi_h):
        m = (hour >= lo_h) & (hour < hi_h)
        g = pd.DataFrame({"cal": cal[m], "h": h[m], "l": l[m], "i": np.arange(n)[m]}, index=np.arange(n)[m])
        return (g.groupby("cal")["h"].agg(["max", "idxmax"]), g.groupby("cal")["l"].agg(["min", "idxmin"]),
                g.groupby("cal")["i"].max())

    asia = sess(0, 7)
    lond = sess(7, 12)

    ser_h = pd.Series(h)
    ser_l = pd.Series(l)
    day_hi_before = ser_h.groupby(day).cummax().groupby(day).shift(1).to_numpy()
    day_lo_before = ser_l.groupby(day).cummin().groupby(day).shift(1).to_numpy()
    first_i = int(np.searchsorted(t.to_numpy(), np.datetime64(start)))
    last_i = int(np.searchsorted(t.to_numpy(), np.datetime64(end)))
    setups = []
    for j in range(max(first_i, EQ_LOOKBACK + 20), min(last_i, n - DISP_BARS - 1)):
        a = atr[j]
        if not np.isfinite(a) or a <= 0:
            continue
        for side in (-1, 1):                       # -1 = sell at a high pool, +1 = buy at a low pool
            ext = h if side < 0 else l
            # pools that this bar sweeps: (level, pool bar index, kind)
            pools = []
            sw = sh if side < 0 else sl
            cand = [s for s in range(j - EQ_LOOKBACK, j - SWING) if sw[s]]
            tol = EQ_TOL_ATR * a
            for x in range(len(cand)):
                for y in range(x + 1, len(cand)):
                    s1, s2 = cand[x], cand[y]
                    if abs(ext[s1] - ext[s2]) > tol:
                        continue
                    lvl = max(ext[s1], ext[s2]) if side < 0 else min(ext[s1], ext[s2])
                    between = ext[s1 + 1:j]
                    if between.size and ((between.max() > lvl) if side < 0 else (between.min() < lvl)):
                        continue
                    pools.append((lvl, s2, "EQH" if side < 0 else "EQL"))
            dj = day[j]
            if dj in prev_of:
                pd_ = prev_of[dj]
                if side < 0:
                    lvl, si = dh.loc[pd_, "max"], int(dh.loc[pd_, "idxmax"])
                else:
                    lvl, si = dl.loc[pd_, "min"], int(dl.loc[pd_, "idxmin"])
                before = day_hi_before[j] if side < 0 else day_lo_before[j]
                if not np.isfinite(before) or ((before <= lvl) if side < 0 else (before >= lvl)):
                    pools.append((lvl, si, "PDH" if side < 0 else "PDL"))
            cj = cal[j]
            for (gh, gl, gend), ready_h, name in ((asia, 7, "ASIA"), (lond, 12, "LONDON")):
                if hour[j] < ready_h or cj not in gend.index:
                    continue
                if side < 0:
                    lvl, si = gh.loc[cj, "max"], int(gh.loc[cj, "idxmax"])
                else:
                    lvl, si = gl.loc[cj, "min"], int(gl.loc[cj, "idxmin"])
                after = ext[int(gend.loc[cj]) + 1:j]
                if after.size and ((after.max() > lvl) if side < 0 else (after.min() < lvl)):
                    continue
                pools.append((lvl, si, name + ("H" if side < 0 else "L")))
            if local:
                lc = [s for s in range(j - LOCAL_LOOKBACK, j - SWING) if sw[s]]
                if lc:
                    s = max(lc, key=lambda q: ext[q]) if side < 0 else min(lc, key=lambda q: ext[q])
                    after = ext[s + 1:j]
                    if not (after.size and ((after.max() > ext[s]) if side < 0 else (after.min() < ext[s]))):
                        pools.append((ext[s], s, "LOCAL"))
            # 2. sweep: through the level, close back inside
            swept = [p for p in pools if (h[j] > p[0] and c[j] < p[0]) if side < 0] if side < 0 else \
                    [p for p in pools if (l[j] < p[0] and c[j] > p[0])]
            if not swept:
                continue
            pool = max(swept, key=lambda p: p[0]) if side < 0 else min(swept, key=lambda p: p[0])
            # 6. news (sweep bar)
            if news[j]:
                continue
            # 3. absorption / exhaustion (flag)
            flat = abs(d[j]) <= ABSORB_FLAT * v[j]
            absorb = bool(flat or ((d[j] > 0 and c[j] < o[j]) if side < 0 else (d[j] < 0 and c[j] > o[j])))
            # 4. displacement
            k = None
            for q in range(j + 1, j + 1 + DISP_BARS):
                if (side < 0 and h[q] > h[j]) or (side > 0 and l[q] < l[j]):
                    break                               # sweep extreme broken first
                rng = h[q] - l[q]
                if rng <= 0:
                    continue
                way = (c[q] < o[q] and c[q] - l[q] <= DISP_CLOSE_ZONE * rng) if side < 0 else \
                      (c[q] > o[q] and h[q] - c[q] <= DISP_CLOSE_ZONE * rng)
                if way and abs(c[q] - o[q]) >= DISP_BODY_ATR * a:
                    k = q
                    break
            if k is None or news[k]:
                continue
            flow = float((d[k] * side) / v[k]) if v[k] > 0 else -1.0      # item 4 one-sidedness
            agree = d[j:k + 1].sum() * side > 0                              # 5. CVD agrees ...
            diverge = (cvd[j] < cvd[pool[1]]) if side < 0 else (cvd[j] > cvd[pool[1]])   # ... or diverges our way
            # 7. entry on the pullback
            entry = (h[k] + l[k]) / 2
            stop = h[j] + STOP_BUF_ATR * a if side < 0 else l[j] - STOP_BUF_ATR * a
            risk = (stop - entry) * -side
            if not (MIN_RISK_ATR * a <= risk <= MAX_RISK_ATR * a):
                continue
            setups.append({"j": j, "k": k, "time": t.iloc[k] + pd.Timedelta(minutes=5), "side": side,
                           "entry": entry, "stop": stop, "risk": risk, "pool": pool[2], "level": float(pool[0]), "atr": a,
                           "hour": int(hour[k]), "absorb": absorb, "flow": flow,
                           "cvd_ok": bool(agree or diverge)})
    return setups


def simulate(mk: Market, setups: list[dict], r_target: float) -> pd.DataFrame:
    m1 = mk.m1
    tm = m1["time"].to_numpy()
    if mk.bidask:
        bh, bl, bc = (m1[k].to_numpy() for k in ("bh", "bl", "bc"))
        ah, al, ac = (m1[k].to_numpy() for k in ("ah", "al", "ac"))
    else:
        bh = ah = m1["h"].to_numpy()
        bl = al = m1["l"].to_numpy()
        bc = ac = m1["c"].to_numpy()
    out, busy_until = [], np.datetime64("1970-01-01")
    for s in setups:
        t0 = np.datetime64(s["time"])
        if t0 < busy_until:
            continue
        i0 = int(np.searchsorted(tm, t0))
        side, entry, stop = s["side"], s["entry"], s["stop"]
        tp = entry + side * r_target * s["risk"]
        fill = None
        for i in range(i0, min(i0 + ORDER_VALID_M1, len(tm))):
            if side < 0:
                if ah[i] >= stop or al[i] <= tp:     # stop or target reached before the fill: cancel
                    if not (bh[i] >= entry):
                        break
                if bh[i] >= entry:
                    fill = i
                    break
            else:
                if bl[i] <= stop or bh[i] >= tp:
                    if not (al[i] <= entry):
                        break
                if al[i] <= entry:
                    fill = i
                    break
        if fill is None:
            busy_until = tm[min(i0 + ORDER_VALID_M1, len(tm) - 1)]
            continue
        res, ex_i = None, None
        for i in range(fill, min(fill + MAX_HOLD_M1, len(tm))):
            if side < 0:
                if ah[i] >= stop:
                    res, ex_i = -1.0, i
                    break
                if i > fill and al[i] <= tp:
                    res, ex_i = r_target, i
                    break
            else:
                if bl[i] <= stop:
                    res, ex_i = -1.0, i
                    break
                if i > fill and bh[i] >= tp:
                    res, ex_i = r_target, i
                    break
        if res is None:
            ex_i = min(fill + MAX_HOLD_M1, len(tm)) - 1
            px = ac[ex_i] if side < 0 else bc[ex_i]
            res = (px - entry) * side / s["risk"]
            kind = "TIME"
        else:
            kind = "TP" if res > 0 else "SL"
        res -= mk.cost_frac * entry / s["risk"]
        busy_until = tm[ex_i]
        out.append({**{k: s[k] for k in ("time", "side", "entry", "stop", "risk", "pool", "hour", "atr")},
                    "tp": tp, "r": res, "exit": kind, "exit_time": pd.Timestamp(tm[ex_i])})
    return pd.DataFrame(out)


def metrics(tr: pd.DataFrame) -> dict:
    if tr.empty:
        return {"n": 0}
    r = tr["r"].to_numpy()
    cum = np.cumsum(r)
    gp, gl = r[r > 0].sum(), -r[r < 0].sum()
    return {"n": int(len(r)), "win": round(100 * float((r > 0).mean()), 1), "sumR": round(float(r.sum()), 1),
            "avgR": round(float(r.mean()), 3), "pf": round(float(gp / gl), 2) if gl else None,
            "ddR": round(float((cum - np.maximum.accumulate(cum)).min()), 1)}
