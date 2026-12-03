# Liquidity sweep → order block → FVG model on gold (2026-12-02)

Source: Brad Goh, "How I Combine Liquidity Sweeps, Order Blocks and FVGs For SNIPER Entries" (youtu.be/MypSrcfiqtM).
The video shows no statistics, so the model was written as exact rules (`model.py`) and replayed on
**OANDA XAU_USD M5, 2024-12-01 → 2026-12-01 (141,827 bars, gold 2,649 → 3,595)**.

- **Pattern on mid prices; every fill on bid/ask.** Sell limits fill on the bid and stops are checked on the ask (buys mirrored).
- **Same-candle ambiguity always goes against us.** On the fill candle only the stop is checked, and stop + target in one candle counts as the stop.
- **Stop exits pay +0.05 slippage.** One position at a time.
- **Train / test split.** TRAIN = setups before 2026-04-01 (settings picked here only). TEST = 2026-04-01 onward, never seen while picking.
- **Two cost levels:** OANDA's own spread (median 0.63) and Exness-like spread (fixed 0.25; Exness XAUUSDm median is 0.24).
- **Grid:** 6,912 settings (swing size, pool lookback, bars to confirm, displacement size, CHoCH required or not, entry type, RR, order life, H1 bias, session).

## 1. The generic idea has no edge

| | Exness cost | OANDA cost |
|---|---|---|
| median profit factor, train / test | 0.91 / 0.89 | 0.80 / 0.85 |
| settings with PF > 1 on the unseen test | 31 % | 24 % |
| the 15 best train settings on the unseen test | PF 0.73 – 1.05 | PF 0.63 – 0.99 |

Picking the best-looking settings on the past does not carry forward. That's the classic curve-fit failure.

## 2. The video's rules as written (fixed before any result was seen) hold up

- **Pool:** the 8-hour (96-bar) high or low, and that bar must be a confirmed swing (3 bars each side).
- **Sweep and displacement:** the sweep candle closes back inside, then within 6 candles a strong candle (body ≥ 1.2 × ATR14) moves away.
- **Entry:** sell or buy limit at the FVG left by that move, or at the OB if there's no FVG.
- **Stop and target:** SL beyond the sweep wick + 0.1 ATR + spread, TP 2R.
- **Filter:** trade only with the H1 trend (H1 close vs EMA50).

| | trades | win % | PF | net R | max DD | quarters + |
|---|---|---|---|---|---|---|
| Exness cost, train | 41 | 41.5 | 1.33 | +8.0 | | |
| Exness cost, **test (unseen)** | 16 | 56.2 | 2.51 | +10.6 | | |
| Exness cost, all, 2R | 57 | 45.6 | **1.60** | **+18.6** | 8.1R | 7 / 8 |
| Exness cost, all, 3R | 57 | 42.1 | 2.01 | +33.5 | 9.1R | 7 / 8 |
| OANDA cost, all, 2R | 56 | 41.1 | 1.32 | +10.6 | 9.1R | 5 / 8 |

**One change at a time (Exness cost, whole period).** Most variations stay positive:
- swing 2;
- 4-hour pools;
- 3 bars to confirm;
- displacement 0.8 or 1.6;
- FVG edge or middle;
- RR 1.5 or 3;
- order life 1 hour;
- London/NY only.

**These lose:**
- 1-day pools (PF 0.76);
- OB-only entries (PF 0.83);
- **no H1 trend filter (PF 1.04, break-even)**.

The H1 trend agreement and the FVG entry are what carry it.

## 3. Honest caveats

- **Only ~2.4 trades a month, 57 in two years.** The mean is about 1.7 standard errors above zero, so luck is not ruled out.
- **Shorts made most of it** (19 trades, +16.6R). Longs were about flat (38 trades, +2.0R) during a year in which gold rose ~36 %.
- **Stops are wide.** Median 8.5 gold points; 10 % of trades need more than 23. With a $10 risk, about a quarter of the signals need a stop bigger than one 0.01 lot allows.
- **Losing runs of 8–9 in a row** happened. The worst month was −3R.

## Verdict

- **Not proven enough for real money yet,** but the strict version is the first SMC-style rule set here that stayed positive on unseen data and at both cost levels.
- **Next step:** forward-test it (paper signals) for 2–3 months.
- **For manual trades now:** only take sweep setups when the H1 trend agrees, enter at the FVG (not a plain OB), and skip 1-day-high sweeps without an FVG.

Files: `model.py` (rules + simulator), `run_test.py` / `analyze.py` (grid + summary), `fetch_oanda.py` (data, run on the VPS).

## 4. Scalp version, last 3 months (added 2026-12-03, `scalp_test.py`)

The same rules on **M1 and M5 with short pools (30 min – 8 h) and short holds**, OANDA M1, Sep 1 – Dec 1 2026.
Settings were picked on Sep + Oct and judged on Nov (unseen). There were 27,648 settings, at Exness and OANDA costs.

**On the 3 months:**
- **M5 scalp fails:** median unseen PF 0.27–0.37, and 0 % of settings were positive in both parts.
- **M1:** most settings lost in Sep–Oct (median PF 0.75) and won in Nov (median 1.19). That's the regime changing, not an edge.
- **One cluster looked good:** M1, 30-min pools, displacement ≥ 1.5 × ATR within 10 bars, FVG entry, H1 trend, 2R.
  It made PF 1.29 / +11.0R over the 3 months, with 62 trades (~20 a month).

**On the 21 OLDER months (Dec 2024 – Aug 2026, never used in this scalp selection):**
- **The same cluster loses:** PF 0.89 / −33.9R at Exness cost and PF 0.78 / −66.3R at OANDA cost.
- **Every one-step neighbour loses there too.**
- 5 of 6 older quarters were negative at Exness cost.

**Verdict: the M1/M5 scalp version has no edge.** The last 3 months were a favourable stretch.
3 months is not enough to judge a scalp model, so always check older data before building a bot.
The only version that survived is the slow one (8 h pools on M5 with the H1 trend filter, ~2–3 trades a month).
