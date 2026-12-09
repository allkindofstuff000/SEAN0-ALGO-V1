"""The 7-point order-flow sweep model on REAL COMEX gold trades (Databento TBBO, GC front contract).

No proxies:
  - delta / CVD   = aggressive buy volume (side B, trades at the ask) - aggressive sell volume (side A, at the bid),
                    trades with no side (N, ~2.7%) count in volume only
  - fills         = the real best bid / ask in force at each trade (sell limit fills when the bid reaches it, ...)
  - cost          = $5 commission per contract round trip ($0.05/oz); spread is already in the bid/ask fills
  - roll          = GCZ6 -> GCG7 at 2026-11-27 00:00 UTC; older prices shifted by the gap so the chart is continuous
Footprint rules (fixed before running, the ones given to the owner on 2026-12-10):
  3. ABSORPTION   aggressive volume WITH the sweep traded beyond the level >= 25% of the sweep bar's volume, and the
                  bar closes back inside (buyers lifted above the high and got soaked up)
     EXHAUSTION   the 2 outermost $0.50 price rows of the sweep bar hold <= 5% of its volume
     item 3 passes on absorption OR exhaustion
  4. ONE-SIDED    in the displacement bar the opposite side is <= 30% of aggressive volume
  5. CVD          agrees or diverges our way (model.py, on real delta)
  info only:      STACKED = 3+ consecutive $0.10 rows with our side >= 3x the other side (diagonal)
Everything else (map levels, sweep, displacement shape, news, entry / stop / target, fills) = model.py.
Usage: .venv-db/Scripts/python.exe run_real_gc.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
import model as M  # noqa: E402

RAWS = [HERE / "data" / "GC_tbbo_2026-06-05_2026-11-05.pkl.gz", HERE / "data" / "GC_tbbo_2026-11-05_2026-12-09.pkl.gz"]
TEST = (pd.Timestamp("2026-06-09 00:00"), pd.Timestamp("2026-12-09 13:30"))   # the 6 months
TARGETS = (1.0, 1.5, 2.0, 3.0)
ABS_BEYOND = 0.25
EXH_ROW, EXH_ROWS, EXH_MAX = 0.50, 2, 0.05
ONE_SIDED_OPP = 0.30
STACK_ROWS, STACK_X, TICK = 3, 3.0, 0.10
COMMISSION_PER_OZ = 0.05


def load_trades() -> pd.DataFrame:
    df = pd.concat([pd.read_pickle(f) for f in RAWS if f.exists()], ignore_index=True)
    df = df.sort_values("ts_event", kind="stable").drop_duplicates(["ts_event", "price", "size", "side"]).reset_index(drop=True)
    df["time"] = df["ts_event"].dt.tz_convert("UTC").dt.tz_localize(None)
    ids = df["instrument_id"].to_numpy()
    roll = np.flatnonzero(ids[1:] != ids[:-1]) + 1
    for i in roll:                                    # back-adjust the older contract(s)
        gap = df["price"].iat[i] - df["price"].iat[i - 1]
        for col in ("price", "bid_px_00", "ask_px_00"):
            df.loc[: i - 1, col] += gap
        print(f"roll at {df['time'].iat[i]}: older prices shifted by {gap:+.1f}")
    sz = df["size"].astype(float)
    df["buy"] = np.where(df["side"] == "B", sz, 0.0)
    df["sell"] = np.where(df["side"] == "A", sz, 0.0)
    df["sz"] = sz
    return df


def build_m1(df: pd.DataFrame) -> pd.DataFrame:
    g = df.set_index("time").resample("1min", label="left", closed="left")
    m1 = pd.DataFrame({
        "o": g["price"].first(), "h": g["price"].max(), "l": g["price"].min(), "c": g["price"].last(),
        "v": g["sz"].sum(), "delta": g["buy"].sum() - g["sell"].sum(),
        "bo": g["bid_px_00"].first(), "bh": g["bid_px_00"].max(), "bl": g["bid_px_00"].min(), "bc": g["bid_px_00"].last(),
        "ao": g["ask_px_00"].first(), "ah": g["ask_px_00"].max(), "al": g["ask_px_00"].min(), "ac": g["ask_px_00"].last(),
    }).dropna(subset=["o"]).reset_index()
    return m1


def bar_trades(df: pd.DataFrame, t0: pd.Timestamp) -> pd.DataFrame:
    a, b = np.searchsorted(df["time"].to_numpy(), [np.datetime64(t0), np.datetime64(t0 + pd.Timedelta(minutes=5))])
    return df.iloc[a:b]


def footprint_flags(df: pd.DataFrame, m5: pd.DataFrame, s: dict, level: float) -> dict:
    side = s["side"]                                   # -1 sell at a high, +1 buy at a low
    sw = bar_trades(df, m5["time"].iat[s["j"]])
    dp = bar_trades(df, m5["time"].iat[s["k"]])
    vol = sw["sz"].sum()
    # absorption: aggressive volume with the sweep, beyond the level
    if side < 0:
        beyond = sw.loc[sw["price"] > level, "buy"].sum()
    else:
        beyond = sw.loc[sw["price"] < level, "sell"].sum()
    abs_share = beyond / vol if vol else 0.0
    # exhaustion: outermost 2 rows of $0.50 at the sweep extreme
    rows = np.floor(sw["price"] / EXH_ROW) * EXH_ROW
    by_row = sw.groupby(rows)["sz"].sum().sort_index()
    ext_rows = by_row.iloc[-EXH_ROWS:] if side < 0 else by_row.iloc[:EXH_ROWS]
    exh_share = ext_rows.sum() / vol if vol else 1.0
    # one-sided displacement
    b, a_ = dp["buy"].sum(), dp["sell"].sum()
    opp = (b if side < 0 else a_) / (b + a_) if (b + a_) else 1.0
    # stacked imbalance in the displacement bar (diagonal, $0.10 rows)
    tick = np.round(dp["price"] / TICK).astype(int)
    bv = dp.groupby(tick)["buy"].sum()
    sv = dp.groupby(tick)["sell"].sum()
    idx = range(int(tick.min()), int(tick.max()) + 1) if len(tick) else range(0)
    run = best = 0
    for p in idx:
        if side < 0:      # sell imbalance: sell at p vs buy at p+1
            ours, other = sv.get(p, 0.0), bv.get(p + 1, 0.0)
        else:             # buy imbalance: buy at p vs sell at p-1
            ours, other = bv.get(p, 0.0), sv.get(p - 1, 0.0)
        hit = ours > 0 and ours >= STACK_X * max(other, 1e-9) if other > 0 else ours >= STACK_X
        run = run + 1 if hit else 0
        best = max(best, run)
    return {"abs_share": round(float(abs_share), 3), "exh_share": round(float(exh_share), 3),
            "opp_share": round(float(opp), 3), "stacked": int(best),
            "item3": bool(abs_share >= ABS_BEYOND or exh_share <= EXH_MAX),
            "item4": bool(opp <= ONE_SIDED_OPP)}


def main():
    df = load_trades()
    m1 = build_m1(df)
    m5 = M.build_m5(m1)
    mk = M.Market("GC", m1, day_offset_h=1, cost_frac=COMMISSION_PER_OZ / float(m1["c"].median()), bidask=True)
    print(f"M1 bars {len(m1):,}  M5 bars {len(m5):,}  test {TEST[0]} -> {TEST[1]}")
    out = {"variants": {}, "trades": {}}
    for local in (False, True):
        setups = M.find_setups(mk, m5, local, *TEST)
        out_setups = setups
        for s in out_setups:
            s.update(footprint_flags(df, m5, s, s["level"]))
        full = [s for s in out_setups if s["item3"] and s["item4"] and s["cvd_ok"]]
        # SLIDE = the slide's own words: absorption "delta +126 and a red close" / "delta -1 at a new low"
        # (model.py absorb flag on real delta) and displacement "zero buyers" OR "stacked buy imbalances"
        slide = [s for s in out_setups if s["absorb"] and (s["opp_share"] <= ONE_SIDED_OPP or s["stacked"] >= STACK_ROWS)
                 and s["cvd_ok"]]
        for vname, ss in (("PA", out_setups), ("FULL", full), ("SLIDE", slide)):
            for r in TARGETS:
                tr = M.simulate(mk, ss, r)
                key = f"{vname}_{'LOCAL' if local else 'MAP'}_{r:g}R"
                out["variants"][key] = {"setups": len(ss), **M.metrics(tr)}
                if r == 2.0:
                    flags = {s["time"]: s for s in ss}
                    rows = []
                    for _, x in tr.iterrows():
                        f = flags.get(x["time"], {})
                        rows.append({"time_utc": str(x["time"]), "dhaka": str(x["time"] + pd.Timedelta(hours=6)),
                                     "side": "BUY" if x["side"] > 0 else "SELL", "pool": x["pool"],
                                     "entry": round(x["entry"], 1), "sl": round(x["stop"], 1), "tp": round(x["tp"], 1),
                                     "r": round(x["r"], 2), "exit": x["exit"],
                                     **{k: f.get(k) for k in ("abs_share", "exh_share", "opp_share", "stacked",
                                                              "item3", "item4", "cvd_ok")}})
                    out["trades"][key] = rows
                    if vname == "SLIDE" and not tr.empty:
                        t = tr.copy(); t["month"] = t.time.dt.strftime("%Y-%m")
                        t["sess"] = pd.cut(t.hour, [-1, 6, 11, 20, 24], labels=["ASIA 00-07", "LONDON 07-12", "NY 12-21", "LATE 21-24"])
                        mid = TEST[0] + (TEST[1] - TEST[0]) / 2
                        out[f"breakdown_{key}"] = {
                            "first_3m": M.metrics(t[t.time < mid]), "last_3m": M.metrics(t[t.time >= mid]),
                            "month": {k: M.metrics(g) for k, g in t.groupby("month")},
                            "pool": {k: M.metrics(g) for k, g in t.groupby("pool")},
                            "side": {("BUY" if k > 0 else "SELL"): M.metrics(g) for k, g in t.groupby("side")},
                            "session": {str(k): M.metrics(g) for k, g in t.groupby("sess", observed=True)},
                            "exits": t["exit"].value_counts().to_dict()}
        # how often each footprint item passes among PA setups
        if out_setups:
            out[f"pass_rates_{'LOCAL' if local else 'MAP'}"] = {
                "setups": len(out_setups),
                "item3": int(sum(s["item3"] for s in out_setups)), "item4": int(sum(s["item4"] for s in out_setups)),
                "cvd": int(sum(s["cvd_ok"] for s in out_setups)), "all": len(full), "slide": len(slide)}
    (HERE / "out").mkdir(exist_ok=True)
    (HERE / "out" / "real_gc_6months.json").write_text(json.dumps(out, indent=1, default=str), encoding="utf-8")
    for k, v in out["variants"].items():
        print(f"{k:16s} {v}")
    for k in ("pass_rates_MAP", "pass_rates_LOCAL"):
        print(k, out.get(k))
    for k in [x for x in out if x.startswith("breakdown_")]:
        print("BREAKDOWN " + k, json.dumps(out[k], indent=None))
    for key in ("SLIDE_MAP_2R", "SLIDE_LOCAL_2R"):
        print(f"\n--- {key}")
        for r in out["trades"].get(key, []):
            print(r)


if __name__ == "__main__":
    main()
