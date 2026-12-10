"""Download REAL COMEX gold (GC front contract) TRADES from Databento (no bid/ask, cheaper than TBBO).

Every record = one trade: exact price, size and AGGRESSOR side (B = buyer lifted the ask, A = seller hit the bid).
Key from the repo .env (DATABENTO_API_KEY, never printed). Prints the exact cost first, refuses above MAX_USD.
Saves a compact frame: ts_event (UTC), instrument_id, price, size, side ('B'/'A'/'N').
Usage: .venv-db/Scripts/python.exe fetch_gc_trades.py 2024-06-05 2025-06-05 40
"""
from __future__ import annotations

import sys
from pathlib import Path

import databento as db
import pandas as pd

HERE = Path(__file__).parent
ROOT = HERE.parents[1]
SYMBOL, STYPE = "GC.v.0", "continuous"


def api_key() -> str:
    for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        if line.strip().startswith("DATABENTO_API_KEY="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise SystemExit("DATABENTO_API_KEY missing in .env")


if __name__ == "__main__":
    start, end = sys.argv[1], sys.argv[2]
    max_usd = float(sys.argv[3]) if len(sys.argv) > 3 else 10.0
    client = db.Historical(api_key())
    q = dict(dataset="GLBX.MDP3", schema="trades", symbols=SYMBOL, stype_in=STYPE, start=start, end=end)
    cost = client.metadata.get_cost(**q)
    n = client.metadata.get_record_count(**q)
    print(f"TRADES {SYMBOL} {start} -> {end}: {n:,} trades, cost ${cost:.2f}", flush=True)
    if cost > max_usd:
        raise SystemExit(f"cost above ${max_usd}, not downloading")
    (HERE / "data").mkdir(exist_ok=True)
    tag = f"{start[:10]}_{end[:10]}"
    raw = HERE / "data" / f"GC_trades_{tag}.dbn.zst"
    if not raw.exists():
        client.timeseries.get_range(**q, path=str(raw))
    print(f"raw saved ({raw.stat().st_size/1e6:.0f} MB)", flush=True)
    store = db.DBNStore.from_file(raw)
    parts = []
    for ch in store.to_df(price_type="float", pretty_ts=True, map_symbols=False, count=4_000_000):
        ch = ch.reset_index()
        parts.append(pd.DataFrame({
            "ts_event": ch["ts_event"].values,
            "instrument_id": ch["instrument_id"].astype("int32").values,
            "price": ch["price"].astype("float64").values,
            "size": ch["size"].astype("int32").values,
            "side": ch["side"].astype("category").values,
        }))
    df = pd.concat(parts, ignore_index=True)
    out = HERE / "data" / f"GC_trades_{tag}.pkl.gz"
    df.to_pickle(out)
    print(f"saved {len(df):,} rows -> {out.name}", flush=True)
    print(df.groupby("instrument_id")["ts_event"].agg(["min", "max", "count"]).sort_values("min").to_string())
    print(df["side"].value_counts().to_string())
