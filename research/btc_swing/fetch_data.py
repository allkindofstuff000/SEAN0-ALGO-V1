"""M5 candles from the Binance public mirror -> data/<NAME>_M5.npz (git-excluded).

Usage: fetch_data.py [SYMBOL] [from YYYY-MM-DD] [to YYYY-MM-DD|now] [NAME] [5m|15m]   (default BTCUSDT 2020-01-01 now)"""
import json, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np

A = sys.argv[1:] + [None] * 5
TF = A[4] or "5m"
SYM = A[0] or "BTCUSDT"
OUT = Path(__file__).parent / "data" / f"{A[3] or SYM}_M5.npz"
STEP = {"5m": 300_000, "15m": 900_000}[TF]
day = lambda s: int(np.datetime64(s, "ms").astype("int64"))
START = day(A[1] or "2020-01-01")
END = day(A[2]) if A[2] and A[2] != "now" else (int(time.time() * 1000) // STEP) * STEP   # last CLOSED bar ends here

def get(s):
    u = f"https://data-api.binance.vision/api/v3/klines?symbol={SYM}&interval={TF}&startTime={s}&endTime={min(s + 1000 * STEP, END) - 1}&limit=1000"
    for k in range(6):
        try:
            with urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "research/1.0"}), timeout=25) as r:
                return [[int(x[0]), float(x[1]), float(x[2]), float(x[3]), float(x[4]), float(x[5])] for x in json.load(r)]
        except Exception as e:
            err = e; time.sleep(1.5 * (k + 1))
    raise RuntimeError(f"page {s}: {err}")

pages = list(range(START, END, 1000 * STEP))
with ThreadPoolExecutor(12) as ex:
    rows = [r for p in ex.map(get, pages) for r in p]
a = np.array(rows); _, i = np.unique(a[:, 0], return_index=True); a = a[i]
want = (END - START) // STEP
gaps = np.diff(a[:, 0]) // STEP - 1
print("bars", len(a), "expected", want, "missing", int(gaps.sum()), "biggest gap (bars)", int(gaps.max()))
np.savez_compressed(OUT, a=a); print("last", time.strftime("%Y-%m-%d %H:%M", time.gmtime(a[-1, 0] / 1000)), "close", a[-1, 4])
