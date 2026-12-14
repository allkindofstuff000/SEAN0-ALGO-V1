"""Live-vs-backtest hold test (owner's choice 2026-12-14: "Re-test without the limit").

The RSI EMA (gold + BTC/ETH/SOL) and VWAP+ST backtests close every trade after 12 M5 bars (1 h) and hold one
trade at a time. The live bots have NO time exit (the resolver / MT5 auto trader wait for SL or TP) and a new
signal can open while the last one runs (only the cooldown / daily cap stop it). This runs every strategy 3 ways:

  A  12 bars, one at a time        = the published backtest
  B  no time exit, one at a time
  C  no time exit, overlapping     = how live really trades (cooldown + daily cap still apply)

Same costs, fills, sessions and risk guards as the dashboard backtests. Reports R per trade (R_multiple).
Run on the VPS:  cd /opt/sean0algo && nice -n 15 env PYTHONPATH=. .venv/bin/python research/hold_test/run.py 2026-01-01 2026-12-12
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

import pandas as pd
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
load_dotenv(ROOT / ".env")

from backtests import backtest_forex_engine as engine  # noqa: E402
from strategies.rsi_btc import backtester as crypto_bt  # noqa: E402
from strategies.vwap_supertrend import backtester as vwap_bt  # noqa: E402

NO_LIMIT = 100_000          # bars: effectively "hold until SL or TP"
OUT = Path(__file__).resolve().parent


def _env_int(name: str, default: int, fallback: str | None = None) -> int:
    raw = os.getenv(name) or (os.getenv(fallback) if fallback else None)
    try:
        return int(raw) if raw not in (None, "") else default
    except ValueError:
        return default


def stats(df: pd.DataFrame) -> dict:
    if df is None or len(df) == 0:
        return {"trades": 0}
    r = pd.to_numeric(df["R_multiple"], errors="coerce").fillna(0.0)
    wins, losses = r[r > 0], r[r < 0]
    eq = r.cumsum()
    dd = float((eq - eq.cummax()).min())
    held = pd.to_numeric(df.get("bars_held"), errors="coerce") if "bars_held" in df else None
    return {
        "trades": int(len(r)),
        "win_pct": round(100.0 * len(wins) / len(r), 1),
        "total_R": round(float(r.sum()), 1),
        "avg_R": round(float(r.mean()), 3),
        "pf": round(float(wins.sum() / -losses.sum()), 2) if len(losses) and losses.sum() < 0 else None,
        "max_dd_R": round(dd, 1),
        "avg_bars": round(float(held.mean()), 1) if held is not None and held.notna().any() else None,
        "over_12_bars_pct": round(100.0 * float((held > 12).mean()), 1) if held is not None and held.notna().any() else None,
    }


class Overlap:
    """Let a new signal open while the last trade runs: the loops jump to exit+1, so report the signal bar."""

    def __init__(self, on: bool):
        self.on = on

    def __enter__(self):
        self._eng = engine.simulate_forex_trade
        self._vw = vwap_bt._simulate_trade
        if self.on:
            def eng_wrap(*a, **k):
                trade, _exit = self._eng(*a, **k)
                return trade, int(k["signal_index"])
            def vw_wrap(*a, **k):
                trade = self._vw(*a, **k)
                if trade is not None:
                    trade["exit_index"] = int(k["signal_index"])
                return trade
            engine.simulate_forex_trade = eng_wrap
            vwap_bt._simulate_trade = vw_wrap
        return self

    def __exit__(self, *exc):
        engine.simulate_forex_trade = self._eng
        vwap_bt._simulate_trade = self._vw


def run(name: str, hold: int, overlap: bool, start, end) -> pd.DataFrame:
    with Overlap(overlap):
        if name == "gold-rsi":
            df, _m = engine.run_backtest(start_utc=start, end_utc=end, max_hold_bars=hold,
                                         max_signals_per_day=_env_int("MAX_SIGNALS_PER_DAY", 3),
                                         cooldown_bars=_env_int("COOLDOWN_CANDLES", 6))
        elif name == "vwap-st":
            df, _m, _e = vwap_bt.run_backtest(start_utc=start, end_utc=end, max_hold_bars=hold)
        else:
            key = name.split("-")[0].upper()
            df, _m, _e = crypto_bt.run_backtest(
                symbol=key, start_utc=start, end_utc=end, max_hold_bars=hold, session_filter=(key == "BTC"),
                max_signals_per_day=_env_int(f"{key}_MAX_SIGNALS_PER_DAY", 8, "BTC_MAX_SIGNALS_PER_DAY"),
                cooldown_bars=_env_int(f"{key}_COOLDOWN_BARS", 3, "BTC_COOLDOWN_BARS"))
    return df


def main() -> None:
    start = engine.parse_date_utc(sys.argv[1] if len(sys.argv) > 1 else "2026-01-01")
    end = engine.parse_date_utc(sys.argv[2] if len(sys.argv) > 2 else "2026-12-12", inclusive_end=True)
    only = sys.argv[3].split(",") if len(sys.argv) > 3 else ["gold-rsi", "vwap-st", "btc-rsi", "eth-rsi", "sol-rsi"]
    modes = [("A 12 bars, one at a time", 12, False), ("B no time exit, one at a time", NO_LIMIT, False),
             ("C no time exit, overlapping (live)", NO_LIMIT, True)]
    results: dict = {"start": str(start), "end": str(end), "strategies": {}}
    for name in only:
        results["strategies"][name] = {}
        for label, hold, overlap in modes:
            t0 = time.time()
            try:
                st = stats(run(name, hold, overlap, start, end))
            except Exception as exc:  # noqa: BLE001
                st = {"error": f"{type(exc).__name__}: {exc}"}
            st["secs"] = round(time.time() - t0)
            results["strategies"][name][label] = st
            print(f"{name:9s} {label:36s} {json.dumps(st)}", flush=True)
            (OUT / "results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
