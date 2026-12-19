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
