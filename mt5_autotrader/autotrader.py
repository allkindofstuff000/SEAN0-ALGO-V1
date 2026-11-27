"""SEAN ALGO - MT5 auto trader for the ETH NY Open Range signal. Runs on YOUR PC next to MetaTrader 5.

What it does, every few seconds:
  1. Tells the SEAN ALGO server it is alive, and reads the Auto Trading ON/OFF switch.
  2. Looks for a new ETH NY Open Range signal on the server.
       - Auto trading ON : places the order on MT5 right away and reports it in the Telegram group.
       - Auto trading OFF: posts the signal in the Telegram group with two buttons,
                           "Order automatically" and "Order manually".
  3. Reads button presses and commands from the Telegram group (group admins only):
       /autotrade_on   /autotrade_off   /autotrade (status)
  4. Closes the trade at the signal's flat time (21:00 UTC) if stop or target was not hit.

Every order: risk_usd (20) per trade from the signal's stop, the signal's stop and target,
one open trade at a time, skipped if price already ran too far (reward under min_rr x risk).
Settings and keys are in autotrader.local.json (never shared, never committed).
"""
import datetime as dt
import hashlib
import json
import logging
import math
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import MetaTrader5 as mt5

HERE = Path(__file__).resolve().parent
CFG = json.loads((HERE / "autotrader.local.json").read_text(encoding="utf-8"))
STATE_PATH = HERE / "state.json"
VERSION = "1.0"
UTC = dt.timezone.utc

(HERE / "logs").mkdir(exist_ok=True)
logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(message)s",
                    handlers=[logging.FileHandler(HERE / "logs" / "autotrader.log", encoding="utf-8"), logging.StreamHandler(sys.stdout)])
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass
log = logging.getLogger("autotrader")


# ── small helpers ────────────────────────────────────────────────────────────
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
    body = None
    h = {"User-Agent": "sean-mt5-autotrader"}
    if data is not None:
        body = json.dumps(data).encode()
        h["Content-Type"] = "application/json"
    h.update(headers or {})
    with urllib.request.urlopen(urllib.request.Request(url, data=body, headers=h), timeout=timeout) as r:
        return json.load(r)


def sig_id(s):
    return hashlib.sha1(f"{s.get('strategy')}|{s.get('sent_at')}|{s.get('direction')}".encode()).hexdigest()[:12]


# ── SEAN ALGO server ─────────────────────────────────────────────────────────
API = CFG["api_base"].rstrip("/")


def server_switch(enabled):
    return http_json(f"{API}/api/autotrade/{CFG['strategy']}", {"enabled": enabled, "pin": CFG["pin"] if enabled else None})


def heartbeat(last_action):
    a, t = mt5.account_info(), mt5.terminal_info()
    pos = my_positions()
    body = {"account_type": account_type(), "server": a.server if a else None, "currency": a.currency if a else None,
            "balance": a.balance if a else None, "equity": a.equity if a else None, "algo_button": bool(t.trade_allowed) if t else None,
            "open_position": ", ".join(f"{'BUY' if p.type == 0 else 'SELL'} {p.volume:g} @ {p.price_open:g} P/L {p.profit:.2f}" for p in pos) or None,
            "last_action": last_action, "version": VERSION}
    return http_json(f"{API}/api/autotrade/{CFG['strategy']}/heartbeat", body, {"X-Placer-Key": CFG["placer_key"]})


def new_signals():
    d = http_json(f"{API}/signals?limit=30")
    return [s for s in d.get("signals", []) if (s.get("strategy") or "") == CFG["strategy"] and not s.get("paper")]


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


def tg_say(text, reply_markup=None, reply_to=None):
    p = {"chat_id": CHAT, "text": text, "parse_mode": "HTML", "disable_web_page_preview": True}
    if reply_markup:
        p["reply_markup"] = reply_markup
    if reply_to:
        p["reply_to_message_id"] = reply_to
    r = tg("sendMessage", **p)
    return (r.get("result") or {}).get("message_id")


_admin_cache = {}


def is_admin(user_id):
    hit = _admin_cache.get(user_id)
    if hit and time.time() - hit[1] < 300:
        return hit[0]
    r = tg("getChatMember", chat_id=CHAT, user_id=user_id)
    ok = (r.get("result") or {}).get("status") in ("creator", "administrator")
    _admin_cache[user_id] = (ok, time.time())
    return ok


# ── MetaTrader 5 ─────────────────────────────────────────────────────────────
SYM = CFG["broker_symbol"]


def account_type():
    a = mt5.account_info()
    return {0: "DEMO", 1: "CONTEST", 2: "REAL"}.get(a.trade_mode, "?") if a else "NOT LOGGED IN"


def my_positions():
    return [p for p in (mt5.positions_get(symbol=SYM) or ()) if p.magic == CFG["magic"]]


def symbol_info():
    s = mt5.symbol_info(SYM)
    if s is not None and not s.visible:
        mt5.symbol_select(SYM, True)
        s = mt5.symbol_info(SYM)
    return s


def plan(sig):
    """Work out the order for a signal at the live price. Returns (plan dict, problem text)."""
    s, t = symbol_info(), mt5.symbol_info_tick(SYM)
    if s is None or t is None or not t.bid:
        return None, f"no live price for {SYM}"
    buy = (sig.get("direction") or "").upper() == "BUY"
    price = t.ask if buy else t.bid
    sl, tp = float(sig["stop_loss"]), float(sig["take_profit"])
    risk_d = (price - sl) if buy else (sl - price)
    reward_d = (tp - price) if buy else (price - tp)
    if risk_d <= 0:
        return None, f"price {price:g} is already past the stop {sl:g}"
    if reward_d <= 0:
        return None, f"price {price:g} is already past the target {tp:g}"
    rr = reward_d / risk_d
    otype = mt5.ORDER_TYPE_BUY if buy else mt5.ORDER_TYPE_SELL
    loss_per_lot = abs(mt5.order_calc_profit(otype, SYM, 1.0, price, sl) or 0) or s.trade_contract_size * risk_d
    lots = math.floor(CFG["risk_usd"] / loss_per_lot / s.volume_step + 1e-9) * s.volume_step
    if lots < s.volume_min:
        lots = s.volume_min
    lots = round(min(lots, s.volume_max), 2)
    risk_usd = lots * loss_per_lot
    reward_usd = abs(mt5.order_calc_profit(otype, SYM, lots, price, tp) or 0)
    p = {"buy": buy, "type": otype, "price": round(price, s.digits), "sl": round(sl, s.digits), "tp": round(tp, s.digits),
         "lots": lots, "risk_usd": risk_usd, "reward_usd": reward_usd, "rr": rr, "digits": s.digits, "filling": s.filling_mode}
    if risk_usd > CFG["max_min_lot_risk_usd"]:
        return p, f"the smallest lot already risks {risk_usd:.2f} USD (limit {CFG['max_min_lot_risk_usd']:g})"
    if rr < CFG["min_rr"]:
        return p, f"price ran too far: reward is only {rr:.2f} x the risk now"
    return p, None


def place(sig, who):
    """Place the order for a signal. Returns a text for Telegram and the log."""
    t, a = mt5.terminal_info(), mt5.account_info()
    if a is None:
        return "NOT placed: MT5 is not logged in."
    if account_type() == "REAL" and not CFG["allow_real_account"]:
        return "NOT placed: this is a REAL account and allow_real_account is false."
    if not t.trade_allowed:
        return "NOT placed: the Algo Trading button in MT5 is OFF."
    if my_positions():
        return "NOT placed: a trade from this signal type is already open."
    p, problem = plan(sig)
    if problem:
        return f"NOT placed: {problem}."
    fill = mt5.ORDER_FILLING_FOK if p["filling"] & 1 else (mt5.ORDER_FILLING_IOC if p["filling"] & 2 else mt5.ORDER_FILLING_RETURN)
    req = {"action": mt5.TRADE_ACTION_DEAL, "symbol": SYM, "volume": p["lots"], "type": p["type"], "price": p["price"],
           "sl": p["sl"], "tp": p["tp"], "deviation": int(CFG["deviation_points"]), "magic": int(CFG["magic"]),
           "comment": "SEAN NYORB", "type_time": mt5.ORDER_TIME_GTC, "type_filling": fill}
    side = "BUY" if p["buy"] else "SELL"
    log.info("ORDER REQUEST (%s): %s", who, json.dumps(req))
    if CFG.get("dry_run"):
        chk = mt5.order_check(req)
        return f"DRY RUN, not sent: {side} {p['lots']:g} {SYM} @ {p['price']} SL {p['sl']} TP {p['tp']} (broker check: {chk.comment if chk else mt5.last_error()})"
    res = mt5.order_send(req)
    if res is None:
        return f"NOT placed: MT5 error {mt5.last_error()}"
    if res.retcode != mt5.TRADE_RETCODE_DONE:
        return f"REJECTED by broker: {res.comment} (code {res.retcode})"
    st = load_state()
    flat = sig.get("flat_at_utc")
    st.setdefault("flat_at", {})[str(res.order)] = flat
    save_state(st)
    return (f"PLACED: {side} {res.volume:g} {SYM} @ {res.price:g} · SL {p['sl']} · TP {p['tp']} · "
            f"risk {p['risk_usd']:.2f} USD · ticket {res.order}" + (f" · closes at {flat[11:16]} UTC if still open" if flat else ""))


def close_at_flat_time():
    st = load_state()
    flats = st.get("flat_at", {})
    for pos in my_positions():
        flat = parse_ts(flats.get(str(pos.ticket)) or flats.get(str(pos.identifier)))
        if not flat or now() < flat:
            continue
        t = mt5.symbol_info_tick(SYM)
        s = symbol_info()
        fill = mt5.ORDER_FILLING_FOK if s.filling_mode & 1 else (mt5.ORDER_FILLING_IOC if s.filling_mode & 2 else mt5.ORDER_FILLING_RETURN)
        req = {"action": mt5.TRADE_ACTION_DEAL, "symbol": SYM, "volume": pos.volume, "position": pos.ticket,
               "type": mt5.ORDER_TYPE_SELL if pos.type == 0 else mt5.ORDER_TYPE_BUY, "price": t.bid if pos.type == 0 else t.ask,
               "deviation": int(CFG["deviation_points"]), "magic": int(CFG["magic"]), "comment": "SEAN NYORB flat", "type_time": mt5.ORDER_TIME_GTC, "type_filling": fill}
        res = None if CFG.get("dry_run") else mt5.order_send(req)
        ok = CFG.get("dry_run") or (res is not None and res.retcode == mt5.TRADE_RETCODE_DONE)
        msg = f"Flat time reached: closed {SYM} ticket {pos.ticket}, P/L {pos.profit:.2f}" if ok else f"Flat time close FAILED for ticket {pos.ticket}: {getattr(res, 'comment', mt5.last_error())}"
        log.info(msg)
        tg_say(("⏰ " if ok else "⚠️ ") + msg)
        if ok:
            flats.pop(str(pos.ticket), None)
            save_state(st)


# ── Telegram texts and buttons ───────────────────────────────────────────────
def signal_text(sig, header):
    return (f"<b>{header}</b>\n{sig.get('strategyName') or 'ETH NY Open Range'} — <b>{sig.get('direction')}</b> {SYM}\n"
            f"Entry {sig.get('entry_price')} · SL {sig.get('stop_loss')} · TP {sig.get('take_profit')}\n"
            f"Risk per order: {CFG['risk_usd']:g} USD")


def buttons(sid):
    return {"inline_keyboard": [[{"text": "✅ Order automatically", "callback_data": f"auto|{sid}"},
                                 {"text": "✍️ Order manually", "callback_data": f"man|{sid}"}]]}


def manual_ticket(sig):
    p, problem = plan(sig)
    if p is None:
        return f"No ticket: {problem}"
    lines = [f"<b>Manual ticket</b> (MT5: click the {SYM} chart, press F9)",
             f"Symbol: {SYM}", f"Type: {'Buy' if p['buy'] else 'Sell'} by Market", f"Volume: {p['lots']:g}",
             f"Stop Loss: {p['sl']}", f"Take Profit: {p['tp']}",
             f"Now {p['price']} · risk {p['risk_usd']:.2f} USD · reward {p['reward_usd']:.2f} USD"]
    if sig.get("flat_at_utc"):
        lines.append(f"Close it at {sig['flat_at_utc'][11:16]} UTC if still open.")
    if problem:
        lines.append(f"⚠️ {problem}")
    return "\n".join(lines)


def handle_updates(st, enabled):
    r = tg("getUpdates", offset=st.get("tg_offset", 0), timeout=0, allowed_updates=["message", "callback_query"])
    for u in r.get("result", []):
        st["tg_offset"] = u["update_id"] + 1
        cq, msg = u.get("callback_query"), u.get("message")
        if cq:
            chat = str(((cq.get("message") or {}).get("chat") or {}).get("id"))
            user = cq["from"]
            if chat != CHAT:
                continue
            if not is_admin(user["id"]):
                tg("answerCallbackQuery", callback_query_id=cq["id"], text="Only group admins can use these buttons.", show_alert=True)
                continue
            kind, sid = (cq.get("data") or "|").split("|", 1)
            pend = st.get("pending", {}).get(sid)
            if not pend:
                tg("answerCallbackQuery", callback_query_id=cq["id"], text="This signal is no longer active.", show_alert=True)
                continue
            age = (now() - parse_ts(pend["posted"])).total_seconds() / 60
            if age > CFG["button_valid_minutes"]:
                tg("answerCallbackQuery", callback_query_id=cq["id"], text="Too late: this signal expired.", show_alert=True)
                tg("editMessageReplyMarkup", chat_id=CHAT, message_id=pend["msg"], reply_markup={"inline_keyboard": []})
                st["pending"].pop(sid, None)
                continue
            name = user.get("first_name") or "admin"
            if kind == "auto":
                tg("answerCallbackQuery", callback_query_id=cq["id"], text="Placing the order…")
                out = place(pend["sig"], f"telegram button by {name}")
                log.info(out)
                tg("editMessageReplyMarkup", chat_id=CHAT, message_id=pend["msg"], reply_markup={"inline_keyboard": []})
                tg_say(("🟢 " if out.startswith("PLACED") else "⚠️ ") + out + f"\n(pressed by {name})", reply_to=pend["msg"])
                st["pending"].pop(sid, None)
                st["last_action"] = out
            elif kind == "man":
                tg("answerCallbackQuery", callback_query_id=cq["id"], text="Ticket posted.")
                tg_say(manual_ticket(pend["sig"]), reply_to=pend["msg"])
        elif msg and str((msg.get("chat") or {}).get("id")) == CHAT:
            cmd = (msg.get("text") or "").split("@")[0].strip().lower()
            if cmd not in ("/autotrade_on", "/autotrade_off", "/autotrade"):
                continue
            if cmd != "/autotrade" and not is_admin((msg.get("from") or {}).get("id")):
                tg_say("Only group admins can switch auto trading.", reply_to=msg["message_id"])
                continue
            if cmd == "/autotrade_on":
                try:
                    server_switch(True)
                    enabled = True
                    tg_say(f"🟢 Auto trading is <b>ON</b> for ETH NY Open Range. New signals are ordered on MT5 ({account_type()}) at {CFG['risk_usd']:g} USD risk.", reply_to=msg["message_id"])
                except Exception as e:
                    tg_say(f"⚠️ Could not switch ON: {type(e).__name__}", reply_to=msg["message_id"])
            elif cmd == "/autotrade_off":
                try:
                    server_switch(False)
                    enabled = False
                    tg_say("🔴 Auto trading is <b>OFF</b>. Signals will come with buttons.", reply_to=msg["message_id"])
                except Exception as e:
                    tg_say(f"⚠️ Could not switch OFF: {type(e).__name__}", reply_to=msg["message_id"])
            else:
                a = mt5.account_info()
                tg_say(f"Auto trading: <b>{'ON' if enabled else 'OFF'}</b> · MT5 {account_type()} · balance {a.balance:.2f} {a.currency} · "
                       f"Algo Trading button {'ON' if mt5.terminal_info().trade_allowed else 'OFF'} · open trades {len(my_positions())}", reply_to=msg["message_id"])
    return enabled


# ── main loop ────────────────────────────────────────────────────────────────
def main():
    if not mt5.initialize():
        log.error("Could not attach to MetaTrader 5. Open it and log in, then start this again. (%s)", mt5.last_error())
        return
    st = load_state()
    st.setdefault("handled", [])
    st.setdefault("pending", {})
    wh = tg("getWebhookInfo")
    if (wh.get("result") or {}).get("url"):
        log.warning("The Telegram bot has a webhook set; buttons will not work until it is removed.")
    if not st.get("started_once"):                       # never trade signals that are older than this program
        try:
            st["handled"] = [sig_id(s) for s in new_signals()]
        except Exception:
            pass
        st["started_once"] = True
    save_state(st)
    a = mt5.account_info()
    log.info("Started. MT5 %s %s, balance %.2f %s | risk %.2f USD per order | dry_run=%s", account_type(), a.server, a.balance, a.currency, CFG["risk_usd"], CFG.get("dry_run"))
    enabled, last_err = False, 0.0
    while True:
        try:
            try:
                enabled = bool(heartbeat(st.get("last_action")).get("enabled"))
            except Exception as e:
                enabled = False                              # server unreachable: no new automatic orders
                if time.time() - last_err > 300:
                    log.warning("SEAN ALGO server not reachable (%s): automatic orders paused", type(e).__name__)
                    last_err = time.time()
            enabled = handle_updates(st, enabled)
            try:
                sigs = new_signals()
            except Exception:
                sigs = []
            for sig in sigs:
                sid = sig_id(sig)
                if sid in st["handled"]:
                    continue
                st["handled"] = (st["handled"] + [sid])[-200:]
                sent = parse_ts(sig.get("sent_at"))
                if sent is None or (now() - sent).total_seconds() > CFG["auto_signal_max_age_seconds"]:
                    continue
                if enabled:
                    out = place(sig, "auto trading ON")
                    log.info(out)
                    st["last_action"] = out
                    tg_say(signal_text(sig, "🤖 Auto trading") + "\n" + (("🟢 " if out.startswith("PLACED") else "⚠️ ") + out))
                else:
                    mid = tg_say(signal_text(sig, "New signal — order it?"), reply_markup=buttons(sid))
                    if mid:
                        st["pending"][sid] = {"msg": mid, "sig": sig, "posted": now().isoformat()}
                    st["last_action"] = f"signal {sig.get('direction')} posted with buttons"
            for sid, pend in list(st["pending"].items()):     # tidy expired buttons
                if (now() - parse_ts(pend["posted"])).total_seconds() / 60 > CFG["button_valid_minutes"]:
                    tg("editMessageReplyMarkup", chat_id=CHAT, message_id=pend["msg"], reply_markup={"inline_keyboard": []})
                    st["pending"].pop(sid, None)
            close_at_flat_time()
            save_state(st)
        except KeyboardInterrupt:
            raise
        except Exception as e:
            log.exception("cycle failed: %s", e)
        time.sleep(CFG["poll_seconds"])


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        log.info("Stopped.")
    finally:
        mt5.shutdown()
