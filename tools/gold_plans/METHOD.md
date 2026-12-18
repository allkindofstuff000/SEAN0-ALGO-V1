# Gold plans: the method (lesson)

How we build the 3 gold trade plans (buy and sell) and the Word doc, as used on 14-16 Dec 2026.
This is a manual chart read, not a bot. Nothing here places orders: the owner takes the trades.

Honest note: the framework as a whole is NOT backtested. The strict sweep -> order block -> gap model
only held up in our tests WITH the H1 trend filter and a gap entry (research/smc_sweep). The automated
version behind the Gold SMC alerts loses over 10 years. Treat a plan as a structured read, not a proven edge.

## 1. Before anything: time and news

- Gold pauses every day 22:00-23:00 UTC in winter (04:00-05:00 Dhaka), 21:00-22:00 UTC in summer.
  The hour before it is thin. Plans are cancelled into the pause.
- US High news (CPI, NFP, PPI, Retail Sales, FOMC): no new entries from 30 min before to 15 min after.
  Check the dashboard News page or `GET /api/news/calendar`.

## 2. Top-down read

1. Daily / H4: the big range. Its high and low are the outside pools (old day highs and lows, equal highs and lows).
2. H1: trend by EMA50 vs EMA200, and where the H1 EMA200 sits (often a level).
3. M15 / M5: structure (higher highs and higher lows or the opposite), the last break, the last strong move.
4. **Structure line (always, since 18 Dec 2026):** label the swings on Daily / H4 / H1 / M5 with the SEAN SCHOOL rule
   (swing = wick beyond the 3 candles each side; SH / SL first, then HH / LH and HL / LL vs the last swing on that
   side; within 0.1 ATR = equal). Dump GC1! bars with `node tools/gold_plans/dump_gc_bars.js <SEAN 7 page id> <out.json>`,
   then `python tools/gold_plans/structure.py <out.json>`: it prints the labels, the read (UP / DOWN / SQUEEZE /
   WIDENING), the last swing high / low (broken or not) and any forming swing (not confirmed yet).
   - Direction comes from H4 / H1. M5 structure flips all day: use it only for the trigger.
   - Write it in the market read as a **Structure** section: rows H4, H1, M5 (Daily optional), **Bias** (which plan is
     with the structure, which is against it) and one **Kills X** row per plan = the swing whose 15m close-through
     ends that plan.
   - Structure is a map and a filter, not an edge: 10 years of gold sweeps with the H1 trend still lose a little
     (research/liquidity_rank/RESULTS.md, -0.16R with vs -0.36R against). It sets direction, SL and TP; the entry
     model and the order-flow checks still decide the trade.

## 3. Liquidity map (always, before any idea)

- **Above** (buy-side): old highs, equal highs, session highs, PDH. Mark each one swept or not swept.
- **Below** (sell-side): old lows, equal lows, session lows, PDL. Swept or not.
- **Inside**: 5m / 15m gaps (FVG), the base / order block the last move started from, the range middle.
- **Flow**: an outside pool gets taken -> price comes back to an inside level (fills a gap) -> then heads
  for the opposite outside pool. Trade in that direction.
- **No trade**: middle of the range, a target that needs a fresh break right after the other side was swept,
  news windows.

## 3b. Volume profile (FRVP, since 18 Dec 2026)

Where the volume traded. It shows where price was ACCEPTED (thick) and where it was REJECTED (thin).

- **Words:**
  - POC = the most traded price.
  - Value area (VAL to VAH) = where 70% of the volume traded.
  - HVN = a thick zone: price slows and chops there.
  - LVN = a thin zone: price moved fast through it and tends to do it again.
- **Get the numbers:** `python tools/gold_plans/volume_profile.py <bars.json>`, using the same dump as `structure.py`.
  - It prints yesterday's POC / VAH / VAL, and whether that POC was traded again ("naked" if not).
  - It prints today's developing POC / VAH / VAL.
  - It prints the HVN and LVN zones of yesterday + today.
  - It says where price is now. `--from/--to` reads any other window.
  - Checked against TradingView's own FRVP on 18 Dec: the row volumes match within 0.5%, and the HVN / LVN zones
    within 1-2 points. POC and value area use TradingView's 24 rows, the same as the drawing.
- **On the chart:** one Fixed Range Volume Profile drawing on SEAN 7, in the gray / black style.
  - It runs from yesterday's CME open (05:00 Dhaka in winter, 04:00 in summer) to the last candle.
  - Move its right end at every read.
- **How it is used (a filter and a map, like structure; the entry model still decides):**
  1. **Entry:** an OB / gap at the EDGE of an HVN or at the value edge is +1 for the grade (VAH for sells, VAL for buys).
     An entry in the middle of an HVN = chop: price can sit there and hit the stop on noise.
  2. **LVN = fast lane:** once a 5-min candle closes inside an LVN, price usually runs to the next HVN. A sweep that
     is rejected at an LVN edge is strong. A limit order resting INSIDE an LVN is weak: price rarely stops there.
  3. **SL:** beyond the HVN or LVN edge the idea uses (with the pool rule), never in the middle of an HVN.
  4. **TP:** TP1 a little before the next HVN edge or POC (price slows there). The runner can cross an LVN to the
     HVN after it.
  5. **Naked POC** (yesterday's POC not traded since) = a magnet. Put it in the liquidity map like a pool.
  6. **Value:** opening outside yesterday's value and coming back inside it gives room to the other side of value,
     but only when the structure and the order flow agree. Use value only on a ONE-PEAK profile. When the tool prints
     MULTI-PEAK (two or more thick zones split by thin gaps, common on gold), the 70% edges hang on single rows. On
     18 Dec the tool said 3666-3717 and the FRVP 3681.5-3728 for the same data. Then the HVN / LVN zones lead.
- **Honest note:** this is not tested on our data. The volume is GC futures volume from TradingView. It shows WHERE
  trading happened, not who was aggressive: CVD and bubbles on Bookmap still say that.
- **In the doc:** a **Volume profile** section in the market read.
  - Rows: Yesterday, Today, HVN, LVN and Now.
  - Plus one **Profile X** row per plan: where its entry, SL and TP sit on the profile.

## 4. Entry model

- **Sweep -> order block -> gap**: price takes a pool (the trap), moves away hard (the move leaves a gap),
  we enter on the pullback into the gap or the order block. Never mid-range, never the big candle's close.
- **Wait for the close**: a wick through a level is not a break. The trigger is a candle CLOSE
  (5-min for entries, 15-min for "the idea failed").
- **Break and retest**: after a 15-min close through a level, wait for price to come back to it and
  get rejected on the 1-min (wick into the level, close back away).
- **Don't chase**: if price has run past the entry zone, let it go. (16 Dec: a buy taken at the spike,
  5 points above "don't chase above 3737", was stopped out.)
- **SL**: beyond the pool that protects the idea, never just behind an obvious high or low.
- **TP**: TP1 at the nearest pool (take half, SL to entry), TP3 at the next real pool, about 2R.

## 5. Grade every plan (A / B / C)

H1 trend agrees · a real pool was swept and price closed back · strong move away (about 1.2 x ATR or more) ·
entry at the gap on the pullback · stop beyond the sweep · target 2R or the next pool ·
entry at an HVN / value edge (not mid-HVN, not resting inside an LVN) with TP1 before the next HVN.
More boxes ticked = higher grade. Against the H1 trend = B- at best.

## 6. Order flow checks (Bookmap, gold futures)

**Walls (resting orders)**
- A wall can be **stacked** (it holds, refills) or **pulled** (cancelled before price gets there).
  Count a wall only when price trades into it and it holds. Re-read the book right before each update.

**CVD** (running score of market orders: buyers hitting the ask = up, sellers hitting the bid = down)
- Price and CVD move the same way = the move is real.
- CVD falls but price holds = buyers soak up the selling (bounce sign).
- CVD rises but price stalls = a sell wall soaks up the buying (drop sign).
- Each plan gets numbers: HOLD / CAREFUL / GET OUT (open trade) or SETUP / ENTRY / SKIP (waiting plan).

**Bubbles** (green = buyers at market, red = sellers at market, bigger = more lots)
- Bubbles THROUGH a wall, and the wall shrinks to nothing = it was EATEN; price breaks that way.
- Bubbles AT a wall that keeps refilling while price doesn't move = ABSORPTION; the wall side wins.
- Wall gone with NO bubbles = PULLED, not eaten; the move can be fast but often snaps back.

## 7. The plan format (always this order)

`PLAN X: BUY/SELL <idea> <zone> (grade ..)`, then one-line bullets:

Wait for · Entry · SL (why) · TP (TP1 · TP2 · TP3, R, half off at TP1) · MT5 (minus the gap) · Cancel ·
Orders (walls, stacked vs pulled) · CVD check · Bubbles · Pros · Cons

The market read page always carries the Structure section (step 2.4) and the Volume profile section (step 3b)
next to the liquidity map. The plan rows above stay as they are.

Usually: one buy, one or two sells (or the other way), and two of them are "one or the other"
(for example: buy the gap if it holds, sell the break if it fails).

## 8. Prices and charts

- Plans are in **GC1!** prices (on Bookmap that is the GCG7 Feb contract, same price).
- **MT5 = GC minus the live gap** (about 21 in Dec 2026). Check it every time: GC last price vs MT5 bid.
- Drawn on ONE chart only: TradingView layout SEAN 7, COMEX:GC1! 5-min. Monochrome lines with short
  uppercase labels, red/green long/short position box for every plan, EMA 9 and EMA 15.

## 9. While the plans are live

Every check: price vs each plan's trigger (which close, which timeframe), CVD now vs its last value,
walls now vs before (stacked, pulled or eaten), then one status line per plan: waiting / active / off.

Case 16 Dec (Dhaka time):
- 01:15: A (buy the gap) triggered weakly. The 5-min closed 0.6 above the trigger, with a sell stack 4 points above.
- 02:00: a spike went through that stack and was sold straight back. The stack came back bigger.
- 02:30-02:59: CVD made a big new low. The bids under price were eaten (red bubbles through them).
- 03:00: the 15-min closed at 3724.1, below 3727, and C (sell the failed breakout) turned on.

## 10. Building the Word doc

1. Write the plans as JSON (copy `example_plans.json`; real plans go in `reports/gold_plans/`, which is not in git).
   Fill the Structure section from `structure.py` and the Volume profile section from `volume_profile.py`
   (the builder warns if either one, a Kills row or a Profile row is missing).
2. `node tools/gold_plans/make_plan_doc.js reports/gold_plans/<name>.json`
   (warns if a plan misses one of the standard rows).
3. `.venv-mt5/Scripts/python.exe tools/gold_plans/check_pages.py reports/gold_plans/<name>.docx`
   -> must print 2 + one page per plan (`pages 5` for 3 plans): page 1 = the map (read, Structure, S/R, Volume
   profile), page 2 = `"newPage": true` on the Order book section; look at the PNGs, then delete them.
4. Black and white, short bullets, footer "Chart read, not financial advice. I'm not a licensed advisor."

Data used: OANDA candles `GET /api/candles/{M5|M15|H1}` (dashboard API), GC1! bars from TradingView,
Bookmap screenshots (CME data stays private: never commit lot counts or screenshots), MT5 ticks and
positions read-only via `.venv-mt5`.

## 11. Journal (Excel)

`.venv-mt5/Scripts/python.exe tools/gold_plans/make_journal.py` builds `reports/journal/Gold_Plan_Journal.xlsx` (refuses
to overwrite an existing journal without `--force`). One row per plan, filled or not: plan, swing structure (H4 / H1,
pool swept, close back, 5m first HH / LL, kill swing), ceiling / floor (zone, tests, confluence, "swing at the zone?"),
entry and risk (R at TP1-3), order flow, result (R from the exit: SL -1, TP1 then BE, TP2, TP3, or manual).
The Stats tab gives win % / avg R / total R per field, incl. swing at a ceiling / floor vs swing alone x H4 structure.

## 12. Pre-send checklist (every plan set, in this order)

There are 24 checks in 6 groups. Nothing is sent until each one has an answer: a "no" is an answer, a blank is not.

**A. Time (2)**
1. Session and the daily pause. No entry in the thin hour before the pause, and plans are cancelled into it.
2. News. No new entries from 30 min before to 15 min after a US High release (News page / `/api/news/calendar`).

**B. Map (8)**
3. Daily / H4 range: the outside pools.
4. H1 trend: EMA50 vs EMA200, and where the H1 EMA200 sits.
5. Structure labels (`structure.py`): H4 / H1 / M5, the Bias line, and a Kills row per plan.
6. Ceilings and floors (L013/L014):
   - start from H4 / daily, keep 2-4 zones;
   - PDH / PDL, PWH / PWL, round numbers;
   - a flip needs a real break + retest; many tests = break warning.
7. Liquidity map: buy-side and sell-side pools above and below, each marked swept or not swept.
8. Inside levels: 5m / 15m gaps, the order block, the range middle.
9. Volume profile (`volume_profile.py`):
   - yesterday's POC / VAH / VAL and a naked POC;
   - today's value;
   - HVN / LVN zones;
   - where price sits now.
10. Flow: which pool was taken, which inside level price returns to, which pool is next.

**C. Setup (6)**
11. Entry model: sweep -> order block -> gap on the pullback (never mid-range, never the big candle's close).
12. Trigger: which candle CLOSE, on which timeframe (5-min to enter, 15-min = the idea failed).
13. Don't chase: the price beyond which the plan is missed.
14. SL: beyond the protecting pool, the whole zone and the HVN / LVN edge.
15. TP: TP1 at the nearest pool or a little before the next HVN (half off, SL to entry); TP3 at the next real pool (about 2R).
16. Grade A / B / C from the grade boxes (step 5). Against the H1 trend = B- at best.

**D. Order flow, Bookmap (3)**
17. Walls: price, lots, and for each wall both cases (stacked / pulled), counted only when price trades into it and it holds.
18. CVD: the value now and the numbers per plan (HOLD / CAREFUL / GET OUT, or SETUP / ENTRY / SKIP).
19. Bubbles: green / red going THROUGH a wall (eaten) vs AT a wall (absorbed).

**E. Plan rows (3)**
20. MT5 prices = GC minus the live gap (checked now, GC last price vs MT5 bid).
21. Cancel: the Kills swing, time-out, and news.
22. Pros and Cons for every plan.

**F. Delivery (2)**
23. Chat in the fixed format, then the Word doc (`make_plan_doc.js` + `check_pages.py`, one plan per page).
24. TradingView SEAN 7:
    - levels in monochrome with short labels;
    - a red/green position box per plan;
    - the FRVP re-anchored to now.

A plan that is still a C after all 24 checks is drawn as "C, half size, or skip". The checklist makes the read
complete; it does not make the edge proven (see the honest note at the top).
