# Which liquidity gets taken, and does a bigger pool reverse better? (2026-12-17)

Question from the owner: which buy-side / sell-side liquidity is "useful" (bigger timeframe vs small, Asia / London
session highs and lows, premium vs discount) for higher-RR trades. Built into SEAN SCHOOL levels 131-132
(world 14 "Liquidity Lab").

## Data and method (`study.py`, `analyze.py`, `magnet.py`)
- OANDA XAU_USD M5 mid + spread, 2016-11 to 2026-12-07 (10 years).
- Pools: M15 swing (3/3 fractal, live 1 day), H1 swing (3/3, live 3 days), Asia high/low (23:00-07:00 UTC, live
  07-21 UTC), London high/low (07-12 UTC, live 12-21 UTC), previous Day / Week / Month high/low.
- Event = the first M15 bar that trades through a pool, filed under the BIGGEST pool taken by that bar.
- Sweep = an M15 close back inside within 4 bars (1 h). Fade = enter at that close, stop = sweep wick +
  max(spread, 5% of ATR15), walk forward on M5 (stop checked first), 24 h / 72 h. Spread cost in R subtracted.
- Location = 20-day range and previous-day range (premium / discount). Trend = daily close vs EMA50 and EMA50 slope.
- Magnet test = hit rate of a pool vs the base rate of ANY level at the same ATR distance.

## Results
| Pool | takes | swept (closed back in) | reached 3R | e3 (R, after spread) |
|---|---|---|---|---|
| M15 swing | 20,060 | 81% | 24.6% | -0.28 |
| H1 swing | 2,563 | 77% | 23.7% | -0.28 |
| Asia | 2,807 | 78% | 24.7% | -0.21 |
| London | 3,194 | 78% | 23.6% | -0.21 |
| Day | 2,199 | 74% | 24.8% | -0.18 |
| Week | 453 | 67% | 19.5% | -0.37 |
| Month | 105 | 66% | 20.3% | -0.35 |

- All 24,818 sweeps: 1R 48.5%, 2R 32.0%, 3R 24.3%, 5R 16.2% = the coin-flip line 1/(1+R). Before spread about 0.
- **Not magnets:** PDH 49.6% hit vs 50.8% base rate at the same distance; Asia high 68.7% vs 68.7%; London high
  66.8% vs 68.3%; month low 34% vs 46% (n=106). Distance in ATR decides: day pools under 0.5 ATR taken 64-68% of days,
  0.5-1 ATR 24-26%, 1-2 ATR 3.5-7%. Week pools (weekly ATR): under 0.5 = 64-73%, 0.5-1 = about 20%, 1-2 = 11-12%.
- Bigger pools = bigger stops (2026 median: M15 $6.66 / 0.10R spread; week $19.69 / 0.04R) and more real breaks
  (about 1 in 3 for week / month), NOT better reversals.
- **Premium / discount: no improvement** (day pools at the right end of the 20-day range 23.4% to 3R vs 26.6% at the
  wrong end; previous-day range the same).
- **Trend helps a little, still negative:** e3 with vs against: London -0.12 / -0.28, Day -0.16 / -0.21,
  M15 -0.24 / -0.30, H1 -0.16 / -0.36.
- **Session:** HTF pools taken in New York -0.11, London -0.15, Asia -0.31 (NY moves are bigger = cheaper stops).
- Session ranges by 21:00 UTC: one side of the Asia range taken 97%, both 36%; London 97% / 35%.

## Verdict
A sweep is a place, not a signal. No pool type, location or session turns a plain sweep fade into an edge. Big RR =
a tight honest stop + a target that is in reach (under about 0.5 ATR), on the trend side, and an entry trigger that
must bring the edge. Nothing here goes live.

Outputs: `out/tables_v1.txt`, `out/magnet_v1.txt` (the event pickle `out/events.pkl` is not committed).
