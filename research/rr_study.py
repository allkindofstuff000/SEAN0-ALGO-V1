"""Which strategy can aim for a bigger target than its current one?

Replays every real live signal we have (recovered old-server record + the new server) on MT5 M5
candles: same entry and stop, target moved to k x the stop distance (k = 1.0 ... 5.0).
Rules per trade: stop first if one candle touches both; each strategy's time limit applies
(MACD 24 h, NY range flat 21:00 UTC, others 48 h); a trade still open at the limit is closed at
the candle close (its R counts as it is).

  .venv-mt5/Scripts/python.exe research/rr_study.py
Writes research/rr_study_results.json and prints the tables.
"""
import datetime as dt
import json
import urllib.request
from pathlib import Path

import MetaTrader5 as mt5
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
SYM = {"rsi-ema": "XAUUSDm", "vwap-st": "XAUUSDm", "macd-gold": "XAUUSDm", "rsi-btc": "BTCUSDm",
       "rsi-eth": "ETHUSDm", "rsi-sol": "SOLUSDm", "nyorb-eth": "ETHUSDm"}
NOW_RR = {"rsi-ema": 1.0, "vwap-st": 2.0, "macd-gold": 2.0, "rsi-btc": 1.0, "rsi-eth": 1.0, "rsi-sol": 1.0, "nyorb-eth": 1.5}
KS = [1.0, 1.2, 1.3, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0]
UTC = dt.timezone.utc


def ts(v):
    if not v:
        return None
    try:
        t = dt.datetime.fromisoformat(str(v).replace("Z", "+00:00").replace(" ", "T"))
    except ValueError:
        return None
    return t.replace(tzinfo=UTC) if t.tzinfo is None else t.astimezone(UTC)


def load_signals():
    out = []
    with urllib.request.urlopen("http://179.66.144.239:8080/signals?limit=500", timeout=30) as r:
        out += json.load(r)["signals"]
    for line in (ROOT / "recovery" / "FINAL" / "signals_recovered.jsonl").read_text(encoding="utf-8").splitlines():
        d = json.loads(line)
        d["strategy"] = d.get("strategy") or d.get("_strategy_inferred")
        d["sent_at"] = d.get("sent_at") or d.get("_fire_time_utc")
        out.append(d)
    seen, sigs = set(), []
    for d in out:
        tag = (d.get("strategy") or "").lower()
        t = ts(d.get("entry_time_utc") or d.get("sent_at"))
        if tag not in SYM or t is None or d.get("entry_price") is None or d.get("stop_loss") is None or d.get("direction") not in ("BUY", "SELL"):
            continue
        key = (tag, t.strftime("%Y-%m-%d %H:%M"), d["direction"])
        if key in seen:
            continue
        seen.add(key)
        sigs.append({"tag": tag, "t": t, "dir": d["direction"], "entry": float(d["entry_price"]), "sl": float(d["stop_loss"]),
                     "flat": ts(d.get("flat_at_utc")), "recorded": d.get("outcome")})
    return sigs


_cache = {}


def candles(sym, start, end):
    key = (sym, start.date(), end.date())
    if key not in _cache:
        r = mt5.copy_rates_range(sym, mt5.TIMEFRAME_M5, start.replace(tzinfo=None), end.replace(tzinfo=None))
        df = pd.DataFrame(r) if r is not None else pd.DataFrame(columns=["time", "high", "low", "close"])
        _cache[key] = df
    return _cache[key]


def replay(s, k):
    sell = s["dir"] == "SELL"
    risk = abs(s["entry"] - s["sl"])
    if risk <= 0:
        return None
    tp = s["entry"] - k * risk if sell else s["entry"] + k * risk
    limit = s["flat"] or (s["t"] + dt.timedelta(hours=48 if s["tag"] != "macd-gold" else 36))
    df = candles(SYM[s["tag"]], s["t"] - dt.timedelta(minutes=10), limit + dt.timedelta(minutes=10))
    if df.empty:
        return None
    t0, t1 = s["t"].timestamp() - 300, limit.timestamp()            # the entry candle counts from its open
    w = df[(df["time"] >= t0) & (df["time"] <= t1)]
    if len(w) < 2:
        return None
    for h, l, c in zip(w["high"].to_numpy(), w["low"].to_numpy(), w["close"].to_numpy()):
        hit_sl = h >= s["sl"] if sell else l <= s["sl"]
        hit_tp = l <= tp if sell else h >= tp
        if hit_sl:
            return -1.0
        if hit_tp:
            return k
    last = w["close"].to_numpy()[-1]
    return ((s["entry"] - last) if sell else (last - s["entry"])) / risk       # time exit at market


def stats(rs):
    a = np.array([r for r in rs if r is not None])
    if not len(a):
        return None
    wins, losses = a[a > 0], a[a < 0]
    return {"n": int(len(a)), "win_pct": round(100 * len(wins) / len(a), 1), "exp_R": round(float(a.mean()), 3),
            "net_R": round(float(a.sum()), 1), "pf": round(float(wins.sum() / -losses.sum()), 2) if len(losses) and losses.sum() else None}


def main():
    if not mt5.initialize():
        raise SystemExit("Open MetaTrader 5 first.")
    for s_ in set(SYM.values()):
        mt5.symbol_select(s_, True)
    sigs = load_signals()
    results = {}
    for tag in SYM:
        rows = sorted([s for s in sigs if s["tag"] == tag], key=lambda s: s["t"])
        if len(rows) < 10:
            continue
        half = len(rows) // 2
        res = {"n_signals": len(rows), "from": rows[0]["t"].strftime("%Y-%m-%d"), "to": rows[-1]["t"].strftime("%Y-%m-%d"),
               "now_rr": NOW_RR[tag], "by_k": {}}
        for k in KS:
            rs = [replay(s, k) for s in rows]
            res["by_k"][str(k)] = {"all": stats(rs), "first_half": stats(rs[:half]), "second_half": stats(rs[half:])}
        results[tag] = res
        print(f"\n=== {tag}  {res['n_signals']} signals {res['from']} .. {res['to']}  (now 1:{NOW_RR[tag]:g})")
        print(f"{'target':>7} {'n':>4} {'win%':>6} {'exp R':>7} {'net R':>7} {'PF':>5} | {'1st half exp':>12} {'2nd half exp':>12}")
        for k in KS:
            b = res["by_k"][str(k)]
            a, f, s2 = b["all"], b["first_half"], b["second_half"]
            if not a:
                continue
            print(f"{'1:' + format(k, 'g'):>7} {a['n']:>4} {a['win_pct']:>6} {a['exp_R']:>+7.3f} {a['net_R']:>+7.1f} {str(a['pf']):>5} | "
                  f"{(f or {}).get('exp_R', 0):>+12.3f} {(s2 or {}).get('exp_R', 0):>+12.3f}")
    (ROOT / "research" / "rr_study_results.json").write_text(json.dumps(results, indent=1), encoding="utf-8")
    mt5.shutdown()


if __name__ == "__main__":
    main()
