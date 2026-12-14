# Hold re-test: backtest 1-hour exit vs live (2026-12-14)

Owner's choice "Re-test without the limit". Period 2026-01-01 to 2026-12-12, same costs, fills, sessions and
risk guards as the dashboard backtests (gold 3/day + 6-bar cooldown, BTC 12-18 UTC, ETH 2/day). R per trade.

- A = 12 M5 bars max, one trade at a time (= the published backtest)
- B = no time exit, one at a time
- C = no time exit, a new signal may open while the last one runs (= how live trades)

| Strategy | A trades / win / R / PF / DD | B | C (live) |
|---|---|---|---|
| Gold RSI EMA | 278 / 52.9% / +16.2 / 1.13 / -10.8 | 277 / 52.7% / +14.8 / 1.11 / -12.0 | 288 / 52.8% / +15.7 / 1.12 / -12.0 |
| VWAP+ST | 377 / 43.0% / +37.6 / 1.20 / -24.1 | 364 / 37.1% / +39.8 / 1.17 / -26.1 | 383 / 36.8% / +38.8 / 1.16 / -29.1 |
| BTC RSI EMA | 530 / 56.8% / +72.1 / 1.34 / -21.1 | 530 / 56.8% / +71.4 / 1.31 / -23.0 | 636 / 54.6% / +57.3 / 1.20 / -24.1 |
| ETH RSI EMA | 517 / 55.5% / +62.1 / 1.29 / -11.1 | 517 / 56.5% / +62.0 / 1.27 / -14.4 | 528 / 55.9% / +56.9 / 1.24 / -16.4 |
| SOL RSI EMA | 1049 / 42.5% / -281.9 / 0.57 / -287.3 | 1044 / 43.6% / -286.1 / 0.58 / -293.1 | 1206 / 42.8% / -348.3 / 0.56 / -355.0 |

Reading:
- The 1-hour exit barely matters: A vs B is within a few R everywhere (only 8-30% of trades run past 12 bars).
- Overlapping trades (live) cost BTC about 15R (PF 1.34 -> 1.20) and ETH about 5R; gold and VWAP+ST unchanged.
- Drawdowns are 1-5R deeper live than the published backtest.
- SOL loses in every version (PF 0.56-0.58). Live record since 2026-11-13: 92 signals, 42 W / 50 L.

Script: `run.py` (run on the VPS). Raw numbers: `results.json`.
