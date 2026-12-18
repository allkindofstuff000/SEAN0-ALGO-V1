"""Opening-range breakout for CFDs (NASDAQ 100, WTI crude) on OANDA M5 bid/ask.

Rules (research/scalp, 1-year M5 search 2026-12-01, picked on Dec-Jul, checked on Aug-Nov):
  NAS  range 09:30-10:30 New York, entries until 13:30 NY, stop = far side of the range, target 1R, flat 15:30 NY
  OIL  range 03:00-04:00 New York (London open), entries until 07:00 NY, stop = middle of the range,
       target 2R, flat 09:00 NY
  - Range = high/low of the M5 mid bars inside the window (New York clock, DST-correct).
  - Signal = the FIRST M5 close of the day beyond the range (either side). One trade per day.
  - Entry at the next bar's open: BUY at the ask, SELL at the bid (+ slippage). Stop/target are
    checked on the side the position closes on (BUY -> bid, SELL -> ask). Stop first when both are
    inside one bar. Still open at the flat time -> closed at that bar's close.
"""
from __future__ import annotations

import datetime as dt
import os
import time
from typing import Any

import numpy as np
import pandas as pd
import requests

NY = "America/New_York"

MARKETS: dict[str, dict[str, Any]] = {
    "NAS": {"instrument": "NAS100_USD", "display": "NAS100", "name": "NASDAQ 100", "tag": "orb-nas",
            "open": (9, 30), "range_min": 60, "entry_hours": 4, "flat_hours": 6, "stop": "far", "tp_r": 1.0,
            "slip": 0.5, "decimals": 1},
    "OIL": {"instrument": "WTICO_USD", "display": "USOIL", "name": "WTI Crude Oil", "tag": "orb-oil",
            "open": (3, 0), "range_min": 60, "entry_hours": 4, "flat_hours": 6, "stop": "mid", "tp_r": 2.0,
            "slip": 0.01, "decimals": 3},
}


def market(key: str) -> dict[str, Any]:
    k = (key or "").strip().upper()
    if k not in MARKETS:
        raise KeyError(k)
    return {**MARKETS[k], "key": k}


# ── data ──────────────────────────────────────────────────────────────────
def _base_url() -> str:
    url = os.getenv("OANDA_API_URL", "").strip().rstrip("/")
    if url:
        return url[:-3] if url.endswith("/v3") else url
    env = os.getenv("OANDA_ENV", "practice").strip().lower()
    return "https://api-fxtrade.oanda.com" if env in ("live", "trade", "fxtrade") else "https://api-fxpractice.oanda.com"


def fetch_m5(instrument: str, start_utc: pd.Timestamp, end_utc: pd.Timestamp) -> pd.DataFrame:
    """OANDA M5 mid + bid/ask candles (complete only), paged in 15-day windows."""
    key = os.getenv("OANDA_API_KEY", "").strip()
    if not key:
        raise RuntimeError("OANDA_API_KEY is not set")
    url = f"{_base_url()}/v3/instruments/{instrument}/candles"
    hdr = {"Authorization": f"Bearer {key}", "Accept-Datetime-Format": "RFC3339"}
    rows: list[dict[str, Any]] = []
    cur = pd.Timestamp(start_utc)
    end = pd.Timestamp(end_utc)
    while cur < end:
        nxt = min(cur + pd.Timedelta(days=15), end)
        last_err = None
        for _ in range(4):
            try:
                r = requests.get(url, headers=hdr, timeout=30, params={
                    "granularity": "M5", "price": "MBA", "from": cur.isoformat(), "to": nxt.isoformat()})
                if r.status_code == 400:      # empty/odd window (weekend) - skip it
                    break
                r.raise_for_status()
                for c in r.json().get("candles", []):
                    if not c.get("complete"):
                        continue
                    m, b, a = c["mid"], c["bid"], c["ask"]
                    rows.append({"timestamp": c["time"], "open": float(m["o"]), "high": float(m["h"]),
                                 "low": float(m["l"]), "close": float(m["c"]),
                                 "bid_o": float(b["o"]), "bid_h": float(b["h"]), "bid_l": float(b["l"]), "bid_c": float(b["c"]),
                                 "ask_o": float(a["o"]), "ask_h": float(a["h"]), "ask_l": float(a["l"]), "ask_c": float(a["c"])})
                last_err = None
                break
            except Exception as e:  # noqa: BLE001
                last_err = e
        if last_err is not None:
            raise RuntimeError(f"OANDA fetch failed for {instrument} {cur} -> {nxt}: {last_err}")
        cur = nxt
    df = pd.DataFrame(rows)
    if df.empty:
        raise RuntimeError(f"no OANDA candles for {instrument}")
    df["timestamp"] = pd.to_datetime(df["timestamp"], utc=True)
    return df.sort_values("timestamp").drop_duplicates("timestamp").reset_index(drop=True)


def _hdr() -> dict[str, str]:
    key = os.getenv("OANDA_API_KEY", "").strip()
    if not key:
        raise RuntimeError("OANDA_API_KEY is not set")
    return {"Authorization": f"Bearer {key}", "Accept-Datetime-Format": "RFC3339"}


def fetch_recent_m5(instrument: str, count: int = 300, include_forming: bool = False) -> pd.DataFrame:
    """The newest `count` M5 candles, mid + bid/ask. Live bot + resolver feed.
    Complete candles only, unless include_forming (the resolver: a TP / SL touch inside the
    still-forming candle is real and is scored at once instead of after the candle closes)."""
    # OANDA practice answers 504 / drops the connection in bad spells (about half the calls on 11 Dec
    # 13:00-13:20 UTC). One fetch per 30 s poll meant a whole bad 5-min spell after the breakout bar could
    # mark the day "missed". Two quick retries on 5xx / connection errors.
    for attempt in range(3):
        try:
            r = requests.get(f"{_base_url()}/v3/instruments/{instrument}/candles", headers=_hdr(), timeout=20,
                             params={"granularity": "M5", "price": "MBA", "count": int(count)})
            if r.status_code >= 500 and attempt < 2:
                time.sleep(2)
                continue
            r.raise_for_status()
            break
        except (requests.ConnectionError, requests.Timeout):
            if attempt == 2:
                raise
            time.sleep(2)
    rows = []
    for c in r.json().get("candles", []):
        if not c.get("complete") and not include_forming:
            continue
        m, b, a = c["mid"], c["bid"], c["ask"]
        rows.append({"timestamp": c["time"], "open": float(m["o"]), "high": float(m["h"]), "low": float(m["l"]),
                     "close": float(m["c"]), "bid_c": float(b["c"]), "ask_c": float(a["c"])})
    df = pd.DataFrame(rows)
    if df.empty:
        raise RuntimeError(f"no OANDA candles for {instrument}")
    df["timestamp"] = pd.to_datetime(df["timestamp"], utc=True)
    return df.sort_values("timestamp").drop_duplicates("timestamp").reset_index(drop=True)


def fetch_quote(instrument: str) -> dict[str, Any]:
    """Live bid / ask / mid from the newest S5 candle (no account id needed)."""
    r = requests.get(f"{_base_url()}/v3/instruments/{instrument}/candles", headers=_hdr(), timeout=10,
                     params={"granularity": "S5", "price": "BA", "count": 2})
    r.raise_for_status()
    cs = r.json().get("candles", [])
    if not cs:
        raise RuntimeError(f"no OANDA quote for {instrument}")
    c = cs[-1]
    bid, ask = float(c["bid"]["c"]), float(c["ask"]["c"])
    return {"bid": bid, "ask": ask, "price": (bid + ask) / 2, "time": c["time"]}


# ── signals ───────────────────────────────────────────────────────────────
def signals(bars: pd.DataFrame, mk: dict[str, Any], *, range_min: int | None = None, stop: str | None = None,
            long_only: bool = False) -> list[dict[str, Any]]:
    """First M5 close beyond the opening range, per New York day."""
    rmin = int(range_min or mk["range_min"])
    stop = stop or mk["stop"]
    ny = bars["timestamp"].dt.tz_convert(NY)
    mins = (ny.dt.hour * 60 + ny.dt.minute).to_numpy()
    day = ny.dt.date.to_numpy()
    o_min = mk["open"][0] * 60 + mk["open"][1]
    r_end, last_entry, flat = o_min + rmin, o_min + mk["entry_hours"] * 60, o_min + mk["flat_hours"] * 60
    hi_all, lo_all, cl = bars["high"].to_numpy(), bars["low"].to_numpy(), bars["close"].to_numpy()
    out: list[dict[str, Any]] = []
    idx_by_day = pd.Series(np.arange(len(bars))).groupby(day)
    for d, ix in idx_by_day:
        ix = ix.to_numpy()
        m = mins[ix]
        in_rng = ix[(m >= o_min) & (m < r_end)]
        if len(in_rng) < (rmin // 5) * 0.8:
            continue
        rh, rl = float(hi_all[in_rng].max()), float(lo_all[in_rng].min())
        if rh <= rl:
            continue
        watch = ix[(m >= r_end) & (m < last_entry)]
        before_flat = ix[m < flat]
        exit_by = int(before_flat[-1]) if len(before_flat) else int(ix[-1])
        for i in watch:
            side = "BUY" if cl[i] > rh else ("SELL" if cl[i] < rl else None)
            if side is None:
                continue
            if side == "SELL" and long_only:
                break                                   # first breakout was a sell: no trade today
            mid = (rh + rl) / 2
            sl = mid if stop == "mid" else (rl if side == "BUY" else rh)
            flat_ts = pd.Timestamp(dt.datetime.combine(d, dt.time(flat // 60, flat % 60)), tz=NY).tz_convert("UTC")
            out.append({"i": int(i), "timestamp": bars["timestamp"].iloc[i], "dir": side, "range_high": rh,
                        "range_low": rl, "sl": sl, "exit_by": exit_by, "flat_at": flat_ts})
            break
    return out


# ── simulation ────────────────────────────────────────────────────────────
def simulate(bars: pd.DataFrame, sigs: list[dict[str, Any]], mk: dict[str, Any], *, tp_r: float,
             starting_balance: float, risk_per_trade: float) -> tuple[pd.DataFrame, dict[str, Any], list[dict[str, Any]]]:
    from strategies.nyorb.engine import compute_metrics  # noqa: PLC0415  (same dashboard metrics)

    n = len(bars)
    A = {k: bars[k].to_numpy() for k in ("bid_o", "bid_h", "bid_l", "bid_c", "ask_o", "ask_h", "ask_l", "ask_c")}
    ts = bars["timestamp"]
    slip = float(mk["slip"])
    dec = int(mk["decimals"])
    bal = float(starting_balance)
    trades: list[dict[str, Any]] = []
    peak = bal
    max_dd_pct = 0.0
    open_trades = 0
    for s in sigs:
        i = s["i"]
        if i + 1 >= n:
            continue
        buy = s["dir"] == "BUY"
        entry = A["ask_o"][i + 1] + slip if buy else A["bid_o"][i + 1] - slip
        sl = float(s["sl"])
        risk = entry - sl if buy else sl - entry
        if risk <= 0:                                   # gapped through the stop before entry
            continue
        tp = entry + tp_r * risk if buy else entry - tp_r * risk
        last = min(n - 1, int(s["exit_by"]))
        if last < i + 1:
            continue
        exit_p, exit_j, reason = None, last, "flat_at_time_exit"
        for j in range(i + 1, last + 1):
            if buy:
                hit_sl, hit_tp = A["bid_l"][j] <= sl, A["bid_h"][j] >= tp
            else:
                hit_sl, hit_tp = A["ask_h"][j] >= sl, A["ask_l"][j] <= tp
            if hit_sl:
                exit_p, exit_j, reason = sl - (slip if buy else -slip), j, "stop_loss_hit"
                break
            if hit_tp:
                exit_p, exit_j, reason = tp, j, "take_profit_hit"
                break
        if exit_p is None:
            if last == n - 1 and ts.iloc[last] < s["flat_at"] - pd.Timedelta(minutes=5):   # today's trade, still running
                open_trades += 1
                continue
            exit_p = A["bid_c"][last] if buy else A["ask_c"][last]
        risk_amount = bal * risk_per_trade
        size = risk_amount / risk
        pnl = (exit_p - entry) * size if buy else (entry - exit_p) * size
        before = bal
        bal += pnl
        peak = max(peak, bal)
        max_dd_pct = max(max_dd_pct, (peak - bal) / peak * 100 if peak > 0 else 0)
        trades.append({
            "timestamp": str(s["timestamp"])[:19],
            "entry_timestamp": str(ts.iloc[i + 1])[:19],
            "exit_timestamp": str(ts.iloc[exit_j])[:19],
            "direction": s["dir"],
            "entry_price": round(float(entry), dec), "exit_price": round(float(exit_p), dec),
            "sl": round(sl, dec), "tp": round(float(tp), dec),
            "range_high": round(float(s["range_high"]), dec), "range_low": round(float(s["range_low"]), dec),
            "result": "WIN" if pnl > 0 else "LOSS",
            "exit_reason": reason,
            "R_multiple": round(pnl / risk_amount, 4) if risk_amount > 0 else 0.0,
            "position_size": round(size, 4),
            "pnl": round(pnl, 2),
            "equity_before": round(before, 2), "equity_after": round(bal, 2),
            "rsi": 0.0, "atr": round(float(s["range_high"]) - float(s["range_low"]), dec),
        })
    tdf = pd.DataFrame(trades)
    metrics = compute_metrics(tdf, starting_balance)
    metrics["open_trades"] = int(open_trades)
    metrics["max_drawdown_pct"] = round(float(max_dd_pct), 2)
    metrics["starting_balance"] = float(starting_balance)
    metrics["net_profit"] = round(float(bal) - float(starting_balance), 2)
    metrics["return_pct"] = round((float(bal) / float(starting_balance) - 1) * 100, 2)
    curve = [{"trade": k + 1, "equity": float(t["equity_after"]), "ts": t["exit_timestamp"][:10]} for k, t in enumerate(trades)]
    return tdf, metrics, curve


def backtest(key: str, start_utc: pd.Timestamp, end_utc: pd.Timestamp, *, tp_r: float | None = None,
             range_min: int | None = None, stop: str | None = None, long_only: bool = False,
             starting_balance: float = 5_000.0, risk_per_trade: float = 0.05):
    mk = market(key)
    s0 = pd.Timestamp(start_utc)
    s1 = pd.Timestamp(end_utc)
    s0 = s0.tz_localize("UTC") if s0.tzinfo is None else s0
    s1 = s1.tz_localize("UTC") if s1.tzinfo is None else s1
    bars = fetch_m5(mk["instrument"], s0 - pd.Timedelta(days=1), s1)
    sigs = [s for s in signals(bars, mk, range_min=range_min, stop=stop, long_only=long_only) if s0 <= s["timestamp"] < s1]
    return simulate(bars, sigs, mk, tp_r=float(tp_r if tp_r is not None else mk["tp_r"]),
                    starting_balance=starting_balance, risk_per_trade=risk_per_trade)
