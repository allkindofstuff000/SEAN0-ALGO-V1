# CRT (Candle Range Theory) with the trend on gold, H1 to Weekly (2026-12-07)

**Data:** 10 years of OANDA XAU_USD (2017-01 to 2026-12), every timeframe straight from OANDA with the
New York 17:00 day (H4 = 17/21/01/05/09/13 NY). Each trade is walked on M5 bid/ask.
Code: `strategies/crt/engine.py` (rules) and `run_test.py` (grid). Also `checks.py` (zero cost, hand checks,
Daily entry timing) and `fetch_oanda.py` (data; runs on the VPS).

## Rules (fixed before any result was seen; the common CRT definition)

- **C1** = the range candle. **C2** = the next candle. **C3** = the candle we trade in.
- **BUY:** C2 trades below the C1 low and closes back inside C1, and C2 does not also take the C1 high.
  **SELL** is the mirror. A candle that took both sides is skipped.
- **Entry:** open of C3 (BUY at the ask, SELL at the bid).
- **Stop:** the C2 sweep wick, plus $0.05 slippage on a stop.
- **Target:** the far side of C1. Sensitivity version: the middle of C1.
- **Exit:** stop, target, or time.
  - "hold 1": close at the end of C3.
  - "hold 10": up to 10 candles.
- **Trend** (trade only in its direction):
  - **EMA:** close > EMA50 > EMA200 on the same timeframe is an uptrend, the mirror is a downtrend, anything else is no trade.
  - **HTF:** the last closed higher-timeframe candle against its EMA50 (H1→H4, H4→D, D→W, W→Monthly).
- **Fill rules:**
  - Stop and target inside the same M5 bar count as the stop.
  - One trade at a time.
  - If C3 opens past the stop or the target, there is no trade.
- **Costs:**
  - OANDA's real bid/ask (median spread 0.32; 0.7 at the daily reopen).
  - An Exness-like flat 0.25 spread.

## 1. Results (OANDA cost, target = far side of C1, with the trend, EMA trend)

| TF | trades | / month | win % | PF | net R | avg R | 2017-22 R | 2023-26 R | years + |
|---|---|---|---|---|---|---|---|---|---|
| H1, hold 1 | 5,766 | 48 | 38.8 | 0.52 | -1,451 | -0.25 | -1,132 | -319 | 0/10 |
| H1, hold 10 | 5,271 | 44 | 39.2 | 0.61 | -1,338 | -0.25 | -1,002 | -336 | 0/10 |
| H2, hold 10 | 2,472 | 21 | 39.3 | 0.68 | -494 | -0.20 | -354 | -141 | 0/10 |
| H4, hold 1 | 1,341 | 11 | 45.0 | 0.77 | -138 | -0.10 | -120 | -19 | 2/10 |
| H6, hold 1 | 883 | 7 | 46.0 | 0.84 | -63 | -0.07 | -54 | -9 | 3/10 |
| H8, hold 1 | 674 | 6 | 43.6 | 0.72 | -80 | -0.12 | -60 | -20 | 2/10 |
| H12, hold 1 | 446 | 4 | 41.3 | 0.57 | -92 | -0.21 | -52 | -40 | 1/10 |
| **D, hold 1** | 234 | 2 | 49.6 | 1.02 | +1 | +0.01 | -6 | +8 | 5/10 |
| **D, hold 10** | 222 | 2 | 50.0 | **1.17** | **+19** | +0.08 | +8 | +10 | 6/10 |
| W, hold 10 | 28 | 0.4 | 50.0 | 1.52 | +7 | +0.25 | -1 | +8 | 5/7 |

Full grid (every TF × none / with / counter × both trend types × hold × both costs): `out/grid_range.csv`,
yearly R in `out/years_range.csv`.

## 2. What the checks say

- **H1 CRT has no edge even with zero spread.**
  - With mid prices and no costs, price reaches the far side of C1 before the sweep wick 43.5 % of the time. The planned reward:risk needs 44.8 %.
  - Average +0.02R before costs, then about -0.25R after OANDA spread (H1 stops are small, so the spread eats a big part of every trade).
  - With trend, against trend and no filter all lose the same. The trend filter does nothing on H1.
- **H2 to H12:** losses shrink as the candle gets bigger (spread matters less), but none is positive.
- **Daily with the trend is the only positive spot.**
  - Before costs: target-before-stop 50.2 % against 46.2 % needed, +0.18R a trade.
  - After costs: +0.06 to +0.16R. Against the trend, the Daily loses. So on the Daily the trend filter does matter.
  - **Entry timing matters.** Entering 30 min after the 18:00 NY reopen (spread 0.42 instead of 0.68) gives 219 trades, PF 1.17, +19R. Both longs (+8R) and shorts (+11R) are positive, so it is not just gold going up.
- **Weekly:** 24–43 trades in 10 years. Too few to mean anything.
- **"Middle of C1" target:** win rate rises to 55–62 % but it loses on every timeframe up to the Daily (Daily ≈ break-even).
- **Hand check:** two random H4 trades re-walked on M5 bid/ask match the simulator.

## 3. Honest caveats for the Daily version

- **Not statistically proven.** About 2 trades a month, +0.08R average, t ≈ 0.8–1.3. Luck is not ruled out.
- **Drawdown as big as the gain.** The worst run (≈ 19R) equals the whole 10-year profit (≈ 19R at OANDA cost).
- **Most of the gain came early.** It came in 2018–2019; 2023–2026 added about +10R.

## Verdict

- **H1 CRT (mechanical, close entry), with or without the trend: NO.** It loses in every year, at both costs.
- **H2–H12: NO.**
- **Daily CRT with the trend:** a small, unproven plus. Fine as a **daily bias / context** idea (which side of yesterday's range to look for), not as an automatic money strategy.
- **Possible next test:** the Daily CRT bias combined with an intraday entry (sweep → OB → FVG on M5/M15), judged on unseen data.
