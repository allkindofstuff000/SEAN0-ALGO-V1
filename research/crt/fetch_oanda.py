"""Fetch 10 years of OANDA XAU_USD candles (mid + bid + ask, complete bars only) for the CRT study.
Higher timeframes come straight from OANDA (New York 17:00 day alignment, so H4 = 17/21/01/05/09/13 NY),
plus M5 for walking each trade inside its candle.
Run on the VPS (needs OANDA_API_KEY):  PYTHONPATH=/opt/sean0algo python fetch_oanda.py /tmp/crt_data"""
import os
import sys
import time

import pandas as pd
import requests
from dotenv import load_dotenv

load_dotenv("/opt/sean0algo/.env")
from strategies.orb_cfd.engine import _base_url  # noqa: E402

OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/crt_data"
INSTR = sys.argv[2] if len(sys.argv) > 2 else "XAU_USD"
os.makedirs(OUT, exist_ok=True)
HDR = {"Authorization": f"Bearer {os.environ['OANDA_API_KEY'].strip()}", "Accept-Datetime-Format": "RFC3339"}
START = pd.Timestamp("2016-11-01", tz="UTC")
END = pd.Timestamp.now(tz="UTC").floor("min")
STEPS = {"M5": 15, "H1": 180, "H2": 360, "H4": 700, "H6": 1000, "H8": 1300, "H12": 2000, "D": 4000, "W": 20000, "M": 40000}


def fetch(gran: str) -> pd.DataFrame:
    url = f"{_base_url()}/v3/instruments/{INSTR}/candles"
    rows, cur, step = [], START, pd.Timedelta(days=STEPS[gran])
    while cur < END:
        nxt = min(cur + step, END)
        for k in range(6):
            try:
                r = requests.get(url, headers=HDR, timeout=40, params={
                    "granularity": gran, "price": "MBA", "from": cur.isoformat(), "to": nxt.isoformat(),
                    "dailyAlignment": 17, "alignmentTimezone": "America/New_York", "weeklyAlignment": "Friday"})
                r.raise_for_status()
                for c in r.json().get("candles", []):
                    if not c.get("complete"):
                        continue
                    m, b, a = c["mid"], c["bid"], c["ask"]
                    rows.append((c["time"], float(m["o"]), float(m["h"]), float(m["l"]), float(m["c"]),
                                 float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]),
                                 float(a["o"]), float(a["h"]), float(a["l"]), float(a["c"]), int(c.get("volume", 0))))
                break
            except Exception as e:  # noqa: BLE001
                print("retry", gran, cur, str(e)[:200], flush=True)
                time.sleep(3)
        else:
            raise RuntimeError(f"failed {gran} {cur}")
        cur = nxt
    df = pd.DataFrame(rows, columns="time o h l c bo bh bl bc ao ah al ac v".split())
    df["time"] = pd.to_datetime(df["time"], utc=True).dt.tz_localize(None)
    return df.drop_duplicates("time").sort_values("time").reset_index(drop=True)


for gran in sys.argv[3].split(",") if len(sys.argv) > 3 else list(STEPS):
    t0 = time.time()
    df = fetch(gran)
    df.to_pickle(f"{OUT}/{INSTR}_{gran}.pkl.gz")
    print(gran, len(df), df.time.iloc[0], "->", df.time.iloc[-1], f"{time.time() - t0:.0f}s",
          "median spread", round(float((df.ac - df.bc).median()), 3), flush=True)
