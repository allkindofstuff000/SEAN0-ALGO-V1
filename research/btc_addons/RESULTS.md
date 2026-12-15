# BTC RSI EMA add-ons: results (2026-12-15)

The owner asked: can an FVG, displacement or other extra rule make the BTC RSI EMA entry better (win rate or RR)?
Script: `addon_test.py` (run on the VPS with the live engine). Full numbers: `out/results_single.json`.

## Setup
- Base = the live bot: `engine.evaluate_signal` on Binance BTCUSDT M5, 12-18 UTC, cap 8/day, cooldown 3 bars,
  SL 1.5 ATR / TP 1.5 ATR, market entry at the next open, no time exit, every signal its own trade.
- 1 Jan 2025 - 15 Dec 2026, 211k bars (no gaps), 4,309 signals all hours, 1,254 in the session.
- Cost 0.02 % round trip (Exness BTCUSDm spread was 0.014 % on the day); 0.06 % as a stress test.
- Stop first when a bar hits both; limit orders live 6 bars, cancelled if the 1R target trades first, and the fill bar
  counts only the stop. Limit entries that keep the signal's SL/TP skip stops under half the signal's (as auto trader v2.38).
- A filter must beat RANDOM skipping (avg R per trade >= base + 0.02R). The base loses, so any filter that only
  takes fewer trades "loses less" without being better.

## Base
1,254 trades, 52.2 % win, PF 0.92, **-50.9 R** (2025 -52.9 R, 2026 +1.9 R), max DD -64.7 R.
Before costs it is +56 R (+0.045 R a trade). The spread (about 0.09 R a trade) eats the whole edge.

## The five add-ons (n, win %, avg R, total R)
| Add-on | Result |
|---|---|
| 1 Pullback limit (candle 50 %, EMA 9, signal FVG), 1:1 or keeping the signal SL/TP | all worse; the trades that pull back are the losers, winners leave without a fill. FVG limit keeping SL/TP: 19 trades in 2 years, +4.1 R, 2026 negative: too few to mean anything |
| 2 No opposite FVG in the path / premium-discount 30-40 % | 1004 / 245 / 141 trades, avg R -0.045 / -0.036 / -0.042 = same as base |
| 3 Real Binance taker delta (sign, strong, 6-bar CVD) | avg R -0.042 / -0.045 / -0.049 = same or worse |
| 4 Displacement body >= 0.7-1.0 ATR closing near the extreme | avg R -0.062 / -0.063 = worse |
| 5 Next liquidity pool >= 1R away / target the pool | filter -0.064 (worse); pool target 36 % win, -90.5 R |

**Verdict: none of the five improves the strategy.** Win rate stays 51-54 % in every version and no version beats
random skipping. Do not re-test these on rsi-btc. The real problem is cost vs a small gross edge (+0.045 R).
