"""Dashboard backtest of the gold SMC alerts (/smc-gold page, POST /api/smc-gold/backtest).

Same setups as smc_alert_live.py: OANDA XAU_USD M5, 4h and 8h swing pools (48 / 96 bars, swing 3 bars each side),
sweep + close back inside, displacement body >= 1.2 ATR14 within 10 bars, confirmed one bar later. A setup seen by
both pool sizes counts once. Every alert is a trade of its own (like the live record), not one at a time.

Scored like the resolver scores the live signals (= research/smc_sweep/model.py fills):
  entry  = limit at the FVG edge nearest price (sell: FVG bottom, buy: FVG top), else the OB edge
  SL     = sweep extreme +/- (0.1 x ATR + spread at the setup bar);  TP = rr x risk from the real fill
  order  = live from the next bar for 36 bars (3 h); filled when the BID high (sell) / ASK low (buy) reaches the level
           (at the bar open if it opened past it = the live "at market" case); cancelled if the target trades first
  exits  = sell: stop / target on the ASK, buy: on the BID; the fill bar only checks the stop; stop and target in one
           bar = stop; stop exits pay 0.05 slippage; time exit after 288 bars (24 h) at the close.
Never-filled ideas are not trades (reported as not_filled / cancelled)."""
from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd

from strategies.smc_sweep.engine import find_setups

POOLS = {48: "4h", 96: "8h"}
SW, D, DISP = 3, 10, 1.2
ORDER_BARS = 36
HOLD_BARS = 288
SLIP = 0.05
INSTRUMENT = "XAU_USD"


def _h1_up(bars: pd.DataFrame) -> np.ndarray:
    """+1 / -1 = the last COMPLETED H1 close above / below its EMA50, known at the close of each M5 bar."""
    t = bars["timestamp"]
    h1 = bars.set_index("timestamp")["close"].resample("1h", label="right", closed="right").last().dropna()
    ema = h1.ewm(span=50, adjust=False).mean()
    end = (t + pd.Timedelta(minutes=5)).values
    pos = np.searchsorted(h1.index.values, end, side="right") - 1
    out = np.zeros(len(bars), dtype=np.int8)
    ok = pos >= 0
    out[ok] = np.where(h1.values[pos[ok]] > ema.values[pos[ok]], 1, -1)
    return out


def setups(bars: pd.DataFrame, pools: str = "both") -> list[dict[str, Any]]:
    o, h, l, c = (bars[k].to_numpy(float) for k in ("open", "high", "low", "close"))
    use = {"4h": [48], "8h": [96]}.get(pools, [48, 96])
    found: dict[tuple[int, int], dict[str, Any]] = {}
    for N in use:
        for s in find_setups(o, h, l, c, SW, N, D, DISP, False):
            s["label"] = POOLS[N]
            key = (s["side"], s["dd"])               # one idea per displacement candle (two sweep bars or both
            old = found.get(key)                    # pool sizes can lead to the same move); keep the earliest
            if old is None or s["k"] < old["k"]:     # sweep (widest stop), the 8h label wins
                if old is not None and old["label"] == "8h":
                    s["label"] = "8h"
                found[key] = s
            elif s["label"] == "8h":
                old["label"] = "8h"
    return sorted(found.values(), key=lambda s: s["m"])


def simulate(bars: pd.DataFrame, sts: list[dict[str, Any]], *, rr: float, trend_only: bool,
             starting_balance: float, risk_per_trade: float) -> tuple[pd.DataFrame, dict[str, Any], list[dict[str, Any]]]:
    from strategies.nyorb.engine import compute_metrics  # noqa: PLC0415  (same dashboard metrics)

    n = len(bars)
    ts = bars["timestamp"]
    h, l = bars["high"].to_numpy(float), bars["low"].to_numpy(float)
    bo, bh, bl, bc = (bars[k].to_numpy(float) for k in ("bid_o", "bid_h", "bid_l", "bid_c"))
    ao, ah, al, ac = (bars[k].to_numpy(float) for k in ("ask_o", "ask_h", "ask_l", "ask_c"))
    spread = ac - bc
    trend = _h1_up(bars)
    raw: list[dict[str, Any]] = []
    not_filled = cancelled = skipped_trend = open_now = 0
    for s in sts:
        m, side = s["m"], s["side"]
        if m + 1 >= n:
            continue
        with_trend = bool(trend[m] == side)
        if trend_only and not with_trend:
            skipped_trend += 1
            continue
        buy = side == 1
        fvg = s["fvg"]
        P = (fvg[1] if buy else fvg[0]) if fvg else s["ob"]
        SL = s["ext"] - (0.1 * s["atr"] + spread[m]) if buy else s["ext"] + (0.1 * s["atr"] + spread[m])
        risk_plan = (P - SL) if buy else (SL - P)
        if risk_plan <= 0:
            continue
        tp_plan = P + rr * risk_plan if buy else P - rr * risk_plan
        f, fill, gone = -1, 0.0, False
        last = min(m + ORDER_BARS, n - 1)
        for j in range(m + 1, last + 1):
            if buy:
                if h[j] >= tp_plan and al[j] > P:
                    gone = True
                    break
                if al[j] <= P:
                    f, fill = j, min(P, ao[j])
                    break
            else:
                if l[j] <= tp_plan and bh[j] < P:
                    gone = True
                    break
                if bh[j] >= P:
                    f, fill = j, max(P, bo[j])
                    break
        if f < 0:
            if gone:
                cancelled += 1
            elif last == n - 1 and m + ORDER_BARS > n - 1:
                open_now += 1                              # order still live at the end of the data
            else:
                not_filled += 1
            continue
        risk = (fill - SL) if buy else (SL - fill)
        if risk <= 0:
            continue
        TP = fill + rr * risk if buy else fill - rr * risk
        market = (fill != P)
        if (buy and bl[f] <= SL) or ((not buy) and ah[f] >= SL):
            x, r, how, px = f, -1.0 - SLIP / risk, "stop_loss_hit", SL
        else:
            end = min(f + HOLD_BARS, n - 1)
            if buy:
                slh = np.flatnonzero(bl[f + 1:end + 1] <= SL)
                tph = np.flatnonzero(bh[f + 1:end + 1] >= TP)
            else:
                slh = np.flatnonzero(ah[f + 1:end + 1] >= SL)
                tph = np.flatnonzero(al[f + 1:end + 1] <= TP)
            a = int(slh[0]) if len(slh) else 10 ** 9
            b = int(tph[0]) if len(tph) else 10 ** 9
            if a == b == 10 ** 9:
                if end == n - 1 and f + HOLD_BARS > n - 1:
                    open_now += 1                          # still running at the end of the data
                    continue
                x = end
                px = bc[x] if buy else ac[x]
                r, how = ((px - fill) if buy else (fill - px)) / risk, "flat_at_time_exit"
            elif a <= b:
                x, r, how, px = f + 1 + a, -1.0 - SLIP / risk, "stop_loss_hit", SL
            else:
                x, r, how, px = f + 1 + b, rr, "take_profit_hit", TP
        missing = (0 if fvg else 1) + (0 if with_trend else 1)
        raw.append({"s": s, "m": m, "f": f, "x": x, "side": side, "fill": fill, "SL": SL, "TP": TP, "px": px,
                    "r": float(r), "how": how, "risk": risk, "market": market, "with_trend": with_trend,
                    "grade": "A" if missing == 0 else ("B" if missing == 1 else "C")})
    # equity in exit order (several ideas can be open at once, like the live record)
    raw.sort(key=lambda t: (t["x"], t["m"]))
    bal = float(starting_balance)
    peak, max_dd_pct = bal, 0.0
    trades: list[dict[str, Any]] = []
    for t in raw:
        risk_amount = bal * risk_per_trade
        pnl = risk_amount * t["r"]
        before = bal
        bal += pnl
        peak = max(peak, bal)
        max_dd_pct = max(max_dd_pct, (peak - bal) / peak * 100 if peak > 0 else 0)
        s = t["s"]
        trades.append({
            "timestamp": str(ts.iloc[t["m"]] + pd.Timedelta(minutes=5))[:19],
            "entry_timestamp": str(ts.iloc[t["f"]])[:19],
            "exit_timestamp": str(ts.iloc[t["x"]])[:19],
            "direction": "BUY" if t["side"] == 1 else "SELL",
            "entry_price": round(float(t["fill"]), 2), "exit_price": round(float(t["px"]), 2),
            "sl": round(float(t["SL"]), 2), "tp": round(float(t["TP"]), 2),
            "result": "WIN" if t["r"] > 0 else "LOSS",
            "exit_reason": t["how"],
            "R_multiple": round(t["r"], 4),
            "bars_held": int(t["x"] - t["f"]),
            "position_size": round(risk_amount / t["risk"], 4) if t["risk"] > 0 else 0.0,
            "pnl": round(pnl, 2),
            "equity_before": round(before, 2), "equity_after": round(bal, 2),
            "rsi": 0.0, "atr": round(float(s["atr"]), 2),
            "grade": t["grade"], "pool": s["label"], "entry_type": "market" if t["market"] else "limit",
            "with_trend": t["with_trend"], "fvg": bool(s["fvg"]),
        })
    tdf = pd.DataFrame(trades)
    metrics = compute_metrics(tdf, starting_balance)
    metrics.update({
        "setups": len(sts), "not_filled": int(not_filled), "cancelled_target_first": int(cancelled),
        "open_trades": int(open_now), "skipped_against_trend": int(skipped_trend),
        "max_drawdown_pct": round(float(max_dd_pct), 2), "starting_balance": float(starting_balance),
        "net_profit": round(float(bal) - float(starting_balance), 2),
        "return_pct": round((float(bal) / float(starting_balance) - 1) * 100, 2),
    })
    if not tdf.empty:
        for g in ("A", "B", "C"):
            sub = tdf[tdf["grade"] == g]
            metrics[f"grade_{g.lower()}_trades"] = int(len(sub))
            metrics[f"grade_{g.lower()}_net_r"] = round(float(sub["R_multiple"].sum()), 2) if len(sub) else 0.0
    curve = [{"trade": k + 1, "equity": float(t["equity_after"]), "ts": t["exit_timestamp"][:10]} for k, t in enumerate(trades)]
    return tdf, metrics, curve


def backtest(start_utc: pd.Timestamp, end_utc: pd.Timestamp, *, rr: float = 2.0, pools: str = "both",
             trend_only: bool = False, starting_balance: float = 5_000.0, risk_per_trade: float = 0.01):
    from strategies.orb_cfd.engine import fetch_m5  # noqa: PLC0415  (OANDA M5 mid + bid/ask, paged)

    s0, s1 = pd.Timestamp(start_utc), pd.Timestamp(end_utc)
    s0 = s0.tz_localize("UTC") if s0.tzinfo is None else s0
    s1 = s1.tz_localize("UTC") if s1.tzinfo is None else s1
    fetch_end = min(s1 + pd.Timedelta(days=2), pd.Timestamp.now(tz="UTC").floor("5min"))   # room for trades to finish
    bars = fetch_m5(INSTRUMENT, s0 - pd.Timedelta(days=4), fetch_end)                         # 4 days of warm-up
    cut = bars["timestamp"]
    sts = [s for s in setups(bars, pools) if s0 <= cut.iloc[s["m"]] < s1]
    return simulate(bars, sts, rr=rr, trend_only=trend_only, starting_balance=starting_balance,
                    risk_per_trade=risk_per_trade)
