# Order-flow sweep model ("All seven, or no trade") — RESULTS (2026-12-10)

**Verdict: REJECTED. No version has a proven edge. Not added to the engine.**

## What was tested

The owner's two slides were turned into fixed rules before any test (full text in `model.py`):

1. A level from the map: equal highs/lows (4 h), previous day high/low, or the Asia/London session high/low.
   - Variant LOCAL also adds the 2-hour swing high/low.
2. A sweep: the bar trades through the level and closes back inside it.
3. Absorption or exhaustion on the sweep bar:
   - delta with the sweep but the bar closes against it (absorption), or
   - near-zero delta (exhaustion).
4. A displacement bar within 3 bars:
   - body at least 1 ATR, closing in its outer 30%;
   - one-sided delta: top 30% of such bars.
5. CVD agrees, or diverges our way.
6. Not a news bar (08:30, 10:00 or 14:00 New York time). Closed bars only.
7. Entry and exit:
   - limit entry at 50% of the displacement bar, valid for 30 minutes;
   - stop beyond the sweep plus 0.05 ATR;
   - main target 2R, also tested at 1, 1.5 and 3R;
   - time exit after 2 hours.

**How each market was simulated:**

| Market | Delta / CVD | Fills and costs |
|---|---|---|
| Gold, OANDA M1 | **Proxy**: tick volume × candle body share. No historical gold footprint exists. | Bid/ask fills; stop counted first when one bar hits both. |
| BTC and ETH, Binance M1 | **Real** taker buy minus taker sell volume | Mid price + 0.06% round trip |

**Test periods:**
- **LAST:** the 6 months asked for, 2026-06-09 → 2026-12-09.
- **PRIOR:** the 6 months before.
- **Gold OLDER:** 2024-12-20 → 2025-12-09.

THETA (the "top 30%" cut-off for item 4) was calibrated on PRIOR only.

The code was checked by hand on two trades: sweep, displacement, 50% entry, stop and target all followed the rules.

## Main spec (all 7, map levels, 2R)

| Market | LAST 6 months | PRIOR 6 months |
|---|---|---|
| Gold | 4 trades, 25% win, −0.6R | 3 trades, +1.8R |
| BTC (real flow) | 5 trades, 0% win, −5.8R | 5 trades, −6.8R |
| ETH (real flow) | 6 trades, 33% win, −0.4R | 5 trades, −0.5R |

"All seven" fires about once a month on 5-minute bars, which is too rare to trade, and it doesn't win.

## The price-action skeleton without order flow (map levels, 2R)

| Market | LAST 6 months | PRIOR 6 months |
|---|---|---|
| Gold | 38 trades, 34% win, −2.6R | 39 trades, +6.6R |
| BTC | 66 trades, 24% win, −40.8R | 53 trades, −20.5R |
| ETH | 74 trades, 42% win, −4.1R | 57 trades, −7.7R |

With LOCAL levels (2–3 times more trades) the results are the same or worse:
- gold about 0R in both periods;
- BTC −114R;
- ETH −26R.

## Does any order-flow item help? (`ablation.py`)

**With REAL flow (BTC, ETH): no item helps in both periods.**
- BTC loses under every filter.
- Some ETH items are positive in LAST but negative in PRIOR.

**Gold (proxy): the absorption check looked good in both 6-month periods:**
- map levels: +3.4R from 16 trades, and +11.2R from 18 trades;
- all 7 with a looser 50% one-sided cut: +4.8R from 11 trades, and +6.9R from 6 trades.

**The older year (`older_check.py`, rules unchanged) does not confirm it:**
- absorption only, map levels: +1.3R from 27 trades (about flat), and −5.5R from 13 trades in Dec 2024 – Jun 2025;
- absorption only, local levels: −5.5R;
- all 7: −2.5R (top 30%) and +0.2R (top 50%);
- the skeleton: −16.8R (map) and −44.6R (local).

The gold hint came from small samples, after looking at many variants, using a proxy for delta. **Treat it as noise.**

## Why it fails, in short

- The sweep-reversal skeleton has no edge on 5-minute gold, BTC or ETH in 2025-26. A sweep is followed by continuation about as often as by reversal.
- Real order flow (crypto) does not separate the good sweeps from the bad ones.
- "All seven" is so strict that it leaves only a handful of trades, and those don't win either.

## Files
- `model.py`: the rules.
- `run_test.py`: the main grid; writes `out/results.json`.
- `ablation.py`: each order-flow item on its own.
- `older_check.py`: the older gold year.
- `fetch_binance.py`: 1-minute klines with taker volume.
- Data (git-excluded): `data/`, plus the gold cache in `research/smc_sweep/data/` and the top-up file.
