"""Fetch ~1 year of M5 + M1 candles for the scalping research (USOIL, USTEC from Exness MT5; LTC from Binance)."""
import datetime as dt, time, json, urllib.request, pathlib
import pandas as pd
OUT = pathlib.Path(__file__).parent / "data"; OUT.mkdir(exist_ok=True)
END = dt.datetime(2026, 12, 1, 0, 0); START = END - dt.timedelta(days=372)

def mt5_fetch():
    import MetaTrader5 as mt5
    mt5.initialize()
    for sym in ("USOILm", "USTECm", "LTCUSDm"):
        mt5.symbol_select(sym, True)
        for tf, name in ((mt5.TIMEFRAME_M5, "M5"), (mt5.TIMEFRAME_M1, "M1")):
            parts, s = [], START
            while s < END:
                e = min(s + dt.timedelta(days=30), END)
                r = mt5.copy_rates_range(sym, tf, s, e)
                if r is not None and len(r): parts.append(pd.DataFrame(r))
                s = e
            if not parts: print(sym, name, "NO DATA"); continue
            df = pd.concat(parts).drop_duplicates("time").sort_values("time")
            df["time"] = pd.to_datetime(df.time, unit="s")
            df.to_pickle(OUT / f"{sym}_{name}.pkl")
            print(sym, name, len(df), df.time.iloc[0], "->", df.time.iloc[-1])

def binance_fetch(sym="LTCUSDT"):
    for iv, name in (("5m", "M5"), ("1m", "M1")):
        rows, s = [], int(START.replace(tzinfo=dt.timezone.utc).timestamp() * 1000)
        endms = int(END.replace(tzinfo=dt.timezone.utc).timestamp() * 1000)
        while s < endms:
            url = f"https://data-api.binance.vision/api/v3/klines?symbol={sym}&interval={iv}&startTime={s}&limit=1000"
            for k in range(5):
                try:
                    d = json.load(urllib.request.urlopen(url, timeout=20)); break
                except Exception:
                    time.sleep(2)
            else:
                raise RuntimeError("binance fetch failed")
            if not d: break
            rows += d; s = d[-1][0] + 1
        df = pd.DataFrame(rows, columns="t o h l c v ct qv n tb tq i".split())
        df = pd.DataFrame({"time": pd.to_datetime(df.t, unit="ms"), "open": df.o.astype(float), "high": df.h.astype(float),
                           "low": df.l.astype(float), "close": df.c.astype(float), "tick_volume": df.v.astype(float)})
        df = df[df.time < END].drop_duplicates("time")
        df.to_pickle(OUT / f"{sym}_{name}.pkl"); print(sym, name, len(df), df.time.iloc[0], "->", df.time.iloc[-1])

if __name__ == "__main__":
    mt5_fetch(); binance_fetch()
