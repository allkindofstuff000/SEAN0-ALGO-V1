"""Which liquidity pools are worth trading? A 10-year study on OANDA gold (for SEAN SCHOOL levels 131-132).

Question from the owner (2026-12-17): which buy-side / sell-side liquidity gets hunted and pays the best RR:
small-timeframe swings, session highs/lows (Asia, London), previous day / week / month highs and lows, and does
premium / discount location matter?

Method (mid prices, OANDA XAU_USD M5 2016-11 .. 2026-12, research/crt/data):
- Pools: M15 swing (3/3 fractal, live 1 day), H1 swing (3/3, live 3 days), Asia high/low (23:00-07:00 UTC, live
  07:00-21:00), London high/low (07:00-12:00 UTC, live 12:00-21:00), PDH/PDL (live the next day), PWH/PWL (next week),
  PMH/PML (next month). A pool counts from the first M15 candle after it is formed; already-gapped pools are skipped.
- Event = the first M15 candle that trades beyond a pool. If several pools are taken by the same candle, the event is
  filed under the BIGGEST one (month > week > day > London > Asia > H1 > M15), so "M15 swing" = only a small pool taken.
- Sweep = an M15 close back inside within 4 candles (1 hour) of the first take; else "break" (accepted beyond).
- Fade trade on a sweep: entry at that close, stop = the sweep extreme + max(spread, 5% of M15 ATR), walked forward on
  M5 (stop checked first inside a candle). Max run in R before the stop within 24 h and 72 h of market bars.
  Fixed-target results: +T if T R is reached first, -1 if stopped, else closed at the horizon. Spread cost (ask-bid at
  entry) is taken off every trade in R.
- Opposite target: the other side of the same range (Asia low after an Asia-high sweep, PDL after PDH, ...).
- Location: entry inside the last 20 completed days' range (premium = upper half) and the previous day's range.
Run: .venv-mt5/Scripts/python.exe research/liquidity_rank/study.py   (writes out/events.pkl + prints the tables)
"""
from __future__ import annotations

import os
import sys

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "..", "crt", "data")
OUT = os.path.join(HERE, "out")
os.makedirs(OUT, exist_ok=True)

RANK = {"M15 swing": 1, "H1 swing": 2, "Asia": 3, "London": 4, "Day": 5, "Week": 6, "Month": 7}


def load(tf: str) -> pd.DataFrame:
    d = pd.read_pickle(os.path.join(DATA, f"XAU_USD_{tf}.pkl.gz"))
    d = d.sort_values("time").reset_index(drop=True)
    return d


def resample(m5: pd.DataFrame, rule: str) -> pd.DataFrame:
    g = m5.set_index("time").resample(rule, label="left", closed="left")
    out = pd.DataFrame({
        "o": g["o"].first(), "h": g["h"].max(), "l": g["l"].min(), "c": g["c"].last(),
        "bc": g["bc"].last(), "ac": g["ac"].last(),
    }).dropna().reset_index()
    return out


def atr(df: pd.DataFrame, n: int = 14) -> np.ndarray:
    pc = df["c"].shift(1)
    tr = np.maximum(df["h"] - df["l"], np.maximum((df["h"] - pc).abs(), (df["l"] - pc).abs()))
    return tr.rolling(n, min_periods=1).mean().to_numpy()


def fractals(df: pd.DataFrame, k: int = 3):
    h, l = df["h"].to_numpy(), df["l"].to_numpy()
    n = len(df)
    hi, lo = [], []
    for i in range(k, n - k):
        if h[i] > h[i - k:i].max() and h[i] > h[i + 1:i + k + 1].max():
            hi.append(i)
        if l[i] < l[i - k:i].min() and l[i] < l[i + 1:i + k + 1].min():
            lo.append(i)
    return hi, lo


def main() -> None:
    m5 = load("M5")
    D, W, M = load("D"), load("W"), load("M")
    m15 = resample(m5, "15min")
    h1 = resample(m5, "1h")
    t15 = m15["time"].to_numpy()
    H15, L15, C15 = m15["h"].to_numpy(), m15["l"].to_numpy(), m15["c"].to_numpy()
    SPR15 = (m15["ac"] - m15["bc"]).clip(lower=0.05).to_numpy()
    ATR15 = atr(m15)
    t5 = m5["time"].to_numpy()
    H5, L5, C5 = m5["h"].to_numpy(), m5["l"].to_numpy(), m5["c"].to_numpy()

    pools = []  # (type, side, level, opp, active_from, active_to)  times = numpy datetime64

    def add(kind, level_hi, level_lo, t0, t1):
        pools.append((kind, "BSL", level_hi, level_lo, t0, t1))
        pools.append((kind, "SSL", level_lo, level_hi, t0, t1))

    # Day / week / month (OANDA candles aligned to 17:00 New York)
    for frame, kind in ((D, "Day"), (W, "Week"), (M, "Month")):
        tt = frame["time"].to_numpy()
        for i in range(1, len(frame)):
            t0 = tt[i]
            t1 = tt[i + 1] if i + 1 < len(frame) else t0 + np.timedelta64(31, "D")
            add(kind, frame["h"].iat[i - 1], frame["l"].iat[i - 1], t0, t1)
    # Sessions (UTC): Asia 23:00-07:00, London 07:00-12:00; live until 21:00 UTC
    days = pd.to_datetime(m5["time"]).dt.normalize().unique()
    m5i = m5.set_index("time")
    for day in days:
        day = pd.Timestamp(day)
        if day.weekday() >= 5:
            continue
        a = m5i.loc[day - pd.Timedelta(hours=1): day + pd.Timedelta(hours=6, minutes=55)]
        if len(a) >= 48:
            add("Asia", a["h"].max(), a["l"].min(), np.datetime64(day + pd.Timedelta(hours=7)),
                np.datetime64(day + pd.Timedelta(hours=21)))
        lo = m5i.loc[day + pd.Timedelta(hours=7): day + pd.Timedelta(hours=11, minutes=55)]
        if len(lo) >= 48:
            add("London", lo["h"].max(), lo["l"].min(), np.datetime64(day + pd.Timedelta(hours=12)),
                np.datetime64(day + pd.Timedelta(hours=21)))
    # Swings (3/3 fractal), opposite = the last confirmed opposite swing before confirmation
    for frame, kind, k, life in ((m15, "M15 swing", 3, np.timedelta64(1, "D")), (h1, "H1 swing", 3, np.timedelta64(3, "D"))):
        hi, lo = fractals(frame, k)
        tt = frame["time"].to_numpy()
        step = tt[1] - tt[0]
        his = sorted(hi)
        los = sorted(lo)
        conf_hi = [(tt[i] + step * (k + 1), frame["h"].iat[i]) for i in his]
        conf_lo = [(tt[i] + step * (k + 1), frame["l"].iat[i]) for i in los]
        lo_times = np.array([c[0] for c in conf_lo])
        hi_times = np.array([c[0] for c in conf_hi])
        for tc, lvl in conf_hi:
            j = np.searchsorted(lo_times, tc, "right") - 1
            opp = conf_lo[j][1] if j >= 0 else np.nan
            pools.append((kind, "BSL", lvl, opp, tc, tc + life))
        for tc, lvl in conf_lo:
            j = np.searchsorted(hi_times, tc, "right") - 1
            opp = conf_hi[j][1] if j >= 0 else np.nan
            pools.append((kind, "SSL", lvl, opp, tc, tc + life))
    print(f"pools: {len(pools):,}", file=sys.stderr)

    # First take of each pool on M15
    takes = {}  # (bar, side) -> best pool
    gapped = 0
    for kind, side, lvl, opp, a0, a1 in pools:
        i0 = np.searchsorted(t15, a0, "left")
        i1 = np.searchsorted(t15, a1, "left")
        if i1 - i0 < 1:
            continue
        if side == "BSL":
            if m15["o"].iat[i0] > lvl:
                gapped += 1
                continue
            hit = np.nonzero(H15[i0:i1] > lvl)[0]
        else:
            if m15["o"].iat[i0] < lvl:
                gapped += 1
                continue
            hit = np.nonzero(L15[i0:i1] < lvl)[0]
        if not len(hit):
            continue
        k = i0 + hit[0]
        key = (k, side)
        cur = takes.get(key)
        if cur is None or RANK[kind] > RANK[cur[0]] or (RANK[kind] == RANK[cur[0]] and (
                (side == "BSL" and lvl > cur[1]) or (side == "SSL" and lvl < cur[1]))):
            takes[key] = (kind, lvl, opp)
    print(f"takes: {len(takes):,}  gapped pools skipped: {gapped:,}", file=sys.stderr)

    # 20-day range for premium / discount
    Dh, Dl, Dt = D["h"].to_numpy(), D["l"].to_numpy(), D["time"].to_numpy()

    rows = []
    for (k, side), (kind, lvl, opp) in takes.items():
        # sweep = close back inside within 4 candles
        j = None
        for q in range(k, min(k + 4, len(m15))):
            if (side == "BSL" and C15[q] < lvl) or (side == "SSL" and C15[q] > lvl):
                j = q
                break
        t_take = pd.Timestamp(t15[k])
        hour = t_take.hour
        sess = "Asia" if (hour >= 23 or hour < 7) else "London" if hour < 12 else "New York" if hour < 21 else "Break"
        di = np.searchsorted(Dt, t15[k], "right") - 1  # current day index
        rng20 = (Dl[max(0, di - 20):di].min(), Dh[max(0, di - 20):di].max()) if di >= 20 else (np.nan, np.nan)
        pd_rng = (Dl[di - 1], Dh[di - 1]) if di >= 1 else (np.nan, np.nan)
        base = dict(time=t_take, kind=kind, side=side, level=lvl, opp=opp, session=sess, year=t_take.year)
        if j is None:
            rows.append(dict(base, sweep=False))
            continue
        ext = H15[k:j + 1].max() if side == "BSL" else L15[k:j + 1].min()
        entry = C15[j]
        spr = SPR15[j]
        buf = max(spr, 0.05 * ATR15[j])
        stop = ext + buf if side == "BSL" else ext - buf
        risk = abs(stop - entry)
        if risk <= 0:
            continue
        # walk M5 after the confirm candle closes
        s = np.searchsorted(t5, t15[j] + np.timedelta64(15, "m"), "left")
        res = {}
        for hz_name, hz in (("24h", 288), ("72h", 864)):
            e = min(s + hz, len(m5))
            hh, ll, cc = H5[s:e], L5[s:e], C5[s:e]
            if side == "BSL":
                stop_hit = np.nonzero(hh >= stop)[0]
                fav = (entry - ll) / risk
            else:
                stop_hit = np.nonzero(ll <= stop)[0]
                fav = (hh - entry) / risk
            si = stop_hit[0] if len(stop_hit) else len(hh)
            # max run before the stop candle (stop counted first inside a candle)
            mfe = fav[:si].max() if si > 0 else 0.0
            end_r = ((entry - cc[-1]) / risk if side == "BSL" else (cc[-1] - entry) / risk) if len(cc) else 0.0
            res[hz_name] = (mfe, si < len(hh), end_r, fav, si)
        mfe24, stopped24, end24, fav24, si24 = res["24h"]
        mfe72, stopped72, end72, fav72, si72 = res["72h"]

        def fixed(T, fav, si, stopped, end_r):
            reach = np.nonzero(fav[:si] >= T)[0]
            if len(reach):
                return float(T)
            return -1.0 if stopped else float(min(end_r, T))

        cost = spr / risk
        out = dict(base, sweep=True, entry=entry, stop=stop, ext=ext, risk=risk, spread=spr, cost_r=cost,
                   take_to_confirm=j - k, mfe24=mfe24, mfe72=mfe72, stopped24=stopped24, stopped72=stopped72)
        for T in (1, 2, 3, 5):
            out[f"r{T}_24"] = fixed(T, fav24, si24, stopped24, end24) - cost
            out[f"r{T}_72"] = fixed(T, fav72, si72, stopped72, end72) - cost
        # opposite pool target (72 h)
        if np.isfinite(opp) and ((side == "BSL" and opp < entry) or (side == "SSL" and opp > entry)):
            rr_opp = abs(entry - opp) / risk
            out["rr_opp"] = rr_opp
            out["opp_hit72"] = bool(len(np.nonzero(fav72[:si72] >= rr_opp)[0]))
            out["r_opp_72"] = (rr_opp if out["opp_hit72"] else (-1.0 if stopped72 else min(end72, rr_opp))) - cost
        # location
        if side == "BSL":
            loc20 = (entry - rng20[0]) / (rng20[1] - rng20[0]) if np.isfinite(rng20[0]) else np.nan
            locpd = (entry - pd_rng[0]) / (pd_rng[1] - pd_rng[0]) if np.isfinite(pd_rng[0]) else np.nan
        else:
            loc20 = (entry - rng20[0]) / (rng20[1] - rng20[0]) if np.isfinite(rng20[0]) else np.nan
            locpd = (entry - pd_rng[0]) / (pd_rng[1] - pd_rng[0]) if np.isfinite(pd_rng[0]) else np.nan
        out["loc20"], out["locpd"] = loc20, locpd
        rows.append(out)

    ev = pd.DataFrame(rows)
    ev.to_pickle(os.path.join(OUT, "events.pkl"))
    print(f"events: {len(ev):,}  sweeps: {int(ev['sweep'].sum()):,}", file=sys.stderr)


if __name__ == "__main__":
    main()
