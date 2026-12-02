"""Fetch ~2 years of Exness XAUUSDm M5 + M1 (bid OHLC + per-bar spread in points) from MetaTrader 5."""
import datetime as dt
import pathlib

import MetaTrader5 as mt5
import pandas as pd

OUT = pathlib.Path(__file__).parent / "data"
OUT.mkdir(exist_ok=True)
END = dt.datetime(2026, 12, 2, 0, 0)
START = dt.datetime(2024, 11, 1, 0, 0)

mt5.initialize()
sym = "XAUUSDm"
mt5.symbol_select(sym, True)
info = mt5.symbol_info(sym)
print("point", info.point, "digits", info.digits)
for tf, name in ((mt5.TIMEFRAME_M5, "M5"), (mt5.TIMEFRAME_M1, "M1")):
    parts, s = [], START
    while s < END:
        e = min(s + dt.timedelta(days=20), END)
        r = mt5.copy_rates_range(sym, tf, s, e)
        if r is not None and len(r):
            parts.append(pd.DataFrame(r))
        s = e
    df = pd.concat(parts).drop_duplicates("time").sort_values("time").reset_index(drop=True)
    df["time"] = pd.to_datetime(df.time, unit="s")
    df["spread_px"] = df["spread"] * info.point
    df.to_pickle(OUT / f"XAUUSDm_{name}.pkl")
    print(name, len(df), df.time.iloc[0], "->", df.time.iloc[-1], "median spread", round(df.spread_px.median(), 3), "p90", round(df.spread_px.quantile(0.9), 3))
