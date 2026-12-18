"""
Signal outcome resolver.

Every 5 seconds, scans open live signals (outcome is null) and checks the
subsequent M5 price action of their own feed, the still-forming candle included:
whichever level price touched first — the take-profit or the stop-loss — decides
WIN or LOSS. Updates the Mongo record (outcome, exit_price, note) and posts the
result to Telegram in the same cycle, so the dashboard and the group see it within
seconds of the touch.

Rules (match the strategies' fill convention):
  • SELL: SL hit when a later bar's HIGH >= stop_loss; TP when LOW <= take_profit
  • BUY:  SL hit when a later bar's LOW  <= stop_loss; TP when HIGH >= take_profit
  • If one bar spans BOTH levels, count it a LOSS (stop-first — conservative,
    same honest assumption the backtester makes without tick data). Live, the
    forming candle is read every 5 s, so a TP reached before the SL in the same
    5 minutes is now a WIN (what really happened first).
  • A signal that hasn't hit either level yet stays OPEN and is retried next run.
  • After MAX_SIGNAL_AGE_H *market* hours with no touch it is closed as EXPIRED
    (terminal; the dashboard excludes it from win/loss) — never left null.
"""
from __future__ import annotations

import asyncio
import logging
import os
import re
import signal as _signal
import time
from pathlib import Path

import pandas as pd
from dotenv import load_dotenv

from core.data_fetcher import DataFetcher
from core.heartbeat import beat as _heartbeat
from core.heartbeat import read_all as _read_heartbeats
from core.market_calendar import gold_add_open_hours, gold_market_state, gold_open_hours_between, is_gold_open

try:
    from core.indicator_engine import IndicatorEngine
    _IND_OK = True
except Exception:  # pragma: no cover
    _IND_OK = False
    IndicatorEngine = None  # type: ignore

try:
    from core.btc_fetcher import BtcFetcher
    _BTC_OK = True
except Exception:  # pragma: no cover
    _BTC_OK = False
    BtcFetcher = None  # type: ignore

try:
    from core.mongo_store import load_live_signals, update_signal_outcome
    _MONGO_OK = True
except Exception as _exc:  # pragma: no cover
    _MONGO_OK = False

try:  # limit-entry signals: record the fill while the trade is still open (added 2026-12-10)
    from core.mongo_store import mark_signal_filled as _mark_filled
except Exception:  # pragma: no cover
    def _mark_filled(*_a, **_k):
        return False

try:  # dedicated open-signal query (added 2026-10-05); fall back to the latest-N list
    from core.mongo_store import load_open_signals
except Exception:  # pragma: no cover
    load_open_signals = None  # type: ignore

try:  # the resolver is the single owner of the LEGACY shared retry queue (pending_signals.jsonl)
    from core.mongo_store import flush_pending_signals as _flush_legacy_queue
except Exception:  # pragma: no cover
    def _flush_legacy_queue(*_a, **_k):
        return 0

try:
    from core.telegram_bot import TelegramNotifier
    _TG_OK = True
except Exception:
    _TG_OK = False
    TelegramNotifier = None  # type: ignore

ROOT = Path(__file__).resolve().parent
FAST_SECS = 5            # open signals re-checked every 5 s against M5 candles that INCLUDE the forming one,
                         # and results posted to Telegram in the same cycle (2026-12-18, owner: "update it
                         # instantly, no delays"). It was a 2-min poll on CLOSED candles only = a TP / SL touch
                         # reached Telegram up to ~7 min late.
POLL_SECS = 120          # slow chores (health check, legacy queue) every 2 min
FETCH_WARN_SECS = 60     # a failing feed is logged at most once a minute (the fast loop would spam)
MAX_SIGNAL_AGE_H = 48    # MARKET hours (gold skips the 21-22 UTC break + weekend;
                         # crypto = wall-clock). Was calendar hours: a Friday-evening
                         # gold signal "aged out" over the weekend and was abandoned
                         # with outcome=null (both 2026-10-02 gold signals). Past this
                         # a signal is closed as EXPIRED, never left open.
CANDLE_COUNT = 1500      # gold M5 bars per cycle (~5 market days). MUST exceed
                         # MAX_SIGNAL_AGE_H so the window always reaches back past the
                         # signal candle (otherwise an early SL/TP touch falls off the
                         # front and the outcome is mis-marked). 600 left a 2 h margin:
                         # a resolver outage > 2 h around expiry would have marked
                         # signals "flat at entry". Crypto uses CRYPTO_CANDLE_COUNT.
CRYPTO_CANDLE_COUNT = 1000   # Binance mirror max per request (~83 h of M5)
HEARTBEAT_AT_MIN = 10        # send the daily check at 00:10 UTC (00:00 was a busy
                             # moment: 3/3 natural sends timed out on connect)
HEARTBEAT_RETRY_MIN = 30     # retry a failed daily send every 30 min until it lands

# ── Health watchdog ─────────────────────────────────────────────────────────
STALE_FEED_MIN = 20         # alert if no fresh OANDA bar in this many minutes
HEALTH_COOLDOWN_MIN = 30    # min minutes between repeat stale-feed alerts
_HEALTH: dict = {"last_alert": None, "heartbeat_day": None, "heartbeat_last_try": None}

LOG = logging.getLogger("signal-resolver")


def _forex_open(now) -> bool:
    """OANDA XAUUSD availability via the DST-aware New-York calendar (weekend +
    the daily settlement break). Used to suppress false stale alerts when the
    feed is *expected* to be quiet, and to count market hours for expiry."""
    return is_gold_open(now)


def _sym(s: dict) -> str:
    return str(s.get("symbol", "")).upper()


def _is_crypto(s: dict) -> bool:
    return any(x in _sym(s) for x in ("BTC", "ETH", "SOL", "CRYPTO"))


def _classify_time_exit_ok(s: dict) -> bool:  # kept for readability of the work queue
    return True


def _crypto_key(s: dict) -> str | None:
    """'BTCUSD' → 'BTC', 'ETHUSD' → 'ETH', 'SOLUSD' → 'SOL'; None for anything else."""
    sym = _sym(s)
    for key in ("BTC", "ETH", "SOL"):
        if key in sym:
            return key
    return None


# CFD open-range strategies (NASDAQ / WTI) are scored on their own OANDA instrument,
# never on the gold feed.
_CFD_FEEDS = {"NAS": "NAS100_USD", "OIL": "WTICO_USD"}


def _cfd_key(s: dict) -> str | None:
    """'orb-nas' / NAS100 -> 'NAS', 'orb-oil' / USOIL -> 'OIL'; None for anything else."""
    tag = str(s.get("strategy", "")).lower()
    sym = _sym(s)
    if tag == "orb-nas" or "NAS100" in sym or "USTEC" in sym:
        return "NAS"
    if tag == "orb-oil" or "USOIL" in sym or "WTI" in sym:
        return "OIL"
    return None


def _market_hours_between(start: "pd.Timestamp", end: "pd.Timestamp", crypto: bool) -> float:
    """Hours the market was OPEN between two UTC timestamps. Crypto trades 24/7
    (plain wall-clock); gold skips the daily 21:00-22:00 UTC settlement break
    and the Fri 21:00 → Sun 22:00 weekend, hour slot by hour slot."""
    if end <= start:
        return 0.0
    if crypto:
        return (end - start) / pd.Timedelta(hours=1)
    return gold_open_hours_between(start, end)


def _signal_time(s: dict) -> "pd.Timestamp | None":
    # Age counts from the ENTRY when the strategy states it (MACD enters at the H1
    # close, an hour after its signal-bar open), else from the signal candle.
    raw = s.get("entry_time_utc") or s.get("candle_time_utc") or s.get("sent_at")
    if not raw:
        return None
    ts = pd.Timestamp(raw)
    return ts.tz_localize("UTC") if ts.tzinfo is None else ts.tz_convert("UTC")


def _send_tg_sync(tg, text: str) -> None:
    """send_message is a coroutine, but health_check runs in a worker thread
    (via asyncio.to_thread) with no running event loop, so run it to completion
    here. A FRESH client per call is essential: asyncio.run() closes its loop,
    and a shared TelegramNotifier's pooled httpx connection then dies on every
    other send ("RuntimeError: Event loop is closed") — that silently dropped
    ~43% of alerts, including every daily heartbeat since 2026-09-26."""
    if tg is None:
        return
    from core.telegram_bot import make_bot  # 20 s connect/read timeouts (default 5 s timed out)

    async def _go() -> None:
        async with make_bot(tg.token) as bot:
            await bot.send_message(chat_id=tg.chat_id, text=text)

    for attempt in (1, 2):
        try:
            asyncio.run(_go())
            LOG.info("telegram sent: %s", (text.splitlines() or [""])[0][:90])
            return
        except Exception:  # noqa: BLE001
            LOG.exception("telegram send failed (attempt %d/2)", attempt)
    raise RuntimeError("telegram send failed twice")


# ── Result posts (WIN / LOSS) to the Telegram group ─────────────────────────────
# Every signal the bots fire gets a follow-up message once this resolver closes it,
# so the group shows the live scorecard. Posting is driven by a Mongo flag
# (result_tg_sent_at), not by the resolve call itself: a failed send is retried on
# the next cycle, a restart never re-posts, and a manual dashboard mark is posted too.
# Results marked before RESULT_TG_SINCE (the deploy moment) are never posted, so the
# group does not receive the whole back catalogue at once.
RESULT_TG_SINCE = os.getenv("RESULT_TG_SINCE", "2026-12-04T10:30:00+00:00")
RESULT_TG_MAX_PER_CYCLE = 8      # Telegram groups allow ~20 msgs/min; stay well below
RESULT_TG_MAX_TRIES = 15         # ~30 min of 2-min cycles, then give up on that one
RESULT_OUTCOMES = ("WIN", "LOSS", "BREAKEVEN", "EXPIRED")
_DHAKA = "Asia/Dhaka"
_PRETTY_SYM = {"XAUUSD": "GOLD", "XAUUSDT": "GOLD", "BTCUSD": "BTC", "ETHUSD": "ETH",
               "SOLUSD": "SOL", "NAS100": "NASDAQ", "USOIL": "OIL"}


def _utc(raw) -> "pd.Timestamp | None":
    if raw is None or raw == "":
        return None
    try:
        t = pd.Timestamp(raw)
    except Exception:  # noqa: BLE001
        return None
    return t.tz_localize("UTC") if t.tzinfo is None else t.tz_convert("UTC")


def _px(v) -> str:
    v = float(v)
    return f"{v:,.2f}" if abs(v) >= 10 else f"{v:.4f}"


def _strategy_title(d: dict) -> str:
    """'RSI EMA' on XAUUSD -> 'RSI EMA — GOLD'; names that already say the market stay as-is."""
    name = str(d.get("strategyName") or d.get("strategy") or "Signal")
    sym = _sym(d)
    word = _PRETTY_SYM.get(sym, sym)
    if word and word.upper() not in name.upper() and sym not in name.upper():
        name = f"{name} — {word}"
    return name


def _result_msg(d: dict, col, now: "pd.Timestamp") -> str:
    outcome = str(d.get("outcome") or "").upper()
    direction = str(d.get("direction") or "").upper()
    sym = _sym(d)
    note = str(d.get("outcome_note") or "")
    title = _strategy_title(d)
    icon = {"WIN": "✅", "LOSS": "❌", "BREAKEVEN": "➖", "EXPIRED": "⏹"}.get(outcome, "•")

    sent = _utc(d.get("sent_at") or d.get("candle_time_utc"))
    sig_txt = sent.tz_convert(_DHAKA).strftime("%d %b %H:%M") if sent is not None else "?"
    lines = [f"{icon} {outcome}  ·  {title}", f"{sym} {direction}  ·  signal {sig_txt} Dhaka"]

    entry, sl, tp, ex = (d.get(k) for k in ("entry_price", "stop_loss", "take_profit", "exit_price"))
    m = re.search(r"(\d{4}-\d{2}-\d{2} \d{2}:\d{2})", note)
    hit = _utc(m.group(1)) if m else None
    flat = _utc(d.get("flat_at_utc")) if note.startswith("flat at") else None
    end = flat or hit
    end_txt = end.tz_convert(_DHAKA).strftime("%H:%M") if end is not None else ""
    ex_txt = _px(ex) if ex is not None else "?"
    if note.startswith("flat at"):
        how = f"closed at the {end_txt} Dhaka time exit at {ex_txt}"
    elif "same bar" in note:
        how = f"SL and TP in the same 5-min candle ({end_txt} Dhaka), counted as LOSS (safe rule)"
    elif note.startswith("SL hit"):
        how = f"SL hit at {ex_txt} ({end_txt} Dhaka)"
    elif note.startswith("TP hit"):
        how = f"TP hit at {ex_txt} ({end_txt} Dhaka)"
    elif note.startswith("not filled"):
        how = ("the limit order never filled: the target came first, so the move was gone"
               if "target reached first" in note else "the limit order was not filled in time")
    elif note.startswith("time exit"):
        how = f"closed at {ex_txt} at the 1-day time limit ({end_txt} Dhaka)"
    elif outcome == "EXPIRED":
        how = f"no SL/TP within {MAX_SIGNAL_AGE_H} market hours, closed at {ex_txt}"
    else:
        how = note or f"closed at {ex_txt}"
    lines.append(f"Entry {_px(entry) if entry is not None else '?'}  →  {how}")

    res = []
    if sl is not None and tp is not None:
        res.append(f"SL {_px(sl)}  ·  TP {_px(tp)}")
    try:
        risk = abs(float(entry) - float(sl))
        move = (float(ex) - float(entry)) if direction == "BUY" else (float(entry) - float(ex))
        if risk > 0 and not note.startswith("not filled"):
            res.append(f"Result {move / risk:+.1f}R ({move:+,.2f})")
    except (TypeError, ValueError):
        pass
    net = re.search(r"net ([+-][\d.,]+) after ([\d.]+% cost)", note)
    if net:
        res.append(f"net {net.group(1)} after {net.group(2)}")
    start = _utc(d.get("entry_time_utc")) or sent
    if start is not None and end is not None and end > start:
        mins = int((end - start) / pd.Timedelta(minutes=1))
        res.append(f"in {mins // 60}h {mins % 60:02d}m" if mins >= 60 else f"in {mins}m")
    if res:
        lines.append("  ·  ".join(res))
    if outcome == "EXPIRED":
        lines.append("Not counted in the win rate.")

    # Running scorecards: this strategy over 30 days, and every signal today (Dhaka day).
    try:
        tag = d.get("strategy")
        if tag:
            since = (now - pd.Timedelta(days=30)).isoformat()
            q = {"strategy": tag, "sent_at": {"$gte": since}}
            w = col.count_documents({**q, "outcome": "WIN"})
            lo = col.count_documents({**q, "outcome": "LOSS"})
            if w + lo:
                lines.append(f"{title}, last 30 days: {w}W / {lo}L ({100 * w / (w + lo):.0f}%)")
        day0 = now.tz_convert(_DHAKA).normalize().tz_convert("UTC").isoformat()
        q = {"marked_at": {"$gte": day0}}
        w = col.count_documents({**q, "outcome": "WIN"})
        lo = col.count_documents({**q, "outcome": "LOSS"})
        if w + lo:
            lines.append(f"All signals today (Dhaka): {w}W / {lo}L")
    except Exception:  # noqa: BLE001 — scorecard lines are advisory
        pass
    return "\n".join(lines)


def post_results(tg) -> int:
    """Post every newly closed signal (WIN / LOSS / EXPIRED) to the Telegram group once."""
    if tg is None or not _MONGO_OK:
        return 0
    try:
        from core.mongo_store import _get_db  # noqa: PLC0415
        db = _get_db()
    except Exception:  # noqa: BLE001
        return 0
    if db is None:
        return 0
    col = db["live_signals"]
    now = pd.Timestamp.now(tz="UTC")
    query = {
        "outcome": {"$in": list(RESULT_OUTCOMES)},
        "result_tg_sent_at": {"$exists": False},
        "marked_at": {"$gte": RESULT_TG_SINCE},
        "result_tg_tries": {"$not": {"$gte": RESULT_TG_MAX_TRIES}},
    }
    sent = 0
    for d in col.find(query).sort("marked_at", 1).limit(RESULT_TG_MAX_PER_CYCLE):
        try:
            text = _result_msg(d, col, now)
        except Exception:  # noqa: BLE001 — never lose the post over a formatting bug
            LOG.exception("result message build failed for %s", d.get("_id"))
            text = (f"{d.get('outcome')}  ·  {d.get('strategyName') or d.get('strategy')}  "
                    f"{d.get('symbol')} {d.get('direction')}  entry {d.get('entry_price')}  "
                    f"exit {d.get('exit_price')}  ({d.get('outcome_note')})")
        try:
            _send_tg_sync(tg, text)
        except Exception as exc:  # noqa: BLE001
            col.update_one({"_id": d["_id"]}, {"$inc": {"result_tg_tries": 1}})
            LOG.warning("result post for %s not delivered (%s); retry next cycle", d.get("_id"), exc)
            break  # Telegram is unreachable: keep the order, try the rest next cycle
        col.update_one({"_id": d["_id"]}, {"$set": {"result_tg_sent_at": pd.Timestamp.now(tz="UTC").isoformat()}})
        sent += 1
    return sent


def _daily_heartbeat_msg(fetcher: DataFetcher, now: "pd.Timestamp") -> str:
    """Daily market-state summary so a quiet day never looks like a dead bot:
    resolver alive + gold volatility regime (why signals are/aren't firing) +
    today's signal count + time since the last signal."""
    lines = [
        f"✅ *SEAN ALGO — daily check*  ({now:%Y-%m-%d %H:%M} UTC)",
        "Resolver alive.",
    ]
    # Per-bot proof of life (each bot touches logs/heartbeat/<name> after a good cycle).
    try:
        hb = _read_heartbeats()
        if hb:
            parts = []
            for name in sorted(hb):
                age = float(hb[name].get("age_s") or 0)
                parts.append(f"{name} {int(age // 60)}m" if age >= 60 else f"{name} ok")
            lines.append("Bots (last good cycle): " + ", ".join(parts))
    except Exception:  # noqa: BLE001
        pass
    # Gold volatility regime — the usual reason signals go quiet.
    try:
        gdf = fetcher.fetch_oanda("5m", 60)
        if _IND_OK and gdf is not None and len(gdf) > 20:
            gdf = IndicatorEngine().add_indicators(gdf)
            last = gdf.iloc[-1]
            atr = float(last["atr14"])
            avg = float(last.get("atr20_avg") or atr)
            level = "🔴 high-vol" if atr >= 15 else ("⚪ normal" if atr >= 8 else "🟡 low / quiet")
            trend = "↑ rising" if atr >= avg * 1.1 else ("↓ falling" if atr <= avg * 0.9 else "→ flat")
            lines.append(f"Gold ATR: {atr:.1f} — {level} ({trend} vs {avg:.1f} avg)")
    except Exception:  # noqa: BLE001 — advisory line only
        lines.append("Gold ATR: n/a (feed closed / unavailable)")
    # Signal activity (today + gap since last).
    try:
        sigs = load_live_signals(limit=200) if _MONGO_OK else []
        dated = [s for s in sigs if (s.get("sent_at") or s.get("candle_time_utc"))]
        today_n = sum(1 for s in dated if str(s.get("sent_at") or s.get("candle_time_utc"))[:10] == f"{now.date()}")
        if dated:
            def _t(s):
                t = pd.Timestamp(s.get("sent_at") or s.get("candle_time_utc"))
                return t.tz_localize("UTC") if t.tzinfo is None else t.tz_convert("UTC")
            ah = (now - max(_t(s) for s in dated)) / pd.Timedelta(hours=1)
            ago = f"{int(ah) // 24}d {int(ah) % 24}h" if ah >= 24 else f"{ah:.1f}h"
            lines.append(f"Signals today: {today_n}  ·  last signal {ago} ago")
        else:
            lines.append(f"Signals today: {today_n}")
    except Exception:  # noqa: BLE001
        pass
    lines.append("_A quiet day = no valid setup, not a fault._")
    return "\n".join(lines)


def health_check(fetcher: DataFetcher, tg) -> None:
    """Daily heartbeat + stale-feed watchdog, both via Telegram."""
    now = pd.Timestamp.now(tz="UTC")

    # Once-a-day heartbeat so silence never means "is it even running?". The day is
    # latched only AFTER a successful send (it used to latch first, so one connect
    # timeout at 00:01 lost the whole day's check); failed sends retry every
    # HEARTBEAT_RETRY_MIN. Scheduled at 00:10, away from the busy midnight minute.
    if _HEALTH["heartbeat_day"] != now.date() and (now.hour * 60 + now.minute) >= HEARTBEAT_AT_MIN:
        last_try = _HEALTH.get("heartbeat_last_try")
        if last_try is None or (now - last_try) / pd.Timedelta(minutes=1) >= HEARTBEAT_RETRY_MIN:
            _HEALTH["heartbeat_last_try"] = now
            try:
                _send_tg_sync(tg, _daily_heartbeat_msg(fetcher, now))
                _HEALTH["heartbeat_day"] = now.date()
            except Exception as exc:  # noqa: BLE001
                LOG.warning("daily heartbeat not delivered (%s); retry in %d min", exc, HEARTBEAT_RETRY_MIN)

    if not _forex_open(now):
        return
    try:
        snap = fetcher.fetch_live_market_snapshot("1m")
        bar_ts = pd.Timestamp(snap["timestamp"])
        if bar_ts.tzinfo is None:
            bar_ts = bar_ts.tz_localize("UTC")
        # Don't measure staleness across the settlement break / Sunday reopen:
        # right after a reopen the last bar is legitimately up to an hour (or a
        # weekend) old. The reopen instant comes from the DST-aware calendar.
        last_open = gold_market_state(now)["last_open_utc"]
        if last_open is not None and bar_ts < pd.Timestamp(last_open):
            bar_ts = pd.Timestamp(last_open)
        age = (now - bar_ts) / pd.Timedelta(minutes=1)
    except Exception as e:  # noqa: BLE001
        LOG.warning("health: snapshot failed: %s", e)
        return

    if age > STALE_FEED_MIN:
        last = _HEALTH["last_alert"]
        if last is None or (now - last) / pd.Timedelta(minutes=1) >= HEALTH_COOLDOWN_MIN:
            _HEALTH["last_alert"] = now
            LOG.warning("health: STALE FEED %.0f min (last bar %s)", age, bar_ts)
            _send_tg_sync(
                tg,
                f"⚠️ SEAN ALGO: OANDA feed looks stale — last bar "
                f"{bar_ts:%H:%M} UTC is {age:.0f} min old. Check the bots/VPS.",
            )


def _entry_ref(sig: dict) -> "tuple[pd.Timestamp, bool] | None":
    """(entry reference time, inclusive). An explicit entry_time_utc wins — the
    MACD bot enters at the H1 CLOSE, so its signal-bar OPEN (candle_time_utc)
    would otherwise make us scan a full pre-entry hour and mis-mark WIN/LOSS.
    Otherwise the M5 convention: signal-bar open, entry on the NEXT bar."""
    et_raw = sig.get("entry_time_utc")
    ref_raw = et_raw or sig.get("candle_time_utc") or sig.get("sent_at")
    if not ref_raw:
        return None
    ref = pd.Timestamp(ref_raw)
    if ref.tzinfo is None:
        ref = ref.tz_localize("UTC")
    return ref, et_raw is not None  # entry is AT entry_time → include that bar


def _window_covers(df: pd.DataFrame, ref: "pd.Timestamp") -> bool:
    """True when the fetched candles reach back to (or before) the entry reference."""
    if df.empty:
        return False
    earliest = pd.Timestamp(df["timestamp"].min())
    if earliest.tzinfo is None:
        earliest = earliest.tz_localize("UTC")
    return earliest <= ref


def _limit_state(sig: dict, df: pd.DataFrame) -> "tuple[str, pd.Timestamp | None]":
    """LIMIT-entry signals (entry_type 'limit', e.g. the gold SMC pullback idea), same rule as the SMC backtest:
    the order lives from entry_time_utc until order_valid_until_utc. SELL fills when a bar's HIGH reaches the
    entry (BUY: LOW); if the target is reached first without a fill the move is gone and the order is cancelled.
    Returns ('filled' | 'cancelled' | 'expired', bar time) or ('pending' | 'unknown', None)."""
    try:
        direction = str(sig["direction"]).upper()
        entry, tp = float(sig["entry_price"]), float(sig["take_profit"])
    except (KeyError, TypeError, ValueError):
        return "unknown", None
    er = _entry_ref(sig)
    if er is None or not _window_covers(df, er[0]):
        return "unknown", None
    ref, inclusive = er
    valid_until = _utc(sig.get("order_valid_until_utc"))
    forming = _forming_ts(df)
    fut = df[df["timestamp"] >= ref] if inclusive else df[df["timestamp"] > ref]
    for _, bar in fut.iterrows():
        ts = pd.Timestamp(bar["timestamp"])
        ts = ts.tz_localize("UTC") if ts.tzinfo is None else ts
        if valid_until is not None and ts >= valid_until:
            return "expired", ts
        hi, lo = float(bar["high"]), float(bar["low"])
        if direction == "SELL":
            if hi >= entry:
                return "filled", ts
            if lo <= tp:
                # the backtest fills first when one bar reaches both: decide a cancel only on a CLOSED bar
                return ("pending", None) if ts == forming else ("cancelled", ts)
        else:
            if lo <= entry:
                return "filled", ts
            if hi >= tp:
                return ("pending", None) if ts == forming else ("cancelled", ts)
    return "pending", None


def _forming_ts(df: pd.DataFrame) -> "pd.Timestamp | None":
    """Open time of the still-forming M5 candle in `df` (the feeds include it), else None."""
    if df.empty:
        return None
    last = pd.Timestamp(df["timestamp"].iloc[-1])
    last = last.tz_localize("UTC") if last.tzinfo is None else last
    return last if last + pd.Timedelta(minutes=5) > pd.Timestamp.now(tz="UTC") else None


def _resolve_one(sig: dict, df: pd.DataFrame) -> tuple[str, float, str] | None:
    """Return (outcome, exit_price, note) or None if still open / unresolvable."""
    try:
        direction = str(sig["direction"]).upper()
        sl = float(sig["stop_loss"])
        tp = float(sig["take_profit"])
    except (KeyError, TypeError, ValueError):
        return None

    er = _entry_ref(sig)
    if er is None:
        return None
    ref, inclusive = er

    # Coverage guard: if the earliest fetched bar is AFTER the entry reference,
    # an early SL/TP touch could have happened off the front of the window — so
    # resolving now risks a wrong verdict. Stay OPEN and retry next cycle.
    if not _window_covers(df, ref):
        return None

    # LIMIT entries: nothing happens before the fill; a never-filled order closes as EXPIRED (not in the win rate).
    fill_ts = None
    if str(sig.get("entry_type") or "").lower() == "limit":
        state, ts = _limit_state(sig, df)
        if state in ("pending", "unknown"):
            return None
        entry_txt = _px(sig.get("entry_price"))
        if state == "expired":
            return "EXPIRED", float(sig["entry_price"]), f"not filled: limit {entry_txt} not reached before {ts:%Y-%m-%d %H:%M} UTC"
        if state == "cancelled":
            return "EXPIRED", float(sig["entry_price"]), f"not filled: target reached first {ts:%Y-%m-%d %H:%M} (move gone, order cancelled)"
        fill_ts, ref, inclusive = ts, ts, True
    # Optional maximum hold (hours from the fill / entry), e.g. the SMC backtest's 1-day limit.
    hold_until = None
    try:
        hold_h = float(sig.get("hold_h") or 0)
    except (TypeError, ValueError):
        hold_h = 0.0
    if hold_h > 0:
        if str(sig.get("symbol") or "").upper().startswith("XAU"):
            # gold: count MARKET hours (the SMC backtest holds 288 M5 bars), so a Friday fill is not
            # time-exited at the Sunday reopen at Friday's close
            hold_until = pd.Timestamp(gold_add_open_hours(ref.to_pydatetime(), hold_h))
        else:
            hold_until = ref + pd.Timedelta(hours=hold_h)

    # Optional time exit: strategies that must be flat at a fixed time (NY range
    # breakout -> 21:00 UTC) store `flat_at_utc`; the position is closed at the close
    # of the last bar before that time if neither level was touched.
    flat_at = None
    flat_raw = sig.get("flat_at_utc")
    if flat_raw:
        flat_at = pd.Timestamp(flat_raw)
        if flat_at.tzinfo is None:
            flat_at = flat_at.tz_localize("UTC")
    entry_px = sig.get("entry_price")
    last_close: float | None = None
    # Round-trip cost the strategy's backtest charges (NY range: 0.06 %); a time
    # exit that only beats zero by less than the cost is a LOSS there too.
    try:
        cost_pct = float(sig.get("cost_pct") or 0.0)
    except Exception:  # noqa: BLE001
        cost_pct = 0.0

    # Bars from the entry onward (>= when entry is AT the reference, else strictly after).
    fut = df[df["timestamp"] >= ref] if inclusive else df[df["timestamp"] > ref]
    for _, bar in fut.iterrows():
        bar_ts = pd.Timestamp(bar["timestamp"])
        if bar_ts.tzinfo is None:
            bar_ts = bar_ts.tz_localize("UTC")
        if flat_at is not None and bar_ts >= flat_at and entry_px is not None:
            exit_px = float(last_close) if last_close is not None else float(bar["open"])
            gain = (exit_px - float(entry_px)) if direction == "BUY" else (float(entry_px) - exit_px)
            net = gain - float(entry_px) * cost_pct
            cost_note = f", net {net:+.2f} after {cost_pct * 100:.2f}% cost" if cost_pct else ""
            return ("WIN" if net > 0 else "LOSS"), exit_px, f"flat at {flat_at:%H:%M} UTC (time exit) {gain:+.2f}{cost_note}"
        if hold_until is not None and bar_ts >= hold_until and entry_px is not None and last_close is not None:
            gain = (last_close - float(entry_px)) if direction == "BUY" else (float(entry_px) - last_close)
            return (("WIN" if gain > 0 else "LOSS"), float(last_close),
                    f"time exit {bar_ts:%Y-%m-%d %H:%M} after the {hold_h:g} h hold limit {gain:+.2f}")
        hi = float(bar["high"])
        lo = float(bar["low"])
        when = str(bar["timestamp"])[:16]
        if direction == "SELL":
            hit_sl = hi >= sl
            hit_tp = lo <= tp
        else:  # BUY
            hit_sl = lo <= sl
            hit_tp = hi >= tp
        if fill_ts is not None and bar_ts == fill_ts:      # the fill candle: only the stop counts (worst case)
            if hit_sl:
                return "LOSS", sl, f"SL hit {when} (in the fill candle)"
            last_close = float(bar["close"])
            continue

        if hit_sl and hit_tp:
            return "LOSS", sl, f"SL+TP same bar {when} (stop-first)"
        if hit_sl:
            return "LOSS", sl, f"SL hit {when}"
        if hit_tp:
            return "WIN", tp, f"TP hit {when}"
        last_close = float(bar["close"])
    return None  # still open


def _resolve_batch(open_sigs: list[dict], df: "pd.DataFrame", label: str) -> int:
    """Resolve a batch of open signals against a candle frame (symbol-agnostic)."""
    resolved = 0
    for s in open_sigs:
        verdict = _resolve_one(s, df)
        if verdict is None:
            if str(s.get("entry_type") or "").lower() == "limit" and not s.get("filled_at_utc"):
                state, ts = _limit_state(s, df)
                if state == "filled" and _mark_filled(str(s["_id"]), ts.isoformat(), s.get("entry_price")):
                    LOG.info("limit filled %s %s @ %s (%s)", s.get("direction"), s.get("strategy"), s.get("entry_price"), ts)
            continue
        outcome, exit_price, note = verdict
        if update_signal_outcome(str(s["_id"]), outcome, exit_price, note):
            resolved += 1
            LOG.info(
                "resolved %s %s @ %.2f -> %s (%s)",
                s.get("direction"), s.get("symbol"), float(s.get("entry_price", 0)),
                outcome, note,
            )
    if resolved:  # the 5-s loop would print "0/N" all day
        LOG.info("[%s] resolved %d/%d open signals", label, resolved, len(open_sigs))
    return resolved


def _expire_batch(sigs: list[dict], df: "pd.DataFrame", label: str) -> int:
    """Signals past MAX_SIGNAL_AGE_H market hours: give the candle window one
    last chance to show a SL/TP touch, otherwise close them as EXPIRED — a
    terminal state the dashboard excludes from win/loss — instead of leaving
    outcome=null forever. Exit = last close when the window covers the entry
    (an honest time-exit mark), else flat at entry (no data to judge)."""
    done = 0
    for s in sigs:
        verdict = _resolve_one(s, df)
        if verdict is None:
            er = _entry_ref(s)
            covered = er is not None and _window_covers(df, er[0])
            entry = s.get("entry_price")
            if covered and not df.empty:
                exit_price: float | None = float(df["close"].iloc[-1])
                how = f"marked at last close {exit_price:.2f}"
            else:
                exit_price = float(entry) if entry is not None else None
                how = "no candle coverage, marked flat at entry"
            verdict = (
                "EXPIRED",
                exit_price,
                f"no SL/TP touch within {MAX_SIGNAL_AGE_H} market hours "
                f"({s.get('_age_h', 0.0):.0f}h open); {how}",
            )
        outcome, exit_price, note = verdict
        if update_signal_outcome(str(s["_id"]), outcome, exit_price, note):
            done += 1
            LOG.info(
                "aged-out %s %s @ %s -> %s (%s)",
                s.get("direction"), s.get("symbol"), s.get("entry_price"), outcome, note,
            )
    LOG.info("[%s] closed %d/%d aged-out signals", label, done, len(sigs))
    return done


def _classify(s: dict, now: "pd.Timestamp") -> "tuple[str, float] | None":
    """('open' | 'expired', market hours since the signal) or None if not resolvable."""
    if s.get("outcome"):
        return None
    if s.get("stop_loss") is None or s.get("take_profit") is None:
        return None
    ct = _signal_time(s)
    if ct is None:
        return None
    age = _market_hours_between(ct, now, _is_crypto(s))
    return ("open" if age <= MAX_SIGNAL_AGE_H else "expired"), age


# Every feed INCLUDES the still-forming M5 candle (its high / low are real touches), so a TP / SL hit is
# scored within one FAST_SECS cycle instead of after the candle closes. `count` = bars back to the oldest
# signal on that feed (see _bars_needed), so the 5-s loop fetches small windows.
def _fetch_xau(fetcher: DataFetcher, count: int = CANDLE_COUNT) -> "pd.DataFrame":
    from strategies.orb_cfd import engine as _orb  # noqa: PLC0415  (OANDA mid, same as OANDA_PRICE_COMPONENT=M)
    return _orb.fetch_recent_m5("XAU_USD", count, include_forming=True).sort_values("timestamp").reset_index(drop=True)


def _fetch_crypto(key: str):
    """Binance-mirror M5 fetcher for one crypto key (BTC / ETH / SOL)."""
    def _fetch(_fetcher: DataFetcher, count: int = CRYPTO_CANDLE_COUNT) -> "pd.DataFrame | None":
        if not _BTC_OK:
            return None
        return (BtcFetcher(key).fetch_klines("5m", min(count, CRYPTO_CANDLE_COUNT), closed_only=False)
                .sort_values("timestamp").reset_index(drop=True))
    return _fetch


def _fetch_cfd(key: str):
    """OANDA M5 mid candles for one CFD (NASDAQ 100 / WTI crude)."""
    def _fetch(_fetcher: DataFetcher, count: int = 1000) -> "pd.DataFrame":
        from strategies.orb_cfd import engine as _orb  # noqa: PLC0415
        return (_orb.fetch_recent_m5(_CFD_FEEDS[key], min(count, 1000), include_forming=True)
                .sort_values("timestamp").reset_index(drop=True))
    return _fetch


def _bars_needed(sigs: list[dict], now: "pd.Timestamp") -> int:
    """M5 bars that reach back past the oldest signal (wall clock, so a gold weekend only over-counts),
    plus a margin. Expired signals ask for the full window."""
    times = [t for t in (_signal_time(s) for s in sigs) if t is not None]
    if not times:
        return CANDLE_COUNT
    span_min = (now - min(times)) / pd.Timedelta(minutes=1)
    return int(min(CANDLE_COUNT, max(60, span_min / 5 + 30)))


_FETCH_WARNED: dict[str, float] = {}


def _warn_fetch(feed: str, msg: str) -> None:
    now = time.monotonic()
    if now - _FETCH_WARNED.get(feed, -1e9) >= FETCH_WARN_SECS:
        _FETCH_WARNED[feed] = now
        LOG.warning(msg)


_fetch_btc = _fetch_crypto("BTC")  # kept for callers/tests that import it


def resolve_once(fetcher: DataFetcher) -> int:
    if not _MONGO_OK:
        LOG.warning("mongo unavailable; nothing to do")
        return 0

    # Work queue = every signal without an outcome (not "the newest 200", where an
    # old open signal could fall off the end and sit unresolved forever).
    if load_open_signals is not None:
        signals = load_open_signals(limit=500)
    else:
        signals = [s for s in load_live_signals(limit=500) if not s.get("outcome")]
    now = pd.Timestamp.now(tz="UTC")

    # Group by feed (XAU = OANDA M5; BTC / ETH / SOL = Binance mirror M5 for that
    # pair; NAS / OIL = OANDA M5 of that CFD; any other crypto has no resolver feed
    # and is skipped) and by state.
    groups: dict[tuple[str, str], list[dict]] = {}
    for s in signals:
        c = _classify(s, now)
        if c is None:
            continue
        state, age = c
        s["_age_h"] = age
        key = _crypto_key(s) or _cfd_key(s)
        if key is not None:
            feed = key
        elif _is_crypto(s):
            continue
        else:
            feed = "XAU"
        groups.setdefault((feed, state), []).append(s)

    if not groups:
        LOG.debug("no open signals to resolve")
        return 0

    total = 0
    feeds = ([("XAU", _fetch_xau)] + [(k, _fetch_crypto(k)) for k in ("BTC", "ETH", "SOL")]
             + [(k, _fetch_cfd(k)) for k in _CFD_FEEDS])
    for feed, fetch in feeds:
        open_sigs = groups.get((feed, "open"), [])
        expired = groups.get((feed, "expired"), [])
        if not open_sigs and not expired:
            continue
        count = CANDLE_COUNT if expired else _bars_needed(open_sigs, now)
        try:
            df = fetch(fetcher, count)
        except Exception as exc:  # noqa: BLE001
            _warn_fetch(feed, f"{feed} candle fetch failed: {exc}")
            continue
        if df is None:
            _warn_fetch(feed, f"{feed} fetcher unavailable; {len(open_sigs) + len(expired)} signals left open")
            continue
        if open_sigs:
            total += _resolve_batch(open_sigs, df, feed)
        if expired:
            total += _expire_batch(expired, df, feed)

    return total


async def run() -> None:
    logging.basicConfig(
        level=os.getenv("LOG_LEVEL", "INFO"),
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    load_dotenv(ROOT / ".env")

    fetcher = DataFetcher(min_candles=CANDLE_COUNT)
    try:
        fetcher.startup_check()
    except Exception as exc:  # noqa: BLE001
        LOG.warning("startup_check failed: %s", exc)

    tg = None
    if _TG_OK:
        try:
            tg = TelegramNotifier(
                token=os.getenv("TELEGRAM_BOT_TOKEN", "").strip(),
                chat_id=os.getenv("TELEGRAM_CHAT_ID", "").strip(),
            )
        except Exception as exc:  # noqa: BLE001
            LOG.warning("telegram init failed: %s", exc)

    LOG.info("signal-resolver started; results every %ds (forming candle included), chores every %ds; "
             "stale-feed alert >%dmin", FAST_SECS, POLL_SECS, STALE_FEED_MIN)

    stop = asyncio.Event()
    for s in (_signal.SIGINT, _signal.SIGTERM):
        try:
            asyncio.get_event_loop().add_signal_handler(s, stop.set)
        except NotImplementedError:
            _signal.signal(s, lambda *_: stop.set())

    last_chores = -1e9
    last_err = -1e9
    while not stop.is_set():
        try:
            await asyncio.to_thread(resolve_once, fetcher)
            _heartbeat("resolver")
        except Exception as exc:  # noqa: BLE001
            if time.monotonic() - last_err >= FETCH_WARN_SECS:
                last_err = time.monotonic()
                LOG.exception("resolve cycle error: %s", exc)
        try:  # post in the same cycle: a TP / SL touch reaches Telegram within ~FAST_SECS
            n_posted = await asyncio.to_thread(post_results, tg)
            if n_posted:
                LOG.info("posted %d signal result(s) to Telegram", n_posted)
        except Exception as exc:  # noqa: BLE001
            LOG.warning("result post cycle error: %s", exc)
        if time.monotonic() - last_chores >= POLL_SECS:
            last_chores = time.monotonic()
            try:
                # Bots own per-strategy queue files now; anything still sitting in the old shared
                # file (pre-2026-10-09 code) is replayed from here, by one process only.
                await asyncio.to_thread(_flush_legacy_queue)
            except Exception as exc:  # noqa: BLE001
                LOG.warning("legacy queue flush error: %s", exc)
            try:
                await asyncio.to_thread(health_check, fetcher, tg)
            except Exception as exc:  # noqa: BLE001
                LOG.warning("health cycle error: %s", exc)
        try:
            await asyncio.wait_for(stop.wait(), timeout=FAST_SECS)
        except asyncio.TimeoutError:
            pass

    LOG.info("signal-resolver stopped")


if __name__ == "__main__":
    asyncio.run(run())
