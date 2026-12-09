"""Backtest the 4-point order-flow sweep checklist on REAL COMEX gold trades (Databento TBBO pickles).

Prices are the real quoted prices of the contract trading at the time (no back-adjustment); signals near a
contract roll are skipped by the engine. Fills on the real bid/ask, $5 commission per contract round trip.
Usage (research venv with pandas):  research/orderflow_sweep/.venv-db/Scripts/python.exe -m strategies.orderflow_sweep.backtester
"""
from __future__ import annotations

import json
from pathlib import Path

import pandas as pd

from strategies.orderflow_sweep import engine as E

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "research" / "orderflow_sweep" / "data"
OUT = ROOT / "research" / "orderflow_sweep" / "out"
FILES = ["GC_tbbo_2026-06-05_2026-11-05.pkl.gz", "GC_tbbo_2026-11-05_2026-12-09.pkl.gz"]
START, END = pd.Timestamp("2026-06-09"), pd.Timestamp("2026-12-09 13:30")


def load() -> pd.DataFrame:
    raw = pd.concat([pd.read_pickle(DATA / f) for f in FILES if (DATA / f).exists()], ignore_index=True)
    raw = raw.drop_duplicates(["ts_event", "price", "size", "side"])
    return E.prepare_trades(raw)


def session(h: int) -> str:
    return "ASIA 00-07" if h < 7 else "LONDON 07-12" if h < 12 else "NY 12-21" if h < 21 else "LATE 21-24"


def main() -> None:
    tr = load()
    bars = E.build_bars(tr)
    m1 = E.build_m1_bidask(tr)
    print(f"trades {len(tr):,}  M5 candles {len(bars):,}  test {START} -> {END}")
    res = {"variants": {}}
    main_sig = None
    for name, kw in (("4-CHECK (prev candle + equal highs/lows)", dict(levels=("PREV", "EQ"))),
                     ("4-CHECK, previous-candle sweeps only", dict(levels=("PREV",))),
                     ("4-CHECK, equal highs/lows only", dict(levels=("EQ",))),
                     ("price action only (no order-flow checks)", dict(levels=("PREV", "EQ"), require_flow=False))):
        sig = E.find_signals(bars, tr, START, END, **kw)
        if main_sig is None:
            main_sig = sig
        row = {"signals": len(sig)}
        for r in (1.0, 1.5, 2.0, 3.0):
            row[f"{r:g}R"] = E.metrics(E.simulate(sig, m1, r))
        res["variants"][name] = row
        print(f"\n{name}: {len(sig)} signals")
        for r in (1.0, 1.5, 2.0, 3.0):
            print(f"   {r:g}R  {row[f'{r:g}R']}")
    t = E.simulate(main_sig, m1, E.R_TARGET)
    if not t.empty:
        mid = START + (END - START) / 2
        t["month"] = t.time.dt.strftime("%Y-%m")
        t["sess"] = t.hour.map(session)
        res["main_2R"] = {
            "first_3m": E.metrics(t[t.time < mid]), "last_3m": E.metrics(t[t.time >= mid]),
            "month": {k: E.metrics(g) for k, g in t.groupby("month")},
            "side": {("BUY" if k > 0 else "SELL"): E.metrics(g) for k, g in t.groupby("side")},
            "level": {k: E.metrics(g) for k, g in t.groupby("kind")},
            "session": {k: E.metrics(g) for k, g in t.groupby("sess")},
            "exits": t["exit"].value_counts().to_dict()}
        print("\nMAIN 2R breakdown:", json.dumps(res["main_2R"], indent=1))
        by_time = {s["time"]: s for s in main_sig}
        rows = []
        for _, x in t.iterrows():
            s = by_time[x.time]
            rows.append({"dhaka": str(x.time + pd.Timedelta(hours=6)), "side": "BUY" if x.side > 0 else "SELL",
                         "level": s["kind"], "entry": round(x.entry, 1), "stop": round(x.stop, 1),
                         "tp": round(x.tp, 1), "R": round(x.r, 2), "exit": x.exit,
                         "sweep_delta": s["sweep_delta"], "disp_other_side": s["disp_opp_share"],
                         "stacked": s["disp_stacked"]})
        pd.DataFrame(rows).to_csv(OUT / "orderflow_4check_trades.csv", index=False)
        res["examples"] = [E.describe(s) for s in main_sig[-3:]]
        print("\nlast 3 signals in the slide's format:\n\n" + "\n\n".join(res["examples"]))
    OUT.mkdir(exist_ok=True)
    (OUT / "orderflow_4check.json").write_text(json.dumps(res, indent=1, default=str), encoding="utf-8")


if __name__ == "__main__":
    main()
