"""Fetch Binance spot 1m klines WITH taker-buy volume (real aggressor split) from the public mirror.
Columns: time (UTC naive), o, h, l, c, v (base volume), tb (taker-buy base volume).  delta = 2*tb - v.
Usage: python fetch_binance.py BTCUSDT 2025-06-01 [end]"""
import gzip, json, pickle, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import pandas as pd

SYM = sys.argv[1]
START = pd.Timestamp(sys.argv[2], tz="UTC")
END = pd.Timestamp(sys.argv[3], tz="UTC") if len(sys.argv) > 3 else pd.Timestamp.now(tz="UTC").floor("min")
OUT = Path(__file__).parent / "data" / f"{SYM}_M1.pkl.gz"
URL = "https://data-api.binance.vision/api/v3/klines?symbol={s}&interval=1m&startTime={a}&endTime={b}&limit=1000"


def chunk(a_ms):
    b_ms = a_ms + 1000 * 60_000 - 1
    for k in range(6):
        try:
            with urllib.request.urlopen(URL.format(s=SYM, a=a_ms, b=b_ms), timeout=30) as r:
                return json.loads(r.read())
        except Exception as e:  # noqa: BLE001
            time.sleep(1 + 2 * k)
    raise RuntimeError(f"chunk {a_ms} failed")


starts = list(range(int(START.timestamp() * 1000), int(END.timestamp() * 1000), 1000 * 60_000))
with ThreadPoolExecutor(8) as ex:
    parts = list(ex.map(chunk, starts))
rows = [(k[0], float(k[1]), float(k[2]), float(k[3]), float(k[4]), float(k[5]), float(k[9])) for p in parts for k in p]
df = pd.DataFrame(rows, columns=["t", "o", "h", "l", "c", "v", "tb"]).drop_duplicates("t").sort_values("t")
df["time"] = pd.to_datetime(df["t"], unit="ms")
df = df[["time", "o", "h", "l", "c", "v", "tb"]].reset_index(drop=True)
df.to_pickle(OUT)
print(SYM, len(df), df["time"].iloc[0], df["time"].iloc[-1])
