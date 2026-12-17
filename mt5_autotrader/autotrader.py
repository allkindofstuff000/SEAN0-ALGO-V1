"""SEAN ALGO - MT5 auto trader for all SEAN ALGO strategies. Runs on YOUR PC next to MetaTrader 5.

What it does, every few seconds:
  1. Tells the SEAN ALGO server it is alive and reads, per strategy, the Auto Trading switch
     and the dollar risk per order (both set on the dashboard or from the Telegram group).
  2. Looks for new signals on the server (the engine itself is not changed).
       - that strategy ON : the order is placed on MT5 right away and reported in the group.
       - that strategy OFF: the signal is posted in the group with "Order automatically" and
                            "Order manually" buttons.
  3. Reads button presses and commands in the Telegram group (group admins only):
       /autotrade      panel with an ON/OFF button per strategy
       /autotrade_off  every strategy OFF at once
  4. Closes a trade at the signal's flat time (ETH NY range 21:00 UTC, Gold MACD 24 h) if still open.

Every order: the signal's exact stop and target. The lot size is worked out so that hitting the
stop loses the chosen risk. No limit on open trades. SOL goes to Bybit (bybit_broker.py). Skipped if
price already ran too far (reward under min_rr x risk), price ran most of the way to the stop
(under min_stop_frac of the signal's stop distance, or under 3 x the spread) or the smallest lot risks too much.
Settings and keys: autotrader.local.json (private, never committed).
"""
import datetime as dt
import hashlib
import json
import logging
import math
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import MetaTrader5 as mt5

import bybit_broker as BB

HERE = Path(__file__).resolve().parent
CFG = json.loads((HERE / "autotrader.local.json").read_text(encoding="utf-8"))
STATE_PATH = HERE / "state.json"
VERSION = "2.39"
UTC = dt.timezone.utc
SYMS = CFG["symbols"]

# strategy tag -> (label, MT5 symbol, magic number)
STRATS = {
    "rsi-ema":   ("Gold RSI EMA",      SYMS["gold"], CFG["magic_base"] + 1),
    "vwap-st":   ("Gold VWAP+ST",      SYMS["gold"], CFG["magic_base"] + 2),
    "macd-gold": ("Gold MACD",         SYMS["gold"], CFG["magic_base"] + 3),
    "rsi-btc":   ("BTC RSI EMA",       SYMS["btc"],  CFG["magic_base"] + 4),
    "rsi-eth":   ("ETH RSI EMA",       SYMS["eth"],  CFG["magic_base"] + 5),
    "rsi-sol":   ("SOL RSI EMA",       SYMS["sol"],  CFG["magic_base"] + 6),
    "nyorb-eth": ("ETH NY Open Range", SYMS["eth"],  CFG["magic_base"] + 7),
    "orb-nas":   ("NASDAQ Open Range", SYMS["nas"],  CFG["magic_base"] + 8),
    "orb-oil":   ("Oil Open Range",    SYMS["oil"],  CFG["magic_base"] + 9),
}
MAGIC_TO_TAG = {m: k for k, (_, _, m) in STRATS.items()}
# My Plans are our own price action / SMC trades. A plan's "strategy" only picks the symbol; its orders are
# filed as Price Action (own magic + comment), never under the bot strategy whose symbol they borrow (v2.37).
PLAN_MAGIC = CFG["magic_base"] + 20
PLAN_LABEL = "Price Action"


def magic_label(m):
    return PLAN_LABEL if m == PLAN_MAGIC else STRATS[MAGIC_TO_TAG[m]][0]


def sig_label(sig):
    return PLAN_LABEL if sig.get("_zone") else STRATS[tag_of(sig)][0]
AUTO_LABELS = {**{k: v[0] for k, v in STRATS.items()}, "plans": "My Plans"}   # every auto trading switch on the server
BB.setup(CFG)
_STASH = {}                  # state updates made inside helpers, merged into the main loop's state


def stash(key, k, v):
    _STASH.setdefault(key, {})[k] = v


def sym_of(tag):
    """Where this strategy is ordered: Bybit symbol if routed there, else the MT5 symbol."""
    return BB.symbol_for(tag) or STRATS[tag][1]

(HERE / "logs").mkdir(exist_ok=True)
logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(message)s",
                    handlers=[logging.FileHandler(HERE / "logs" / "autotrader.log", encoding="utf-8"), logging.StreamHandler(sys.stdout)])
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass
log = logging.getLogger("autotrader")


# ── helpers ──────────────────────────────────────────────────────────────────
SOUND_DIR = Path(r"C:\Program Files\MetaTrader 5\Sounds")
MY_SOUNDS = Path(__file__).resolve().parent / "sounds"


def sound(event):
    """Play one of MetaTrader 5's own sounds: signal, placed, failed, closed."""
    name = (CFG.get("sounds") or {}).get(event)
    if not name:
        return
    try:
        import winsound
        f = MY_SOUNDS / name if (MY_SOUNDS / name).exists() else SOUND_DIR / name
        winsound.PlaySound(str(f), winsound.SND_FILENAME | winsound.SND_ASYNC)
    except Exception:
        pass


def button_minutes(tag):
    v = CFG["button_valid_minutes"]
    return float(v.get(tag, v.get("default", 10))) if isinstance(v, dict) else float(v)


def pend_minutes(pend):
    """How long a posted signal's buttons stay valid (a zone alert can set its own time)."""
    return float(pend.get("minutes") or button_minutes(tag_of(pend["sig"])))


def now():
    return dt.datetime.now(UTC)


def parse_ts(v):
    if not v:
        return None
    s = str(v).replace("Z", "+00:00").replace(" ", "T")
    try:
        d = dt.datetime.fromisoformat(s)
    except ValueError:
        return None
    return d.replace(tzinfo=UTC) if d.tzinfo is None else d.astimezone(UTC)


def load_state():
    try:
        return json.loads(STATE_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_state(st):
    tmp = STATE_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(st, indent=1), encoding="utf-8")
    tmp.replace(STATE_PATH)


def http_json(url, data=None, headers=None, timeout=15):
    h = {"User-Agent": "sean-mt5-autotrader"}
    body = None
    if data is not None:
        body = json.dumps(data).encode()
        h["Content-Type"] = "application/json"
    h.update(headers or {})
    with urllib.request.urlopen(urllib.request.Request(url, data=body, headers=h), timeout=timeout) as r:
        return json.load(r)


def tag_of(sig):
    t = (sig.get("strategy") or "").lower()
    return t if t in STRATS else None


def sig_id(s):
    return hashlib.sha1(f"{s.get('strategy')}|{s.get('sent_at')}|{s.get('direction')}".encode()).hexdigest()[:12]


# ── SEAN ALGO server ─────────────────────────────────────────────────────────
API = CFG["api_base"].rstrip("/")


RISK_WORDS = {"rsi-ema": ("rsi", "gold rsi", "rsi-ema"), "vwap-st": ("vwap", "vwap-st"), "macd-gold": ("macd",),
              "rsi-btc": ("btc",), "rsi-eth": ("eth",), "rsi-sol": ("sol",), "nyorb-eth": ("ny", "nyorb", "range"),
              "orb-nas": ("nas", "nasdaq", "ustec"), "orb-oil": ("oil", "usoil", "wti")}


def server_set_risk(tag, amount):
    return http_json(f"{API}/api/autotrade/{tag}", {"risk_usd": amount, "pin": CFG["pin"]})


def server_set(tag, enabled):
    return http_json(f"{API}/api/autotrade/{tag}", {"enabled": enabled, "pin": CFG["pin"] if enabled else None})


def heartbeat(last_actions):
    a, t = mt5.account_info(), mt5.terminal_info()
    pos = [p for p in (mt5.positions_get() or ()) if p.magic in MAGIC_TO_TAG or p.magic == PLAN_MAGIC]
    body = {"account_type": account_type(), "server": a.server if a else None, "currency": a.currency if a else None,
            "balance": a.balance if a else None, "equity": a.equity if a else None, "algo_button": bool(t.trade_allowed) if t else None,
            "open_position": ", ".join(f"{magic_label(p.magic)} {'BUY' if p.type == 0 else 'SELL'} {p.volume:g} P/L {p.profit:.2f}" for p in pos) or None,
            "last_actions": last_actions, "min_risk": load_state().get("min_risk"), "version": VERSION,
            "positions": positions_payload()}
    return http_json(f"{API}/api/autotrade-heartbeat", body, {"X-Placer-Key": CFG["placer_key"]})


def positions_payload():
    """Every open MT5 position for the dashboard's Open trades list (My Plans page): strategy orders
    (by magic number), My Plans orders (by ticket) and manual trades."""
    out = []
    try:
        for p in list(mt5.positions_get() or ())[:50]:
            tag = MAGIC_TO_TAG.get(p.magic)
            pid = plan_for_ticket(p.ticket)
            rec = plans().get(pid) if pid else None
            pa = p.magic == PLAN_MAGIC
            src = "plan" if rec or pa else ("strategy" if tag else "manual")
            label = rec.get("name") if rec else (f"{PLAN_LABEL} plan" if pa else (STRATS[tag][0] if tag else "Manual trade"))
            tag = "price-action" if pa else tag
            out.append({"ticket": str(p.ticket), "symbol": p.symbol, "side": "BUY" if p.type == 0 else "SELL",
                        "volume": p.volume, "open_price": p.price_open, "sl": p.sl or None, "tp": p.tp or None,
                        "price": p.price_current, "profit": round(p.profit + p.swap, 2),
                        "open_time_utc": dt.datetime.fromtimestamp(p.time, dt.timezone.utc).isoformat(timespec="seconds"),
                        "source": src, "strategy": tag, "label": label,
                        "tp1_done": bool(((rec or {}).get("order") or {}).get("tp1_done"))})
    except Exception as e:                                    # never let this block the heartbeat
        log.debug("positions payload failed (%s)", type(e).__name__)
    return out


def fetch_signals():
    d = http_json(f"{API}/signals?limit=60")
    return [s for s in d.get("signals", []) if tag_of(s) and not s.get("paper")]


# ── Telegram ─────────────────────────────────────────────────────────────────
TG = f"https://api.telegram.org/bot{CFG['telegram_token']}"
CHAT = str(CFG["telegram_chat_id"])


def tg(method, **params):
    data = urllib.parse.urlencode({k: (json.dumps(v) if isinstance(v, (dict, list)) else v) for k, v in params.items()}).encode()
    try:
        with urllib.request.urlopen(f"{TG}/{method}", data=data, timeout=40) as r:
            return json.load(r)
    except Exception as e:
        log.warning("telegram %s failed: %s", method, type(e).__name__)
        return {"ok": False}


def tg_say(text, reply_markup=None, reply_to=None, plain=False):
    p = {"chat_id": CHAT, "text": text, "disable_web_page_preview": True}
    if not plain:
        p["parse_mode"] = "HTML"
    if reply_markup:
        p["reply_markup"] = reply_markup
    if reply_to:
        p["reply_to_message_id"] = reply_to
    return (tg("sendMessage", **p).get("result") or {}).get("message_id")


_admin_cache = {}


def is_admin(user_id):
    """True / False from Telegram, or None when Telegram could not be reached.
    Only a real answer is cached (a network blip used to lock admins out for 5 minutes)."""
    hit = _admin_cache.get(user_id)
    if hit and time.time() - hit[1] < 300:
        return hit[0]
    for attempt in range(2):
        r = tg("getChatMember", chat_id=CHAT, user_id=user_id)
        if r.get("ok"):
            ok = (r.get("result") or {}).get("status") in ("creator", "administrator")
            _admin_cache[user_id] = (ok, time.time())
            return ok
        if attempt == 0:
            time.sleep(1.5)
    if hit and time.time() - hit[1] < 6 * 3600:
        return hit[0]   # Telegram unreachable: keep the last real answer for a while
    return None


NO_CHECK = "Could not reach Telegram to check you are an admin. Tap again in a few seconds."


# ── MetaTrader 5 ─────────────────────────────────────────────────────────────
def ensure_mt5():
    """MT5 restarted or lost the link: the old connection keeps answering 'nothing'. Reconnect."""
    if mt5.terminal_info() is not None and mt5.account_info() is not None:
        return True
    mt5.shutdown()
    for _ in range(3):
        if mt5.initialize() and mt5.account_info() is not None:
            log.info("Reconnected to MetaTrader 5.")
            return True
        time.sleep(2)
    return False


def account_type():
    a = mt5.account_info()
    return {0: "DEMO", 1: "CONTEST", 2: "REAL"}.get(a.trade_mode, "?") if a else "NOT LOGGED IN"


def positions_of(tag):
    label, sym, magic = STRATS[tag]
    return [p for p in (mt5.positions_get(symbol=sym) or ()) if p.magic == magic]


def symbol_info(sym):
    s = mt5.symbol_info(sym)
    if s is not None and not s.visible:
        mt5.symbol_select(sym, True)
        s = mt5.symbol_info(sym)
    return s


def filling(s):
    return mt5.ORDER_FILLING_FOK if s.filling_mode & 1 else (mt5.ORDER_FILLING_IOC if s.filling_mode & 2 else mt5.ORDER_FILLING_RETURN)


def plan(sig, risk_usd):
    """The order for a signal at the live price. Returns (plan, problem text or None)."""
    tag = tag_of(sig)
    if BB.handles(tag):
        return BB.plan(sig, risk_usd, tag)
    sym = STRATS[tag][1]
    if not ensure_mt5():
        return None, "MetaTrader 5 is not connected (is it open and logged in?)"
    s, t = symbol_info(sym), mt5.symbol_info_tick(sym)
    if s is None:
        return None, f"{sym} does not exist on this account"
    if s.trade_mode != mt5.SYMBOL_TRADE_MODE_FULL:
        return None, f"{sym} is disabled for trading on this account"
    if t is None or not t.bid:
        return None, f"no live price for {sym}"
    buy = (sig.get("direction") or "").upper() == "BUY"
    price = t.ask if buy else t.bid
    sl, tp = float(sig["stop_loss"]), float(sig["take_profit"])
    risk_d = (price - sl) if buy else (sl - price)
    reward_d = (tp - price) if buy else (price - tp)
    if risk_d <= 0:
        return None, f"price {price:g} is already past the stop {sl:g}"
    if reward_d <= 0:
        return None, f"price {price:g} is already past the target {tp:g}"
    otype = mt5.ORDER_TYPE_BUY if buy else mt5.ORDER_TYPE_SELL
    loss_per_lot = abs(mt5.order_calc_profit(otype, sym, 1.0, price, sl) or 0) or s.trade_contract_size * risk_d
    lots = max(math.floor(risk_usd / loss_per_lot / s.volume_step + 1e-9) * s.volume_step, s.volume_min)
    lots = round(min(lots, s.volume_max), 2)
    p = {"tag": tag, "sym": sym, "buy": buy, "type": otype, "price": round(price, s.digits), "sl": round(sl, s.digits),
         "tp": round(tp, s.digits), "lots": lots, "risk_usd": lots * loss_per_lot,
         "reward_usd": abs(mt5.order_calc_profit(otype, sym, lots, price, tp) or 0), "rr": reward_d / risk_d, "fill": filling(s)}
    # v2.38: price ran most of the way to the stop since the signal. The lot size then balloons, and the
    # spread / slippage at the stop costs far more than the chosen risk. Refuse below min_stop_frac (0.5)
    # of the signal's own stop distance, or a stop under 3 x the spread. "min_stop_frac": 0 turns it off.
    frac = float(CFG.get("min_stop_frac", 0.5) or 0)
    try:
        sig_risk = abs(float(sig.get("entry_price")) - sl)
    except (TypeError, ValueError):
        sig_risk = 0.0
    spread = max(0.0, float(t.ask or 0) - float(t.bid or 0))
    if frac > 0 and sig_risk > 0 and risk_d < frac * sig_risk:
        return p, (f"price ran too close to the stop: only {risk_d:.{s.digits}f} left of the signal's "
                   f"{sig_risk:.{s.digits}f} (under {frac:.0%})")
    if frac > 0 and spread > 0 and risk_d < 3 * spread:
        return p, f"the stop is only {risk_d / spread:.1f} x the spread away"
    if p["risk_usd"] > risk_usd * CFG["min_lot_overshoot"]:
        return p, f"the smallest lot ({s.volume_min:g}) already risks {p['risk_usd']:.2f} USD, more than your {risk_usd:g} USD"
    if CFG.get("min_rr", 0) > 0 and p["rr"] < CFG["min_rr"]:
        return p, f"price ran too far: reward is only {p['rr']:.2f} x the risk now"
    return p, None


def place(sig, risk_usd, who):
    """Place the order for a signal. Returns a text for Telegram and the log."""
    tag = tag_of(sig)
    if BB.handles(tag):
        out, rec = BB.place(sig, risk_usd, tag, who, dry_run=bool(CFG.get("dry_run")))
        if rec:
            stash("bybit_open", str(rec["order"]), rec)
        return out
    t, a = mt5.terminal_info(), mt5.account_info()
    if a is None:
        return "NOT placed: MT5 is not logged in."
    if account_type() == "REAL" and not CFG["allow_real_account"]:
        return "NOT placed: REAL account and allow_real_account is false."
    if not t.trade_allowed:
        return "NOT placed: the Algo Trading button in MT5 is OFF."
    cap = int(CFG.get("max_open_per_strategy", 0) or 0)      # 0 = no limit: every signal can be ordered
    if cap and len(positions_of(tag)) >= cap:
        return f"NOT placed: {cap} {STRATS[tag][0]} trade(s) already open (limit max_open_per_strategy)."
    p, problem = plan(sig, risk_usd)
    if problem:
        return f"NOT placed: {problem}."
    shrink_note = ""
    s_info = symbol_info(p["sym"])
    need = mt5.order_calc_margin(p["type"], p["sym"], p["lots"], p["price"]) or 0
    free = (a.margin_free or 0) * 0.95                       # keep 5% spare so the broker accepts it
    if need > free:
        per_lot = need / p["lots"] if p["lots"] else 0
        fit = math.floor(free / per_lot / s_info.volume_step + 1e-9) * s_info.volume_step if per_lot > 0 else 0
        fit = round(fit, 2)
        if fit < s_info.volume_min:
            return (f"NOT placed: not enough margin even for the smallest lot ({s_info.volume_min:g} needs "
                    f"{per_lot * s_info.volume_min:.2f} USD, free margin {a.margin_free:.2f} USD).")
        old_risk = p["risk_usd"]
        p["risk_usd"] = old_risk * fit / p["lots"]
        p["lots"] = fit
        shrink_note = f" · risk cut to {p['risk_usd']:.2f} USD (margin limit)"
    req = {"action": mt5.TRADE_ACTION_DEAL, "symbol": p["sym"], "volume": p["lots"], "type": p["type"], "price": p["price"],
           "sl": p["sl"], "tp": p["tp"], "deviation": int(CFG["deviation_points"]),
           "magic": PLAN_MAGIC if sig.get("_zone") else STRATS[tag][2],
           "comment": (f"SEAN PA {p['sym']}" if sig.get("_zone") else f"SEAN {tag}")[:31],
           "type_time": mt5.ORDER_TIME_GTC, "type_filling": p["fill"]}
    side = "BUY" if p["buy"] else "SELL"
    log.info("ORDER REQUEST (%s): %s", who, json.dumps(req))
    if CFG.get("dry_run"):
        chk = mt5.order_check(req)
        return f"DRY RUN, not sent: {side} {p['lots']:g} {p['sym']} SL {p['sl']} TP {p['tp']} (broker check: {chk.comment if chk else mt5.last_error()})"
    res = mt5.order_send(req)
    if res is None:
        return f"NOT placed: MT5 error {mt5.last_error()}"
    if res.retcode != mt5.TRADE_RETCODE_DONE:
        return f"REJECTED by broker: {res.comment} (code {res.retcode})"
    flat = sig.get("flat_at_utc")
    if flat:
        stash("flat_at", str(res.order), flat)
    return (f"PLACED: {side} {res.volume:g} {p['sym']} @ {res.price:g} · SL {p['sl']} · TP {p['tp']} · risk {p['risk_usd']:.2f} USD · "
            f"ticket {res.order}" + shrink_note + (f" · closes {flat[5:16]} UTC if still open" if flat else ""))


def close_at_flat_time(st):
    flats = st.get("flat_at", {})
    for pos in (mt5.positions_get() or ()):
        if pos.magic not in MAGIC_TO_TAG:
            continue
        flat = parse_ts(flats.get(str(pos.ticket)) or flats.get(str(pos.identifier)))
        if not flat or now() < flat:
            continue
        s, t = symbol_info(pos.symbol), mt5.symbol_info_tick(pos.symbol)
        req = {"action": mt5.TRADE_ACTION_DEAL, "symbol": pos.symbol, "volume": pos.volume, "position": pos.ticket,
               "type": mt5.ORDER_TYPE_SELL if pos.type == 0 else mt5.ORDER_TYPE_BUY, "price": t.bid if pos.type == 0 else t.ask,
               "deviation": int(CFG["deviation_points"]), "magic": pos.magic, "comment": "SEAN flat time",
               "type_time": mt5.ORDER_TIME_GTC, "type_filling": filling(s)}
        res = None if CFG.get("dry_run") else mt5.order_send(req)
        ok = CFG.get("dry_run") or (res is not None and res.retcode == mt5.TRADE_RETCODE_DONE)
        label = STRATS[MAGIC_TO_TAG[pos.magic]][0]
        msg = (f"{label}: flat time reached, closed {pos.symbol} ticket {pos.ticket}, P/L {pos.profit:.2f}" if ok
               else f"{label}: flat-time close FAILED for ticket {pos.ticket}: {getattr(res, 'comment', mt5.last_error())}")
        log.info(msg)
        sound("closed" if ok else "failed")
        tg_say(("⏰ " if ok else "⚠️ ") + msg)
        if ok:
            flats.pop(str(pos.ticket), None)


def watch_closes(st):
    """Sound when any position on the account closes: take profit, stop loss, or other close."""
    positions = mt5.positions_get()
    if positions is None:                                # MT5 not answering: decide nothing this cycle
        return
    now_open = {str(p.ticket): p.symbol for p in positions}
    before = st.get("open_positions")
    retry = st.setdefault("close_retry", {})
    if before is None:
        st["open_positions"] = now_open
        return
    for ticket, sym in before.items():
        if ticket in now_open:
            continue
        deals = mt5.history_deals_get(position=int(ticket)) or ()
        out = [d for d in deals if d.entry in (mt5.DEAL_ENTRY_OUT, mt5.DEAL_ENTRY_INOUT, mt5.DEAL_ENTRY_OUT_BY)]
        if not out:
            retry[ticket] = retry.get(ticket, 0) + 1
            if retry[ticket] <= 60:                       # history not loaded yet: look again next cycles
                now_open[ticket] = sym
            continue
        retry.pop(ticket, None)
        d = out[-1]
        pl = sum(x.profit + x.swap + x.commission for x in out)
        if d.reason == mt5.DEAL_REASON_TP:
            sound("tp")
            how = "TAKE PROFIT hit"
        elif d.reason == mt5.DEAL_REASON_SL:
            sound("sl")
            how = "stop loss hit"
        else:
            sound("tp" if pl > 0 else "closed")
            how = "closed"
        log.info("%s %s ticket %s: %s, P/L %.2f", "💰" if pl > 0 else "▫", sym, ticket, how, pl)
        pid = plan_for_ticket(ticket)
        if pid:
            band = 0.1 * float((plans()[pid].get("order") or {}).get("risk_usd") or 1)   # stop at entry = breakeven
            res = "WIN" if pl > band else ("LOSS" if pl < -band else "BREAKEVEN")
            plan_event(pid, res, f"Trade closed: {how} at {d.price:g}, P/L {pl:+.2f} USD.",
                       result={"outcome": res, "pnl": round(pl, 2), "exit_price": d.price, "how": how, "closed_at": now().isoformat()})
            plan_journal(pid)
    st["open_positions"] = now_open


def bybit_closed(r, how, pnl):
    label = STRATS[r["tag"]][0]
    sound("tp" if "TAKE PROFIT" in how or pnl > 0 else ("sl" if "stop" in how else "closed"))
    log.info("%s Bybit %s %s: %s, P/L %.2f", "💰" if pnl > 0 else "▫", label, r["sym"], how, pnl)
    tg_say(f"{'💰' if pnl > 0 else '▫️'} {label} on {BB.account_label()}: {how}, P/L {pnl:+.2f} USD")


# ── Telegram texts and handlers ──────────────────────────────────────────────
def _ts(v):
    return parse_ts(v) or now()


def _bd(t, minutes):
    return (t + dt.timedelta(minutes=minutes, hours=6)).strftime("%Y-%m-%d %H:%M")


def engine_text(sig):
    """The alert text exactly as the SEAN ALGO engine sends it (same templates as the bots)."""
    tag = tag_of(sig)
    d = (sig.get("direction") or "").upper()
    arrow = "🟢 BUY" if d == "BUY" else "🔴 SELL"
    e, sl, tp = float(sig["entry_price"]), float(sig["stop_loss"]), float(sig["take_profit"])
    atr = float(sig.get("atr") or 0)
    candle = _ts(sig.get("candle_time_utc"))
    if tag == "rsi-ema":
        f = lambda v: f"{v:.2f}".rstrip("0").rstrip(".")  # noqa: E731
        return f"📊 RSI EMA — GOLD — {arrow}\nSymbol: XAUUSD · M5\nEntry: {f(e)}\nSL: {f(sl)}\nTP: {f(tp)}\nRR 1:1"
    if tag == "vwap-st":
        return (f"*VWAP + Supertrend* — {arrow}\nSymbol: XAUUSD  ·  M5\nCandle (UTC): `{candle:%Y-%m-%d %H:%M:%S}`\n"
                f"Entry: `{e:.2f}`\nSL:    `{sl:.2f}`\nTP:    `{tp:.2f}`\nATR:   {atr:.2f}  ·  RR 1:2  ·  Risk 2%")
    if tag == "macd-gold":
        return (f"📈 *Gold MACD (day-trade)* — {arrow}\nSymbol: XAUUSD  ·  H1\n🕒 Signal (BD): `{_bd(candle, 60)}`  ·  enter now\n"
                f"Entry: `{e:.2f}`\nSL:    `{sl:.2f}`\nTP:    `{tp:.2f}`\nATR:   {atr:.2f}  ·  RR 1:2  ·  hold ≤24h")
    if tag in ("rsi-btc", "rsi-eth", "rsi-sol"):
        k = tag.split("-")[1].upper()
        return (f"📊 *RSI EMA — {k}/USD* — {arrow}\nSymbol: {k}USD  ·  M5  ·  Binance\n🕒 Signal (BD): `{_bd(candle, 5)}`  ·  enter now\n"
                f"Entry: `{e:.2f}`\nSL:    `{sl:.2f}`\nTP:    `{tp:.2f}`\nATR:   {atr:.2f}  ·  RR 1:1  ·  Risk 2%")
    if tag == "nyorb-eth":
        tz = sig.get("anchor_tz") or "UTC"
        start = (sig.get("session") or "13:30-21:00").split("-")[0][:5]
        end_min = int(start[:2]) * 60 + int(start[3:5]) + 60
        flat = _ts(sig.get("flat_at_utc"))
        return (f"📐 *NY Open Range Breakout — ETH/USD* — {arrow}\nSymbol: ETHUSD  ·  M5  ·  Binance\n"
                f"Range {start} {tz}-{end_min // 60:02d}:{end_min % 60:02d} {tz}: `{float(sig.get('range_low') or 0):.2f}` – `{float(sig.get('range_high') or 0):.2f}`\n"
                f"🕒 Signal (BD): `{_bd(candle, 5)}`  ·  enter now\nEntry: `{e:.2f}`\n"
                f"SL:    `{sl:.2f}`  (other side of the range)\nTP:    `{tp:.2f}`  (RR 1:{float(sig.get('tp_r') or 1.5):g})\n"
                f"⏰ FLAT at {flat:%H:%M} UTC ({(flat + dt.timedelta(hours=6)):%H:%M} BD) if neither hits  ·  Risk 2%")
    return f"{sig.get('strategyName') or tag} {d}\nEntry: {e:.2f}\nSL: {sl:.2f}\nTP: {tp:.2f}"


def min_risk(sig):
    """(smallest lot, money it risks on this entry's stop) at the live price, or None."""
    if BB.handles(tag_of(sig)):
        return BB.min_risk(sig, tag_of(sig))
    sym = STRATS[tag_of(sig)][1]
    s, t = symbol_info(sym), mt5.symbol_info_tick(sym)
    if s is None or t is None or not t.bid:
        return None
    buy = (sig.get("direction") or "").upper() == "BUY"
    otype = mt5.ORDER_TYPE_BUY if buy else mt5.ORDER_TYPE_SELL
    loss = abs(mt5.order_calc_profit(otype, sym, s.volume_min, t.ask if buy else t.bid, float(sig["stop_loss"])) or 0)
    return (s.volume_min, loss) if loss else None


def min_risk_alert(sig, risk_usd):
    mr = min_risk(sig)
    if mr and mr[1] > risk_usd * CFG["min_lot_overshoot"]:
        return (f"⚠️ Minimum risk for this entry: {mr[1]:.2f} USD (smallest lot {mr[0]:g} {sym_of(tag_of(sig))}). "
                f"Your risk is {risk_usd:g} USD, so it cannot be ordered at your risk.")
    return None


def signal_text(sig, header, risk_usd):
    tag = tag_of(sig)
    return (f"<b>{header}</b>\n{STRATS[tag][0]} — <b>{sig.get('direction')}</b> {STRATS[tag][1]}\n"
            f"Entry {sig.get('entry_price'):g} · SL {float(sig['stop_loss']):.2f} · TP {float(sig['take_profit']):.2f}\n"
            f"Risk per order: {risk_usd:g} USD")


def order_buttons(sid, min_lot_usd=None, first=None):
    amounts = CFG.get("risk_buttons") or [5, 10, 20, 40]
    rows = [[{"text": f"${a:g}", "callback_data": f"r|{sid}|{a:g}"} for a in amounts],
            [{"text": "✏️ Other amount", "callback_data": f"rc|{sid}"},
             {"text": "✍️ Order manually", "callback_data": f"man|{sid}"}]]
    if first:                                   # one big button for the planned risk on top
        rows.insert(0, [{"text": f"✅ Order with ${first:g} risk", "callback_data": f"r|{sid}|{first:g}"}])
    if min_lot_usd:
        rows.append([{"text": f"Order smallest lot (risk {min_lot_usd:.2f} USD)", "callback_data": f"minl|{sid}"}])
    return {"inline_keyboard": rows}


def panel(cfgs):
    rows = []
    lines = ["<b>Auto trading · MT5</b>  (tap to switch)"]
    for tag, label in AUTO_LABELS.items():
        c = cfgs.get(tag, {})
        on = bool(c.get("enabled"))
        lines.append(f"{'🟢' if on else '⚪'} {label}: {'ON' if on else 'OFF'} · {c.get('risk_usd', 20):g} USD risk")
        rows.append([{"text": f"{'Turn OFF' if on else 'Turn ON'} · {label}", "callback_data": f"tog|{tag}"}])
    a = mt5.account_info()
    lines.append(f"MT5 {account_type()} · balance {a.balance:.2f} {a.currency} · Algo Trading button {'ON' if mt5.terminal_info().trade_allowed else 'OFF'}")
    lines.append("Risk per strategy is set on the dashboard.")
    return "\n".join(lines), {"inline_keyboard": rows}


def manual_ticket(sig, risk_usd):
    p, problem = plan(sig, risk_usd)
    if p is None:
        return f"No ticket: {problem}"
    where = (f"Bybit: {p['sym']} Perpetual, Market, {BB.conf().get('leverage') or 5}x" if p.get("broker") == "bybit"
             else f"MT5: click the {p['sym']} chart, press F9")
    lines = [f"<b>Manual ticket</b> ({where})", f"Symbol: {p['sym']}",
             f"Type: {'Buy' if p['buy'] else 'Sell'} by Market", f"Volume: {p['lots']:g}", f"Stop Loss: {p['sl']}",
             f"Take Profit: {p['tp']}", f"Now {p['price']} · risk {p['risk_usd']:.2f} USD · reward {p['reward_usd']:.2f} USD"]
    if sig.get("flat_at_utc"):
        lines.append(f"Close it at {sig['flat_at_utc'][5:16]} UTC if still open.")
    if problem:
        lines.append(f"⚠️ {problem}")
    return "\n".join(lines)


def order_from_telegram(st, sid, pend, risk, smallest_lot, name, checked=False):
    """Place a signal's order at the chosen risk and report it under the signal."""
    sig = pend["sig"]
    if checked:
        pass
    elif smallest_lot:
        mr = min_risk(sig)
        risk = mr[1] / CFG["min_lot_overshoot"] + 0.01 if mr else risk
    else:
        alert = min_risk_alert(sig, risk)
        if alert:
            mr = min_risk(sig)
            tg_say(alert + " Tap a bigger amount, or the smallest-lot button.", reply_to=pend["msg"],
                   reply_markup=order_buttons(sid, mr[1] if mr else None))
            return
    out = place(sig, risk, f"telegram by {name}, risk {risk:g} USD")
    log.info(out)
    sound("placed" if out.startswith("PLACED") else "failed")
    if pend.get("plan"):
        m_ = re.search(r"ticket (\d+)", out)
        if out.startswith("PLACED"):
            plan_event(pend["plan"], "ORDER_PLACED", f"Order placed by {name}: {out}",
                       order={"ticket": m_.group(1) if m_ else None, "text": out[:300], "risk_usd": risk, "at": now().isoformat()})
        else:
            plan_event(pend["plan"], None, f"Order attempt failed: {out[:200]}", kind="order_failed")
    tg("editMessageReplyMarkup", chat_id=CHAT, message_id=pend["msg"], reply_markup={"inline_keyboard": []})
    tg_say(("🟢 " if out.startswith("PLACED") else "⚠️ ") + out + f"\n(risk {risk:g} USD, chosen by {name})", reply_to=pend["msg"])
    st.setdefault("last_actions", {})[tag_of(sig)] = out
    st["pending"].pop(sid, None)
    for k_, v_ in list((st.get("previews") or {}).items()):     # other previews of this signal are void now
        if v_.get("sid") == sid:
            tg("editMessageReplyMarkup", chat_id=CHAT, message_id=v_["msg"], reply_markup={"inline_keyboard": []})
            st["previews"].pop(k_, None)


TARGETS = [1.0, 1.5, 2.0, 3.0]


def signal_rr(sig):
    risk = abs(float(sig["entry_price"]) - float(sig["stop_loss"]))
    return round(abs(float(sig["take_profit"]) - float(sig["entry_price"])) / risk, 2) if risk else 1.0


def with_target(sig, k):
    """Same entry and stop as the signal, target moved to k x the stop distance."""
    e, sl = float(sig["entry_price"]), float(sig["stop_loss"])
    d = abs(e - sl)
    tp = e - k * d if (sig.get("direction") or "").upper() == "SELL" else e + k * d
    return {**sig, "take_profit": round(tp, 5)}


def preview_numbers(sig, risk):
    """What the order would look like right now: lots, $ at stop, $ at target (after any margin cut)."""
    p, problem = plan(sig, risk)
    if p is None:
        return None, problem
    if p.get("broker") == "bybit":                 # Bybit plan already holds margin + any cut
        return p, problem
    a = mt5.account_info()
    need = mt5.order_calc_margin(p["type"], p["sym"], p["lots"], p["price"]) or 0
    free = (a.margin_free or 0) * 0.95
    cut = ""
    if need > free and p["lots"]:
        info = symbol_info(p["sym"])
        per_lot = need / p["lots"]
        fit = round(math.floor(free / per_lot / info.volume_step + 1e-9) * info.volume_step, 2)
        if fit < info.volume_min:
            return p, f"not enough margin even for the smallest lot (free margin {a.margin_free:.2f} USD)"
        scale = fit / p["lots"]
        p.update(lots=fit, risk_usd=p["risk_usd"] * scale, reward_usd=p["reward_usd"] * scale)
        cut = " (cut to fit your margin)"
        need = per_lot * fit
    p["margin"] = need
    p["cut"] = cut
    return p, problem


def preview_text(sig, risk, k):
    tag = tag_of(sig)
    s2 = with_target(sig, k)
    p, problem = preview_numbers(s2, risk)
    head = f"<b>Confirm order</b> · {sig_label(sig)} {sig.get('direction')} {sym_of(tag)}" + (f" · {BB.account_label()}" if BB.handles(tag) else "")
    if p is None:
        return head + f"\n⚠️ {problem}", False
    lines = [head,
             f"Risk you chose: <b>{risk:g} USD</b> · target 1:{k:g}" + (" (signal's own)" if abs(k - signal_rr(sig)) < 0.01 else ""),
             (f"Size: <b>{p['lots']:g} {p['unit']}</b>" if p.get("broker") == "bybit" else f"Lot: <b>{p['lots']:g}</b>") + f"{p['cut']} · price now {p['price']}",
             f"🔴 Stop loss {p['sl']} → <b>-{p['risk_usd']:.2f} USD</b>",
             f"🟢 Take profit {p['tp']} → <b>+{p['reward_usd']:.2f} USD</b>",
             f"Reward from the current price: {p['rr']:.2f} x the risk · margin used {p['margin']:.2f} USD"]
    if problem:
        lines.append(f"⚠️ {problem}")
    return "\n".join(lines), problem is None


def preview_buttons(pid, k):
    row = [{"text": ("• " if abs(k - t) < 0.01 else "") + f"1:{t:g}", "callback_data": f"tk|{pid}|{t:g}"} for t in TARGETS]
    return {"inline_keyboard": [[{"text": "✅ Confirm order", "callback_data": f"cf|{pid}"}], row,
                                [{"text": "✖ Cancel", "callback_data": f"cx|{pid}"}]]}


def show_preview(st, sid, pend, risk, smallest_lot):
    sig = pend["sig"]
    if smallest_lot:
        mr = min_risk(sig)
        risk = mr[1] / CFG["min_lot_overshoot"] + 0.01 if mr else risk
    else:
        alert = min_risk_alert(sig, risk)
        if alert:
            mr = min_risk(sig)
            tg_say(alert + " Tap a bigger amount, or the smallest-lot button.", reply_to=pend["msg"],
                   reply_markup=order_buttons(sid, mr[1] if mr else None))
            return
    k = signal_rr(sig) if sig.get("_zone") else float((CFG.get("tp_r") or {}).get(tag_of(sig)) or signal_rr(sig))
    text, ok = preview_text(sig, risk, k)
    pid = f"{sid[:8]}{int(time.time()) % 100000}"
    mid = tg_say(text, reply_to=pend["msg"], reply_markup=preview_buttons(pid, k) if ok else
                 {"inline_keyboard": [[{"text": "✖ Cancel", "callback_data": f"cx|{pid}"}]]})
    if mid:
        st.setdefault("previews", {})[pid] = {"sid": sid, "risk": risk, "k": k, "msg": mid}


def handle_updates(st, cfgs):
    r = tg("getUpdates", offset=st.get("tg_offset", 0), timeout=0, allowed_updates=["message", "callback_query"])
    for u in r.get("result", []):
        st["tg_offset"] = u["update_id"] + 1
        cq, msg = u.get("callback_query"), u.get("message")
        if cq:
            if str(((cq.get("message") or {}).get("chat") or {}).get("id")) != CHAT:
                continue
            user = cq["from"]
            adm = is_admin(user["id"])
            if not adm:
                tg("answerCallbackQuery", callback_query_id=cq["id"], show_alert=True,
                   text=NO_CHECK if adm is None else "Only group admins can use these buttons.")
                continue
            kind, arg = ((cq.get("data") or "|").split("|", 1) + [""])[:2]
            name = user.get("first_name") or "admin"
            if kind == "tog" and arg in AUTO_LABELS:
                on = not bool(cfgs.get(arg, {}).get("enabled"))
                try:
                    server_set(arg, on)
                    cfgs.setdefault(arg, {})["enabled"] = on
                    tg("answerCallbackQuery", callback_query_id=cq["id"], text=f"{AUTO_LABELS[arg]}: auto trading {'ON' if on else 'OFF'}")
                    text, kb = panel(cfgs)
                    tg("editMessageText", chat_id=CHAT, message_id=cq["message"]["message_id"], text=text, parse_mode="HTML", reply_markup=kb)
                    log.info("%s switched %s %s from Telegram", name, AUTO_LABELS[arg], "ON" if on else "OFF")
                except Exception as e:
                    tg("answerCallbackQuery", callback_query_id=cq["id"], text=f"Could not switch: {type(e).__name__}", show_alert=True)
                continue
            if kind in ("cf", "tk", "cx"):
                pid, _, val = arg.partition("|")
                pv = (st.get("previews") or {}).get(pid)
                pend = st.get("pending", {}).get(pv["sid"]) if pv else None
                if not pv or not pend:
                    tg("answerCallbackQuery", callback_query_id=cq["id"], text="This preview is no longer active.", show_alert=True)
                    continue
                if (now() - parse_ts(pend["posted"])).total_seconds() / 60 > pend_minutes(pend):
                    tg("answerCallbackQuery", callback_query_id=cq["id"], text="Too late: this signal expired.", show_alert=True)
                    tg("editMessageReplyMarkup", chat_id=CHAT, message_id=pv["msg"], reply_markup={"inline_keyboard": []})
                    continue
                if kind == "cx":
                    tg("answerCallbackQuery", callback_query_id=cq["id"], text="Cancelled.")
                    tg("editMessageText", chat_id=CHAT, message_id=pv["msg"], text="✖ Cancelled. Tap an amount under the signal to start again.")
                    st["previews"].pop(pid, None)
                    continue
                if kind == "tk":
                    try:
                        pv["k"] = float(val)
                    except ValueError:
                        pass
                    text, ok = preview_text(pend["sig"], pv["risk"], pv["k"])
                    tg("answerCallbackQuery", callback_query_id=cq["id"], text=f"Target 1:{pv['k']:g}")
                    tg("editMessageText", chat_id=CHAT, message_id=pv["msg"], text=text, parse_mode="HTML",
                       reply_markup=preview_buttons(pid, pv["k"]) if ok else {"inline_keyboard": [[{"text": "✖ Cancel", "callback_data": f"cx|{pid}"}]]})
                    continue
                tg("answerCallbackQuery", callback_query_id=cq["id"], text="Placing the order…")
                tg("editMessageReplyMarkup", chat_id=CHAT, message_id=pv["msg"], reply_markup={"inline_keyboard": []})
                order_from_telegram(st, pv["sid"], {**pend, "sig": with_target(pend["sig"], pv["k"])}, pv["risk"], False, name, checked=True)
                st["previews"].pop(pid, None)
                continue
            chosen = None
            if kind == "r":
                arg, _, amt = arg.partition("|")
                try:
                    chosen = float(amt)
                except ValueError:
                    chosen = None
            pend = st.get("pending", {}).get(arg)
            if kind not in ("auto", "man", "minl", "r", "rc") or not pend:
                tg("answerCallbackQuery", callback_query_id=cq["id"], text="This signal is no longer active.", show_alert=True)
                continue
            if (now() - parse_ts(pend["posted"])).total_seconds() / 60 > pend_minutes(pend):
                tg("answerCallbackQuery", callback_query_id=cq["id"], text="Too late: this signal expired.", show_alert=True)
                tg("editMessageReplyMarkup", chat_id=CHAT, message_id=pend["msg"], reply_markup={"inline_keyboard": []})
                st["pending"].pop(arg, None)
                continue
            risk = float(chosen or pend["sig"].get("_risk_usd") or cfgs.get(tag_of(pend["sig"]), {}).get("risk_usd") or 20)
            if kind == "rc":
                tg("answerCallbackQuery", callback_query_id=cq["id"], text="Reply with the amount.")
                label = sig_label(pend["sig"])
                qid = tg_say(f"How many USD do you want to risk on this {label} {pend['sig'].get('direction')}? "
                             f"Reply to this message with a number, e.g. 15", reply_to=pend["msg"],
                             reply_markup={"force_reply": True, "selective": True, "input_field_placeholder": "USD risk, e.g. 15"})
                if qid:
                    st.setdefault("ask", {})[str(qid)] = {"sid": arg, "user": user["id"]}
                continue
            if kind in ("auto", "minl", "r"):
                tg("answerCallbackQuery", callback_query_id=cq["id"], text="Check the numbers, then confirm.")
                show_preview(st, arg, pend, risk, kind == "minl")
            else:
                tg("answerCallbackQuery", callback_query_id=cq["id"], text="Ticket posted.")
                tg_say(manual_ticket(pend["sig"], risk), reply_to=pend["msg"])
        elif msg and str((msg.get("chat") or {}).get("id")) == CHAT:
            asked = (st.get("ask") or {}).get(str(((msg.get("reply_to_message") or {}).get("message_id"))))
            if asked:
                uid = (msg.get("from") or {}).get("id")
                adm = is_admin(uid)
                if not adm:
                    tg_say(NO_CHECK if adm is None else "Only group admins can place orders.", reply_to=msg["message_id"])
                    continue
                pend = st.get("pending", {}).get(asked["sid"])
                if not pend:
                    tg_say("This signal is no longer active.", reply_to=msg["message_id"])
                    st["ask"].pop(str(msg["reply_to_message"]["message_id"]), None)
                    continue
                txt = (msg.get("text") or "").replace("$", "").replace(",", ".").strip().split()[0] if (msg.get("text") or "").strip() else ""
                try:
                    amount = float(txt)
                except ValueError:
                    amount = 0
                if not 1 <= amount <= 500:
                    tg_say("Please reply with a number between 1 and 500, e.g. 15", reply_to=msg["message_id"])
                    continue
                if (now() - parse_ts(pend["posted"])).total_seconds() / 60 > pend_minutes(pend):
                    tg_say("Too late: this signal expired.", reply_to=msg["message_id"])
                    st["ask"].pop(str(msg["reply_to_message"]["message_id"]), None)
                    continue
                st["ask"].pop(str(msg["reply_to_message"]["message_id"]), None)
                show_preview(st, asked["sid"], pend, amount, False)
                continue
            text_in = (msg.get("text") or "").strip()
            cmd = text_in.split()[0].split("@")[0].lower() if text_in else ""
            if cmd == "/risk":
                parts = text_in.lower().split()[1:]
                if not parts:
                    lines = [f"{STRATS[k][0]}: {cfgs.get(k, {}).get('risk_usd', 20):g} USD" for k in STRATS]
                    tg_say("<b>Auto trading risk per order</b> (used when a strategy is ON)" + chr(10) + chr(10).join(lines)
                           + chr(10) + chr(10) + "Change: <code>/risk 10</code> (all) or <code>/risk btc 10</code>, "
                           "<code>/risk vwap 15</code>, <code>/risk ny 20</code>", reply_to=msg["message_id"])
                    continue
                adm = is_admin((msg.get("from") or {}).get("id"))
                if not adm:
                    tg_say(NO_CHECK if adm is None else "Only group admins can change the risk.", reply_to=msg["message_id"])
                    continue
                try:
                    amount = float(parts[-1].replace("$", ""))
                except ValueError:
                    amount = 0
                if not 1 <= amount <= 500:
                    tg_say("Use a number between 1 and 500, e.g. <code>/risk btc 10</code>", reply_to=msg["message_id"])
                    continue
                word = " ".join(parts[:-1])
                tags = list(STRATS) if not word else [k for k, ws in RISK_WORDS.items() if any(word == w or word.startswith(w) for w in ws)]
                if not tags:
                    tg_say("Unknown strategy. Use rsi, vwap, macd, btc, eth, sol or ny.", reply_to=msg["message_id"])
                    continue
                done = []
                for k in tags:
                    try:
                        server_set_risk(k, amount)
                        cfgs.setdefault(k, {})["risk_usd"] = amount
                        done.append(STRATS[k][0])
                    except Exception as e:
                        log.warning("risk change %s failed: %s", k, type(e).__name__)
                tg_say(f"✅ Risk set to {amount:g} USD for: {', '.join(done) or 'nothing'}", reply_to=msg["message_id"])
                continue
            if cmd == "/autotrade":
                text, kb = panel(cfgs)
                tg_say(text, reply_markup=kb, reply_to=msg["message_id"])
            elif cmd == "/autotrade_off":
                adm = is_admin((msg.get("from") or {}).get("id"))
                if not adm:
                    tg_say(NO_CHECK if adm is None else "Only group admins can switch auto trading.", reply_to=msg["message_id"])
                    continue
                for tag in AUTO_LABELS:
                    try:
                        server_set(tag, False)
                        cfgs.setdefault(tag, {})["enabled"] = False
                    except Exception:
                        pass
                tg_say("🔴 Auto trading is <b>OFF</b> for every strategy and for My Plans. Signals will come with buttons.", reply_to=msg["message_id"])
            elif cmd == "/autotrade_on":
                tg_say("Use /autotrade and tap the strategy you want to switch ON.", reply_to=msg["message_id"])
    return cfgs


# ── test signal (drop test_signal.json in this folder) ───────────────────────
def post_test_signal(st):
    """A test signal with live buttons. File: {"strategy": "rsi-btc", "direction": "BUY", "risk_usd": 2,
    "stop_distance": 200, "rr": 1}. Posted once, then the file is deleted. It is never sent to the server."""
    f = HERE / "test_signal.json"
    if not f.exists():
        return
    try:
        t = json.loads(f.read_text(encoding="utf-8"))
    finally:
        f.unlink(missing_ok=True)
    tag = t.get("strategy", "rsi-btc")
    sym = sym_of(tag)
    if BB.handles(tag):
        try:
            bt = BB.ticker(sym)
        except Exception:
            bt = None
        tick = type("T", (), {"bid": bt[0], "ask": bt[1]})() if bt else None
    else:
        tick = mt5.symbol_info_tick(sym)
    if tick is None or not tick.bid:
        log.warning("test signal: no price for %s", sym)
        return
    buy = (t.get("direction") or "BUY").upper() == "BUY"
    px = tick.ask if buy else tick.bid
    dist = float(t.get("stop_distance") or 200)
    rr = float(t.get("rr") or 1)
    stamp = now()
    sig = {"strategy": tag, "direction": "BUY" if buy else "SELL", "entry_price": round(px, 2),
           "stop_loss": round(px - dist if buy else px + dist, 2), "take_profit": round(px + dist * rr if buy else px - dist * rr, 2),
           "atr": dist / 1.5, "candle_time_utc": (stamp - dt.timedelta(minutes=5)).isoformat(), "sent_at": stamp.isoformat(),
           "_risk_usd": float(t.get("risk_usd") or 2), "_test": True}
    sid = "test" + sig_id(sig)[:8]
    tg_say(f"🧪 TEST signal to check the buttons. Risk {sig['_risk_usd']:g} USD. Pressing Order automatically places a REAL order.")
    mid = tg_say(engine_text(sig), reply_markup=order_buttons(sid), plain=True)
    if mid:
        st["pending"][sid] = {"msg": mid, "sig": sig, "posted": stamp.isoformat()}
    log.info("Test signal posted: %s %s %s SL %s TP %s risk %s USD", tag, sig["direction"], sig["entry_price"], sig["stop_loss"], sig["take_profit"], sig["_risk_usd"])


# ── re-post missed signals (drop repost.json in this folder) ─────────────────
def post_repost(st):
    """Re-post the latest signals with order buttons, e.g. after the PC was off. File: {"last": 3}.
    Skips signals that already closed (WIN/LOSS) and symbols the broker does not allow.
    Orders still go through the normal preview at the live price with the signal's own SL/TP."""
    f = HERE / "repost.json"
    if not f.exists():
        return
    try:
        n = int(json.loads(f.read_text(encoding="utf-8") or "{}").get("last", 3))
    except Exception:
        n = 3
    finally:
        f.unlink(missing_ok=True)
    try:
        sigs = sorted(fetch_signals(), key=lambda s: str(s.get("sent_at") or ""), reverse=True)[:n]
    except Exception as e:
        log.warning("re-post: could not read signals (%s)", type(e).__name__)
        return
    for sig in reversed(sigs):
        tag = tag_of(sig)
        name, sym = STRATS[tag][0], STRATS[tag][1]
        if sig.get("outcome"):
            tg_say(f"🔁 {name} {sig.get('direction')}: already closed ({sig['outcome']}), not re-posted.")
            continue
        if BB.handles(tag):
            sym = sym_of(tag)
            if not BB.has_keys():
                tg_say(f"🔁 {name} {sig.get('direction')}: Bybit API key not set yet, not re-posted.")
                continue
        si = None if BB.handles(tag) else (symbol_info(sym) if ensure_mt5() else None)
        if si is not None and si.trade_mode != mt5.SYMBOL_TRADE_MODE_FULL:
            tg_say(f"🔁 {name} {sig.get('direction')}: {sym} is not tradable on this account, not re-posted.")
            continue
        sid = "rp" + sig_id(sig)[:10]
        mr = min_risk(sig)
        sent = parse_ts(sig.get("sent_at"))
        tick = None if BB.handles(tag) else mt5.symbol_info_tick(sym)
        try:
            bt = BB.ticker(sym) if BB.handles(tag) else None
        except Exception:
            bt = None
        if bt:
            tick = type("T", (), {"bid": bt[0], "ask": bt[1]})()
        px = (tick.ask if (sig.get("direction") or "").upper() == "BUY" else tick.bid) if tick else None
        age = f"{int((now() - sent).total_seconds() // 60)} min ago" if sent else "earlier"
        tg_say(f"🔁 Re-posted (missed while the PC was off). Fired {age}" + (f" · price now {px:g}" if px else "") + ".")
        mid = tg_say(engine_text(sig), reply_markup=order_buttons(sid, None), plain=True)
        if mid:
            st["pending"][sid] = {"msg": mid, "sig": sig, "posted": now().isoformat()}
        log.info("Re-posted %s %s (%s)", name, sig.get("direction"), age)
    sound("signal")


# ── zone alerts (zone_alerts.json in this folder) ────────────────────────────
def _cond_text(c):
    k, v = next(iter(c.items()))
    return {"close_above": "a 5M candle closes above", "close_below": "a 5M candle closes below",
            "h1_close_above": "an H1 candle closes above", "h1_close_below": "an H1 candle closes below",
            "touch_above": "price reaches", "touch_below": "price drops to"}.get(k, k) + f" {float(v):g}"


def _cond_ok(c):
    """A condition is one {kind: price} pair with a known kind."""
    if not isinstance(c, dict) or len(c) != 1:
        return False
    k, v = next(iter(c.items()))
    try:
        float(v)
    except (TypeError, ValueError):
        return False
    return k in ("close_above", "close_below", "h1_close_above", "h1_close_below", "touch_above", "touch_below")


def _zone_cond(c, sym, since, px, live_touch=False, max_age_min=None):
    """One condition on M5 candles since `since`: {"close_above": x} / {"close_below": x} (a CLOSED candle
    that STARTED at or after `since`), {"touch_above": x} / {"touch_below": x} (the live price, or a high/low
    of a candle that started at or after `since`; live_touch=True = live price only).
    max_age_min: only candles that ended within the last N minutes count (no late fire after the PC was off).
    The broker's server time is UTC (checked at start-up)."""
    k, v = next(iter(c.items()))
    v = float(v)
    if k == "touch_above" and px >= v or k == "touch_below" and px <= v:
        return True
    if live_touch and k.startswith("touch"):
        return False
    span = 300
    if k.startswith("h1_"):                            # {"h1_close_above": x}: a CLOSED H1 candle
        k, span = k[3:], 3600
    tf = mt5.TIMEFRAME_H1 if span == 3600 else mt5.TIMEFRAME_M5
    rates = mt5.copy_rates_range(sym, tf, since - dt.timedelta(seconds=span + 600), now() + dt.timedelta(minutes=10))
    if rates is None:
        return False
    t0, t_now = since.timestamp(), now().timestamp()
    oldest = t_now - max_age_min * 60 if max_age_min else 0
    for r in rates:
        start = float(r["time"])
        end = start + span
        if start < t0 - 1 or end < oldest:
            continue                                   # candle began before the plan existed / too old
        if k == "touch_above" and r["high"] >= v or k == "touch_below" and r["low"] <= v:
            return True
        if end <= t_now and (k == "close_above" and r["close"] > v or k == "close_below" and r["close"] < v):
            return True
    return False


# ── trade plans: history of every zone alert, synced to the dashboard (/plans) ─────────────
PLANS_FILE = HERE / "plans.json"
ZONES_FILE = HERE / "zone_alerts.json"
_PLANS = None
_PLANS_DIRTY = set()
_PLANS_SYNC_ALL = [True]          # push every plan once after each start
ACTIVE = {"WAITING", "CONFIRMED"}
_PLAN_AUTO = {}                   # dashboard "My Plans" auto trade switch {enabled, risk_usd}, refreshed every cycle
GOLD_TAGS = {"rsi-ema", "vwap-st", "macd-gold"}


def _plan_auto_check(a, tag):
    """(risk_usd, None) when this triggered plan may be ordered automatically, else (None, reason or None).
    A reason starting with "WAIT:" is temporary: the caller keeps the plan waiting (no buttons, the plan is
    not used up) and fires it automatically once the reason is gone, if the trigger is still true.
    Needs the My Plans switch ON (dashboard, PIN). The risk is the dashboard amount, or the plan's own
    risk_usd, which may be up to min_lot_overshoot (25 %) above the dashboard amount so a plan can reach the
    next 0.01 lot (e.g. $20 page -> a $24 plan = 0.02 lot gold with an 11-point stop).
    Guards for orders nobody is watching: never in the gold daily break (waits),
    at most plan_auto_max_open auto trades open, stop for the day after plan_auto_max_losses_per_day losses."""
    if not _PLAN_AUTO.get("enabled"):
        return None, None
    if a.get("auto") is False:
        return None, "this plan is set to manual"
    if tag in GOLD_TAGS:
        try:
            from zoneinfo import ZoneInfo
            ny = dt.datetime.now(ZoneInfo("America/New_York"))
            m = ny.hour * 60 + ny.minute
            if 16 * 60 + 45 <= m < 18 * 60 + 5:            # gold daily break 17:00-18:00 New York, spreads jump
                return None, "WAIT:gold daily break, spreads are too wide"
        except Exception:
            pass
    opened = [p for p in plans().values() if p.get("status") == "ORDER_PLACED" and (p.get("order") or {}).get("auto")]
    cap = int(CFG.get("plan_auto_max_open", 2) or 0)
    if cap and len(opened) >= cap:
        return None, f"{len(opened)} automatic plan trade(s) already open (limit {cap})"
    today = now().strftime("%Y-%m-%d")
    losses = sum(1 for p in plans().values() if p.get("status") == "LOSS" and (p.get("order") or {}).get("auto")
                 and str((p.get("order") or {}).get("at", ""))[:10] == today)
    lcap = int(CFG.get("plan_auto_max_losses_per_day", 2) or 0)
    if lcap and losses >= lcap:
        return None, f"{losses} automatic plan losses today (limit {lcap}), auto trade rests until tomorrow"
    page = float(_PLAN_AUTO.get("risk_usd") or 10)
    own = float(a.get("risk_usd") or page)
    return min(own, page * float(CFG.get("min_lot_overshoot", 1.25) or 1.0)), None


FINAL ={"WIN", "LOSS", "BREAKEVEN", "CANCELLED", "EXPIRED", "MISSED", "REPLACED", "NOT_TAKEN"}


def plans():
    global _PLANS
    if _PLANS is None:
        try:
            _PLANS = json.loads(PLANS_FILE.read_text(encoding="utf-8")) if PLANS_FILE.exists() else {}
        except Exception:
            bad = PLANS_FILE.with_suffix(f".corrupt-{int(time.time())}")
            try:
                PLANS_FILE.replace(bad)                  # keep the broken file instead of overwriting history
            except OSError:
                pass
            log.error("plans.json was unreadable; moved to %s and started a new one", bad.name)
            _PLANS = {}
    return _PLANS


def _write_json(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=1), encoding="utf-8")
    for _ in range(5):                                   # Windows: the file can be open in an editor for a moment
        try:
            tmp.replace(path)
            return
        except PermissionError:
            time.sleep(0.2)
    tmp.replace(path)


def plans_save():
    _write_json(PLANS_FILE, plans())


def plan_id_for(a):
    """Stable id from the plan's content, so a lost id field never creates a second plan."""
    if not a.get("id"):
        key = "|".join(str(a.get(k)) for k in ("name", "strategy", "direction", "stop_loss", "take_profit"))
        slug = "".join(ch if ch.isalnum() else "-" for ch in (a.get("name") or "plan").lower()).strip("-")[:40]
        a["id"] = f"{slug}-{hashlib.sha1(key.encode()).hexdigest()[:8]}"
    return a["id"]


def _levels(a):
    return {k: a.get(k) for k in ("zone_low", "zone_high", "entry", "stop_loss", "take_profit", "tp1") if a.get(k) is not None}


def _conds(a):
    return {k: a.get(k) for k in ("arm", "fire", "void", "cancel_price") if a.get(k) is not None}


def _settings(a):
    keys = ("min_rr_live", "max_entry_slip", "fire_max_age_min", "max_spread", "tp1_close_pct", "be_at_tp1", "paused", "valid_from_utc")
    out = {k: a.get(k) for k in keys if a.get(k) is not None}
    if a.get("tp1") is not None:                     # global TP1 handling applies unless the plan says otherwise
        out.setdefault("tp1_close_pct", CFG.get("plan_tp1_close_pct") or 0)
        out.setdefault("be_at_tp1", bool(CFG.get("plan_be_at_tp1")))
    out.setdefault("min_rr_live", CFG.get("plan_min_rr_live", 1.2))
    return out


def plan_register(a, sym):
    """Create the plan record the first time an alert is seen (status WAITING)."""
    pid = plan_id_for(a)
    if pid in plans():
        return pid
    plans()[pid] = {
        "id": pid, "name": a.get("name"), "symbol": sym, "strategy": a.get("strategy"),
        "direction": (a.get("direction") or "").upper(), "status": "WAITING",
        "status_text": "Waiting for price", "created_utc": a.get("created_utc") or now().isoformat(),
        "updated_utc": now().isoformat(), "expires_utc": a.get("expires_utc"), "group": a.get("group"),
        "risk_usd": a.get("risk_usd") or CFG.get("plan_risk_usd") or 25, "levels": _levels(a),
        "conditions": _conds(a), "settings": _settings(a),
        "analysis": a.get("analysis") or "", "note": a.get("note") or "", "source": a.get("source") or "zone alert",
        "events": [{"t": now().isoformat(), "kind": "created", "text": "Plan created and watched by the PC program."}],
    }
    _PLANS_DIRTY.add(pid)
    plans_save()
    return pid


def plan_event(pid, status, text, kind=None, **extra):
    p = plans().get(pid)
    if p is None:
        return
    if status:
        p["status"] = status
        p["status_text"] = text
    p["updated_utc"] = now().isoformat()
    p.setdefault("events", []).append({"t": now().isoformat(), "kind": kind or (status or "info").lower(), "text": text})
    p["events"] = p["events"][-60:]
    for k, v in extra.items():
        p[k] = v
    _PLANS_DIRTY.add(pid)
    plans_save()


def plan_price(pid, px):
    p = plans().get(pid)
    if p is None or p.get("status") in FINAL:
        return
    last = parse_ts(p.get("last_price_at"))
    if last is None or (now() - last).total_seconds() >= 30:
        p["last_price"], p["last_price_at"] = round(px, 2), now().isoformat()
        _PLANS_DIRTY.add(pid)


def plans_sync(force=False):
    """Push changed plans to the dashboard server (and everything once after a start)."""
    if force or _PLANS_SYNC_ALL[0]:
        _PLANS_DIRTY.update(plans().keys())
        _PLANS_SYNC_ALL[0] = False
    if not _PLANS_DIRTY:
        return
    batch = [plans()[k] for k in list(_PLANS_DIRTY)[:100] if k in plans()]
    try:
        http_json(f"{API}/api/plans/sync", {"plans": batch}, {"X-Placer-Key": CFG["placer_key"]})
        for p in batch:
            _PLANS_DIRTY.discard(p["id"])
    except Exception as e:
        log.debug("plans sync failed (%s)", type(e).__name__)


def plan_for_ticket(ticket):
    for pid, p in plans().items():
        if str((p.get("order") or {}).get("ticket")) == str(ticket) and p.get("status") == "ORDER_PLACED":
            return pid
    return None


def _plan_tick(tag, sym):
    """(bid, ask, age_seconds) for the plan's symbol, from Bybit or MT5; None when there is no price."""
    if BB.handles(tag):
        try:
            bt = BB.ticker(sym)
        except Exception:
            bt = None
        return (bt[0], bt[1], 0.0) if bt else None
    t = mt5.symbol_info_tick(sym)
    if t is None or not t.bid:
        return None
    return t.bid, t.ask, max(0.0, time.time() - float(t.time))


def plans_check_orders(st):
    """Signals whose buttons are gone without an order (expired, rejected, failed) become MISSED."""
    for pid, p in list(plans().items()):
        if p.get("status") != "SIGNAL_SENT":
            continue
        sid = (p.get("signal") or {}).get("sid")
        if sid and sid in st.get("pending", {}):
            continue
        sent = parse_ts((p.get("signal") or {}).get("at"))
        if sent and (now() - sent).total_seconds() < 60:
            continue
        plan_event(pid, "MISSED", "The order buttons are gone and no order was placed (expired, rejected or failed).")


def plans_manage_tp1():
    """Plans with tp1_close_pct / be_at_tp1: when TP1 trades, close part of the position and move the stop to entry."""
    for pid, p in list(plans().items()):
        if p.get("status") != "ORDER_PLACED" or (p.get("order") or {}).get("tp1_done"):
            continue
        s_ = p.get("settings") or {}
        pct = float(s_["tp1_close_pct"] if s_.get("tp1_close_pct") is not None else CFG.get("plan_tp1_close_pct") or 0)
        be = bool(s_["be_at_tp1"] if s_.get("be_at_tp1") is not None else CFG.get("plan_be_at_tp1"))
        tp1 = (p.get("levels") or {}).get("tp1")
        ticket = (p.get("order") or {}).get("ticket")
        if not tp1 or not ticket or not (pct or be):
            continue
        pos = next(iter(mt5.positions_get(ticket=int(ticket)) or ()), None)
        if pos is None:
            continue
        t = mt5.symbol_info_tick(pos.symbol)
        buy = pos.type == 0
        if t is None or not ((buy and t.bid >= tp1) or (not buy and t.ask <= tp1)):
            continue
        s = symbol_info(pos.symbol)
        done = []
        if pct and not CFG.get("dry_run"):
            vol = math.floor(pos.volume * pct / 100 / s.volume_step + 1e-9) * s.volume_step
            vol = round(vol, 2)
            if vol >= s.volume_min and pos.volume - vol >= s.volume_min - 1e-9:
                r = mt5.order_send({"action": mt5.TRADE_ACTION_DEAL, "symbol": pos.symbol, "volume": vol, "position": pos.ticket,
                                    "type": mt5.ORDER_TYPE_SELL if buy else mt5.ORDER_TYPE_BUY, "price": t.bid if buy else t.ask,
                                    "deviation": int(CFG["deviation_points"]), "magic": pos.magic, "comment": "SEAN TP1",
                                    "type_time": mt5.ORDER_TIME_GTC, "type_filling": filling(s)})
                done.append(f"closed {vol:g} of {pos.volume:g}" if r is not None and r.retcode == mt5.TRADE_RETCODE_DONE
                            else f"partial close FAILED ({getattr(r, 'comment', mt5.last_error())})")
            else:
                done.append("position too small to split")
        if be and not CFG.get("dry_run"):
            r = mt5.order_send({"action": mt5.TRADE_ACTION_SLTP, "symbol": pos.symbol, "position": pos.ticket,
                                "sl": pos.price_open, "tp": pos.tp})
            done.append("stop moved to entry" if r is not None and r.retcode == mt5.TRADE_RETCODE_DONE
                        else f"stop move FAILED ({getattr(r, 'comment', mt5.last_error())})")
        p.setdefault("order", {})["tp1_done"] = True
        msg = f"TP1 {tp1:g} reached: " + ", ".join(done or ["dry run, nothing changed"])
        plan_event(pid, None, msg, kind="tp1")
        tg_say(f"🎯 {p.get('name')}: {msg}")
        log.info("%s: %s", p.get("name"), msg)


def plan_journal(pid, notes=None):
    """Build the trade-journal PDF of a closed plan trade, send it to the group and upload it to the dashboard."""
    p = plans().get(pid)
    if p is None:
        return
    if notes:
        p["journal_notes"] = notes
        _PLANS_DIRTY.add(pid)
        plans_save()
    try:
        import journal as JR
        pdf = JR.build(p)
        res = (p.get("result") or {}).get("outcome") or p.get("status")
        pnl = (p.get("result") or {}).get("pnl")
        cap = (f"📓 Trade journal: {p.get('name')} · {res}" + (f" {pnl:+.2f} USD" if pnl is not None else "")
               + (" Why it lost, the checklist and lessons are inside." if res == "LOSS" else ""))
        try:
            JR.send_telegram(CFG, pdf, cap)
        except Exception as e:
            log.warning("journal: telegram send failed (%s)", type(e).__name__)
        try:
            JR.upload(CFG, pid, pdf)
            plan_event(pid, None, "Trade journal PDF created (download it on the My Plans page).", kind="journal")
        except Exception as e:
            log.warning("journal: upload failed (%s)", type(e).__name__)
        log.info("journal written: %s", pdf)
    except Exception as e:
        log.exception("journal for %s failed: %s", pid, e)


def journal_requests():
    """journal_request.json = {"plan_id": "...", "notes": "optional review notes"}: (re)build that journal."""
    f = HERE / "journal_request.json"
    if not f.exists():
        return
    try:
        req = json.loads(f.read_text(encoding="utf-8"))
    except Exception:
        return
    finally:
        f.unlink(missing_ok=True)
    if req.get("plan_id") in plans():
        plan_journal(req["plan_id"], req.get("notes"))


def _alerts_merge_write(handled, removed):
    """Write the alert file without losing edits made while we were busy: re-read it, replace only the
    entries we changed (matched by their original key), drop the ones that finished, keep everything else."""
    try:
        fresh = json.loads(ZONES_FILE.read_text(encoding="utf-8") or "[]") if ZONES_FILE.exists() else []
    except Exception:
        return                                          # being edited right now: try again next cycle
    out = []
    for e in fresh:
        k = _alert_key(e)
        if k in removed:
            continue
        out.append(handled.get(k, e))
    if out:
        _write_json(ZONES_FILE, out)
    else:
        ZONES_FILE.unlink(missing_ok=True)


def _alert_key(a):
    return a.get("id") or "|".join(str(a.get(k)) for k in ("name", "strategy", "direction", "stop_loss", "take_profit"))


def post_zone_alerts(st):
    """Watch hand-made trade plans and post an order signal when the plan triggers.
    zone_alerts.json = a list of {"name", "strategy" (symbol mapping, e.g. "rsi-btc"), "direction",
    "stop_loss", "take_profit", "tp1", "zone_low"/"zone_high", optional "arm" / "fire" / "void"
    conditions (see _zone_cond), "cancel_price", "group" (only one alert of a group fires),
    "risk_usd", "expires_utc", "valid_minutes", "analysis" (shown on the dashboard), "note",
    safety settings: "min_rr_live", "max_entry_slip", "fire_max_age_min", "max_spread", "valid_from_utc",
    "paused", and trade management "tp1_close_pct" / "be_at_tp1"}.
    Global: autotrader.local.json "plans_paused", "plan_risk_usd", "plan_max_fires_per_day".
    Without "fire": SELL fires when the bid reaches zone_low, BUY when the ask reaches zone_high.
    Every alert is also a plan record (plans.json, dashboard /plans) with its status and timeline.
    The order itself still goes through the usual preview + Confirm, at the live price."""
    alerts = []
    if ZONES_FILE.exists():
        try:
            alerts = json.loads(ZONES_FILE.read_text(encoding="utf-8") or "[]")
            if not isinstance(alerts, list):
                raise ValueError("not a list")
        except Exception as e:
            if time.time() - st.get("_zone_warn", 0) > 600:
                st["_zone_warn"] = time.time()
                log.warning("zone_alerts.json could not be read (%s)", type(e).__name__)
            return
    handled, removed, fired_groups, fired_names, seen = {}, set(), set(), {}, set()
    today = now().strftime("%Y-%m-%d")
    fires_today = sum(1 for p in plans().values() if str((p.get("signal") or {}).get("at", ""))[:10] == today)

    def finish(a, key, status, text, tg_text=None):
        if tg_text:
            tg_say(tg_text)
        log.info("zone alert %s: %s (%s)", status.lower(), a.get("name"), text)
        if a.get("id"):
            plan_event(a["id"], status, text)
        removed.add(key)

    snaps, _alert_key_orig = {}, {}
    for a in alerts:
        key = _alert_key(a)
        snaps[key] = json.dumps(a, sort_keys=True)
        _alert_key_orig[id(a)] = key
        handled[key] = a
        try:
            tag = a.get("strategy")
            name = a.get("name") or f"{a.get('strategy')} {a.get('direction')} plan"
            if tag not in STRATS:
                if time.time() - st.get("_zone_bad", 0) > 600:
                    st["_zone_bad"] = time.time()
                    log.warning("zone alert '%s': unknown strategy %r (left in the file, not watched)", name, tag)
                continue
            sym = sym_of(tag)
            pid = plan_register(a, sym)
            seen.add(pid)
            rec = plans()[pid]
            if not a.get("created_utc"):
                a["created_utc"] = rec.get("created_utc") or now().isoformat()
            if not a.get("armed_utc") and rec.get("armed_utc"):
                a["armed_utc"] = rec["armed_utc"]
            upd = {k: v for k, v in (("name", a.get("name")), ("analysis", a.get("analysis")), ("group", a.get("group")), ("note", a.get("note")),
                                     ("risk_usd", a.get("risk_usd")), ("levels", _levels(a)), ("conditions", _conds(a)),
                                     ("settings", _settings(a)), ("expires_utc", a.get("expires_utc")))
                   if v not in (None, "", {}) and rec.get(k) != v}
            if upd:                                        # the alert was edited by hand: refresh the plan
                rec.update(upd)
                rec["updated_utc"] = now().isoformat()
                _PLANS_DIRTY.add(pid)
                plans_save()
            if rec.get("status") not in ACTIVE:           # already fired / finished: never fire twice
                removed.add(key)
                continue
            if a.get("group") and a["group"] in fired_groups:
                finish(a, key, "REPLACED", f"Not needed: {fired_names[a['group']]} fired first (same group).")
                continue
            for c in [a.get("arm"), a.get("fire")] + list(a.get("void") or []):
                if c is not None and not _cond_ok(c):
                    raise ValueError(f"bad condition {c!r}")
            if a.get("arm") and not a.get("fire"):
                raise ValueError("'arm' needs a 'fire' condition")
            sell = (a.get("direction") or "").upper() == "SELL"
            sl, tp = float(a["stop_loss"]), float(a["take_profit"])
            exp = parse_ts(a.get("expires_utc"))
            if exp and now() > exp:
                finish(a, key, "EXPIRED", "Expired: the set-up never triggered, no trade.",
                       f"⌛ {name}: expired. The set-up never triggered, no trade.")
                continue
            if CFG.get("plans_paused") or a.get("paused"):
                continue
            vf = parse_ts(a.get("valid_from_utc"))
            if vf and now() < vf:
                handled[key] = a
                continue
            tk = _plan_tick(tag, sym)
            if tk is None or tk[2] > 120:                 # no price / frozen feed (weekend, disconnect)
                handled[key] = a
                continue
            bid, ask, _age = tk
            px = bid if sell else ask
            plan_price(pid, px)
            created = parse_ts(a["created_utc"])
            cancel = a.get("cancel_price")
            if cancel is not None and _zone_cond({"touch_below" if sell else "touch_above": cancel}, sym, created, px):
                finish(a, key, "CANCELLED", f"Price reached {float(cancel):g} before the entry; the move happened without us. No trade.",
                       f"✖ {name}: cancelled. Price reached {float(cancel):g} before the entry, the move is gone. No trade.")
                continue
            void = next((c for c in (a.get("void") or []) if _zone_cond(c, sym, created, px)), None)
            if void:
                why = a.get("void_msg") or f"The plan is no longer valid ({_cond_text(void)})."
                finish(a, key, "CANCELLED", f"{why} ({_cond_text(void)})", f"✖ {name}: cancelled. {why} No trade.")
                continue
            if a.get("arm") and not a.get("armed_utc"):
                if _zone_cond(a["arm"], sym, created, px):
                    a["armed_utc"] = now().isoformat()
                    rec["armed_utc"] = a["armed_utc"]
                    msg = f"Set-up confirmed ({_cond_text(a['arm'])}). Waiting for {_cond_text(a['fire'])}."
                    tg_say(f"👀 {name}: set-up confirmed ({_cond_text(a['arm'])}). "
                           f"Now waiting for {_cond_text(a['fire'])} to send the order buttons.", plain=True)
                    log.info("zone alert armed: %s", name)
                    plan_event(pid, "CONFIRMED", msg)
                handled[key] = a
                continue
            if (sell and px >= sl) or (not sell and px <= sl):
                finish(a, key, "CANCELLED", f"Price {px:g} was already past the stop {sl:g}. No trade.",
                       f"✖ {name}: cancelled. Price {px:g} is already past the stop {sl:g}. No trade.")
                continue
            max_age = float(a.get("fire_max_age_min") or 10)
            if a.get("fire"):
                hit = _zone_cond(a["fire"], sym, parse_ts(a.get("armed_utc")) or created, px, live_touch=True, max_age_min=max_age)
            else:
                hit = px >= float(a["zone_low"]) if sell else px <= float(a["zone_high"])
            if not hit:
                handled[key] = a
                continue
            # ── safety checks at the moment of firing ──
            dist = abs(px - sl)
            rr_now = abs(tp - px) / dist if dist else 0
            min_rr = float(a.get("min_rr_live") if a.get("min_rr_live") is not None else CFG.get("plan_min_rr_live", 1.2))
            planned = a.get("entry")
            if planned is None and a.get("fire"):
                planned = next(iter(a["fire"].values()))
            if planned is None:
                planned = a.get("zone_low") if sell else a.get("zone_high")
            slip_max = float(a.get("max_entry_slip") or 0) or (0.35 * abs(float(planned) - sl) if planned is not None else 0)
            spread_max = float(a.get("max_spread") or 0)
            problem, kind_ = None, None
            if rr_now < min_rr:
                problem, kind_ = f"reward:risk at the live price is only 1:{rr_now:.2f} (minimum 1:{min_rr:g})", "rr"
            elif planned is not None and slip_max and (float(planned) - px if sell else px - float(planned)) > slip_max:
                problem, kind_ = f"price {px:g} is too far from the planned entry {float(planned):g} (max {slip_max:.0f} points)", "slip"
            elif spread_max and (ask - bid) > spread_max:
                problem, kind_ = f"spread {ask - bid:.2f} is wider than {spread_max:g}", "spread"
            cap = int(CFG.get("plan_max_fires_per_day") or 0)
            if not problem and cap and fires_today >= cap:
                problem, kind_ = f"{fires_today} plan signals already today (limit plan_max_fires_per_day {cap})", "cap"
            if problem:
                # Each REASON is posted once per plan, ever. The key is a fixed code (not words from the text,
                # which carry live prices) and every reason already said is remembered, so a plan flipping
                # between "reward:risk" and "too far" on every tick no longer floods the group (v2.31).
                said = st.setdefault("_plan_skip", {}).get(pid)
                if isinstance(said, str):          # pre-2.31 state: one free-text kind
                    said = ["rr"] if said.startswith("reward") else ["slip"] if said.startswith("price") else []
                said = said if isinstance(said, list) else []
                if kind_ not in said:
                    st["_plan_skip"][pid] = said + [kind_]
                    plan_event(pid, None, f"Trigger seen but no signal: {problem}. Still watching.", kind="skipped")
                    tg_say(f"⏸ {name}: trigger seen but NO signal, {problem}. Still watching.")
                handled[key] = a
                continue
            stamp = now()
            risk = float(a.get("risk_usd") or CFG.get("plan_risk_usd") or 25)
            sig = {"strategy": tag, "direction": "SELL" if sell else "BUY", "entry_price": round(px, 2),
                   "stop_loss": sl, "take_profit": tp, "candle_time_utc": stamp.isoformat(), "sent_at": stamp.isoformat(),
                   "_risk_usd": risk, "_zone": name}
            sid = "zn" + sig_id(sig)[:10]
            # ── My Plans auto trade (dashboard switch): order right away, no Telegram tap needed ──
            auto_risk, auto_why = _plan_auto_check(a, tag)
            if auto_why and auto_why.startswith("WAIT:"):      # temporary (gold break): keep the plan, fire later
                if st.setdefault("_plan_wait", {}).get(pid) != auto_why:
                    st["_plan_wait"][pid] = auto_why
                    plan_event(pid, None, f"Trigger reached at {px:g}, auto order on hold: {auto_why[5:]}. "
                                          "It fires automatically when trading is normal, if the trigger is still true.", kind="skipped")
                    log.info("zone alert %s: auto order on hold (%s)", name, auto_why[5:])
                handled[key] = a
                continue
            if auto_risk:
                out = place(sig, auto_risk, f"auto plan '{name}', risk {auto_risk:g} USD")
                log.info(out)
                if out.startswith("PLACED") or out.startswith("DRY RUN"):
                    removed.add(key)                       # out of the file first: it can never fire twice
                    _alerts_merge_write(handled, removed)
                    sound("placed")
                    fires_today += 1
                    st.setdefault("last_actions", {})["plans"] = f"{name}: {out}"[:200]
                    plan_event(pid, "SIGNAL_SENT", f"Triggered at {px:g}. My Plans auto trade is ON: ordering with {auto_risk:g} USD risk.",
                               signal={"price": round(px, 2), "at": stamp.isoformat(), "risk_usd": auto_risk, "sid": sid, "auto": True})
                    if out.startswith("PLACED"):
                        m_ = re.search(r"ticket (\d+)", out)
                        plan_event(pid, "ORDER_PLACED", f"Order placed automatically: {out}",
                                   order={"ticket": m_.group(1) if m_ else None, "text": out[:300], "risk_usd": auto_risk,
                                          "at": stamp.isoformat(), "auto": True})
                    msg = [f"🤖 {name}: AUTO ORDER (My Plans auto trade ON)",
                           f"{'🔴 SELL' if sell else '🟢 BUY'} {sym}  ·  triggered at {px:g}",
                           f"SL: {sl:g}  ·  TP: {tp:g}" + (f"  ·  TP1: {float(a['tp1']):g}" if a.get("tp1") else "")]
                    if a.get("note"):
                        msg.append(str(a["note"]))
                    msg.append(("🟢 " if out.startswith("PLACED") else "") + out)
                    tg_say("\n".join(msg), plain=True)
                    log.info("zone alert AUTO ordered: %s at %s (SL %s TP %s, risk %s USD)", name, px, sl, tp, auto_risk)
                    if a.get("group"):
                        fired_groups.add(a["group"])
                        fired_names[a["group"]] = name
                    continue
                auto_why = f"the automatic order failed ({out[:160]})"
                sound("failed")
            lines = [f"🎯 {name}: " + (a.get("title") or f"PRICE IS IN THE {'SELL' if sell else 'BUY'} ZONE"),
                     f"{'🔴 SELL' if sell else '🟢 BUY'} {sym}  ·  now {px:g}"]
            if a.get("zone_low") is not None and a.get("zone_high") is not None:
                lines.append(f"Zone: {float(a['zone_low']):g} – {float(a['zone_high']):g}")
            lines += [f"SL: {sl:g}  ({dist:.0f} points)", f"TP: {tp:g}  (1:{rr_now:.1f})"]
            if a.get("tp1"):
                auto = []
                pct_ = a.get("tp1_close_pct") if a.get("tp1_close_pct") is not None else CFG.get("plan_tp1_close_pct")
                be_ = a.get("be_at_tp1") if a.get("be_at_tp1") is not None else CFG.get("plan_be_at_tp1")
                if pct_:
                    auto.append(f"auto-close {float(pct_):g}%")
                if be_:
                    auto.append("stop to entry")
                lines.append(f"TP1: {float(a['tp1']):g}  → " + (" + ".join(auto) + " (automatic)" if auto else "take half there and move the SL to entry"))
            if a.get("note"):
                lines.append(str(a["note"]))
            if auto_why:
                lines.append(f"⚠️ Auto trade NOT used: {auto_why}.")
            lines.append(f"Tap ✅ to order with {risk:g} USD risk, check the numbers, then Confirm. "
                         f"Buttons valid {float(a.get('valid_minutes') or 15):g} min.")
            mid = tg_say("\n".join(lines), reply_markup=order_buttons(sid, None, first=risk), plain=True)
            if not mid:
                handled[key] = a                           # Telegram failed: try again next cycle
                continue
            st["pending"][sid] = {"msg": mid, "sig": sig, "posted": stamp.isoformat(),
                                  "minutes": float(a.get("valid_minutes") or 15), "plan": pid}
            removed.add(key)                               # out of the file first: it can never fire twice
            _alerts_merge_write(handled, removed)
            sound("signal")
            fires_today += 1
            log.info("zone alert fired: %s at %s (SL %s TP %s, risk %s USD)", name, px, sl, tp, risk)
            plan_event(pid, "SIGNAL_SENT", f"Signal sent to Telegram at {px:g} with order buttons ({risk:g} USD).",
                       signal={"price": round(px, 2), "at": stamp.isoformat(), "risk_usd": risk, "sid": sid})
            if a.get("group"):
                fired_groups.add(a["group"])
                fired_names[a["group"]] = name
        except Exception as e:                             # one bad plan must never stop the others
            msg = f"{type(e).__name__}: {e}"
            if st.setdefault("_plan_err", {}).get(key) != msg:
                st["_plan_err"][key] = msg
                log.warning("zone alert '%s' has a problem and is not watched: %s", a.get("name"), msg)
                if a.get("id") and a["id"] in plans():
                    plan_event(a["id"], None, f"Problem in the plan settings, not watched: {msg}", kind="error")
            handled.setdefault(key, a)
    for a in alerts:                                       # the rest of a group that fired this cycle
        k = _alert_key(a)
        if a.get("group") in fired_groups and k not in removed and (plans().get(a.get("id") or "") or {}).get("status") in ACTIVE:
            finish(a, k, "REPLACED", f"Not needed: {fired_names[a['group']]} fired first (same group).")
    for pid, p in list(plans().items()):                   # plans deleted from the file by hand
        if p.get("status") in ACTIVE and pid not in seen and p.get("source", "zone alert") == "zone alert":
            plan_event(pid, "CANCELLED", "Removed from the alert file by hand. No trade.")
    if removed or any(json.dumps(a, sort_keys=True) != snaps.get(_alert_key_orig.get(id(a)), "") for a in alerts):
        _alerts_merge_write(handled, removed)


# ── main loop ────────────────────────────────────────────────────────────────
_LOCK = None


def single_instance():
    """Only one copy may run: the first one holds a local port, a second copy exits."""
    import socket
    global _LOCK
    _LOCK = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        _LOCK.bind(("127.0.0.1", 47811))
        return True
    except OSError:
        return False


def main():
    if not single_instance():
        log.info("Another copy of the auto trader is already running. This one closes.")
        sys.exit(3)
    for _ in range(20):                       # MT5 may still be starting after a reboot
        if mt5.initialize():
            break
        log.info("Waiting for MetaTrader 5 to open and log in...")
        time.sleep(15)
    if not mt5.initialize():
        log.error("Could not attach to MetaTrader 5. Open it and log in, then start this again. (%s)", mt5.last_error())
        return
    st = load_state()
    st.setdefault("handled", [])
    st.setdefault("pending", {})
    st.setdefault("last_actions", {})
    if (tg("getWebhookInfo").get("result") or {}).get("url"):
        log.warning("The Telegram bot has a webhook set; buttons will not work until it is removed.")
    if not st.get("seen_v2"):                       # never trade signals older than this program
        try:
            st["handled"] = list(dict.fromkeys(st["handled"] + [sig_id(s) for s in fetch_signals()]))[-400:]
        except Exception:
            pass
        st["seen_v2"] = True
    save_state(st)
    a = mt5.account_info()
    try:                                                  # plan timing assumes the broker clock is UTC
        last = mt5.copy_rates_from_pos(CFG["symbols"].get("btc") or "BTCUSDm", mt5.TIMEFRAME_M5, 0, 1)
        if last is not None and len(last) and abs(time.time() - float(last[0]["time"])) > 900:
            log.warning("Broker clock is %.1f h away from UTC: plan conditions may use the wrong candles.",
                        (float(last[0]["time"]) - time.time()) / 3600)
    except Exception:
        pass
    log.info("Started v%s. MT5 %s %s, balance %.2f %s | dry_run=%s", VERSION, account_type(), a.server, a.balance, a.currency, CFG.get("dry_run"))
    cfgs, last_err = {}, 0.0
    cfg_path = HERE / "autotrader.local.json"
    cfg_mtime = cfg_path.stat().st_mtime
    code_files = [Path(__file__), HERE / "bybit_broker.py", HERE / "journal.py"]
    code_mtime = max(f.stat().st_mtime for f in code_files)
    while True:
        try:
            try:                                              # settings changed on disk: reload, no restart needed
                m = cfg_path.stat().st_mtime
                if m != cfg_mtime:
                    new = json.loads(cfg_path.read_text(encoding="utf-8"))
                    CFG.clear()
                    CFG.update(new)
                    cfg_mtime = m
                    log.info("Settings reloaded.")
            except Exception as e:
                log.warning("settings reload failed (%s), keeping the old settings", type(e).__name__)
            if max(f.stat().st_mtime for f in code_files) != code_mtime:   # program updated: restart into the new version
                code_mtime = max(f.stat().st_mtime for f in code_files)
                try:                                                  # only if the new code is valid
                    for f in code_files:
                        compile(f.read_text(encoding="utf-8"), str(f), "exec")
                except SyntaxError as e:
                    log.error("New program version has an error (line %s); staying on the running version.", e.lineno)
                    raise Exception("skip restart")
                log.info("Program updated on disk. Restarting into the new version...")
                save_state(st)
                mt5.shutdown()
                sys.exit(0)
            if not ensure_mt5() and time.time() - st.get("_mt5_warn", 0) > 300:
                st["_mt5_warn"] = time.time()
                log.warning("MetaTrader 5 is not connected; waiting for it.")
            try:
                cfgs = heartbeat(st.get("last_actions"))
            except Exception as e:
                cfgs = {k: {**v, "enabled": False} for k, v in cfgs.items()}   # server unreachable: no automatic orders
                if time.time() - last_err > 300:
                    log.warning("SEAN ALGO server not reachable (%s): automatic orders paused", type(e).__name__)
                    last_err = time.time()
            cfgs = handle_updates(st, cfgs)
            _PLAN_AUTO.clear()
            _PLAN_AUTO.update(cfgs.get("plans") or {})       # server unreachable -> enabled False above
            try:
                sigs = fetch_signals()
            except Exception:
                sigs = []
            for sig in sigs:
                sid = sig_id(sig)
                if sid in st["handled"]:
                    continue
                st["handled"] = (st["handled"] + [sid])[-400:]
                save_state(st)      # v2.38: on disk BEFORE any order, so a crash / restart can never order it twice
                sent = parse_ts(sig.get("sent_at"))
                if sent is None or (now() - sent).total_seconds() > CFG["auto_signal_max_age_seconds"]:
                    continue
                tag = tag_of(sig)
                si = None if BB.handles(tag) else (symbol_info(STRATS[tag][1]) if ensure_mt5() else None)
                if BB.handles(tag) and not BB.has_keys():
                    log.info("%s signal: Bybit API key not set yet, no buttons posted.", STRATS[tag][0])
                    st["last_actions"][tag] = "Bybit API key not set: no buttons"
                    continue
                if si is not None and si.trade_mode != mt5.SYMBOL_TRADE_MODE_FULL:
                    log.info("%s signal skipped: %s is not tradable on this account (no buttons posted).", STRATS[tag][0], STRATS[tag][1])
                    st["last_actions"][tag] = f"{STRATS[tag][1]} not tradable on this account: no buttons"
                    continue
                c = cfgs.get(tag, {})
                risk = float(c.get("risk_usd") or 20)
                mr = min_risk(sig)
                if mr:
                    st.setdefault("min_risk", {})[tag] = {"usd": round(mr[1], 2), "lots": mr[0], "symbol": sym_of(tag), "signal_at": sig.get("sent_at")}
                alert = min_risk_alert(sig, risk)
                if c.get("enabled"):
                    out = ("NOT placed: " + alert.replace("⚠️ ", "")) if alert else place(sig, risk, "auto trading ON")
                    log.info(out)
                    sound("placed" if out.startswith("PLACED") else "failed")
                    st["last_actions"][tag] = out
                    tg_say(f"🤖 {STRATS[tag][0]} auto trading: " + ("🟢 " if out.startswith("PLACED") else "⚠️ ") + out)
                else:
                    mid = tg_say(engine_text(sig), reply_markup=order_buttons(sid, mr[1] if (alert and mr) else None), plain=True)
                    sound("signal")
                    if mid:
                        st["pending"][sid] = {"msg": mid, "sig": sig, "posted": now().isoformat()}
                        if alert:
                            tg_say(alert, reply_to=mid)
                    st["last_actions"][tag] = f"signal {sig.get('direction')} posted with buttons" + (" (below minimum risk)" if alert else "")
            for sid, pend in list(st["pending"].items()):       # remove expired buttons
                if (now() - parse_ts(pend["posted"])).total_seconds() / 60 > pend_minutes(pend):
                    tg("editMessageReplyMarkup", chat_id=CHAT, message_id=pend["msg"], reply_markup={"inline_keyboard": []})
                    st["pending"].pop(sid, None)
            post_test_signal(st)
            post_repost(st)
            post_zone_alerts(st)
            plans_check_orders(st)
            plans_manage_tp1()
            journal_requests()
            plans_sync()
            for key, d in list(_STASH.items()):              # merge what helpers recorded
                st.setdefault(key, {}).update(d)
            _STASH.clear()
            close_at_flat_time(st)
            BB.check_closes(st, bybit_closed)
            watch_closes(st)
            save_state(st)
        except KeyboardInterrupt:
            raise
        except Exception as e:
            log.exception("cycle failed: %s", e)
        if time.time() - st.get("_alive_log", 0) > 1800:      # a sign of life in the window every 30 min
            st["_alive_log"] = time.time()
            on = [AUTO_LABELS.get(k, k) for k, v in cfgs.items() if v.get("enabled")]
            log.info("Running. Auto trading ON for: %s", ", ".join(on) or "none")
        time.sleep(CFG["poll_seconds"])


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        log.info("Stopped.")
    finally:
        mt5.shutdown()
