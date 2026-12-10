"""2-year OUT-OF-SAMPLE validation of the 4-check order-flow sweep (strategies/orderflow_sweep/engine.py).

Rules and pass marks were LOCKED on 2026-12-10, before the new data was downloaded:
  V1      = 4 checks, sweep of the previous candle's high/low or equal highs/lows (the slide).
  V2      = 4 checks, sweep of a map level only (equal H/L, previous CME day H/L, Asia H/L, London H/L,
            2-hour swing) - the MAIN version.
  Control = the same sweeps with no order-flow checks (price action only).
  Pass marks for V2 at 2R on the 2 new years (2024-06-05 -> 2026-06-05), after commission:
      avg >= +0.15R a trade, PF >= 1.20, both years positive, >= 5 of 8 quarters positive, max drawdown above -15R.
Data: REAL GC trades with the aggressor side (Databento trades), plus the earlier 6 months of TBBO.
Fills: strict trade-based rule on every period (engine.build_m1_trades); the 6 months also show the bid/ask fills.

Usage (two steps, the first one per data file so memory stays small):
  .venv-db/Scripts/python.exe validate_2y.py build Y1|Y2|H
  .venv-db/Scripts/python.exe validate_2y.py report
"""
from __future__ import annotations

import gc
import json
import pickle
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
from strategies.orderflow_sweep import engine as E  # noqa: E402

DATA, OUT = HERE / "data", HERE / "out"
PERIODS = {
    "Y1": (["GC_trades_2024-06-05_2025-06-05.pkl.gz"], "2024-06-09", "2025-06-05"),
    "Y2": (["GC_trades_2025-06-05_2026-06-05.pkl.gz"], "2025-06-09", "2026-06-05"),
    "H": (["GC_tbbo_2026-06-05_2026-11-05.pkl.gz", "GC_tbbo_2026-11-05_2026-12-09.pkl.gz"],
          "2026-06-09", "2026-12-09 13:30"),
}
VERSIONS = {"V1": E.LEVELS_V1, "V2": E.LEVELS_MAP}
SLIDE = dict(high=3755.6, low=3734.7, stop_low=3730.3)


def build(name: str) -> None:
    files, start, end = PERIODS[name]
    raw = pd.concat([pd.read_pickle(DATA / f) for f in files], ignore_index=True)
    raw = raw.drop_duplicates(["ts_event", "price", "size", "side"])
    tr = E.prepare_trades(raw)
    has_quotes = "bid_px_00" in raw
    synth = None
    del raw
    gc.collect()
    bars = E.build_bars(tr)
    m1 = E.build_m1_trades(tr)                                     # main: strict trade-based fills, every period
    m1_syn = E.build_m1_bidask(tr) if has_quotes else None         # 6 months only: the real TBBO bid/ask
    del synth
    gc.collect()
    print(f"{name}: trades {len(tr):,}  M5 {len(bars):,}  test {start} -> {end}", flush=True)
    cands = {}
    for v, lv in VERSIONS.items():
        cands[v] = E.find_candidates(bars, tr, pd.Timestamp(start), pd.Timestamp(end), levels=lv, body_min=0.8)
        print(f"  {v}: {len(cands[v])} candidates", flush=True)
    # the slide's own example: a 5-min high at 3,755.6 and equal lows at 3,734.7 within half an hour
    h, l, t = bars["h"].to_numpy(), bars["l"].to_numpy(), bars["time"]
    hits = []
    for i in np.where(np.abs(h - SLIDE["high"]) < 0.05)[0]:
        near = np.where(np.abs(l[max(0, i - 6):i + 8] - SLIDE["low"]) < 0.05)[0]
        if near.size:
            hits.append(str(t.iloc[i]))
    print(f"  slide example (high {SLIDE['high']} with low {SLIDE['low']} within 30 min): {hits[:10]}", flush=True)
    with open(OUT / f"val_{name}.pkl", "wb") as fh:
        pickle.dump({"cands": cands, "m1": m1, "m1_syn": m1_syn, "slide_hits": hits,
                     "bars_inst": bars[["time", "inst"]]}, fh)


def session(h: int) -> str:
    return "ASIA 00-07" if h < 7 else "LONDON 07-12" if h < 12 else "NY 12-21" if h < 21 else "LATE 21-24"


def run(p: dict, version: str, r: float = 2.0, flow: bool = True, slip: float = 0.0, synth: bool = False, **kw):
    sig = E.select(p["cands"][version], flow=flow, **kw)
    m1 = p["m1_syn"] if (synth and p["m1_syn"] is not None) else p["m1"]
    return E.simulate(sig, m1, r, slip_ticks=slip), len(sig)


def both(P: dict, names, version, **kw) -> pd.DataFrame:
    frames = [run(P[n], version, **kw)[0].assign(period=n) for n in names]
    frames = [f for f in frames if not f.empty]
    return pd.concat(frames, ignore_index=True) if frames else pd.DataFrame()


def monte_carlo(r: np.ndarray, n: int = 10000, seed: int = 7) -> dict:
    rng = np.random.default_rng(seed)
    dds, sums = [], []
    for _ in range(n):
        x = rng.choice(r, size=len(r), replace=True)
        cum = np.cumsum(x)
        dds.append((cum - np.maximum.accumulate(np.concatenate([[0], cum]))[1:]).min())
        sums.append(x.sum())
    dds, sums = np.array(dds), np.array(sums)
    return {"dd_median": round(float(np.median(dds)), 1), "dd_worst5pct": round(float(np.percentile(dds, 5)), 1),
            "chance_total_below_0": round(float((sums < 0).mean()) * 100, 1)}


def report() -> None:
    P = {n: pickle.load(open(OUT / f"val_{n}.pkl", "rb")) for n in PERIODS if (OUT / f"val_{n}.pkl").exists()}
    oos = [n for n in ("Y1", "Y2") if n in P]
    allp = [n for n in ("Y1", "Y2", "H") if n in P]
    res: dict = {"periods": {n: PERIODS[n][1:] for n in P}}
    lines = []

    def say(s=""):
        print(s)
        lines.append(s)

    say("=== 4-CHECK ORDER-FLOW SWEEP - 2-YEAR OUT-OF-SAMPLE TEST (real GC trades) ===")
    say(f"periods: {res['periods']}")
    # 1. fill calibration on the 6 months that have real bid/ask
    if "H" in P and P["H"]["m1_syn"] is not None:
        say("\n-- fill check on the old 6 months (2R): strict trade-based fills (used everywhere) vs real TBBO bid/ask")
        cal = {}
        for v in VERSIONS:
            for flow, tag in ((True, "4-check"), (False, "control")):
                a = E.metrics(run(P["H"], v, flow=flow)[0])
                b = E.metrics(run(P["H"], v, flow=flow, synth=True)[0])
                cal[f"{v} {tag}"] = {"trade_fills": a, "bidask_fills": b}
                say(f"   {v} {tag}: trade-based {a}")
                say(f"   {v} {tag}: bid/ask     {b}")
        res["fill_check"] = cal
    # 2. main table on the 2 new years
    say("\n-- MAIN: the 2 new years (out of sample)")
    res["oos"] = {}
    for v in VERSIONS:
        for flow, tag in ((True, "4-check"), (False, "control (price action only)")):
            row = {}
            for r in (1.0, 1.5, 2.0, 3.0):
                row[f"{r:g}R"] = E.metrics(both(P, oos, v, r=r, flow=flow))
            nsig = sum(len(E.select(P[n]["cands"][v], flow=flow)) for n in oos)
            res["oos"][f"{v} {tag}"] = {"signals": nsig, **row}
            say(f"   {v} {tag}: {nsig} signals")
            for r in (1.0, 1.5, 2.0, 3.0):
                say(f"      {r:g}R  {row[f'{r:g}R']}")
    # 3. breakdowns at 2R
    res["breakdown"] = {}
    for v in VERSIONS:
        t = both(P, oos, v)
        if t.empty:
            continue
        t["year"] = t["period"]
        t["quarter"] = t.time.dt.to_period("Q").astype(str)
        t["sess"] = t.hour.map(session)
        t["dir"] = np.where(t.side > 0, "BUY", "SELL")
        bd = {}
        for col in ("year", "quarter", "sess", "dir", "kind", "exit"):
            bd[col] = {str(k): E.metrics(g) for k, g in t.groupby(col)}
        res["breakdown"][v] = bd
        say(f"\n-- {v} at 2R, breakdowns (2 new years)")
        for col, d in bd.items():
            say(f"   by {col}:")
            for k, m in d.items():
                say(f"      {k:18s} {m}")
        t.to_csv(OUT / f"val_trades_{v}.csv", index=False)
    # 4. pass marks for V2
    t2 = both(P, oos, "V2")
    m = E.metrics(t2)
    yrs = {n: E.metrics(t2[t2.period == n]).get("sumR", 0) for n in oos}
    q = t2.groupby(t2.time.dt.to_period("Q"))["r"].sum() if not t2.empty else pd.Series(dtype=float)
    marks = {
        "avg >= +0.15R": (m.get("avgR", -9), m.get("avgR", -9) >= 0.15),
        "PF >= 1.20": (m.get("pf"), (m.get("pf") or 0) >= 1.20),
        "both years positive": (yrs, all(x > 0 for x in yrs.values()) and len(yrs) == 2),
        ">= 5 of 8 quarters positive": (f"{int((q > 0).sum())} of {len(q)}", int((q > 0).sum()) >= 5),
        "max drawdown above -15R": (m.get("ddR"), (m.get("ddR") or -99) > -15),
    }
    # extra mark (locked before the new data was seen): still >= +0.15R after removing the gap between trade-based
    # and bid/ask fills measured on the old 6 months for this version
    if "fill_check" in res:
        gap = res["fill_check"]["V2 4-check"]["trade_fills"]["avgR"] - res["fill_check"]["V2 4-check"]["bidask_fills"]["avgR"]
        adj = round(m.get("avgR", -9) - gap, 3)
        marks[f"avg >= +0.15R after the bid/ask gap ({gap:+.3f}R)"] = (adj, adj >= 0.15)
    res["pass_marks_V2"] = {k: {"value": str(a), "pass": bool(b)} for k, (a, b) in marks.items()}
    say("\n-- PASS MARKS (V2, 2R, 2 new years)")
    for k, (a, b) in marks.items():
        say(f"   {'PASS' if b else 'FAIL'}  {k:28s} {a}")
    # 5. stress tests on V2 (and V1 for comparison)
    say("\n-- STRESS (2 new years, 2R)")
    res["stress"] = {}
    for v in VERSIONS:
        st = {"base": E.metrics(both(P, oos, v)), "1 tick slippage": E.metrics(both(P, oos, v, slip=1.0))}
        for kw in (dict(body=0.8), dict(body=1.2), dict(opp=0.25), dict(opp=0.35), dict(stack=2), dict(stack=4),
                   dict(flat=0.05), dict(flat=0.15)):
            st[",".join(f"{k}={x}" for k, x in kw.items())] = E.metrics(both(P, oos, v, **kw))
        tb = both(P, oos, v)
        if not tb.empty:
            st["monte_carlo"] = monte_carlo(tb["r"].to_numpy())
        res["stress"][v] = st
        say(f"   {v}:")
        for k, x in st.items():
            say(f"      {k:18s} {x}")
    # 6. the Asia lead, judged on new data only
    say("\n-- ASIA-SESSION LEAD (found on the old 6 months; judged on the 2 new years only)")
    res["asia"] = {}
    for v in VERSIONS:
        t = both(P, oos, v)
        if t.empty:
            continue
        res["asia"][v] = {"asia": E.metrics(t[t.hour < 7]), "rest": E.metrics(t[t.hour >= 7])}
        say(f"   {v}: Asia {res['asia'][v]['asia']}\n       rest {res['asia'][v]['rest']}")
    # 7. the whole 2.5 years
    say("\n-- ALL 2.5 YEARS (2 new years + the old 6 months), 2R")
    res["all"] = {}
    for v in VERSIONS:
        for flow, tag in ((True, "4-check"), (False, "control")):
            res["all"][f"{v} {tag}"] = E.metrics(both(P, allp, v, flow=flow))
            say(f"   {v} {tag}: {res['all'][f'{v} {tag}']}")
    # 8. the slide example
    res["slide_example"] = {n: P[n]["slide_hits"][:20] for n in P}
    say(f"\n-- slide example search (5-min high 3,755.6 with a low at 3,734.7 within 30 min): {res['slide_example']}")
    (OUT / "validate_2y.json").write_text(json.dumps(res, indent=1, default=str), encoding="utf-8")
    (OUT / "validate_2y.log").write_text("\n".join(lines), encoding="utf-8")


if __name__ == "__main__":
    if sys.argv[1] == "build":
        build(sys.argv[2])
    else:
        report()
