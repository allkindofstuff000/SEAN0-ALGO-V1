"""Download REAL COMEX gold (GC front contract) trades + the best bid/ask before each trade (Databento TBBO).

Every record = one trade: exact price, size, AGGRESSOR side (B = buyer lifted the ask, A = seller hit the bid),
plus the best bid/ask just before it. Key from the repo .env (DATABENTO_API_KEY, never printed).
Prints the exact cost first and refuses to download above MAX_USD.
Usage: .venv-db/Scripts/python.exe fetch_gc_tbbo.py 2026-11-05T22:00 2026-12-09T21:30
"""
from __future__ import annotations

import sys
from pathlib import Path

import databento as db
import pandas as pd

HERE = Path(__file__).parent
ROOT = HERE.parents[1]
MAX_USD = float(sys.argv[3]) if len(sys.argv) > 3 else 10.0
SYMBOL, STYPE = "GC.v.0", "continuous"


def api_key() -> str:
    for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        if line.strip().startswith("DATABENTO_API_KEY="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise SystemExit("DATABENTO_API_KEY missing in .env")


if __name__ == "__main__":
    start, end = sys.argv[1], sys.argv[2]
    client = db.Historical(api_key())
    q = dict(dataset="GLBX.MDP3", schema="tbbo", symbols=SYMBOL, stype_in=STYPE, start=start, end=end)
    cost = client.metadata.get_cost(**q)
    n = client.metadata.get_record_count(**q)
    print(f"TBBO {SYMBOL} {start} -> {end}: {n:,} trades, cost ${cost:.2f}")
    if cost > MAX_USD:
        raise SystemExit(f"cost above ${MAX_USD}, not downloading")
    (HERE / "data").mkdir(exist_ok=True)
    tag = f"{start[:10]}_{end[:10]}"
    raw = HERE / "data" / f"GC_tbbo_{tag}.dbn.zst"
    store = client.timeseries.get_range(**q, path=str(raw))
    df = store.to_df(price_type="float", pretty_ts=True, map_symbols=True)
    df = df.reset_index()
    keep = ["ts_event", "instrument_id", "symbol", "price", "size", "side", "flags",
            "bid_px_00", "ask_px_00", "bid_sz_00", "ask_sz_00"]
    df = df[[c for c in keep if c in df.columns]]
    out = HERE / "data" / f"GC_tbbo_{tag}.pkl.gz"
    df.to_pickle(out)
    print(f"saved {len(df):,} rows -> {out.name}  ({raw.stat().st_size/1e6:.0f} MB raw)")
    print(df.groupby("symbol")["ts_event"].agg(["min", "max", "count"]))
    print(df["side"].value_counts())
