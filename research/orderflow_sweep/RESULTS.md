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

## 2026-12-10 update: REAL COMEX gold order flow, 1 month (Databento TBBO, `run_real_gc.py`)

**Data**
- Source: GC front contract (`GC.v.0`) from Databento, 2026-11-06 to 2026-12-09 13:30 UTC.
- 2,333,167 trades. Each has its aggressor side, verified: side B prints at the ask 97.7% of the time, side A at the bid 97.7%.
- Each trade also carries the best bid/ask just before it.
- Cost: $4.87 of the free credit.
- The roll GCZ6 → GCG7 on 2026-11-27 was back-adjusted (+28.7).

**How this run differs from the proxy test**
- Delta and CVD are real.
- Fills use the real bid/ask, plus $5 commission per contract round trip.
- The footprint rules were fixed before running:
  - absorption: at least 25% of the sweep bar's volume is aggressive volume beyond the level;
  - exhaustion: the outer 2 rows of $0.50 hold at most 5% of the bar's volume;
  - one-sided displacement: the opposite side is at most 30%;
  - plus CVD.

**Results**

| Version (2R) | Setups | Trades | Win | Result |
|---|---|---|---|---|
| All 7, map levels | **0** | 0 | - | - |
| All 7, + local levels | **0** | 0 | - | - |
| Price action only, map levels | 8 | 4 | 50% | +0.7R |
| Price action only, + local levels | 15 setups that traded | 15 | 47% | +2.2R (but −3.4R at 1R and −4.7R at 3R) |

**Why "all seven" never fires on real gold**
- The **one-sided displacement** rule fails.
- 741 displacement-shaped M5 candles in the month: the "missing" side is still **45% of volume at the median** (10th percentile 36%).
- Only 30 of 741 have 30% or less, and almost all of those are thin bars: just **4 of the 372 busier bars**.
- On a 5-minute gold candle, one side is never really missing.
- Item 3 (absorption or exhaustion) passed on 3 of 8 map setups. CVD passed on 8 of 8.

**Verdict**
- One month is far too small a sample to judge the price-action version (4 to 15 trades).
- The strict 7-point checklist as written cannot be traded on 5-minute real GC.
- A longer real-data test costs about $26 for 6 months (TBBO), inside the free credit.

### Same real month with the SLIDE's own definitions (variant SLIDE in `run_real_gc.py`)

**Rules (the slide's wording)**
- Absorption: "delta +126 and a red close" / "delta −1 at a new low". This is the model.py absorb flag, now on real delta.
- Displacement: "zero buyers" (opposite side 30% or less) **or** "stacked buy imbalances" (3+ diagonal rows at 3×).

**The slide's own example is not in the real GC data for 6 Nov – 9 Dec.**
- Only one 5-minute bar had a high of exactly 3755.6: 19 Nov 02:00 UTC. The next bar did not sweep it.
- So the example is from another date or market, or it is a made-up teaching example.

| Version | Trades | Win | 1R | 1.5R | 2R | 3R |
|---|---|---|---|---|---|---|
| SLIDE, map levels | 3 | 2 | +0.7R | +1.2R | +1.7R | +2.7R |
| SLIDE, + local levels | 6 | 4 (at 2R) | −0.3R (4 trades) | +3.2R | +4.7R | +1.7R |

**What qualified**
- Every trade qualified through **stacked imbalances**. None qualified through "zero buyers": the opposite side was 39–48%.
- Positive in this month, but 3–6 trades cannot separate skill from luck.
- The proxy test's gold hint looked like this too, then failed the older year.
- **Needs the 6-month real test before any decision.**

## 2026-12-10: 6 MONTHS of real COMEX gold (Databento TBBO, 2026-06-09 → 2026-12-09 13:30)

**Data**
- 12.4 million real trades, each with its aggressor side and the bid/ask before it.
- Two rolls back-adjusted: Aug → Dec on 2026-07-31 (+64.9) and Dec → Feb on 2026-11-27 (+28.7).
- Cost: $20.96 extra, so $25.83 in total from the free credit.
- The rules are the SLIDE variant, unchanged since the 1-month run.
- Five of the six months (Jun to 5 Nov) were never seen before this run.

| Version | Trades | 1R | 1.5R | **2R** | 3R |
|---|---|---|---|---|---|
| SLIDE, map levels | 13 | +2.7R (64% win) | +1.5R | **+3.0R, 46% win, PF 1.47, DD −2R** | +0.8R |
| SLIDE, + local levels | 30 | +5.4R (61% win) | +8.2R (PF 1.65) | **+7.1R, 50% win, PF 1.52, DD −5R** | +0.9R |
| Price action only, map (no order flow) | 36 | −1.1R | +0.3R | +1.3R (PF 1.06) | +3.4R |
| Price action only, + local | 91 | −4.4R | −0.5R | +5.2R (PF 1.10) | −2.6R |
| My strict version (opposite side ≤ 30%) | 0–1 | – | – | – | – |

**SLIDE, + local, 2R: the details**
- First 3 months: +3.8R from 10 trades. Last 3 months: +3.3R from 20 trades.
- By month: Jun +0.3, Jul +2.5, Aug +1.0, Sep +3.2, **Oct −3.1**, Nov +4.5, Dec (8 days) −1.3.
- Sells +6.7R from 17. Buys +0.4R from 13.
- By session: Asia +4.4R from 10, London +2.5R from 3, NY +2.2R from 15.
- Exits: TP 7, SL 13, time 10.

**What it means**
- The order-flow checks lift the average trade from about +0.05R (price action only) to about +0.24R.
- It is positive at 1R, 1.5R and 2R, and positive in both halves of the period.
- It is weak at 3R.
- It is **not yet statistically proven**: 30 trades, t ≈ 0.9.
- Frequency is about 5 trades a month.
- **Decision: the user builds it (2026-12-10). Start as alerts, then size small.**

## 2026-12-10: the 4-POINT CHECKLIST only ("Two setups, one half hour"), real GC, 6 months

**Rules** (the owner asked for exactly these 4; code in `strategies/orderflow_sweep/engine.py`, run `python -m strategies.orderflow_sweep.backtester`):
1. **Sweep** of the previous candle's high/low, or of equal highs/lows; the candle closes back inside.
2. **Absorption:** delta with the sweep and a close against it, or delta of 10% of volume or less.
3. **Displacement** on the very next candle: body ≥ 1 ATR, close in the outer 30%, and either the other side ≤ 30% or 3+ stacked imbalances.
4. **Entry** at 50% of the displacement candle, stop beyond the sweep, target 2R.

There is no map, CVD or news filter. Prices are the real quoted prices, with signals near a contract roll skipped. Real bid/ask fills, plus $5 commission per contract.

The slide's own example (3,755.6 / 3,734.7) is not in the 6 months of real GC front-contract trades.

| Version | Signals | Trades | 1R | 1.5R | **2R** | 3R |
|---|---|---|---|---|---|---|
| 4-check (previous candle + equal highs/lows) | 350 | 214 | −11.2R | −3.8R | **+11.4R, 38% win, PF 1.09, DD −13.5R** | +3.5R |
| 4-check, equal highs/lows only | 4 | 3 | +1.0R | −0.5R | 0R | +1.0R |
| Price action only (checks 2–3 removed) | 856 | 496 | −40.0R | −23.5R | 0R | +14.9R |

**Main version at 2R, broken down**
- First 3 months: +4.7R from 100 trades. Last 3 months: +6.7R from 114 trades.
- By month: Jun +5.7, Jul −4.5, Aug +5.3, Sep +0.7, Oct −1.0, Nov −1.3, Dec +6.5.
- **By session: Asia +20.8R from 65 trades (PF 1.62), London −7.5R from 43, NY −3.8R from 96.**
  This was found after the fact, so it is a lead, not a rule.

**What it means**
- The order-flow checks do help: about +0.05R per trade better than price action alone at every target.
- On their own, the 4 checks are only about break-even: +0.05R per trade at 2R, and negative at 1R and 1.5R.
- The same checks at **map levels** (equal highs/lows, previous day high/low, Asia/London highs/lows, local swing), plus CVD, made +0.24R per trade (30 trades, +7.1R, the SLIDE section above).
- So **the level matters**: a sweep of just the previous candle is too common to carry an edge.

## 2026-12-10: 2-YEAR OUT-OF-SAMPLE TEST of the 4-point checklist — REJECTED (`validate_2y.py`)

**Data:** 2 new years of real GC front-contract trades with the aggressor side (Databento `trades`, 2024-06-05 → 2026-06-05,
53.8 million trades, $67.72 of the free credit). The rules, the 3 versions and the pass marks were **locked before the data was
downloaded**. V1 = the slide (previous candle or equal highs/lows). V2 = map levels only (equal H/L, previous CME day H/L,
Asia / London H/L, 2-hour swing) = the main version. Control = the same sweeps without the order-flow checks.

**Fills:** the new years have no quotes, so every period uses one strict trade-based rule (`engine.build_m1_trades`):
- a limit needs a trade 1 tick through it;
- a stop counts 1 tick early (CME stops trigger on trades);
- exits pay 1 tick;
- plus $5 commission.

On the old 6 months the TBBO bid/ask rule came out lower still (V1 −0.03R, V2 −0.10R per trade), because quotes sometimes
flicker through a stop with no trade there.

| 2 new years, 2R | Trades | Win | Net | Avg / trade | PF | Max DD |
|---|---|---|---|---|---|---|
| **V2 4-check (main)** | 61 | 36% | **−4.9R** | −0.08R | 0.88 | −12.4R |
| V2 control (no order flow) | 205 | 30% | −44.6R | −0.22R | 0.69 | −43.5R |
| V1 4-check (the slide) | 658 | 33% | **−90.4R** | −0.14R | 0.79 | −92.6R |
| V1 control | 1,666 | 33% | −182.3R | −0.11R | 0.83 | −184.2R |

The other targets lose too: V1 at 1R / 1.5R / 3R = −80.9 / −68.3 / −72.9R. V2 at 1R = +3.5R from 40 trades, at 3R = −4.9R.

**Pass marks (V2, 2R) — 1 of 6 passed:**
- avg −0.08R (needed +0.15): **FAIL**
- PF 0.88 (needed 1.20): **FAIL**
- years +4.6R / −9.5R (both positive needed): **FAIL**
- 4 of 8 quarters positive (needed 5): **FAIL**
- max drawdown −12.4R (needed better than −15R): pass
- after the bid/ask gap −0.18R: **FAIL**

**Stress:** every setting moved one notch still loses, for both versions.
- V1 Monte Carlo: 99.7% chance the total is below zero.
- V2 Monte Carlo: 69%; worst 5% drawdown −24.9R.

**Asia lead (found on the old 6 months):** not confirmed. V1 Asia −30.5R from 199 trades; V2 Asia +0.5R from 14.

**All 2.5 years at 2R:** V2 +0.8R from 79 trades (PF 1.02), V1 −73.1R from 871.

**The slide's own example** (3,755.6 high, 3,734.7 equal lows) is not in any of the 2.5 years of GC front-contract trades.

**Verdict:**
- The 4-point checklist has **no edge** on real COMEX gold.
- The good 6 months (V1 +11.4R) did not repeat.
- The order-flow checks make V2 lose less than its control (−0.08 vs −0.22R a trade), but not win.
- Do not build the live Bookmap/Databento bridge for this strategy.

Files:
- `validate_2y.py` (build per period + report), `fetch_gc_trades.py`
- `out/validate_2y.log` / `.json`, `out/val_trades_V1.csv` / `V2.csv`
- engine: `strategies/orderflow_sweep/engine.py` (map levels, `find_candidates` / `select`, trade-based fills)
