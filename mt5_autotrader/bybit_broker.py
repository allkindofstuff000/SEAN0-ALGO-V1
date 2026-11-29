"""Bybit USDT perpetual futures for strategies the MT5 broker does not allow (SOL on Exness).

Used by autotrader.py. Settings in autotrader.local.json (private, never committed):
  "bybit": {"api_key": "", "api_secret": "", "testnet": false, "leverage": 5,
            "strategies": {"rsi-sol": "SOLUSDT"}}
The key needs only Contract (Derivatives) Orders + Positions permission. Never Withdraw / Transfer.

Same rules as the MT5 side: the signal's own stop and target are sent with the market order, the
size is worked out so that the stop loses the chosen dollar risk, and it is cut down if the free
balance cannot carry the margin.
"""
import hashlib
import hmac
import json
import logging
import math
import time
import urllib.error
import urllib.parse
import urllib.request

log = logging.getLogger("autotrader")
CFG = {}                      # autotrader.py hands its settings dict in (hot reloads keep working)
_inst_cache = {}
_lev_done = set()
_time_offset = [0.0, 0.0]     # (offset ms, when measured)
last_error = [None]           # Bybit's reason for the last failed balance read


def setup(cfg):
    global CFG
    CFG = cfg


def conf():
    return CFG.get("bybit") or {}


def symbol_for(tag):
    return (conf().get("strategies") or {}).get(tag)


def handles(tag):
    return bool(symbol_for(tag))


def has_keys():
    c = conf()
    return bool(c.get("api_key") and c.get("api_secret"))


def base():
    return "https://api-testnet.bybit.com" if conf().get("testnet") else "https://api.bybit.com"


def account_label():
    return "Bybit TESTNET" if conf().get("testnet") else "Bybit REAL"


# ── HTTP ─────────────────────────────────────────────────────────────────────
def _server_ms():
    if time.time() - _time_offset[1] > 600:
        try:
            with urllib.request.urlopen(base() + "/v5/market/time", timeout=10) as r:
                srv = int(json.load(r)["time"])
            _time_offset[0] = srv - time.time() * 1000
            _time_offset[1] = time.time()
        except Exception:
            pass
    return int(time.time() * 1000 + _time_offset[0])


def call(method, path, params=None, signed=False):
    """One Bybit v5 request. Returns the parsed JSON (check retCode)."""
    params = params or {}
    headers = {"User-Agent": "sean-autotrader", "Content-Type": "application/json"}
    url = base() + path
    body = None
    if method == "GET":
        qs = urllib.parse.urlencode(params)
        url += ("?" + qs) if qs else ""
        payload = qs
    else:
        body = json.dumps(params, separators=(",", ":"))
        payload = body
    if signed:
        c = conf()
        ts, rw = str(_server_ms()), "10000"
        sign = hmac.new(c["api_secret"].encode(), (ts + c["api_key"] + rw + payload).encode(), hashlib.sha256).hexdigest()
        headers.update({"X-BAPI-API-KEY": c["api_key"], "X-BAPI-SIGN": sign, "X-BAPI-TIMESTAMP": ts, "X-BAPI-RECV-WINDOW": rw})
    req = urllib.request.Request(url, data=body.encode() if body is not None else None, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:                 # Bybit answers bad keys / IP blocks with 401/403
        try:
            return json.loads(e.read().decode() or "{}") or {"retCode": e.code, "retMsg": e.reason}
        except Exception:
            return {"retCode": e.code, "retMsg": str(e.reason)}


# ── market data ──────────────────────────────────────────────────────────────
def instrument(sym):
    hit = _inst_cache.get(sym)
    if hit and time.time() - hit[1] < 3600:
        return hit[0]
    d = call("GET", "/v5/market/instruments-info", {"category": "linear", "symbol": sym})
    lst = (d.get("result") or {}).get("list") or []
    if not lst:
        return None
    i = lst[0]
    out = {"min_qty": float(i["lotSizeFilter"]["minOrderQty"]), "step": float(i["lotSizeFilter"]["qtyStep"]),
           "max_qty": float(i["lotSizeFilter"].get("maxMktOrderQty") or i["lotSizeFilter"]["maxOrderQty"]),
           "min_notional": float(i["lotSizeFilter"].get("minNotionalValue") or 0),
           "tick": float(i["priceFilter"]["tickSize"]), "status": i.get("status")}
    _inst_cache[sym] = (out, time.time())
    return out


def ticker(sym):
    d = call("GET", "/v5/market/tickers", {"category": "linear", "symbol": sym})
    lst = (d.get("result") or {}).get("list") or []
    if not lst:
        return None
    t = lst[0]
    return float(t["bid1Price"]), float(t["ask1Price"])


def _decimals(step):
    s = f"{step:.10f}".rstrip("0")
    return len(s.split(".")[1]) if "." in s else 0


def fmt(v, step):
    return f"{v:.{_decimals(step)}f}"


def free_usd():
    """Money free for new margin (Unified account first, then the classic contract account)."""
    last_error[0] = None
    for acct in ("UNIFIED", "CONTRACT"):
        try:
            d = call("GET", "/v5/account/wallet-balance", {"accountType": acct}, signed=True)
        except Exception:
            continue
        if d.get("retCode") != 0:
            last_error[0] = d.get("retMsg")
            continue
        lst = (d.get("result") or {}).get("list") or []
        if not lst:
            continue
        a = lst[0]
        if a.get("totalAvailableBalance") not in (None, ""):
            return float(a["totalAvailableBalance"]), float(a.get("totalEquity") or 0)
        for c in a.get("coin") or []:
            if c.get("coin") == "USDT":
                v = c.get("availableToWithdraw") or c.get("walletBalance") or 0
                return float(v or 0), float(c.get("equity") or 0)
    return None, None


# ── plan / place ─────────────────────────────────────────────────────────────
def plan(sig, risk_usd, tag):
    """Same shape as the MT5 plan(): (plan dict, problem text or None). Includes the margin cut."""
    sym = symbol_for(tag)
    if not has_keys():
        return None, "Bybit API key is not set yet (autotrader.local.json, bybit section)"
    try:
        ins, tk = instrument(sym), ticker(sym)
    except Exception as e:
        return None, f"Bybit not reachable ({type(e).__name__})"
    if ins is None or tk is None:
        return None, f"{sym} not found on Bybit"
    buy = (sig.get("direction") or "").upper() == "BUY"
    price = tk[1] if buy else tk[0]
    sl, tp = float(sig["stop_loss"]), float(sig["take_profit"])
    risk_d = (price - sl) if buy else (sl - price)
    reward_d = (tp - price) if buy else (price - tp)
    if risk_d <= 0:
        return None, f"price {price:g} is already past the stop {sl:g}"
    if reward_d <= 0:
        return None, f"price {price:g} is already past the target {tp:g}"
    step = ins["step"]
    qty = max(math.floor(risk_usd / risk_d / step + 1e-9) * step, ins["min_qty"])
    if ins["min_notional"] and qty * price < ins["min_notional"]:
        qty = math.ceil(ins["min_notional"] / price / step) * step
    qty = round(min(qty, ins["max_qty"]), _decimals(step))
    lev = float(conf().get("leverage") or 5)
    p = {"tag": tag, "sym": sym, "buy": buy, "price": round(price, _decimals(ins["tick"])), "sl": round(sl, _decimals(ins["tick"])),
         "tp": round(tp, _decimals(ins["tick"])), "lots": qty, "risk_usd": qty * risk_d, "reward_usd": qty * reward_d,
         "rr": reward_d / risk_d, "broker": "bybit", "cut": "", "margin": qty * price / lev, "unit": sym.replace("USDT", "")}
    problem = None
    free, _eq = free_usd()
    if free is None:
        return p, f"could not read your Bybit balance: {last_error[0] or 'no answer'} (check the API key and its permissions)"
    room = free * 0.95
    if p["margin"] > room:
        fit = round(math.floor(room * lev / price / step + 1e-9) * step, _decimals(step))
        if fit < ins["min_qty"] or (ins["min_notional"] and fit * price < ins["min_notional"]):
            return p, f"not enough free USDT on Bybit even for the smallest size (free {free:.2f} USD)"
        scale = fit / qty
        p.update(lots=fit, risk_usd=p["risk_usd"] * scale, reward_usd=p["reward_usd"] * scale, margin=fit * price / lev,
                 cut=" (cut to fit your Bybit balance)")
    if p["risk_usd"] > risk_usd * float(CFG.get("min_lot_overshoot") or 1.25):
        problem = f"the smallest size ({ins['min_qty']:g} {p['unit']}) already risks {p['risk_usd']:.2f} USD, more than your {risk_usd:g} USD"
    return p, problem


def min_risk(sig, tag):
    sym = symbol_for(tag)
    try:
        ins, tk = instrument(sym), ticker(sym)
    except Exception:
        return None
    if not ins or not tk:
        return None
    buy = (sig.get("direction") or "").upper() == "BUY"
    loss = abs((tk[1] if buy else tk[0]) - float(sig["stop_loss"])) * ins["min_qty"]
    return (ins["min_qty"], loss) if loss else None


def _ensure_leverage(sym):
    if sym in _lev_done:
        return
    lev = str(conf().get("leverage") or 5)
    try:
        d = call("POST", "/v5/position/switch-isolated", {"category": "linear", "symbol": sym, "tradeMode": 1,
                                                           "buyLeverage": lev, "sellLeverage": lev}, signed=True)
        if d.get("retCode") not in (0, 110026):
            log.info("Bybit isolated margin not set per symbol (%s); the account's own margin mode is used.", d.get("retMsg"))
        d = call("POST", "/v5/position/set-leverage", {"category": "linear", "symbol": sym, "buyLeverage": lev, "sellLeverage": lev}, signed=True)
        if d.get("retCode") not in (0, 110043):
            log.warning("Bybit set-leverage %s: %s", sym, d.get("retMsg"))
    except Exception as e:
        log.warning("Bybit leverage setup failed (%s)", type(e).__name__)
    _lev_done.add(sym)


def place(sig, risk_usd, tag, who, dry_run=False):
    """Market order with the stop and target attached. Returns the Telegram/log text and the tracking record."""
    p, problem = plan(sig, risk_usd, tag)
    if p is None or problem:
        return f"NOT placed: {problem}.", None
    ins = instrument(p["sym"])
    side = "Buy" if p["buy"] else "Sell"
    body = {"category": "linear", "symbol": p["sym"], "side": side, "orderType": "Market", "qty": fmt(p["lots"], ins["step"]),
            "stopLoss": fmt(p["sl"], ins["tick"]), "takeProfit": fmt(p["tp"], ins["tick"]), "tpslMode": "Full",
            "slTriggerBy": "LastPrice", "tpTriggerBy": "LastPrice", "positionIdx": 0,
            "orderLinkId": f"sean-{tag}-{int(time.time() * 1000)}"[:36]}
    log.info("BYBIT ORDER REQUEST (%s): %s", who, json.dumps(body))
    if dry_run:
        return f"DRY RUN, not sent: {side.upper()} {body['qty']} {p['sym']} SL {body['stopLoss']} TP {body['takeProfit']} on {account_label()}", None
    _ensure_leverage(p["sym"])
    try:
        d = call("POST", "/v5/order/create", body, signed=True)
        if d.get("retCode") == 10001 and "position idx" in str(d.get("retMsg", "")).lower():   # account is in hedge mode
            body["positionIdx"] = 1 if p["buy"] else 2
            d = call("POST", "/v5/order/create", body, signed=True)
    except Exception as e:
        return f"NOT placed: Bybit not reachable ({type(e).__name__}).", None
    if d.get("retCode") != 0:
        return f"REJECTED by Bybit: {d.get('retMsg')} (code {d.get('retCode')})", None
    oid = (d.get("result") or {}).get("orderId")
    rec = {"sym": p["sym"], "buy": p["buy"], "sl": p["sl"], "tp": p["tp"], "tag": tag, "order": oid, "t": int(time.time() * 1000),
           "idx": body["positionIdx"]}
    return (f"PLACED on {account_label()}: {side.upper()} {body['qty']} {p['sym']} @ ~{p['price']:g} · SL {body['stopLoss']} · "
            f"TP {body['takeProfit']} · risk {p['risk_usd']:.2f} USD · {conf().get('leverage') or 5}x" + p["cut"].replace(" (cut", " · size cut").replace(")", "")), rec


# ── open positions and closes ────────────────────────────────────────────────
def position_size(sym, idx=0):
    d = call("GET", "/v5/position/list", {"category": "linear", "symbol": sym}, signed=True)
    total = 0.0
    for p in (d.get("result") or {}).get("list") or []:
        if idx in (1, 2) and int(p.get("positionIdx") or 0) != idx:
            continue
        total += float(p.get("size") or 0)
    return total


def check_closes(st, on_close):
    """For each Bybit trade we placed: when its position is gone, report how it closed."""
    trades = st.get("bybit_open") or {}
    if not trades or not has_keys():
        return
    by_sym = {}
    for key, r in list(trades.items()):
        by_sym.setdefault((r["sym"], r.get("idx", 0)), []).append(key)
    for (sym, idx), keys in by_sym.items():
        try:
            size = position_size(sym, idx)
        except Exception:
            continue
        if size > 0:
            continue
        try:
            d = call("GET", "/v5/position/closed-pnl", {"category": "linear", "symbol": sym, "limit": 20}, signed=True)
            rows = (d.get("result") or {}).get("list") or []
        except Exception:
            rows = []
        recs = [trades.pop(k) for k in keys]               # the whole position is flat: report it once
        r = recs[-1]
        mine = [x for x in rows if int(x.get("updatedTime") or 0) >= min(x_["t"] for x_ in recs)]
        pnl = sum(float(x.get("closedPnl") or 0) for x in mine)
        exit_px = float(mine[0].get("avgExitPrice") or 0) if mine else 0
        how = "closed"
        if exit_px:
            near = lambda a, b: abs(a - b) <= abs(r["tp"] - r["sl"]) * 0.15  # noqa: E731
            how = "TAKE PROFIT hit" if near(exit_px, r["tp"]) else ("stop loss hit" if near(exit_px, r["sl"]) else "closed")
        on_close(r, how + (f" ({len(recs)} trades)" if len(recs) > 1 else ""), pnl)
    st["bybit_open"] = trades
