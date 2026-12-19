# BTC swing signals: SMC sweep, SMC break + retest, MACD on longer timeframes (2026-12-19)

The owner asked for 1-2 more BTC signal types (SMC) plus a MACD on a longer timeframe, tested on the last 1-2 years.
Nothing here is live. Verdict: **no version is proven. The H4 SMC sweep is the most consistent; the H4 break + retest had
the best last 2 years on BTC but failed on fresh data.**

## How it was tested
- BTCUSDT M5 (Binance mirror) built into M15 / H1 / H4 / D1; exits walked on M5, stop first when one bar holds both.
- Costs: 0.02 % round trip (Exness BTCUSDm spread 0.014 % on 19 Dec 2026) + the real night swap: buys 0.0228 % a day
  ($10.55 per BTC), sells 0. Stress test at 0.06 %. One trade at a time.
- 504 settings (`run_grid.py`). One per family picked on 2021 - Dec 2024 with a rule written first (`pick.py`), then judged on
  19 Dec 2024 - 19 Dec 2026. `confirm.py` adds data no rule had seen: BTC 2018-20 and ETH 2021-26.
- `verify.py`: 0 look-ahead differences in 12,596 signals; two trades replayed with plain loops match.

## Rules
- **SMC sweep H4** (rule pick): a 3-day swing high / low is taken and closed back, then within 6 candles a strong candle away
  (body >= 0.8 ATR). Market entry one candle later, SL beyond the sweep + 0.1 ATR, TP 1.5R, 10 days max. No trend filter.
- **SMC break + retest H4** (2nd in the rule, promoted only after seeing the last 2 years): a strong candle (>= 1.2 ATR) closes
  beyond the last swing and leaves a gap. Limit at the gap edge (24 h), SL behind the last swing, TP 1.5R, 10 days max.
- **MACD H1 pullback** (rule pick): MACD(12,26,9) cross under zero while price is above EMA50 (mirror for sells), SL = TP = 1.5 ATR.
- **MACD H4**: the Gold MACD rules on H4 (cross + EMA200, 1.5 / 3 ATR). **MACD D1**: cross + EMA50, 1.5 / 4.5 ATR.

## Results (net R after costs)
| | Last 2 years BTC | Last 1 year | BTC 2021-24 (picked on) | BTC 2018-20 fresh | ETH 2021-24 fresh | ETH last 2y fresh | All fresh data pooled |
|---|---|---|---|---|---|---|---|
| SMC sweep H4 | 42 tr, 40 %, PF 1.00, +0.1 | +2.4 | +23.9 | +8.1 | +8.4 | +6.6 | 207 tr, PF 1.22, +23.1, t 1.4 |
| SMC break H4 | 52 tr, 54 %, PF 1.73, +14.5 | +11.8 | +12.9 | -0.6 | -9.2 | -1.0 | 273 tr, PF 1.03, +3.6, t 0.2 |
| SMC break H1 3R (rule pick) | 114 tr, 30 %, PF 0.77, -16.4 | -24.4 | +30.3 | +12.2 | +29.0 | +10.3 | PF 1.10, t 1.0 |
| MACD H1 pullback 1R | 206 tr, 54 %, PF 1.11, +10.3 | +6.1 | +40.0 | -6.6 | -5.5 | +2.1 | 1113 tr, PF 1.00, +0.3, t 0.0 |
| MACD H4 2R | 132 tr, 34 %, PF 1.00, +0.2 | +5.6 | -16.0 | +42.2 | -11.3 | +8.7 | PF 1.09, t 1.1 |
| MACD D1 3R | 24 tr, 17 %, PF 0.61, -7.7 | -3.3 | +22.8 | +12.4 | +3.2 | +8.7 | 105 tr, PF 1.23, +16.5, t 0.9 |
| Gold MACD rules on H1 | 503 tr, 35 %, PF 1.03, +11.7 | -15.9 | +10.0 | +37.9 | +5.3 | -7.3 | PF 1.03, t 0.6 |

(The pooled column counts the last 2 years of BTC too. "Proven" would need t of about 2 or more.)
- At 0.06 % cost over the last 2 years: sweep -0.6R, break H4 +13.9R, MACD H1 -0.3R, MACD H4 -2.8R, Gold MACD rules -13.5R.
- Random entries with the same stop / target did as well in 47 % (sweep), 3 % (break H4), 12 % (MACD H1), 52 % (MACD H4) and
  82 % (MACD D1) of runs. The 3 % is one of many settings tried, so it is weaker than it looks.
- Whole families, last 2 years: 31 % of MACD settings made money (D1 33 %, H4 44 %, H1 19 %), 35 % of sweeps, 47 % of
  breaks (H4 75 %, but only 40 % in 2021-24).

## Target size and time (last 2 years, median)
| | TP hit | stop | target | time to TP, winners (middle half) |
|---|---|---|---|---|
| SMC sweep H4 | 38 % | 2.9 % | 4.4 % | 63 h (28-81) |
| SMC break H4 | 37 % (+29 % closed by time) | 3.7 % | 5.6 % | 60 h (32-141) |
| MACD H1 1R | 54 % | 0.86 % | 0.86 % | 3.6 h (1.3-7.8) |
| MACD H4 2R | 34 % | 1.7 % | 3.4 % | 35 h (23-65) |
| MACD D1 3R | 17 % | 4.5 % | 13.5 % | 16 days (13-22) |

Run: `fetch_data.py`, `run_grid.py <family> <tf>`, `pick.py`, `confirm.py <name>`, `verify.py` (with .venv-mt5). `data/`, `out/` ignored.

# Second search: 40 % wins at 2R (2026-12-19)
The owner asked for a strategy with about 40 % wins and a 2R target (break-even at 2R = 33.3 % plus costs).
Nothing is live. **Best find: 2-hour breakout with a strong candle. 40 % wins at 2R on BTC, promising, not proven.**

## Rules (BTC, 2-hour candles)
1. The candle closes beyond the highest high / lowest low of the 50 candles before it (about 4 days), the first close beyond.
2. Body >= 1.6 x ATR(14), close in the outer 20 % of the candle, volume >= 1.5 x the 20-candle average.
3. Market entry at the close, SL 1 x ATR, TP 2 x ATR (2R). No session or trend filter. One trade at a time.

## How it was found (read this before trusting it)
- 6 families x H1 / H2 / H4 (540 settings, `run2.py`, `pick2.py`), then breakout + strong candle (864 settings, `run3.py`,
  `pick3.py`). With the first search, 1,908 settings in total. Rule: on 2021-24 only, BTC >= 80 trades with >= 40 % wins, 3 of 4
  years positive, ETH positive, neighbours positive.
- **The rule's own pick was a 1-hour version and it FAILED the last 2 years** (32 % wins, -8.9R). H2 was chosen because 96 % of
  the H2 settings made money in the last 2 years, so that BTC result is no longer a clean test. The H2 setting itself was
  then locked from 2021-24 only, before the fresh data below was opened.
- The other families reached 40 % on 2021-24 and fell to 22-38 % in the last 2 years.

## Locked setting (2R, cost 0.02 % + night swap)
| Data | Trades | Win | PF | Net R | Max DD |
|---|---|---|---|---|---|
| BTC 2021-24 (chosen on) | 155 | 42.6 % | 1.43 | +39.4 | 9 |
| BTC last 2 years | 87 | 40.2 % | 1.29 | +15.4 | 11 |
| BTC last 1 year | 37 | 45.9 % | 1.62 | +12.8 | 5 |
| BTC 2018-20 (fresh) | 113 | 39.8 % | 1.28 | +19.6 | 13 |
| ETH last 2 years (fresh) | 67 | 46.3 % | 1.67 | +24.7 | 11 |
| SOL 2021-24 / last 2y (fresh) | 126 / 69 | 40.5 / 42.0 % | 1.34 / 1.41 | +25.5 / +16.8 | 11 / 6 |
| BNB 2021-24 / last 2y (fresh) | 122 / 78 | 35.2 / 34.6 % | 1.06 / 1.02 | +4.8 / +1.0 | 11 / 14 |
| LTC 2021-24 / last 2y (fresh) | 103 / 52 | 31.1 / 32.7 % | 0.88 / 0.95 | -8.5 / -1.8 | 12 / 12 |
| XRP 2021-24 / last 2y (fresh) | 86 / 68 | 29.1 / 26.5 % | 0.80 / 0.70 | -12.2 / -15.1 | 21 / 22 |

- All data that did not choose it: 884 trades, 36.0 %, +54.8R, avg +0.062R, 15 % chance the true average is zero or less
  (months resampled). BTC 2018-20 + last 2 years: 200 trades, 40.0 %, +35.0R, 4 % chance. The 4 other coins: +10.5R, 42 %.
- Cost 0.06 %: BTC last 2 years +11.1R, BTC 2018-20 +15.7R. 2-hour candles shifted by 1 hour: 40.0 % / +13.7R and 40.2 % / +16.2R.
  3-hour candles: 37.5 % / +5.8R. But the whole grid shifted by 1 hour weakens on BTC in the last 2 years (median win 35.1 %, 58 % make money).
- Random entries (same side, stop, target) do as well in 10 % (BTC last 2y), 6 % (BTC 2018-20) and 1.8 % (ETH last 2y) of runs.
- Last 2 years: half-years -3.5 / +6.1 / +2.4 / +10.5R; buys 37 % +3.3R, sells 44 % +12.1R; longest losing streak 11; 3.6 trades a month.
- Stop 0.88 % and target 1.75 % of price (median). Winners reach TP in 6.5 h (middle half 2.9-11.8 h), losers stop in 2.6 h.
- `verify2.py`: 0 look-ahead differences in 1,053 signals, all 87 trades replayed with a plain loop match.

Run: `run2.py <family>`, `pick2.py`, `run3.py <tf>`, `pick3.py`, `confirm2.py <dataset> <tf> [shift]`, `verify2.py look|random|detail|pooled`.
