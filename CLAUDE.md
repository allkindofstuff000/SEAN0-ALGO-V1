# SEAN-ALGO — Project Guide

XAUUSD (gold) algorithmic **trading-signal** engine for the forex market. It does
**not** place live orders — it detects setups, sends Telegram alerts, and logs
them to MongoDB. Three parts:

1. **Dashboard** — React/Vite in `frontend/` (Tailwind v4 + wouter + shadcn/ui),
   built into `web/static/`.
2. **Backend** — FastAPI in `web/web_server.py`, serves the dashboard + JSON APIs.
3. **Live signal bots** — poll OANDA price data; on a trigger they alert Telegram
   and save to Mongo.

Data source: OANDA **practice** API (`XAU_USD`). Everything runs in **UTC**
internally; the dashboard **displays** times in **UTC+6 (Asia/Dhaka)**.

## Repo / branch
- GitHub: `https://github.com/allkindofstuff000/SEAN0-ALGO-V1`
- Active branch: **`feature/react-web-dashboard`** (the current work is here, not `main`).

## Strategies
- **RSI EMA** (primary): M15 EMA50/200 trend + RSI(14) 55/45 + M5 breakout of the
  prior candle. RR 1:1, ~55.8% backtest win. Live process `main.py`
  (`sean-algo.service`); started/stopped via `POST /api/bot/rsi-ema/{start|stop}`.
- **VWAP + Supertrend**: Supertrend(10, 3.0) direction **flip** confirmed by daily
  session VWAP. SL 1.5×ATR / TP 3.0×ATR (RR 1:2), ~50.5% win, PF 1.80. Trades only
  **12:00–21:00 UTC** (18:00–03:00 Dhaka). Selective → fewer signals than RSI EMA.
  Live process `vwap_st_live.py` (`vwap-st.service`).
- **BTC RSI EMA**: the *same* RSI EMA strategy on **BTCUSD**, 24/7 (gold session
  filter bypassed). Data from the Binance public mirror `data-api.binance.vision`
  (`api.binance.com` is HTTP-451 geo-blocked on the VPS) via `core/btc_fetcher.py`
  (parallel paginated fetch); backtester `strategies/rsi_btc/backtester.py` reuses
  the XAU engine's signal/simulate/metrics on BTC klines (no bid/ask → mid fills).
  Endpoints `/api/btc/{price,candles/{tf},stream/{tf},backtest}`; backtests tagged
  `strategy:"rsi-btc"`. **Live DISPLAY** (chart + header price + SSE stream) uses
  **Coinbase** spot instead (`fetch_spot_price` / `fetch_display_candles`, paginated)
  — fast (~0.1s), real-time, and matches TradingView; the Binance mirror is
  CDN-cached (in-progress candle lags), so the stream overlays the live Coinbase
  `/ticker` onto the forming candle's close. Binance mirror stays for backtests +
  the bot (deeper history). Frontend page `/btc-rsi-ema` (`BtcRsiEma.tsx`) clones the RSI
  EMA page. **Live bot `btc_rsi_ema_live.py` (`btc-rsi-ema.service`)** polls BTC M5
  every 60s, evaluates the last closed bar with `engine.evaluate_signal` (session
  bypassed, RR 1:1 SL/TP 1.5×ATR), re-anchors entry to live price, and fires to
  Telegram + Mongo. Log `/var/log/btc-rsi-ema.log`.

## Crypto pairs (BTC / ETH / SOL) and the Charts page (added 2026-10-09)
- `btc_rsi_ema_live.py` is now symbol-parametric via env `CRYPTO_SYMBOL` (default BTC).
  BTC keeps `btc-rsi-ema.service`; ETH and SOL run as instances of the systemd template
  `crypto-rsi-ema@{eth,sol}.service` (logs `/var/log/crypto-rsi-ema-<key>.log`, state
  `state_<key>_rsi_ema.txt`, Mongo tags `rsi-eth` / `rsi-sol`, symbols `ETHUSD` / `SOLUSD`).
- Registry: `core/btc_fetcher.py` `CRYPTO_SYMBOLS` + `resolve_crypto()`; `BtcFetcher("ETH")`.
- Endpoints: `GET /api/crypto/symbols`, `/api/crypto/{BTC|ETH|SOL}/{price,candles/{tf},stream/{tf}}`,
  `POST /api/crypto/{sym}/backtest`, `POST /api/bot/{eth|sol}-rsi-ema/{start|stop}`;
  `/api/bot/status` has `ethRsiEma` / `solRsiEma`. The `/api/btc/*` paths are aliases.
- Resolver scores each crypto signal on its own Binance-mirror feed (`_crypto_key`).
- Frontend: `/charts` (see the Charts page section below); `/eth-rsi-ema` and `/sol-rsi-ema` reuse
  `BtcRsiEma.tsx` with a `symbolKey` prop; Live Bot overview shows 6 cards.

## Charts page in the Replit design (2026-12-19)
- `/charts` copied from the owner's Replit mock-up, real data only. Own navbar link after Trade Tracking (no longer in Strategies).
  - `pages/Charts.tsx`: toolbar (market menu, 1m 5m 15m 1H 4H 1D, reset zoom, single / split / all), left rail (crosshair, horizontal
    level, clear), watchlist. Split = the same market on the next timeframe up (`SECONDARY_TF`).
  - Kept from the old page as toolbar buttons, off by default: EMA 9/21, win-rate rings, all markets at once (now 6).
  - `components/charts/TradingChartCanvas.tsx` (lightweight-charts v4; candles shifted +6 h so the axis reads Dhaka), `lib/charts.ts`
    (markets, feeds, prefs `charts2.*` in localStorage; drawn levels are per market and survive a reload).
- Feeds: gold 1m-1H = the OANDA tick stream; crypto = Coinbase (4H is added up from 1H, 1D added to `core/btc_fetcher.py`); NAS100,
  USOIL and gold 4H / 1D = `GET /api/chart/{XAUUSD|NAS100|USOIL}/{candles|stream}/{M1 M5 M15 H1 H4 D}` (OANDA, forming candle included,
  shared 2 s cache). Watchlist = `GET /api/chart/quotes` (change vs the last daily close, crypto 24 h), one call every 2.5 s.
- Six streams at once need HTTP/2 (the domain has it). A plain HTTP/1.1 test proxy hangs on reload in the "all" view: not a bug of the page.
- **Gold engine fix, same day** (`core/candle_engine.py` `_sync_forming`): after a restart or reconnect the open candle comes from OANDA.
  Before, it was rebuilt from the first tick and stored wrong for good (an H1 bar was $9 off), and a restart on a closed market
  reopened the last closed bar as a flat candle. The stored last 8 days were repaired from OANDA.

## ETH NY opening-range breakout (NYORB, added 2026-10-09)
- Engine `strategies/nyorb/engine.py`: range = 13:30 UTC + 60 min, first M5 close beyond it
  (until 20:00 UTC), stop = far side of the range, target 1.5R, flat at 21:00 UTC; backtest
  charges 0.06% round trip. Validated on ETH only (47% win, PF 1.23, 5/6 windows; thin edge).
- Live bot `nyorb_live.py` as `nyorb@eth.service` (log `/var/log/nyorb-eth.log`, state
  `state_nyorb_eth.json`, Mongo tag `nyorb-eth`, signal carries `flat_at_utc`).
- The resolver closes any signal with `flat_at_utc` at that time (WIN/LOSS by P&L).
- Endpoints `POST /api/nyorb/{sym}/backtest`, `/api/bot/nyorb-eth/{start|stop}`,
  `nyorbEth` in `/api/bot/status`; page `/nyorb-eth`. RSI EMA crypto bots keep running.

## NASDAQ + oil open-range bots (LIVE since 2026-12-02)
- Engine `strategies/orb_cfd/engine.py` (rules in its header; research/scalp/RESULTS.md: NAS thin but real,
  oil fragile). Live bot `orb_cfd_live.py` (env `ORB_MARKET=NAS|OIL`) as `orb-cfd@nas` / `orb-cfd@oil`
  (logs `/var/log/orb-cfd-<key>.log`, state `state_orb_<key>.json`, tags `orb-nas` / `orb-oil`, symbols `NAS100` / `USOIL`).
  OANDA practice feed (`NAS100_USD`, `WTICO_USD`), one trade per New York day, signal carries `flat_at_utc`.
- NAS range 09:30-10:30 NY (20:30 Dhaka in winter), OIL range 03:00-04:00 NY (14:00 Dhaka in winter).
- The resolver scores them on their own OANDA feed (`_cfd_key`), never on gold. Endpoints
  `/api/bot/orb-{nas,oil}/{start|stop}`, `orbNas` / `orbOil` in `/api/bot/status`, auto trade switches `orb-nas` /
  `orb-oil` (MT5 USTECm / USOILm, autotrader v2.35 STRATS magic +8 / +9). Pages `/orb-nas`, `/orb-oil` now have
  LIVE badge, start/stop, auto trade card and Signal History.

## Gold SMC setup ALERTS (alert only since 2026-12-03, WIN/LOSS tracked since 2026-12-10)
- `smc_alert_live.py` as `smc-alert.service` (log `/var/log/smc-alert.log`, state `state_smc_alert.json`, heartbeat
  `smc-alert`). OANDA XAU_USD M5 every 30 s; detector `strategies/smc_sweep/engine.py` = the tested model in
  `research/smc_sweep/model.py` (4h/8h swing pool swept + close back inside, displacement body >= 1.2 ATR within 10
  bars, FVG/OB). Sends ONE Telegram message per new setup (pool, displacement, OB, FVG, H1 trend, entry/SL/2R, next
  pools, grade A/B/C). NO orders, NO Mongo signal, NO resolver scoring: the scalp version failed its backtest
  (research/smc_sweep/RESULTS.md section 4); the owner judges each alert. ~5 alerts/week.
- 2026-12-08: the owner KEEPS the alerts firing and checks each one by hand, even though the model loses over 10 years
  (CRT research). If price is already past the planned entry when a setup confirms, the message says "at market" with the
  SL and the 2R target measured from the market price (as the backtest fills). If price is already past the stop, nothing
  is sent (logged `SKIP`).
- `smcAlert` in `/api/bot/status`, `/api/bot/smc-alert/{start|stop}`, card on Live Bot.
- **2026-12-10 TRACKED (owner's choice "Track it", still NO orders):**
  - Every sent idea is saved as a live signal, tag `smc-gold` ("Gold SMC Sweep", symbol XAUUSD). The auto trader
    ignores the tag, so it can never place an order.
  - Pullback ideas are `entry_type: "limit"` with `order_valid_until_utc` (3 h = the backtest's 36 bars) and `hold_h` 24.
  - The resolver (`_limit_state`) scores them with the backtest rules:
    - fill when a bar reaches the entry; cancelled if the target comes first;
    - on the fill candle only the stop counts;
    - time exit after 24 h.
  - A never-filled idea closes as EXPIRED with a note starting `not filled` (not in the win rate). The fill is recorded
    while open (`filled_at_utc`, `mark_signal_filled`).
  - `/api/open-trades` marks waiting limits `pending`. Page `/smc-gold` (`SmcGold.tsx`, GOLD SMC in the navbar) shows
    the record; there is a Gold SMC win-rate ring. The resolver posts every result to Telegram.
  - The 2026-12-10 05:40 UTC alert was backfilled (`backfilled: true`).
- **Backtest tab (2026-12-10):** `POST /api/smc-gold/backtest {start_date, end_date, rr, pools both|4h|8h, trend_only,
  starting_balance, risk_per_trade_pct}` → `strategies/smc_sweep/backtest.py` (same setups as the live bot, OANDA M5 bid/ask,
  every alert its own trade, scored like the resolver; extra metrics setups / not_filled / cancelled_target_first / grade
  A-B-C). Saved with `strategy: "smc-gold"`. One idea per displacement candle (backtest AND live bot dedupe by side + dd).
  1 year to 2026-12-10, 2R: 194 trades, 32% win, PF 0.94, -8.1R; H1-trend only 75 trades, PF 0.99.

## NEWS page (dashboard /news, 2026-12-10)
- Backend `web/news.py` (APIRouter, registered before the SPA catch-all like school.py). Public, read-only:
  `GET /api/news/calendar` (merged events) and `GET /api/news/headlines?topic=gold|macro`.
- Real data only, fetched by the SERVER and cached (single-flight), so viewers never hit the sources:
  - schedule = Forex Factory weekly feed `nfs.faireconomy.media/ff_calendar_thisweek.json` (+ `nextweek` when it
    exists): time, impact High/Medium/Low/Holiday, forecast, previous. Rate limited: read at most every 15 min, last
    good copy in `/opt/sean0algo/state_news_ff.json`.
  - actuals = Nasdaq `api.nasdaq.com/api/calendar/economicevents?date=D`. Gotchas: its `gmt` column is NEW YORK time
    and `date=D` returns the events of D-1 (offset detected per day by matching FF events, time +-2 min, name tokens,
    forecast/previous). Every 10 min, every 30 s around a release. Days after the FF week = Nasdaq US rows only,
    impact by keyword (marked "est."). Nasdaq is behind Akamai: since 2026-12-17 python-requests (HTTP/1.1) times
    out on every call, so `_nq_get` uses curl over HTTP/2 with the browser `sec-fetch-*` headers (keep it that way).
  - headlines = Google News RSS searches (title, source, link only), every 2 min.
- `gold` score per event: 3 = US High, 2 = US Medium, 1 = Fed talk / US holiday / China high-med / EUR high /
  central-bank decisions, 0 = minor. A start-up thread warms the caches.
- Frontend `pages/News.tsx` + `lib/news.ts` (Tailwind classes; layout copied from the owner's Replit mock-up 2026-12-14):
  - next gold mover countdown (D/H/M/S) with the release lines and the blackout strip (30 min before / 15 after);
    just-released strip (actual vs forecast); next big US news line when the hero is only medium;
  - next event (any) card; market sessions card (Tokyo 09-18, London 08-17, New York 08-17 local, Mon-Fri,
    "Pre" = 2 h before); DAC / LON / NYC clocks; status pill CLEAR TO TRADE / NEWS SOON / NEWS WINDOW;
  - calendar by Dhaka day with live "left / ago", filters (Gold Movers / High + Med / All News, currency ALL / USD /
    More menu, hide released), sticky headlines rail with tabs Gold / Fed & Dollar.
- Navbar (`components/layout/TopNav.tsx` `NewsLink`): News with a live countdown pill. States:
  - red "window" = 30 min before to 15 min after a US High event (our no-new-entries rule);
  - amber "soon" = a US Medium event in its window, or any mover within 2 h.

## SEAN SCHOOL quiz bot + 100-level course game (dashboard page /school, v1-v5 2026-12-07)
- Learning game for the owner: a little SEAN bot (`components/school/SeanBot.tsx`, SVG, moods idle/think/happy/sad/
  party/sleep) with XP, 30 levels + funny titles, combo, Dhaka day streak and spaced review of wrong answers.
  `pages/School.tsx` = tabs **Lesson path** (10 stages x 10 lessons, locked until the previous check is passed),
  **Practice** (modes + level + lesson filter, only unlocked lessons) and (until 2026-12-14) **Video quizzes**. `pages/SchoolLesson.tsx` (`/school/lesson/:n`) = the lesson reader (sections, real gold chart example,
  rules, mistakes, words) + the **lesson check** (`components/school/QuizRunner.tsx`, check mode): pass = every check
  question answered and >= 80% right now; stars from the first try (>= 95% = 3, >= 80% = 2, else 1); bonus XP.
  `components/school/LessonChart.tsx` draws real OANDA gold candles (lightweight-charts v4, Dhaka time) with A-D labels,
  dashed levels, zone boxes and a gold `reveal` after answering (overlay sits above the chart canvases via z-index;
  marker autoscale padding is capped). Floating launcher `BotLauncher.tsx` (hidden on /school*). Styles `school.css`
  (`sb-*` / `sq-*`, index.css is frozen). API client `lib/school.ts`.
- Backend `web/school.py` (APIRouter, registered in web_server.py before the SPA catch-all, inside try/except).
  Storage **SQLite `/opt/sean0algo/school.db`** (WAL; tables questions, answers, lessons, bonuses, kv) + photos in
  `/opt/sean0algo/school_photos/` (5 GB quota); up to 200k questions. The v1 `state_school.json` was imported once
  (renamed `.migrated`). Levels easy / medium / hard / expert.
  Public: `GET /api/school/state` (+ `path` summary), `/path`, `/lesson/{n}` (locked -> title + message only), `/packs`,
  `/next?mode=smart|new|review|random&lesson=&pack=&level=&check=1&exclude=` (check on a locked lesson -> 423; answers,
  explanations and chart `reveal` are never sent before answering), `POST /answer {id, choice, source, ms}` (returns
  reveal, progress, `lesson_passed` award), `GET /photo/{name}`.
  Keyed (header `X-School-Key` = env `SCHOOL_KEY` in .env): `POST /questions` (chunks of 300), `/lessons` (chunks of
  50), `/unlock {upto}`, `/photo`, `/reset {confirm:"RESET", lesson?}` (wipe progress, keep questions),
  `/questions/{id}/retire|purge`, `GET /answers?since=&limit=`, `GET /backup` (consistent copy of school.db).
  **Back up school.db** (and school_photos) with the rest of the state.
- Content is WRITTEN in `C:\Users\ALGO\Desktop\SEAN-SCHOOL` (own Claude session, its CLAUDE.md §4d/§4e/§7):
  course `course/syllabus.json` + `course/lessons/L001-L100.json` (format `course/FORMAT.md`, candles `course/data/`),
  tools `tools/course_build.py status|check|show|png|push|unlock`, `tools/quizbot.py check|push|state|next|answer|pull|
  retire|purge|reset`. **Video quizzes REMOVED 2026-12-14** (owner's call: 1 pack, 24 questions, 0 answered): tab gone,
  the 24 `VMypSrcfiqtM-*` questions retired, skill moved to `.claude/skills_retired/video-quiz` (+ the SEAN-SCHOOL copy). Key in `SEAN-SCHOOL/.quizbot_key` (never print it). Any session can play in chat:
  `python ../SEAN-SCHOOL/tools/quizbot.py next`, then `... answer <id> <letter>` (source "chat", same XP).
  The page is public like the rest of the dashboard; only Bookmap/CME photos are banned from it.
- **v3 = the 100-level game (2026-12-07):** lessons are shown as **Levels 1-100 in 10 worlds** (`WORLDS` in
  `lib/school.ts`: name, hue, boss; `worldOf(n) = ceil(n/10)`; every world colour derives from CSS var `--wh`).
  `components/school/GameMap.tsx` = world strip + winding SVG road (gold part = reached levels), nodes (boss = every
  10th), the bot on your level, door to the next world; an unlock animates once per browser (localStorage
  `school-map-seen`). `LevelComplete.tsx` = full-screen "Level N complete" (stars stamp in, bonus XP counts up, next
  level / new world). `ChatView.tsx` = **SEAN chat** tab: the full answer history from the server (`GET /api/school/chat
  ?before=<cursor>&limit=40` → `{items, more, player}`, items kind `answer` | `pass`, paged by `cursor`) + live
  questions as chat bubbles. `/state` and `/path` players carry `game: {level, total, done}` (level = first open,
  unpassed lesson). Hero shows game level ring + XP **Rank** (the 30 titles). Tabs now: Level map, Homework, SEAN chat, Practice,
  Buy or Sell?. Styles at the end of `school.css` (`gm-*`, `lc-*`, `ch-*`, all with reduced-motion fallbacks).
- **v4 Listen mode (2026-12-07):** the lesson page opens in "Listen with SEAN" (toggle "Read it myself", saved in
  localStorage `school-lesson-mode`). `components/school/LessonPlayer.tsx` turns any lesson JSON into parts (title+goal+
  intro, each section, example with its chart + step cards, rules, mistakes, word flashcards, one line, challenge) and the
  bot reads them line by line with the browser's own voice (`lib/speech.ts`: Web Speech API, no server/audio files,
  trading-word pronunciation map `SAY`, word highlight from boundary events or a timer fallback, Web Audio beeps).
  `SeanBot talking` = moving mouth. Controls: play/pause, line / part skip (Space, ←/→, Shift+←/→), speed 0.75-1.5x,
  voice style (bot / deep / natural = pitch), voice pick (Edge has the natural voices), beeps; resume point saved per
  lesson (`school-listen-<n>`). `SpeakButton.tsx` = "Listen" on every quiz question. Nothing to push for new lessons.
- **v5 Homework + fact-checks (2026-12-07):** one homework per level (`homework` table, written in SEAN-SCHOOL
  `course/homework/HNNN.json`, format `course/HOMEWORK.md`, `course_build.py hw-check|hw-png|hw-push`). Homework N opens
  when level N is passed. Task types: `choice` / `number` (marked by the server, tolerance) and `practice` (fields on the
  student's own TradingView / Bookmap-in-words / journal; model answer + checklist shown after hand-in, student ticks it).
  Score = every task worth 1 (practice = ticked share); stars 90% = 3 / 70% = 2 / else 1; XP `25 + 5*difficulty +
  10*(stars-1)` once (bonuses kind `homework`), from the FIRST finished try only. Answers / explains / models / checklists
  / chart reveals are never sent before a submission. Public: `GET /api/school/homework` (list + status none/locked/open/
  submitted/done), `GET /homework/{n}`, `POST /homework/{n}/submit {answers}`, `POST /homework/{n}/selfcheck {sub_id,
  checks}`. Keyed: `POST /homework` (push), `GET /homework_subs`, `POST /homework/{n}/review {sub_id, text}`,
  `POST /homework/{n}/subs/{sid}/purge`, `POST /homework/{n}/delete` (test clean-up). `/reset` also wipes `hw_subs`.
  `/path` lessons carry `hw` + `hw_stars`; players carry `homework_done` / `homework_stars`. Lessons (and homework) carry
  `sources` (fact-check pages, shown as "Facts ... checked against"). Frontend: Homework tab in `School.tsx`,
  `pages/SchoolHomework.tsx` (`/school/homework/:n`, drafts in localStorage `school-hw-draft-<n>`, `SourceList`), map
  badge `.gm-hw`, homework bar on the lesson page, LevelComplete line; styles `hw-*` at the end of `school.css`.
  Teacher: `quizbot.py hw-subs [--lesson N]` / `hw-review N SUB "text"`. All 100 homework levels are live (2026-12-07).
- **v6 Narrator voice (2026-12-07):** the owner asked for the voice of our video lessons instead of the browser voices.
  Listen mode now plays one recorded MP3 per spoken line (Kokoro `am_michael`, speed 1.0, the Video Editing project's
  narrator + its leveling chain) with Whisper word times for the karaoke highlight (rAF + 60 ms timer). The voice / style
  pickers and Test sound are gone (only speed + beeps). Built on the PC: `python SEAN-SCHOOL/tools/voice_build.py all N-M`
  (lines from `frontend/scripts/lesson_lines.ts` = the player's own `lib/lessonScript.ts`; Kokoro in `Video Editing/tools/
  .venv-tts` on CPU, Whisper small.en in `.venv` on GPU; numbers read trader-style; clip key = sha1 of the spoken text, so
  only new / edited lines are recorded). Server: `/opt/sean0algo/school_voice/{f,lessons}`, `GET /api/school/voice/lesson/{n}`
  (423 when locked) and `/voice/f/{key}.mp3` (immutable cache). A line without a clip falls back to the browser voice (note
  on the start screen). **After pushing new or edited lesson text, run `voice_build.py all N-M`.** Quiz and homework "Listen"
  buttons (`SpeakButton.tsx`) play narrator clips too: key = `narratorKey(buildLine(text).speak)` (`lib/sha1.ts`, JS SHA-1
  because the http dashboard has no crypto.subtle), browser voice only when a clip is missing. Record them with
  `voice_build.py quiz` (reads the question/homework texts from school.db over ssh; run it after pushing new questions or
  homework). Back up school_voice with the rest (or rebuild it from the PC cache `SEAN-SCHOOL/course/voice`).
- **v7 Homework first + quiz sounds (2026-12-07).**
  - **Homework first:** the owner asked that a level's MCQs stay closed until the earlier homework is handed in.
    - Server: `_hw_missing(n)` = passed levels below n whose homework has no hand-in (a hand-in still waiting for its
      self-check counts as handed in). `_hw_gate()` = the first of them.
    - A not-yet-passed level after the gate is closed: its check returns 423 "homework first: hand in homework X", its
      practice questions are hidden (`_allowed(q, upto, gate)`), and `/answer` refuses them.
    - Reading and Listen stay open.
    - **Switches (2026-12-10):** kv `hw_first` (default on) and `hw_free` (levels let through without the earlier
      homework), keyed `POST /api/school/settings {hw_first, hw_free}`. Now (2026-12-11): rule OFF at the owner's request; `hw_free` = [4] (the owner's
      one-time pass for level 4, kept for when the rule goes back on).
    - **`open_extra` (2026-12-15):** levels opened out of order for testing (`POST /settings {open_extra}`, `[]` closes them).
      Passing one does not raise `unlocked_upto` (levels before it stay locked). Now [15-25, 90, 91, 92]: 90-92 at the owner's request, 15-25 (2026-12-15) opened for the Story / Case test (rolled back; still open until the owner says close).
    - API: `/path` lessons carry `hw_needed`, plus a top-level `hw_missing`; `/lesson/{n}` and the `/state` path carry `hw_needed`.
    - Frontend: a "Homework first" bar on the lesson page, a card on the Level map and a note in Practice.
  - **Quiz sounds:** answers play Web Audio sounds (`sfx` in `lib/speech.ts`: right / wrong / combo / win). A "Sounds"
    toggle sits next to Listen (pref `sfx` in localStorage `school-voice`).
- **v8 Levels 101-130 (2026-12-13).** The owner asked for trade-execution levels: "show me a chart, should I buy / sell /
  trail / move to break-even". Three new worlds open after level 100 (owner's choice; the normal lock):
  - 11 Entry Harbor (101-110, taking the trade);
  - 12 Trailstop Canyon (111-120, managing it);
  - 13 Trading Floor Arena (121-130, decision drills, final boss = one full day).

  Implementation:
  - `WORLDS` 11-13, `LAST_WORLD` / `LAST_LEVEL` and `worldOf` in `lib/school.ts`; GameMap / homework use them.
  - Difficulty is capped at 10.
  - **What happened next:** a chart's `reveal` may carry `bars` (the candles after the chart's last bar). `_clean_chart`
    checks them (max 200, after the chart, in order). They are sent only with the answer (`/answer`, homework solution),
    like the rest of `reveal`. `LessonChart` draws them in gold after a dashed NEXT line.
  - SEAN-SCHOOL side: `reveal.to` in the course JSON (`course_build.py` cuts the bars, max 120), rules in
    `course/FORMAT.md` "Levels 101-130". Course data extended to 11 Dec 2026.

- **v9 "Buy or Sell?" drills (2026-12-14).** The owner sent a YouTube short (chart, countdown, BUY / SELL buttons, answer
  told on the chart, trade played out) and asked for quizzes like it. New tab **Buy or Sell?** in `School.tsx`
  (`BuyOrSellView`):
  - Player `components/school/BuySellShort.tsx`: the chart builds up, "HERE?" pulses, 10 s countdown (never answers for
    you), big buttons, RIGHT! / NOT THIS TIME stamp, `reveal.story` steps read by the narrator (clip key =
    `narratorKey(buildLine(say).speak)`, browser voice fallback), then the next candles play under the trade box and the
    result stamps (TAKE PROFIT +xR / STOP LOSS -1R / CANCELLED / NOT FILLED / STILL OPEN). Voice + sound toggles.
  - Chart `components/school/ReplayChart.tsx` (one lightweight-charts instance, whitespace bars for room, the price
    scale fixed only after the answer, HTML overlay for zones / levels / trade box). Styles `bs-*` at the end of school.css.
  - Data: drills are pack questions `pack: "bos-*"`, lesson 0 (never locked). `reveal.story` = [{say, marks, levels,
    zones}], `reveal.trade` = {side, order market|limit, entry, stop, target, rr, fill_t, exit_t, result, r, label}
    (replayed by `course_build.py` with the course rules). `_clean_chart` validates both; reveal is only sent with the answer.
  - Server: `_is_drill` keeps them out of Practice, `/state` lessons and the counts; `/next?pack=bos-*` = prefix match
    (`_pack_ok`); `/packs` kind `bos` (the old Video quizzes tab hid them).
  - Content in SEAN-SCHOOL `course/drills/<pack>.json`, rules `course/DRILLS.md`, `course_build.py drill-check|drill-png|
    drill-push`, then `voice_build.py quiz` (now also records the story lines).

- **v10 Replit layout (2026-12-14).** The owner restyled the school in Replit and asked to copy it:
  - `pages/School.tsx` = header (Rank pill, module line, XP bar, Completed / Stars / Accuracy / Streak) + underline tabs
    **Curriculum** (Next Level card, module card with prev / next, Map (`CurriculumMap.tsx` + `MiniBot.tsx`, framer-motion)
    or List), **Homework** (book strip + cards per world), **Practice** (QuizRunner with Replit card, modes, difficulty
    and lesson pickers), **Buy or Sell?** (`BuySellShort` restyled, `stats` prop) and **SEAN Chat** (`ChatView` = "SEAN
    Quiz Stream" bubbles, auto-asks the next question). Right rail: Modules list + Recent answers.
  - Real data only: Play / map nodes / list rows open the real `/school/lesson/N`, homework cards `/school/homework/N`.
    Replit's Video Quizzes tab is NOT copied (removed the same day). localStorage `school-tab` (old path / bos values map).
  - New dep `framer-motion` ^12. Missing Replit utilities are in `extra-utilities.css` block "SEAN School (Replit 2026-12-14)".
- **v11 lesson page in the Replit LessonView design (2026-12-14).** `pages/SchoolLesson.tsx` = hero (SEAN + speech bubble,
  level ring, world, Rank + XP bar, Beaten / Stars / Combo / Streak / Accuracy from the real player), World map / previous
  level pills, lesson card (world / level / minutes / stars tags + Listen with SEAN | Read it myself toggle), homework row,
  fact-check sources (`<details>`), the level challenge box (glows once the lesson is listened to or read; "Homework first"
  variant when the gate is on) and the real QuizRunner check + LevelComplete. `LessonPlayer.tsx` keeps its engine (narrator
  clips, karaoke, keys, resume point) with Replit's part track, stage, start overlay and controls; new prop `onDone`.
  Replit's sample world-1 texts, drawings and browser-voice hook are NOT copied (our lessons are the real course).
  CSS in `extra-utilities.css` block "SEAN School lesson page ... (LessonView, 2026-12-14)".

- **v12 teaching-style A/B test (2026-12-15) - ROLLED BACK the same day:** the owner tried it and said "restore all the same
  teaching method, latest one is not good". Levels 15-25 are the original lessons again (no `teach` block anywhere; the
  story / case files are kept in SEAN-SCHOOL `_backup/lessons_story_case_2026-12-15/`). The code below stays but is dormant
  (it only runs for a lesson with a `teach` block). Do not write teach blocks again unless the owner asks. Original notes: The owner found Listen mode boring and asked to compare two other ways of
  teaching: **levels 15-20 = Story mode** ("Rafi's desk": a Dhaka trader + SEAN coach live one real gold day; cricket /
  bazaar comparisons, a plot twist = the common mistake, "Did you know?" asides) and **levels 21-25 = Case mode** ("SEAN's
  case files": the chart is cut at a mystery, the student guesses FIRST, the real next candles are revealed, clues explain why).
  - Content: an optional `teach` block in the lesson JSON (`{style story|case, scenes[{label, title, text, chart?, aside?,
    guess?{ask, options, answer?, after}}], brief}`), spec in SEAN-SCHOOL `course/FORMAT.md` "Teaching styles A/B";
    `course_build.py check` validates it (`check_teach`), `png` draws `LNNN_teach*.png`. Backup of the old files:
    SEAN-SCHOOL `_backup/lessons_2026-12-15/`.
  - Server `_clean_teach` (guess answers travel with the lesson: not scored). Listen mode (`buildScript`) plays: title + goal
    + one style line, the scenes (heading, text, aside box, guess = the player WAITS for a tap, then the chart reveal + the
    "after" lines), rules, words, one line, then the brief ("Your turn" / "Your case file") and the challenge. Mistakes and
    the textbook sections are not read; Read mode shows the scenes, then the textbook folded in `<details>`.
  - Rating: "How was Story mode?" (Boring / OK / Loved it) at the end of both modes -> `POST /api/school/teach/{n}/vote
    {score 1-3}` (kv `teach_votes`, last vote per level counts); `GET /api/school/teach` compares the two styles (votes +
    first-try % of their level checks). Shared UI `components/school/TeachParts.tsx` (GuessBox, AsideBox, TeachVote).
  - After editing a teach block: `course_build.py check N`, `push N`, then `voice_build.py all N-N` (lesson_lines.ts reads
    `teach` too).

- **v13 Liquidity Lab (2026-12-17).** The owner asked which buy-side / sell-side liquidity is "useful" (higher vs lower
  timeframe, Asia / London session highs and lows, premium vs discount) for higher-RR trades. Answered with a 10-year OANDA
  gold study (`research/liquidity_rank/`, RESULTS.md) and two levels in a new **world 14 "Liquidity Lab"** (`WORLDS[14]`,
  `LAST_LEVEL` = 132 set by hand in `lib/school.ts`):
  - **131 "Which liquidity gets taken: big pools vs small pools"**: pools are not magnets, distance in daily ATR decides
    (under 0.5 ATR about 2 days in 3), big pools give bigger stops and more real breaks, not better reversals.
  - **132 "Premium, discount and the big-RR target"**: break-even win rate 1/(1+RR) plus costs, 24,818 sweeps sit on the
    coin-flip line, premium / discount alone no better, trend and NY session help a little, the big-RR plan (TP1 at a
    pool in reach, runner to the next).
  - Homework H131 / H132 live. Both levels are in `open_extra` (now [15-25, 90-92, 131, 132]).

- **v14 "Do the Task Now" drawing levels (2026-12-17).** The owner asked to DRAW on a chart and be scored (swing highs /
  lows, HH / HL / LH / LL, buy-side / sell-side liquidity; "not mss"). New tab **Do the Task Now** in `School.tsx`
  (`DrawTab`, localStorage tab id `tasks`) + page `pages/SchoolDraw.tsx` (`/school/draw/:n`: rules, worked example with
  the key in gold, task chips, board, score + one-line reason per wrong / missed mark, level-complete overlay).
  - Board `components/school/DrawBoard.tsx`: lightweight-charts candles + SVG overlay; tools named like the owner's
    TradingView templates (Swing High / Low, HH, HL, LH, LL, Buyside / Sellside Liquidity, EQL HIGH / LOW, Asian High /
    Low); a tap snaps to the candle's wick (high-side tools = high, low-side = low); tap the mark again to remove;
    undo / clear / fit, keys 1-9 + Ctrl+Z. Taps come from plain pointer events (the chart's click event drops a fast
    second click as a double-click). Result colours: green right, amber half, red wrong, gold dashed missed.
  - Server (`web/school.py`, tables `draw_levels`, `draw_subs`, kv `draw_passed`): keyed `POST /api/school/draw
    {levels}`, `POST /draw/{n}/delete`; public `GET /draw`, `GET /draw/{n}` (423 until n-1 passed, keys never sent),
    `POST /draw/{n}/{task}/submit {items:[{type,t,t2?}]}` (prices taken from the bars). Score = (hits + 0.5 x wrong-label
    hits - 0.5 x wrong marks) / key size; alts = neighbours within K with the same wick. XP 5 + 25 x score on the first
    try (bonuses kind `draw_task`, lesson 9000+n), level pass = all tasks + 70% best average, bonus 40 + 20 per extra
    star (`draw_level`). Draw tries count for the day streak; `/reset` wipes them.
  - Content in SEAN-SCHOOL `course/draw/D01-D04.json` (format `course/DRAW.md`), keys built by `tools/draw_build.py`
    (`check | png | show | push`); course_build `leak-check` counts them as always-open charts. 4 levels, 19 tasks live.
  - Voice + sounds (owner asked the same day): "Listen with SEAN" reads the level (rules, board, mistakes, example),
    a Listen button on each task and result, "SEAN voice on/off" (localStorage `school-draw-voice`) auto-reads a task
    when opened and the result after a check, "Sounds on/off" (pref `sfx`) = robot beeps per mark + right / wrong /
    combo / win jingles. Every spoken sentence is fixed text from `lib/drawSay.ts` (wrong marks: server `code` ->
    `whySay`; half: server `note`), so `voice_build.py quiz` records them (quiz_lines.ts calls `allDrawTexts` on the
    draw_levels read from school.db). Hook `components/school/useNarrator.ts`; SchoolHero has a `talking` prop.

## Live Bot page in the Replit design (step 1, 2026-12-14)
- `pages/LiveBot.tsx` copied from the owner's Replit mock-up with real data only. It shows no $ and no balance (numbers in R).
  - Header: auto trade pill, MT5 bridge and API dots, latency, heartbeat, and **Pause all**. Pause all (owner's choice) turns
    every ON auto trade switch OFF (`POST /api/autotrade/{key}` `{enabled:false}`, no PIN needed for OFF). It asks first.
  - KPI strip (today / open / 30-day win rate, PF, max DD / bots live) and the trading sessions timeline with our bot windows
    (`components/livebot/TradingSessions.tsx`).
  - Strategies table: 10 bots from `lib/livebot.ts` `BOTS`, status from `/api/bot/status` + heartbeats from `/api/health`,
    30-day sparkline, Start / Stop (Stop asks first).
  - Result curve in R, open trades (`/api/open-trades`), auto trader panel, market watch. The Signal Log panel was removed
    at the owner's request (2026-12-14).
- `GET /api/market-watch` (web_server.py): gold / NAS100 / USOIL from OANDA, BTC / ETH / SOL from Coinbase, and DXY computed
  from the 6 ICE pairs on OANDA. Change vs the previous daily close (crypto: 24 h). Cached 15 s, previous closes 10 min.
- Step 2 (not built): bar-by-bar decision log + $ P&L (needs bot + PC program changes).

## Strategy pages in the Replit design (VWAP + ST first, then all of them, 2026-12-15)
- Copied from the owner's Replit mock-up (`/vwap-st`), real data only. Every strategy page (RSI EMA, VWAP + ST, Gold MACD,
  Gold SMC, BTC / ETH / SOL RSI EMA, ETH NY Range, NASDAQ / Oil Range) is ONE shared page
  `components/strategy/StrategyPage.tsx` + a spec in `lib/strategy-specs.ts`; the files in `pages/` are thin wrappers.
  - sticky sub-tabs Overview / Backtest / Signal History (+ Chart on Gold RSI EMA), localStorage `<tag>-tab`; pills = market
    (crypto 24/7), the bot's own window in Dhaka time (DST aware, same hours as the Live Bot timeline) and the Dhaka clock;
  - header card = live price (OANDA gold, Coinbase crypto, `/api/market-watch` for NAS100 / USOIL), LIVE / STOPPED, RSI / EMA /
    ATR chips (RSI EMA, crypto, MACD), Start / Stop only on ORB + SMC (asks before Stop), then the MT5 auto trading strip:
    ON asks in an AlertDialog with a PIN box; OFF needs no PIN. Alerts-only pages (Gold SMC) show a note instead;
  - "Live Signal Performance": 5 cards with 7D / 30D / 90D / ALL. Stats count WIN + LOSS only; "$" = R x $20 ("@ $20 risk");
  - Overview = Signal History (7 cols) + compact backtest panel (5 cols).
- Code: `components/strategy/SignalHistoryCard.tsx` (filters, recent W/L strip, expandable rows with limit fill / flat time,
  outcome pills TP Hit / SL Hit / Time exit / Not filled / Waiting, cumulative R + Dhaka-hour charts),
  `components/strategy/BacktestPanel.tsx` (settings from the spec: sliders / choices / on-off, keyed by the API parameter name;
  walk-forward = train 60% / test 40% on every page; report card + recharts equity, Gold SMC extras, "All trades" opens the old
  `BacktestResults`; saved runs from `/backtest/history`), `lib/strategy-live.ts` (signal mapping, stats, summaries).
- A spec holds: signal tag, report filter, price source, digits, window, status key, autotrade key, backtest `run`, defaults
  (= the old pages' defaults = the live bots), fields, `extraParams` (e.g. sl_candles / tp_candles), target R/R, notes.
  Backtest payloads were checked to match the old pages exactly.
- Replit's sample signals, simulated backtest and fake "stability %" are NOT copied. AutoTradeCard / SignalDetail / SessionPill
  were deleted (no users left).
- Class-diff gotcha: check tokens with UPPERCASE hex too (`bg-[#0F131C]` was missed once); Chrome's cssText drops
  `in oklab` from color-mix, so write `color-mix(in oklab, #HEX N%, transparent)` by hand.

## TRADE TRACKING (dashboard /trade-tracking, 2026-12-14)
- A journal of any MT5 account, copied from the owner's Replit mock-up. Navbar link after News.
  Files: `pages/TradeTracking.tsx`, `components/tracking/*`, `lib/tracking-stats.ts`; charts use `recharts` and the
  dialogs `@radix-ui/react-dialog` (`components/ui/dialog.tsx`).
- **How an account syncs:**
  - The page "Add account" (name, login, server, currency) returns a sync key ONCE. Only its SHA-256 is stored.
    "Issue new sync key" rotates it.
  - The read-only EA `frontend/public/SeanAlgoTracker.mq5` (v1.01, compiles with 0 errors; download `GET /api/tracking/ea`)
    posts balance, equity, open positions and closed deals to `POST /api/tracking/sync` with header `X-Sync-Key`.
  - The EA syncs every 60 s and after each deal. The first run sends the whole history, later runs resend 2 days.
  - EA v1.02: an empty Sync key input = read the key from `...\MetaQuotes\Terminal\Common\Files\SeanAlgoTracker.key`
    (so Claude can install it without typing a key). Account 1 = the owner's Exness real 201787105 (keyed 2026-12-14,
    key file written by scp from the server, never shown). MT5 is view-only for Claude's computer use: the owner clicks.
- Backend `web/tracking.py` (router in web_server.py). Storage SQLite `/opt/sean0algo/tracking.db`: tables accounts and deals,
  one row per closing deal / deposit / withdrawal, upserted on (account, ticket).
  - `GET /api/tracking/dashboard?accountId=&from=` → accounts, trades, cashFlows, openPositions, startingBalance, lastSyncAt.
  - `POST /api/tracking/accounts`, `POST /accounts/{id}/key`, `DELETE /accounts/{id}`.
- **Security:**
  - Every page endpoint needs the dashboard login cookie (`web.auth._session_user`), so the open :8080 API never shows the
    balances or trades.
  - `/api/tracking/sync` is open in the domain nginx (`location = /api/tracking/sync`) and checks the key instead. A login
    mismatch answers 409; 20 wrong keys per IP in 15 min answers 429.
  - Back up tracking.db with the rest of the state.
- **Login + password (TradeZella style, 2026-12-14, owner's choice "Our own VPS"):** "Add account" has a mode toggle
  **Login + password** (default: login, server, INVESTOR password) | **EA in MT5**. Account menu: Sync now / Update password
  (password accounts), "Connect with password" (EA accounts).
  - Password = Fernet-encrypted in tracking.db (`secret`), key `/opt/sean0algo/tracking_secret.key` (600). Columns `mode`,
    `sync_error`, `sync_hold`, `sync_tried_at`, `sync_requested_at`. API `POST /accounts/{id}/password`, `/accounts/{id}/sync`;
    shared `ingest()` stores EA and worker syncs the same way.
  - Worker `tracking_mt5_worker.py` = service **`tracking-mt5`** (root, log `/var/log/tracking-mt5.log`), each password account
    every 3 min. It starts the OFFICIAL MT5 terminal under **WineHQ wine-devel 12.0~rc2 (apt-held)** as user `seanmt5`
    (`/opt/sean-mt5/prefix`, Windows 11, Xvfb `:97`) with a RAM-only start config `R:\acc.ini` (= `/dev/shm/sean-mt5`, deleted
    once the terminal logged in) that runs the read-only script `deploy/tracking_mt5/SeanTrackerDump.mq5` (.ex5 in MQL5\Scripts)
    → `MQL5\Files\sean_dump.json` → `ingest()`. Ubuntu's wine 10.0 fails (MT5 anti-tamper "A debugger has been found");
    the MetaTrader5 Python package does not work under Wine (IPC timeout), so it is not used.
  - Safety: "authorization ... failed" in the MT5 journal = hold (never auto-retried until a new password); the journal line
    "'<login>': trading has been enabled" (or the script seeing trading allowed) = MAIN password → terminal closed at once,
    read nothing, wipe it, ask for the investor one (investor logins say "trading has been disabled - investor mode");
    network / terminal errors retry after 10 min.
  - GOTCHA (2026-12-14): MT5 never runs a startup script whose chart symbol the account lacks (default profile = EURUSD,
    Exness Standard has EURUSDm). The script writes `MQL5\Files\sean_mark.txt` on start; no mark 40 s after "terminal
    synchronized" = stalled → the worker reads `Bases/<server>/symbols/selected-<login>.dat` (UTF-16 names) and reruns
    with `[StartUp] Symbol=` (e.g. ADAUSDm). The owner's first try used the MAIN password and hit this stall (no trade was
    placed; the password was wiped, account 3 "test" on hold until the investor password is entered). The
    broker must be in `Config\servers.dat` (copied from the owner's MT5). Rebuild: `deploy/tracking_mt5/setup_vps.sh`.
  - Tested only with a fake login (refused → held). No real account is connected by password yet: the owner types the
    investor password on the page; Claude never types or sees it.

## Gold plan docs (tools/gold_plans, 2026-12-16)
- Manual gold plans (3 per read, buy + sell) follow `tools/gold_plans/METHOD.md`: liquidity map, sweep -> order block -> gap,
  grade A/B/C, Bookmap walls (stacked / pulled / eaten), CVD and bubble checks, fixed plan format.
- Word doc: plans as JSON (template `example_plans.json`; real ones in `reports/gold_plans/`, git-excluded) ->
  `node tools/gold_plans/make_plan_doc.js <json>` -> `.venv-mt5/Scripts/python.exe tools/gold_plans/check_pages.py <docx>`
  (2 market-read pages + 1 per plan: `"newPage": true` on the Order book section). Never commit Bookmap lot counts or
  screenshots (CME data stays private).
- **Structure** (`structure.py`, 2026-12-18) and **Volume profile** (`volume_profile.py`, 2026-12-18, owner: "add frvp volume
  profile analysis into our strategy") sections in every market read, both from the same GC1! dump (`dump_gc_bars.js`).
  **Owner's rule (18 Dec): the SVP + FRVP read comes before EVERY trade plan.** Two profiles, two jobs:
  - session profile (SVP) = the map: yesterday / today POC-VAH-VAL (TradingView's 24-row grid), naked POC, 2-day HVN / LVN;
  - swing FRVP = the entry check: the last H1 leg (+ M15 leg), found by `find_leg` (school 3-candle swings), with its POC, its
    thick zones (chop) and thin zones (= its gap), and where the pullback is.
  Row volumes match TradingView's FRVP within 0.5%. On a MULTI-PEAK profile the 70% value edges are fragile, so the HVN / LVN
  zones lead. SEAN 7 carries ONE gray FRVP on the last H1 leg (the tool's "draw it" times), re-anchored each read. METHOD.md step
  3b = how it is used; section 12 = the 25-point pre-send checklist. Not backtested (a map, like structure).
- Printable checklist: `.venv-mt5/Scripts/python.exe tools/gold_plans/make_checklist_pdf.py` -> `reports/gold_plans/Gold_plan_checklist.pdf`
  (2 pages B&W: the 25 checks with ALL / A / B / C tick boxes, then grade boxes, profiles, entry rules, order flow). Keep it in step with METHOD.md.

## BTC swing signals research (2026-12-19, nothing live)
- The owner asked for SMC signals on BTC plus a longer-timeframe MACD. `research/btc_swing/` (RESULTS.md): 504 settings, picked
  on 2021-24, judged on the last 2 years, then on fresh BTC 2018-20 and ETH. Real Exness costs (buys pay 0.0228 % swap a day).
- **No version is proven.** H4 SMC sweep = most consistent (positive or flat in all 5 samples, but flat on BTC in the last 2 years).
  H4 break + retest = +14.5R in the last 2 years, but fails on old BTC and ETH. MACD H4 flat, D1 -7.7R, H1 pullback dies at 0.06 % cost.
- **Second search, same day (40 % wins at 2R):** 2-hour breakout of the last 50 candles by a strong candle (body >= 1.6 ATR, closes in its
  outer 20 %, volume >= 1.5x), SL 1 ATR, TP 2R: BTC 40.2 % / +15.4R last 2 years, 39.8 % / +19.6R on fresh 2018-20, ETH and SOL good, BNB flat, LTC and
  XRP lose. Promising, NOT proven (1,908 settings tried; the rule's own 1-hour pick failed). Code `model2.py`, `run3.py`, `confirm2.py`, `verify2.py`.
- **Scalp search, same day (1-2+ trades a day, high RR):** `research/btc_scalp/` (RESULTS.md), BTC + 10 years of gold, M5-M30. Best = BTC VWAP cross on
  30-minute candles, SL 1 ATR, TP 3R: 2.5 trades a day, 31 % wins, last 2 years +151R before / +43R after costs, but flat / -82R in 2018-20. Not proven.
  **Live as alerts only since 2026-12-19 (next section).**
  Nothing lasting at 40 % wins + 2R + 1-2 a day. Side finding: a copy of the live gold VWAP+ST rules loses 2017-24, only 2026 is clearly good.

## BTC VWAP Scalp ALERTS (alerts only since 2026-12-19, WIN/LOSS tracked)
- Owner: "add this as a signal only into our telegram". `vwap_scalp_live.py` as `vwap-scalp.service` (log `/var/log/vwap-scalp.log`, state
  `state_vwap_btc.json`, heartbeat + signal tag `vwap-btc`, symbol BTCUSD). NO orders: the tag is not in the auto trader's STRATS.
- Rules `strategies/vwap_cross/engine.py` (= research C1): Binance BTCUSDT M30, price was >= 1 ATR on the other side of the daily VWAP (reset 00:00 UTC)
  in the last 12 candles, then a candle closes back across it. Market entry, SL 1 ATR, TP 3R, closed after 12 h (`flat_at_utc`, scored by the resolver).
  One trade at a time, 24/7, about 2.5 a day, about 31 % wins. Signals older than 5 min are never sent.
- Change a rule only in the engine file and re-run `research/btc_scalp/live_parity.py <from> <to>` (must show 0 differences).
- `vwapScalp` in `/api/bot/status`, `/api/bot/vwap-scalp/{start|stop}`, row on Live Bot (no page and no dashboard backtest of its own).

## CRT research (2026-12-07, rejected)
- **What was tested:** `strategies/crt/engine.py` + `research/crt/` (see RESULTS.md). Candle Range Theory on 10 years of
  OANDA gold, H1 to W, with and against the trend. Plus a Daily-CRT bias with an M5 sweep->OB->FVG entry, and H4 CRT
  with 1/5/9am-NY + previous-day-level filters.
- **Result:** no version has a proven edge.
  - H1: -0.25R a trade, and a coin flip even before costs.
  - Daily with the trend: PF 1.17, but not proven.
- **Side finding:** the sweep->OB->FVG model with the H1 trend (behind the SMC alerts) loses over 10 years (-52R at OANDA cost).

## Operations state and robustness pass (2026-11-08)
- **Live 30-day scorecard drove config changes:** BTC and SOL RSI EMA are **PAUSED** via the
  dashboard/API (`bot_state` = stopped; units stay enabled, so a reboot restarts them — stop again
  from the dashboard if that happens). ETH RSI EMA has `ETH_MAX_SIGNALS_PER_DAY=2` in `.env`.
  **Gold session gates are back** (RSI EMA: OVERLAP+NEW_YORK in `core/signal_logic.py`; VWAP+ST
  12–21 UTC in `strategies/vwap_supertrend/config.py`; `session_allowed()` 12–21 UTC in the
  backtest engine). NYORB keeps alerting (only positive strategy live; `NYORB_PAPER` stays unset).
- **2026-12-09:** the BTC/SOL pause did NOT survive the 2026-11-14 VPS move (both fire again). The user chose to
  keep BTC running with its **12–18 UTC session filter re-added** (Jan–Dec 2026 on/off backtest: ON +66R / DD −22R
  vs OFF +52R / DD −32R; gold RSI EMA and VWAP+ST also better with their 12–21 gates). It is set by the systemd
  drop-in `deploy/systemd/btc-rsi-ema.service.d/20-session.conf` (`BTC_SESSION_UTC=12,18`), never in `.env`
  (the bot reads it at import, before `load_dotenv`, and ETH/SOL fall back to `BTC_SESSION_UTC`). ETH/SOL stay
  24/7. The dashboard BTC backtest passes `session_filter=True` so backtest == live.
- **Heartbeats:** every bot touches `logs/heartbeat/<tag>` after a good cycle (`core/heartbeat.py`);
  `/api/health` reports `bot_heartbeats`, `bot_stalled`, `stopped_units`; `ops/healthcheck.sh` (v2)
  pages on stalled bots, NEW automatic restarts, skips deliberately stopped units, honours
  `/run/sean-healthcheck.mute` (touch it during deploys), and has a 2-min restart grace.
- **Bot state files are JSON** (`core/bot_state_file.py`): last bar + daily cap/cooldown counters
  survive restarts. Legacy one-line files migrate automatically.
- **Mongo retry queue is per process** (`configure_pending_queue(tag)` → `pending_signals_<tag>.jsonl`);
  the resolver drains the legacy shared file. `_get_db()` has a 30 s negative cache. Indexes on
  `live_signals` (`outcome_sent_at`, `sent_at_desc`). `MAX_REPORTS` 150.
- **Stale-bar guards:** gold bots skip bars whose close is older than 10 min (M5) / 55 min (H1) —
  the 23:00 UTC reopen and Sunday no longer evaluate the last pre-break bar. Crypto bots require the
  newest closed bar to be < 10 min old; `fetch_range` raises on a failed page.
- **Crypto display feed:** single-flight cache per (symbol, tf) (1.5 s) and per ticker (1 s) in
  `web_server.py`; unknown stream tf → 404; `/assets/*` immutable cache headers; SPA deep links no-store.
- **Dashboard:** overview shows per-strategy win-rate rings (`components/WinRateRings.tsx`, stats in
  `lib/strategy-stats.ts`); pages fetch 500 signals (server cap) and filter by exact strategy tag.
- **Result posts (since 2026-12-04):** the resolver posts every closed signal (WIN / LOSS / EXPIRED, with R,
  exit time in Dhaka, strategy 30-day record and today's tally) to the Telegram group via `post_results()`. Driven by
  the Mongo flag `result_tg_sent_at` (retries `result_tg_tries` up to 15); results marked before `RESULT_TG_SINCE`
  (env, default 2026-12-04T10:30Z) are never posted.
- **Instant results (2026-12-18, owner: "update it on telegram instantly, no delays"):** the resolver checks every
  5 s (`FAST_SECS`) on M5 candles that INCLUDE the forming one (gold / NAS / oil `fetch_recent_m5(...,
  include_forming=True)`, crypto `closed_only=False`), window = bars back to the oldest open signal, and posts in the
  same cycle. Before: 2-min poll on closed candles = up to ~7 min late. A TP reached before the SL inside one candle is
  now a WIN (stop-first only when both are already touched). A limit idea's "target first" cancel waits for the candle
  close (backtest = fill first). Health check / legacy queue stay on the 2-min `POLL_SECS`.
- **Telegram:** `make_bot()` gives 20 s timeouts; the resolver's daily check is latched only after a
  successful send, retries every 30 min, and runs at 00:10 UTC.
- **Deploy gotchas (Windows host):** Python `write_text` produces CRLF — normalize with
  `sed -i 's/
$//'` before tarring; ship `core/__init__.py` so staged imports work; run import
  checks after install with rollback. Deploy script pattern: scratchpad `remote_deploy7.sh`.
- **Still open (user-gated):** public `/api/bot/*/start|stop` + backtest POSTs need an nginx IP
  allowlist; sshd password auth / ufw; off-box backups.

## Health pass (2026-12-13, 4 audit agents; all fixed + deployed)
- **News:** the cache (`web/news.py` `_Cache`) is stale-while-revalidate: an expired entry is served at once and
  refreshed by one background thread; `_warm` loops every 60 s. `/api/news/calendar` went from about 10 s every
  10 min (Nasdaq answers in about 9 s) to 0.02 s. Only a cold start waits.
- **Domain:** nginx `http2 on;` (HTTP/1.1 allowed 6 connections, and the /charts grid holds 4 SSE streams).
- **Gold stream** (`core/candle_engine.py`): ticks that stay more than 90 s late for 60 s force a reconnect plus
  backfill (the FOMC lag of 9-10 Dec hit 24 min). A tick older than the forming candle is dropped.
- **Backtests:**
  - The gold RSI EMA and crypto runs apply the live bot's daily cap and cooldown (`LiveRiskGuard`).
  - Gold uses `MAX_SIGNALS_PER_DAY` / `COOLDOWN_CANDLES` (3 / 6). Crypto uses `<KEY>_MAX_SIGNALS_PER_DAY` /
    `<KEY>_COOLDOWN_BARS`.
  - The metric `skipped_by_risk_guards` counts the blocked signals, and the report params carry the limits.
  - The sliders send exact `sl_atr` / `tp_atr`.
  - A 0-trade run reports its own starting balance.
  - OANDA fetches never ask past now (a future `to` silently dropped a 14-day window, which hit MACD).
  - `/backtest/history` allows up to 150. RSI EMA reports carry `strategy: "rsi-ema"`.
  - A crypto range with no data returns a clear error, not a 500.
- **Signals:** `MAX_SIGNALS` 500 → 20000 (500 would have started deleting the track record about 27 Dec).
- **Bots:**
  - `smc_alert_live` marks the bar done only after the H1 fetch and send.
  - The ORB candle fetch retries twice on 5xx or connection errors.
  - A bad crypto timeframe returns 404, not 502.
  - The old `/dashboard/*` pages redirect to the React pages (they 500ed).
- **Dashboard:**
  - Page code preloads after the first paint.
  - The navbar plans poll runs every 60 s, and `/signals` every 30 s.
  - The live chart updates its EMAs per tick (no full recompute), and older stream candles are skipped.
  - `BacktestResults` is memoized and shows 300 rows plus a "show all" button.
  - Drawdown is always shown as negative.
  - Walk-forward training ends the day before the split.
  - The unused TooltipProvider was removed.
- **Not done (low value or needs a decision):**
  - The News page still re-renders every second.
  - The gold loss-streak guard is not in the backtest.
  - The MT5 auto trader's urllib does not ask for gzip (about 550 MB a day; needs a PC restart of the program).
  - `/signals` has no `strategy=` filter.

## Audit pass (2026-12-14, 5 read-only agents; fixed + deployed)
- **Security:** `PATCH /signals/{id}/outcome` needs `X-Placer-Key` (it was open: anyone could fake a result that the resolver
  posts to Telegram). FastAPI docs / openapi off. Auto trade PIN: 5 wrong tries per IP + 40 for everyone per 15 min (was one
  shared counter = anyone could lock the owner out). Login counts the try before the 600k-round hash, max 2 hashes at once.
- **Trade Tracking:** `PRAGMA secure_delete=ON` + `scrub()` (WAL checkpoint TRUNCATE) after a password is replaced / wiped / an
  account deleted (old encrypted passwords sat in tracking.db-wal; scrubbed + VACUUMed once). Worker updates use `AND secret=?`
  (a run can't wipe a password saved meanwhile); a crash in one account waits 10 min. EA **v1.03**: waits for connected +
  login > 0, full history push at start / after a disconnect / every hour (deals that arrive late are no longer missed),
  control characters in comments become spaces, a new key file unblocks a blocked EA. Stats: net rounded to cents;
  drawdown score base includes deposits. Partial closes still count as separate trades (no position id stored).
- **Bots:** `gold_add_open_hours` never returns a closed-market minute (MACD time exit at 22:00 UTC = break -> 21:55).
  Gold SMC limit life and the resolver's gold `hold_h` use market hours (like the backtest's bars). A corrupt line in a
  Mongo retry queue goes to `<queue>.bad` instead of blocking the rest.
- **Web:** crypto candle cache key uses the clamped count; `/api/open-trades` matches NAS100=USTECm / USOIL by asset.
- **Dashboard:** SEAN Chat answer race, Practice stale replies, menu keys, Buy-or-Sell replay hang, Live Bot spinners per
  bot, "Today" curve labels, weekend in New York time.
- **Ops:** backup.sh adds school.db / tracking.db (sqlite online copies), state_plans / state_autotrade / dash_auth,
  journals, school_photos, tracking-mt5 unit, nginx domain site (NOT tracking_secret.key, on purpose). tracking-mt5 has
  OnFailure alert + logrotate.
- **Owner's choices (same day):** NYORB live now SKIPS the reverse breakout while the first trade is open
  (`engine.blocked_by_open_trade`, = simulate()'s one-position rule; matched the backtest on 203/203 ETH signals Jun-Dec).
  Auto trader **v2.38** (owner restarts it): refuses an order when the live stop distance is under `min_stop_frac` (0.5) of
  the signal's or under 3 x spread; saves `handled` before ordering (no double order after a crash). Live RSI EMA / VWAP+ST
  have NO time exit while their backtests close after 12 M5 bars and hold one trade: owner chose "re-test without the
  limit" first (`research/hold_test/RESULTS.md`): the 1 h exit barely matters; overlapping live trades cost BTC ~15R
  (PF 1.34 -> 1.20) and ETH ~5R; gold and VWAP+ST unchanged. SOL RSI EMA loses in every version (PF ~0.57, -282R) -> owner's call.
- **Still open:** gold loss-streak guard is never fed. :8080 still shows the MT5 balance (kept by the owner's choice).
  Restarting signal-resolver re-sends the daily check message.

## Production VPS
- Host `179.66.144.239` (Ubuntu 26.04, hostname `srv2158723`, root). **Moved here 2026-11-14**: the old
  VPS `45.132.242.134` was suspended and is gone (no off-box backup existed, so the Mongo history
  before that date and the old `.env` were lost; the live track record restarts from zero).
- App dir `/opt/sean0algo`; dashboard **`http://179.66.144.239:8080/`** (nginx `:8080 → :8000`). Port 80 on
  this box belongs to the co-tenant SEANBOOST site (nginx `default_server`, pm2 on `:5000`, Mongo db
  `seanbost` on the same mongod) — never claim `:80`/`default_server` for SEAN-ALGO.
- **Domain `https://seanalgo.tech` (+ www, since 2026-12-11)**: DNS at Hostinger (hPanel, nameservers
  `*.dns-parking.com`, A `@` → 179.66.144.239, CNAME `www` → `@`). nginx site `seanalgo-domain`
  (`deploy/nginx/seanalgo-domain.conf`) is name-based on :80/:443 (no `default_server`), http → https 301,
  proxies to `:8000` like the :8080 site. On :8080 only browser page visits (GET/HEAD + Accept text/html, map
  `$sean_to_domain` in `deploy/nginx/sean-algo`) get a 301 to the domain; scripts (MT5 auto trader `api_base`,
  quizbot, report tools) keep using `http://179.66.144.239:8080` unchanged. Let's Encrypt cert `seanalgo.tech` via
  `certbot --nginx`, auto-renew by `certbot.timer` (expires 2027-03-11 before renewal).
- **LOGIN on the domain (2026-12-11):** nginx `auth_request` → `GET /api/auth/check` (`web/auth.py`) on EVERY
  domain request (pages → 302 `/login?next=`, API/SSE/assets → 401 `{"detail":"login required"}`). Open without a
  session: `/login`, `/logout`, `/api/auth/*`, `/favicon.svg`, `/robots.txt` (Disallow all, X-Robots-Tag noindex).
  Fail closed: `serve_spa` 404s unknown `/api/*` so a missing auth router can never answer 2xx.
  - Credentials = `/opt/sean0algo/dash_auth.json` (chmod 600: user, PBKDF2-SHA256 600k hash + salt, cookie `secret`),
    written ONLY by the owner with `python tools/set_dashboard_login.py` on the PC (password typed hidden, never
    shown to Claude; a new password = new secret = all sessions out). No file = nobody gets in.
  - Cookie `sean_session` (HMAC, HttpOnly, Secure, Lax), 30 days with "keep me logged in" else 12 h; 5 wrong tries
    per IP / 15 min. Navbar log-out icon (`LogoutButton` in TopNav, only when `/api/auth/me` says logged in);
    `lib/api.ts` sends a 401 "login required" back to /login.
  - The :8080 API stays OPEN for scripts (not gated): anyone with the IP can still read the API there.
- Config `/opt/sean0algo/.env` (OANDA practice, local Mongo `:27017`, Telegram).
- VPS Python: `/opt/sean0algo/.venv/bin/python` (3.12, installed with `uv` under `/opt/python` because
  Ubuntu 26.04 ships 3.14 and the pinned numpy/pandas/numba wheels need 3.12).
- `.env` also carries `OANDA_ACCOUNT_ID` (the startup account lookup can hit transient OANDA 401/504s).
- Rebuild from scratch: `deploy/bootstrap_new_vps.sh <release.tar.gz> <env file>` (see its header).
- systemd units (all normally `active`):
  - `sean0algo` → `web/web_server.py` (dashboard + API, `:8000`)
  - `sean-algo` → `main.py` (RSI EMA bot)
  - `vwap-st` → `vwap_st_live.py` (VWAP+ST bot); log `/var/log/vwap-st.log`
  - `signal-resolver` → `resolve_outcomes.py` (marks fired signals WIN/LOSS; daily
    Telegram heartbeat + stale-feed watchdog)
- Mongo collections: `live_signals`, `backtest_reports`, `bot_state`.

## Key API endpoints
- `GET /api/live/price` → `{price, time, initialized}`
- `GET /api/bot/status` → `{rsiEma, vwapSt, anyRunning, market}`
- `POST /backtest` → RSI EMA backtest · `POST /api/vwap-st/backtest` → VWAP+ST
- `GET /backtest/history` → saved runs · `GET /signals` → fired live signals
  (Signal History reads this)

## Frontend layout
Routes: `/` & `/live-bot` → `LiveBot`; `/trade-tracking` → `TradeTracking`; `/rsi-ema` → `RsiEma`; `/vwap-st` → `VwapSt`; `/school` → `School` (quiz bot),
`/school/lesson/:n` → `SchoolLesson`, `/school/homework/:n` → `SchoolHomework`.
**Navbar + My Plans + News (2026-12-14):** restyled to the owner's Replit mock-up (`...janeway.replit.dev`): TopNav =
brand, My Plans (active count), News (countdown), Strategies dropdown (every strategy page), School pill (game level),
Live Bot; on phones the links scroll sideways. Radix dropdown-menu / switch / popover / alert-dialog in `components/ui/`.
The Replit rules the pages needed were copied verbatim into `extra-utilities.css` (block "My Plans / News / navbar").
**Styling gotcha:** there is NO Tailwind compiler in `frontend/` (vite.config.ts has only the React plugin). `src/index.css` is a frozen, pre-built Tailwind v4 file from the Replit era, so a class that is not already in it does nothing. New utilities go hand-written into `src/extra-utilities.css` (imported in main.tsx); check with the class diff before relying on a class. The page shell scrolls (`main` is `overflow-y-auto`) and each strategy page's tab area has `min-h-[480px]`.

Every strategy page is the shared `StrategyPage` (see "Strategy pages in the Replit design"): Overview /
Backtest / Signal History tabs, settings + report + saved runs, fired signals with click-to-expand detail. Timezone
display helper: `frontend/src/lib/tz.ts` (`toUtcDate` / `fmtLocal`, UTC+6).

## Deployment
Passwordless SSH key at `~/.ssh/sean_vps_key` **on the original dev machine only**
(a different machine can edit code + push to GitHub but cannot deploy until a key
is installed there). Command shape:
```
ssh -o BatchMode=yes -o IdentitiesOnly=yes -i ~/.ssh/sean_vps_key root@179.66.144.239
```
- **Frontend**: `npm run build` in `frontend/`, tar `dist/` contents, scp to
  `/opt/sean0algo/`, extract with an **atomic `web/static` swap** (no restart —
  FastAPI serves `web/static/` directly).
- **Backend**: the VPS can drift from local — **pull the VPS copy first**, edit,
  `py_compile`-check under the VPS venv, back up as `*.bak_TS`, swap in, then
  restart **only** the owning service.

## Gotchas
- `core/telegram_bot.py` `send_message` is **async** — always `await` it, or
  `asyncio.run()` from a sync worker thread. Never `asyncio.to_thread(send_message)`
  (it builds a coroutine that's never awaited → the send silently no-ops).
- `save_live_signal()` (`core/mongo_store.py`) takes optional RSI-specific fields
  + `**extra`, so any strategy can persist a signal; tag with `strategy` /
  `strategyName` / `signal_kind`.
- Running a script from `/tmp` on the VPS needs `PYTHONPATH=/opt/sean0algo` for the
  `core` package to import.
- Windows dev host: PowerShell 5.1 breaks on non-ASCII in `.ps1`; base64-encode
  remote bash sent over ssh to avoid quote mangling.
- Weekend (Fri 22:00 → Sun 22:00 UTC) and the 21:00–22:00 UTC gold settlement break
  are normal quiet periods, not bugs.

## First steps for a new session
Read `git log --oneline -10`, confirm the 4 VPS services are `active` (if you have
VPS access) and `http://179.66.144.239:8080/` loads, then summarize the state before
editing.

## My Plans (own analysis, added 2026-11-30)
- Hand-made trade plans = zone alerts in `mt5_autotrader/zone_alerts.json` (PC, git-excluded). Fields: name,
  strategy (symbol mapping, e.g. `rsi-btc` → BTCUSDm), direction, zone_low/high, stop_loss, take_profit, tp1,
  `arm` / `fire` / `void` conditions (`close_above|close_below|touch_above|touch_below` on M5), cancel_price,
  group (only one of a group fires), risk_usd (the ✅ button), expires_utc, `analysis` (shown on the page).
- The auto trader (v2.22+) keeps every plan with status + timeline in `mt5_autotrader/plans.json` and pushes it
  to `POST /api/plans/sync` (X-Placer-Key). Statuses: WAITING → CONFIRMED → SIGNAL_SENT → ORDER_PLACED → WIN/LOSS/
  BREAKEVEN, or CANCELLED / EXPIRED / MISSED / REPLACED / NOT_TAKEN (drawn only).
- Server stores them in `/opt/sean0algo/state_plans.json`; `GET /api/plans`; dashboard page `/plans`
  (`Plans.tsx`) with the **MY PLANS** button first in the navbar (active-plan count badge).
- **Trade journal PDF** (`mt5_autotrader/journal.py`): when a plan trade closes the program builds a 2-page journal
  (trade card, chart, candle-measured checklist, mistakes/lessons, analysis, timeline), sends it to Telegram and
  uploads it (`POST /api/plans/{id}/journal`, stored in `/opt/sean0algo/journals/`, `GET /api/plans/{id}/journal.pdf`).
  Rebuild with review notes: drop `mt5_autotrader/journal_request.json` = `{"plan_id": "...", "notes": "..."}`.
- **Auto trade for My Plans (v2.32, 2026-12-02):** switch "plans" in `/api/autotrade/plans` (server `_AUTOTRADE_STRATEGIES`,
  default risk $10, ON needs the PIN) shown as the Auto trade strip on `/plans` (`AutoTradeStrip` in `Plans.tsx`: switch + confirm dialog with a PIN box, risk
  $5-20, guards popover, last execution from `last_action`). When ON,
  a plan that fires is ordered by `place()` right away (no Telegram tap), risk = min(page risk, plan risk_usd), status
  SIGNAL_SENT -> ORDER_PLACED with `order.auto`; Telegram only reports it. Guards in `_plan_auto_check`: per-plan
  `"auto": false` keeps buttons, no gold orders 16:45-18:05 New York (daily break), `plan_auto_max_open` (2),
  `plan_auto_max_losses_per_day` (2). If the auto order fails the normal buttons are posted with the reason.
  `/autotrade_off` in Telegram also switches My Plans OFF. Server unreachable = OFF.
- **Open trades on /plans (v2.33):** the PC heartbeat now sends `positions` (every open MT5 position: strategy by magic,
  My Plan by ticket, else manual; stored as `_positions` in state_autotrade.json). `GET /api/open-trades` = those positions
  (only if < 60 s old) + every open strategy signal (`load_open_signals`, outcome null) at the live price (OANDA stream /
  Coinbase spot) with r_now, points, rr and `on_mt5` (strategy orders by tag, manual trades by matching SL/TP, opened
  within 2 h after the signal). Frontend `components/OpenTrades.tsx` under the Auto trade card.
- Plan safety settings (per plan or global in autotrader.local.json): min_rr_live / plan_min_rr_live (1.2),
  max_entry_slip, max_spread, fire_max_age_min (10), valid_from_utc, paused / plans_paused,
  plan_max_fires_per_day (3), TP1 management tp1_close_pct / plan_tp1_close_pct (50) + be_at_tp1 / plan_be_at_tp1 (true).
- **My Plans = Price Action (v2.37, 2026-12-06):** a plan's `strategy` only picks the symbol (e.g. `nyorb-eth` → ETHUSDm).
  Plan orders (auto or ✅) use magic `magic_base + 20` and comment `SEAN PA <symbol>`, labelled "Price Action" in the confirm
  preview, heartbeat and Open trades (`strategy: "price-action"`), never filed under the bot whose symbol they borrow.
  TP1 half-close needs at least 2 x the minimum lot (ETHUSDm min 0.1 → risk high enough for >= 0.2 lot).
