"""Fetch 2 years of OANDA XAU_USD M5 and M1 candles (mid + bid + ask), complete bars only.
Run on the VPS (needs OANDA_API_KEY):  PYTHONPATH=/opt/sean0algo python fetch_oanda.py /tmp/smc_data"""
import os
import sys
import time

import pandas as pd
import requests
from dotenv import load_dotenv

load_dotenv("/opt/sean0algo/.env")
from strategies.orb_cfd.engine import _base_url  # noqa: E402

OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/smc_data"
os.makedirs(OUT, exist_ok=True)
HDR = {"Authorization": f"Bearer {os.environ['OANDA_API_KEY'].strip()}", "Accept-Datetime-Format": "RFC3339"}
START, END = pd.Timestamp("2024-12-01", tz="UTC"), pd.Timestamp("2026-12-02", tz="UTC")


def fetch(gran: str, step: pd.Timedelta) -> pd.DataFrame:
    url = f"{_base_url()}/v3/instruments/XAU_USD/candles"
    rows, cur = [], START
    while cur < END:
        nxt = min(cur + step, END)
        for k in range(5):
            try:
                r = requests.get(url, headers=HDR, timeout=30, params={"granularity": gran, "price": "MBA",
                                                                      "from": cur.isoformat(), "to": nxt.isoformat()})
                if r.status_code == 400:
                    break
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
                print("retry", gran, cur, e, flush=True)
                time.sleep(2)
        else:
            raise RuntimeError(f"failed {gran} {cur}")
        cur = nxt
    df = pd.DataFrame(rows, columns="time o h l c bo bh bl bc ao ah al ac v".split())
    df["time"] = pd.to_datetime(df["time"], utc=True).dt.tz_localize(None)
    return df.drop_duplicates("time").sort_values("time").reset_index(drop=True)


for gran, step in (("M5", pd.Timedelta(days=15)), ("M1", pd.Timedelta(days=3))):
    t0 = time.time()
    df = fetch(gran, step)
    df.to_pickle(f"{OUT}/XAU_USD_{gran}.pkl.gz")
    print(gran, len(df), df.time.iloc[0], "->", df.time.iloc[-1], f"{time.time() - t0:.0f}s",
          "median spread", round(float((df.ac - df.bc).median()), 3), flush=True)
