# Scalp search: 1-2+ trades a day, high RR (2026-12-19, nothing live)
The owner asked for a scalp that fires 1-2 times a day with a good RR (about 40 % wins is enough), then said: do not worry about
cost or spread. **Best find: BTC VWAP cross on 30-minute candles, 3R target: 2.5 trades a day, 31 % wins. Thin edge, not
proven: it was flat in 2018-20. No setting gave a lasting 40 % at 2R with 1-2 trades a day.**

## Search
Seven families (breakout, RSI pullback, Bollinger squeeze, Supertrend flip, flag limit, session range, VWAP cross) x M5 / M15 / M30,
BTC (ETH as the check) and 10 years of OANDA gold. Exits on M5 candles, stop first, 12 h limit, one trade at a time.
1. After costs, 2R (`scalp.py`, `pick.py`, `gold.py`, `pick_gold.py`): BTC 1,376 settings, 2 pass, both lose the last 2 years (-40R, -62R).
   Gold 1,416 settings, 2 pass (the same trades), last 2 years -6R. Before costs the typical setting is about break-even.
2. Before costs, 2R and 3R (`free.py`, `pick_free.py`): 4,199 settings. BTC: 125 pass on 2021-24; 82 % of them up in the last 2 years
   before costs, 24 % after costs. Gold: 20 pass.

## BTC VWAP cross (C1 in `confirm_vwap.py`)
30-minute candle closes back over the daily VWAP (reset 00:00 UTC) after price was at least 1 ATR on the other side in the last 12
candles. Market entry, SL 1 ATR, TP 3R, closed after 12 h. All day, buys and sells.
The rule's first pick was C2 (12-21 UTC, 0.5 ATR): last 2 years +49R before, -5R after costs. C1 was taken for its trade count after
seeing the last 2 years, so only the other data sets are a clean test.

| Data | Trades a day | Win | Before costs | After costs |
|---|---|---|---|---|
| BTC 2021-24 (chosen on) | 2.4 | 31.6 % | +268R | +113R |
| BTC last 2 years | 2.5 | 31.2 % | +151R | +43R |
| BTC last 1 year | 2.5 | 30.5 % | +61R | +7R |
| BTC 2018-20 (fresh) | 2.1 | 29.7 % | +4R | -82R |
| ETH 2021-24 / last 2y | 2.4 | 31.6 / 29.6 % | +255 / +57R | +126 / -10R |
| SOL 2021-24 / last 2y | 2.4 | 29.7 / 31.2 % | +142 / +158R | +69 / +102R |
| BNB 2021-24 / last 2y | 2.4 | 30.7 / 28.0 % | +227 / +13R | +96 / -84R |
| LTC 2021-24 / last 2y | 2.5 | 29.4 / 28.8 % | +91 / -25R | -12 / -87R |
| XRP 2021-24 / last 2y | 2.4 | 28.9 / 28.6 % | -55 / -49R | -162 / -112R |
| Gold 2019-24 / last 2y | 2.4 | 29.4 / 27.5 % | +94 / -17R | -182 / -74R |

Target size, BTC last 2 years (win, before / after costs): 1.5R 43 % +133 / +9R; 2R 37 % +105 / -11R; 2.5R 34 % +181 / +71R; 3R 31 % +151 / +43R;
4R 29 % +163 / +60R.
- Last 2 years: 22 % hit TP (median 3.7 h), 67 % stop (1.4 h), 11 % closed at 12 h (+0.75R on average). Losing streak 14, biggest drop 38R
  before and 54R after costs. 7 of 25 months lose before costs, 11 after. Stop 0.41 %, target 1.23 % of price. Cost 0.059R a trade.
- Random entries: as good in 1 % of runs (last 2 years), 14 % (2018-20).
- Look-ahead check 25,887 signals, 0 differences; all 1,820 trades replayed with a plain loop match.

## Side finding: the live gold VWAP + Supertrend rules over 10 years
A close copy (Supertrend 10/3 flip, VWAP side, 12-21 UTC, SL 1.5 / TP 3 ATR, M5, 12 h limit; no daily cap or cooldown), before / after costs:
2017-18 -16 / -88R; 2019-24 -231 / -467R (30.8 % wins); 2025 +5 / -26R; 2026 +34 / +14R (36.9 % wins). Its backtest record is
2026 only, so its edge may be just this year. Not the live engine: re-test with the real one before changing the bot.

## Last month (19 Nov - 19 Dec 2026, `month.py 30`, `month_pdf.py`)
75 trades (2.5 a day), 33 % wins, 21 TP / 50 SL / 4 time exits, +18.4R before and **+16.1R after costs**, worst drop 11.7R, 11 losses in a row.
Sells 26 trades +17.7R, buys 49 trades -1.6R (BTC fell from 63,119 to 46,758). Better than 84 % of the 30-day windows of the last 2 years;
the normal window ends at about +0.1R after costs (middle 80 %: -13.9 to +18.4R, half of them lose).

## Live as alerts only (since 2026-12-19, owner: "add this as a signal only into our telegram")
`vwap_scalp_live.py` (`vwap-scalp.service`), rules in `strategies/vwap_cross/engine.py`, tag `vwap-btc`. `live_parity.py <from> <to>` replays the
real bot code candle by candle (restarting it before every candle): 12 months in 6 two-month parts, 925 trades, 0 differences in entry / SL / TP,
and the live resolver's own scoring gives the same result for all of them.
