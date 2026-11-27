"""SEAN ALGO trade report, formula 3 + 4: SMC (structure, liquidity, FVG, premium/discount) for the
reading and the plan, STATISTICS (similar past situations in MT5 history) for the probability, and the
bot's own record as one line. Prints a 2-page A4 PDF.

  python smc_stats_report.py --strategy macd-gold
  python smc_stats_report.py --strategy rsi-btc --direction BUY --entry 60200 --sl 60000 --tp 60400
"""
import argparse
import datetime as dt
import json
import math
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.lib.pagesizes import A4  # noqa: E402
from reportlab.lib.units import mm  # noqa: E402
from reportlab.pdfgen import canvas  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_report as base  # noqa: E402  (data helpers, fonts, signal history)
from make_report import BD, INK, LIGHT, MID, ROOT, STRATS, UTC, atr, bars, ema, mark, macd_hist, mt5, swings, text, ts, wrap  # noqa: E402

STAT_TF = {"H1": ("H1", 24, 12000), "M5": ("M5", 48, 60000)}      # timeframe, max hold bars, history bars
CHART_TF = {"H1": "H1", "M5": "M15"}


# ── SMC reading ──────────────────────────────────────────────────────────────
def smc(df, k=3):
    """Swings, last BOS / CHoCH, liquidity pools, FVGs, dealing range. df is closed bars, oldest first."""
    df = df.reset_index(drop=True)
    hi, lo = swings(df, k)
    h, l, c = df["high"].to_numpy(), df["low"].to_numpy(), df["close"].to_numpy()
    # break of structure: walk forward, remember the latest swing high/low that a close broke
    events, trend = [], 0
    last_h = last_l = None
    pts = sorted([(i, "H") for i in hi] + [(i, "L") for i in lo])
    j = 0
    for i in range(len(df)):
        while j < len(pts) and pts[j][0] + k <= i:            # a swing is confirmed k bars later
            if pts[j][1] == "H":
                last_h = pts[j][0]
            else:
                last_l = pts[j][0]
            j += 1
        if last_h is not None and c[i] > h[last_h] and (not events or events[-1][2] != last_h):
            events.append((i, "BOS" if trend >= 0 else "CHoCH", last_h, "up", h[last_h]))
            trend = 1
            last_h = None
        elif last_l is not None and c[i] < l[last_l] and (not events or events[-1][2] != last_l):
            events.append((i, "BOS" if trend <= 0 else "CHoCH", last_l, "down", l[last_l]))
            trend = -1
            last_l = None
    # liquidity: untaken swing highs (buy-side) and lows (sell-side)
    bsl = [(i, h[i]) for i in hi if not (h[i + 1:] > h[i]).any()]
    ssl = [(i, l[i]) for i in lo if not (l[i + 1:] < l[i]).any()]
    # sweeps in the last 12 bars: wick beyond a prior swing, close back inside
    sweeps = []
    for i in range(max(k, len(df) - 12), len(df)):
        for s in hi:
            if s < i - 2 and h[i] > h[s] and c[i] < h[s] and not (h[s + 1:i] > h[s]).any():
                sweeps.append((i, "high", h[s]))
        for s in lo:
            if s < i - 2 and l[i] < l[s] and c[i] > l[s] and not (l[s + 1:i] < l[s]).any():
                sweeps.append((i, "low", l[s]))
    # fair value gaps not yet filled
    fvgs = []
    for i in range(2, len(df)):
        if l[i] > h[i - 2] and not (l[i + 1:] <= h[i - 2]).any():
            fvgs.append((i - 1, "bull", h[i - 2], l[i]))
        if h[i] < l[i - 2] and not (h[i + 1:] >= l[i - 2]).any():
            fvgs.append((i - 1, "bear", h[i], l[i - 2]))
    rng_hi, rng_lo = h[-80:].max(), l[-80:].min()
    return {"df": df, "hi": hi, "lo": lo, "events": events, "trend": trend, "bsl": bsl, "ssl": ssl,
            "sweeps": sweeps, "fvgs": fvgs[-8:], "range": (rng_lo, rng_hi)}


def bias_of(df, k):
    s = smc(df, k)
    last = s["events"][-1] if s["events"] else None
    return ("BULLISH" if s["trend"] > 0 else "BEARISH" if s["trend"] < 0 else "NEUTRAL"), last


def smc_checklist(sym, direction, entry, sl, tp, now_px, a1, tf):
    sell = direction == "SELL"
    want = "BEARISH" if sell else "BULLISH"
    d1b, _ = bias_of(bars(sym, "D1", 120).iloc[:-1], 2)
    h4b, _ = bias_of(bars(sym, "H4", 300).iloc[:-1], 2)
    work_tf = "H1" if tf == "H1" else "M15"
    s = smc(bars(sym, work_tf, 240).iloc[:-1], 3)
    df = s["df"]
    last = s["events"][-1] if s["events"] else None
    lo, hi = s["range"]
    pos = (now_px - lo) / (hi - lo) if hi > lo else 0.5
    swept = [x for x in s["sweeps"] if (x[1] == "high") == sell]
    fvg_dir = [f for f in s["fvgs"] if (f[1] == "bear") == sell]
    near_fvg = [f for f in fvg_dir if (f[2] - a1 <= now_px <= f[3] + a1)]
    pools_to_target = [p for _, p in (s["ssl"] if sell else s["bsl"]) if (tp <= p < now_px if sell else now_px < p <= tp)]
    guard = [p for _, p in (s["bsl"] if sell else s["ssl"]) if (now_px < p < sl if sell else sl < p < now_px)]
    hrs = dt.datetime.now(UTC).hour + dt.datetime.now(UTC).minute / 60
    kill = 7 <= hrs < 10 or 12 <= hrs < 15
    wd = dt.datetime.now(UTC).weekday()
    to_close = 22 - hrs if wd == 4 else None

    def bias_mark(b):
        return "PASS" if b == want else "MIXED" if b == "NEUTRAL" else "FAIL"
    disp = (df["close"] - df["open"]).abs().to_numpy()[-12:] > 1.5 * a1
    disp_dir = [(df["close"].iloc[-12 + i] < df["open"].iloc[-12 + i]) == sell for i in range(12) if disp[i]]
    items = [
        ("Daily bias", f"Daily order flow is {d1b.lower()}", bias_mark(d1b)),
        ("4-hour bias", f"4H order flow is {h4b.lower()}", bias_mark(h4b)),
        (f"{work_tf} structure", (f"Last break: {last[1]} {last[3]} through {last[4]:.2f}" if last else "No clear break yet"),
         "PASS" if last and (last[3] == "down") == sell else "FAIL" if last else "MIXED"),
        ("Liquidity sweep", (f"{'Buy' if sell else 'Sell'}-side liquidity taken at {swept[-1][2]:.2f} and price closed back"
                             if swept else f"No recent sweep of {'highs' if sell else 'lows'} before the move"), "PASS" if swept else "MIXED"),
        ("Displacement", "Strong candle(s) in the trade's direction in the last 12 bars" if any(disp_dir) else
         "No strong push in the trade's direction yet", "PASS" if any(disp_dir) else "MIXED"),
        ("Premium / discount", f"Price at {pos * 100:.0f}% of the range {lo:.2f}-{hi:.2f} ({'premium' if pos > 0.5 else 'discount'})",
         "PASS" if (pos > 0.5) == sell else "FAIL"),
        ("Fair value gap", (f"{'Bearish' if sell else 'Bullish'} FVG {near_fvg[-1][2]:.2f}-{near_fvg[-1][3]:.2f} near price"
                            if near_fvg else "No open FVG in the trade's direction near price"), "PASS" if near_fvg else "MIXED"),
        ("Draw on liquidity", (f"{len(pools_to_target)} liquidity pool(s) between price and target, first at {pools_to_target[0 if sell else -1]:.2f}"
                               if pools_to_target else "No resting liquidity before the target"), "PASS" if pools_to_target else "MIXED"),
        ("Stop protection", ("Stop sits beyond the swing that protects the idea" if not guard else
                             f"{len(guard)} untaken swing(s) between price and stop: a sweep there can hit you first"), "PASS" if not guard else "FAIL"),
        ("Kill zone", "Inside London (07-10 UTC) or New York (12-15 UTC) kill zone" if kill else "Outside the kill zones", "PASS" if kill else "MIXED"),
        ("Weekend risk", (f"Weekend close in {to_close:.1f} h" if to_close is not None else "No weekend close close by"),
         "FAIL" if to_close is not None and to_close < 6 else "MIXED" if to_close is not None and to_close < 24 else "PASS"),
    ]
    return items, s, {"d1": d1b, "h4": h4b, "pos": pos, "range": (lo, hi), "work_tf": work_tf}


# ── statistics: similar past situations ──────────────────────────────────────
def similar_stats(sym, tf, direction, sl_atr, tp_atr, hold, nbars):
    df = bars(sym, tf, nbars)
    c, h, l = df["close"].to_numpy(), df["high"].to_numpy(), df["low"].to_numpy()
    a = atr(df).to_numpy()
    e50, e200 = ema(df["close"], 50).to_numpy(), ema(df["close"], 200).to_numpy()
    hist, _ = macd_hist(df["close"])
    hist = hist.to_numpy()
    hour = df["t"].dt.hour.to_numpy()
    sess = np.select([hour < 7, hour < 12, hour < 17, hour < 21], [0, 1, 2, 3], 4)
    i0 = len(df) - 2                                   # last closed bar = "now"
    feat = {"side200": c > e200, "hist_pos": hist > 0, "hist_up": np.r_[np.zeros(3, bool), hist[3:] > hist[:-3]],
            "dist50": (c - e50) / np.where(a > 0, a, np.nan), "sess": sess}
    sell = direction == "SELL"

    def outcome(idx):
        wins = losses = timeouts = 0
        for i in idx:
            e = c[i]
            s_, t_ = (e + sl_atr * a[i], e - tp_atr * a[i]) if sell else (e - sl_atr * a[i], e + tp_atr * a[i])
            res = None
            for j in range(i + 1, min(i + 1 + hold, len(df))):
                hit_sl = h[j] >= s_ if sell else l[j] <= s_
                hit_tp = l[j] <= t_ if sell else h[j] >= t_
                if hit_sl:
                    res = "L"
                    break
                if hit_tp:
                    res = "W"
                    break
            if res == "W":
                wins += 1
            elif res == "L":
                losses += 1
            else:
                timeouts += 1
        return wins, losses, timeouts
    valid = np.arange(250, len(df) - hold - 1)
    base_mask = np.ones(len(valid), bool)
    filters = [("same side of EMA200", feat["side200"][valid] == feat["side200"][i0]),
               ("same MACD side", feat["hist_pos"][valid] == feat["hist_pos"][i0]),
               ("same MACD slope", feat["hist_up"][valid] == feat["hist_up"][i0]),
               ("similar distance to EMA50", np.abs(feat["dist50"][valid] - feat["dist50"][i0]) <= 0.75),
               ("same session", feat["sess"][valid] == feat["sess"][i0])]
    used, mask = [], base_mask.copy()
    for name, m in filters:
        if (mask & m).sum() >= 60:
            mask &= m
            used.append(name)
    idx = valid[mask]
    if len(idx) > 1500:                                    # keep it quick, take an even spread
        idx = idx[np.linspace(0, len(idx) - 1, 1500).astype(int)]
    w, lo_, to = outcome(idx)
    bw, bl, bt = outcome(valid[np.linspace(0, len(valid) - 1, min(1500, len(valid))).astype(int)])
    n = w + lo_
    p = (w + 1) / (n + 2) if n else 0.0
    z = 1.645
    if n:
        ph = w / n
        centre = (ph + z * z / (2 * n)) / (1 + z * z / n)
        half = z * math.sqrt(ph * (1 - ph) / n + z * z / (4 * n * n)) / (1 + z * z / n)
        band = (max(0, centre - half), min(1, centre + half))
    else:
        band = (0, 0)
    years = (df["t"].iloc[-1] - df["t"].iloc[250]).days / 365.25
    return {"n": n, "wins": w, "losses": lo_, "timeouts": to, "p": p, "band": band, "used": used,
            "base_p": (bw + 1) / (bw + bl + 2) if bw + bl else 0.0, "base_n": bw + bl, "years": years, "tf": tf,
            "dist50": feat["dist50"][i0]}


# ── chart ────────────────────────────────────────────────────────────────────
def draw_smc_chart(path, s, sym, tf, direction, entry, sl, tp, now_px, pos_entry):
    df = s["df"].iloc[-90:].reset_index(drop=True)
    off = len(s["df"]) - len(df)
    fig, ax = plt.subplots(figsize=(11.2, 6.6), dpi=170)
    fig.patch.set_facecolor("white")
    ax.set_facecolor("white")
    for i, r in df.iterrows():
        up = r.close >= r.open
        ax.vlines(i, r.low, r.high, color="#111111", linewidth=0.8, zorder=3)
        ax.add_patch(plt.Rectangle((i - 0.32, min(r.open, r.close)), 0.64, max(abs(r.close - r.open), 1e-9),
                                   facecolor="white" if up else "#111111", edgecolor="#111111", linewidth=0.8, zorder=4))
    right = len(df) + 14
    for (i, kind, a_, b_) in s["fvgs"]:
        x = i - off
        if x < 0:
            continue
        ax.add_patch(plt.Rectangle((x, a_), right - x, b_ - a_, facecolor="#000000", alpha=0.07, zorder=1))
        ax.text(right - 0.5, (a_ + b_) / 2, "FVG", fontsize=6.5, color="#555555", ha="right", va="center")
    for (i, name, src, way, lvl) in s["events"][-4:]:
        x0, x1 = src - off, i - off
        if x1 < 0:
            continue
        ax.hlines(lvl, max(x0, 0), x1, colors="#333333", linewidth=0.9, linestyles="-")
        ax.text((max(x0, 0) + x1) / 2, lvl, name, fontsize=7, fontweight="bold", ha="center",
                va="bottom" if way == "up" else "top", color="#111111")
    for lst, lab, va in ((s["bsl"], "BSL", "bottom"), (s["ssl"], "SSL", "top")):
        for i, p in lst[-3:]:
            x = i - off
            if x < 0:
                continue
            ax.hlines(p, x, right, colors="#888888", linewidth=0.8, linestyles=(0, (1, 2)))
            ax.text(right - 0.5, p, lab, fontsize=6.5, color="#555555", ha="right", va=va)
    for i, side, p in s["sweeps"][-3:]:
        x = i - off
        y = df["high"][x] if side == "high" else df["low"][x]
        ax.annotate("SWEEP", (x, y), xytext=(0, 10 if side == "high" else -10), textcoords="offset points", ha="center",
                    va="bottom" if side == "high" else "top", fontsize=7, fontweight="bold", color="#111111",
                    arrowprops=dict(arrowstyle="-", color="#111111", lw=0.7))
    lo, hi = s["range"]
    eq = (lo + hi) / 2
    ax.hlines(eq, 0, right, colors="#bbbbbb", linewidth=0.8, linestyles="--")
    ax.text(0.5, eq, "EQ 50%", fontsize=6.5, color="#777777", va="bottom")
    ax.text(0.5, hi, "PREMIUM", fontsize=6.5, color="#777777", va="top")
    ax.text(0.5, lo, "DISCOUNT", fontsize=6.5, color="#777777", va="bottom")

    def level(y, t_, style="-", col="#111111"):
        ax.hlines(y, len(df) - 30, right, colors=col, linestyles=style, linewidth=1.1, zorder=5)
        ax.text(right + 0.5, y, f"{t_}  {y:.2f}", va="center", ha="left", fontsize=8, fontweight="bold", color=col,
                bbox=dict(boxstyle="square,pad=0.25", facecolor="white", edgecolor=col, linewidth=0.7))
    level(sl, "SL")
    level(tp, "TP")
    level(entry, "ENTRY", "--", "#555555")
    if pos_entry and abs(pos_entry - entry) > 1e-6:
        level(pos_entry, "YOUR ENTRY", ":", "#555555")
    ax.hlines(now_px, 0, right, colors="#999999", linestyles=":", linewidth=0.8)
    ticks = list(range(0, len(df), 12))
    ax.set_xticks(ticks)
    ax.set_xticklabels([df["t"][i].astimezone(BD).strftime("%d %b %H:%M") for i in ticks], fontsize=7, color="#333333")
    ax.tick_params(axis="y", labelsize=7, colors="#333333")
    ax.set_xlim(-2, right + 12)
    for sp in ("top", "right"):
        ax.spines[sp].set_visible(False)
    for sp in ("left", "bottom"):
        ax.spines[sp].set_color("#999999")
    ax.grid(axis="y", color="#f0f0f0", linewidth=0.6)
    ax.set_title(f"{sym}  ·  {tf}  ·  {direction}  ·  SMC map  ·  times in BD (UTC+6)", loc="left", fontsize=9.5, fontweight="bold")
    fig.tight_layout()
    fig.savefig(path, facecolor="white")
    plt.close(fig)


# ── PDF ──────────────────────────────────────────────────────────────────────
def build(out, t, items, stats, hist, verdict, chart, plan, ctx):
    W, H = A4
    cv = canvas.Canvas(str(out), pagesize=A4)
    cv.setTitle(f"SEAN ALGO trade report {t['label']} {t['direction']}")
    L, R = 16 * mm, W - 16 * mm
    y = H - 18 * mm
    text(cv, L, y, "SEAN ALGO  ·  TRADE REPORT", "UIB", 15)
    text(cv, R - 62 * mm, y, t["made"], "UI", 8.5, MID)
    y -= 6 * mm
    text(cv, L, y, f"{t['label']}  ·  {t['direction']}  ·  {t['symbol']}  ·  signal {t['signal_bd']} BD  ·  formula: SMC + statistics", "UI", 9.5, MID)
    y -= 4 * mm
    cv.setStrokeColor(INK)
    cv.setLineWidth(1.2)
    cv.line(L, y, R, y)
    y -= 8 * mm
    card = [("Entry", f"{t['entry']:.2f}"), ("Stop loss", f"{t['sl']:.2f}"), ("Take profit", f"{t['tp']:.2f}"),
            ("Price now", f"{t['now']:.2f}"), ("Reward : risk now", f"1 : {t['rr_now']:.1f}"), ("Hold", t["hold"])]
    if t.get("pos"):
        card.insert(3, ("Your position", t["pos"]))
    yy = y
    for k, v in card:
        text(cv, L, yy, k, "UI", 9, MID)
        text(cv, L + 34 * mm, yy, v, "MONOB", 9.5)
        yy -= 5.2 * mm
    bx = L + 90 * mm
    top, bottom = y + 4 * mm, y - 36 * mm
    cv.setLineWidth(1.0)
    cv.rect(bx, bottom, R - bx, top - bottom, stroke=1, fill=0)
    text(cv, bx + 5 * mm, y - 1 * mm, "MEASURED PROBABILITY (TARGET FIRST)", "UIB", 8.5, MID)
    text(cv, bx + 5 * mm, y - 15 * mm, f"{stats['p'] * 100:.0f}%", "UIB", 30)
    text(cv, bx + 5 * mm, y - 21 * mm, f"likely range {stats['band'][0] * 100:.0f}-{stats['band'][1] * 100:.0f}%", "UI", 8, MID)
    text(cv, bx + 40 * mm, y - 8 * mm, f"Break-even win rate  {t['be'] * 100:.0f}%", "UI", 8.5)
    text(cv, bx + 40 * mm, y - 13 * mm, f"SMC checklist  {verdict['smc_pass']}/{len(items)} pass", "UI", 8.5)
    text(cv, bx + 40 * mm, y - 18 * mm, f"If target hit  {t['win_usd']}", "UI", 8.5)
    text(cv, bx + 40 * mm, y - 23 * mm, f"If stop hit  {t['loss_usd']}", "UI", 8.5)
    cv.setFillColor(INK)
    cv.rect(bx + 5 * mm, bottom + 3 * mm, R - bx - 10 * mm, 7 * mm, fill=1, stroke=0)
    text(cv, bx + 8 * mm, bottom + 5.2 * mm, f"VERDICT:  {verdict['word']}", "UIB", 10, colors.white)
    y = min(yy, bottom) - 6 * mm
    text(cv, L, y, "SMC CHECKLIST", "UIB", 11)
    text(cv, L + 33 * mm, y, f"for a {t['direction']}: PASS helps the trade, FAIL works against it, MIXED is unclear", "UI", 8, MID)
    y -= 6 * mm
    for i, (name, detail, m) in enumerate(items, 1):
        mark(cv, L, y, m)
        text(cv, L + 18 * mm, y, f"{i:>2}. {name}", "UIB", 9)
        wrap(cv, L + 58 * mm, y, detail, R - L - 58 * mm, "UI", 8.5, 10)
        cv.setStrokeColor(LIGHT)
        cv.setLineWidth(0.5)
        cv.line(L, y - 4, R, y - 4)
        y -= 7 * mm
    y -= 3 * mm
    text(cv, L, y, "STATISTICS  ·  SIMILAR PAST SITUATIONS", "UIB", 11)
    y -= 6 * mm
    rows = [("History searched", f"{stats['years']:.1f} years of {t['symbol']} {stats['tf']} candles"),
            ("Matched on", ", ".join(stats["used"]) or "direction only"),
            ("Similar situations", f"{stats['n']}  ({stats['wins']} target first, {stats['losses']} stop first, {stats['timeouts']} neither in time)"),
            ("Target first", f"{stats['p'] * 100:.0f}%   (any moment, no filter: {stats['base_p'] * 100:.0f}%)"),
            ("Bot's own record", f"{hist['wins']}/{hist['n']} wins ({hist['wins'] / hist['n'] * 100:.0f}%) for this signal" if hist["n"] else "no closed signals yet")]
    for k, v in rows:
        text(cv, L, y, k, "UI", 9, MID)
        y = wrap(cv, L + 38 * mm, y, v, R - L - 38 * mm, "UI", 9, 11)
        y -= 1.2 * mm
    text(cv, L, y - 1 * mm, "Last 10 bot results (newest right)", "UI", 8, MID)
    xx = L + 52 * mm
    for s in hist["recent"]:
        win = s["outcome"] == "WIN"
        cv.setFillColor(INK if win else colors.white)
        cv.setStrokeColor(INK)
        cv.rect(xx, y - 3 * mm, 5.5 * mm, 5.5 * mm, fill=1, stroke=1)
        cv.setFillColor(colors.white if win else INK)
        cv.setFont("UIB", 6.5)
        cv.drawCentredString(xx + 2.75 * mm, y - 1.4 * mm, "W" if win else "L")
        xx += 6.5 * mm
    y -= 10 * mm
    text(cv, L, y, "IN SHORT", "UIB", 9)
    y -= 4.5 * mm
    wrap(cv, L, y, verdict["why"], R - L, "UI", 8.5, 10.5, MID)
    text(cv, L, 10 * mm, "SEAN ALGO  ·  page 1 of 2  ·  study copy, not financial advice  ·  probabilities are estimates", "UI", 7, MID)
    cv.showPage()
    y = H - 18 * mm
    text(cv, L, y, "SMC MAP  ·  PLAN", "UIB", 15)
    y -= 4 * mm
    cv.setStrokeColor(INK)
    cv.setLineWidth(1.2)
    cv.line(L, y, R, y)
    iw = R - L
    ih = iw * 6.6 / 11.2
    cv.drawImage(str(chart), L, y - ih - 3 * mm, iw, ih)
    y = y - ih - 9 * mm
    text(cv, L, y, "HOW TO READ THE MAP", "UIB", 10)
    y -= 5 * mm
    for s in ["BOS = break of structure (trend continues)  ·  CHoCH = change of character (trend may turn)  ·  SWEEP = liquidity grabbed, price closed back",
              "BSL / SSL = buy-side / sell-side liquidity resting above highs / below lows  ·  Gray boxes = open fair value gaps (FVG)",
              f"PREMIUM above EQ 50% = good area to sell  ·  DISCOUNT below = good area to buy  ·  Bias: daily {ctx['d1'].lower()}, 4H {ctx['h4'].lower()}"]:
        y = wrap(cv, L, y, s, R - L, "UI", 8.3, 10.3, MID)
    y -= 3 * mm
    text(cv, L, y, "WHAT TO DO NEXT", "UIB", 10)
    y -= 5.5 * mm
    for i, s in enumerate(plan, 1):
        text(cv, L, y, f"{i}.", "UIB", 9)
        y = wrap(cv, L + 6 * mm, y, s, R - L - 6 * mm, "UI", 9, 11.5)
        y -= 1.2 * mm
    y -= 2 * mm
    text(cv, L, y, "MY NOTES", "UIB", 10)
    cv.setStrokeColor(LIGHT)
    cv.setLineWidth(0.6)
    yy = y - 7 * mm
    while yy > 18 * mm:
        cv.line(L, yy, R, yy)
        yy -= 7 * mm
    text(cv, L, 10 * mm, "SEAN ALGO  ·  page 2 of 2  ·  study copy, not financial advice", "UI", 7, MID)
    cv.save()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--strategy", default="macd-gold", choices=sorted(STRATS))
    ap.add_argument("--direction")
    ap.add_argument("--entry", type=float)
    ap.add_argument("--sl", type=float)
    ap.add_argument("--tp", type=float)
    ap.add_argument("--signal-time")
    a = ap.parse_args()
    if not mt5.initialize():
        raise SystemExit("Open MetaTrader 5 and log in first.")
    spec = STRATS[a.strategy]
    sym = spec["symbol"]
    mt5.symbol_select(sym, True)
    sigs = base.fetch_signals()
    latest = sorted([s for s in sigs if s.get("strategy") == a.strategy], key=lambda s: str(s["sent_at"]))
    sig = latest[-1] if latest else {}
    direction = (a.direction or sig.get("direction") or "BUY").upper()
    sell = direction == "SELL"
    entry = a.entry or float(sig["entry_price"])
    sl = a.sl or float(sig["stop_loss"])
    tp = a.tp or float(sig["take_profit"])
    sig_time = ts(a.signal_time) if a.signal_time else ts(sig.get("sent_at"))
    tick = mt5.symbol_info_tick(sym)
    now_px = tick.bid if sell else tick.ask
    pos = [p for p in (mt5.positions_get(symbol=sym) or ()) if (p.type == 1) == sell]
    pos_entry, pos_txt = None, None
    if pos:
        p = pos[0]
        pos_entry, sl, tp = p.price_open, p.sl or sl, p.tp or tp
        pos_txt = f"{p.volume:g} lot @ {p.price_open:.2f}  P/L {p.profit:+.2f}"
    tf = spec["tf"]
    stat_tf, hold, nbars = STAT_TF[tf]
    a_stat = atr(bars(sym, stat_tf, 300)).iloc[-2]
    a1 = atr(bars(sym, "H1" if tf == "H1" else "M15", 300)).iloc[-2]
    d_sl, d_tp = abs(now_px - sl), abs(tp - now_px)
    items, s, ctx = smc_checklist(sym, direction, entry, sl, tp, now_px, a1, tf)
    stats = similar_stats(sym, stat_tf, direction, d_sl / a_stat, d_tp / a_stat, hold, nbars)
    hist = base.history(a.strategy, direction, sigs)
    be = d_sl / (d_sl + d_tp)
    smc_pass = sum(1 for *_, m in items if m == "PASS")
    smc_fail = sum(1 for *_, m in items if m == "FAIL")
    stat_ok = stats["p"] > be + 0.03
    smc_ok = smc_pass >= smc_fail + 3
    word = "TAKE IT" if stat_ok and smc_ok else ("SKIP" if not stat_ok and not smc_ok else "HALF SIZE / WAIT")
    why = (f"Measured odds {stats['p'] * 100:.0f}% vs {be * 100:.0f}% needed to break even ({'an edge' if stat_ok else 'no clear edge'}). "
           f"SMC: {smc_pass} checks pass and {smc_fail} fail ({'supports' if smc_ok else 'does not clearly support'} the trade). "
           + ("Both agree: the trade has a measured edge and the chart supports it." if word == "TAKE IT" else
              "They disagree: take it only with half size, or wait for a better entry." if word.startswith("HALF") else
              "Neither the numbers nor the chart favour this trade: stay out or close it."))
    base_px = pos_entry or entry
    against = sorted(p for _, p in (s["bsl"] if sell else s["ssl"]) if (now_px < p < sl if sell else sl < p < now_px))
    toward = sorted((p for _, p in (s["ssl"] if sell else s["bsl"]) if (tp < p < now_px if sell else now_px < p < tp)), reverse=sell)
    beyond = sorted((p for _, p in (s["ssl"] if sell else s["bsl"]) if (p <= tp if sell else p >= tp)), reverse=sell)
    plan = [f"Keep the stop at {sl:.2f}. Never move it further away."]
    if against:
        lvl = against[0] if sell else against[-1]
        plan.append(f"Liquidity at {lvl:.2f} sits between price and your stop. A wick through it that closes back is a trap: hold. "
                    f"A {ctx['work_tf']} candle CLOSING beyond it means structure turned: close early.")
    else:
        plan.append(f"No liquidity between price and the stop: if a {ctx['work_tf']} candle closes {'above' if sell else 'below'} the last swing "
                    f"{'high' if sell else 'low'}, the idea is wrong, close early instead of waiting for the full stop.")
    if toward:
        plan.append(f"First liquidity on the way: {toward[0]:.2f}. When price breaks it, move the stop to entry ({base_px:.2f}).")
    elif beyond:
        plan.append(f"Next liquidity is beyond the target at {beyond[0]:.2f}: the target {tp:.2f} sits before it, which is good, price is drawn that way.")
    plan.append(f"Take half at {(base_px + tp) / 2:.2f} if price slows there; let the rest run to {tp:.2f}.")
    if ctx and dt.datetime.now(UTC).weekday() == 4:
        plan.append("It is Friday: if the trade is not clearly in profit an hour before the weekend close, close it. Monday can gap past the stop.")
    otype = mt5.ORDER_TYPE_SELL if sell else mt5.ORDER_TYPE_BUY
    vol = pos[0].volume if pos else mt5.symbol_info(sym).volume_min
    win_usd = abs(mt5.order_calc_profit(otype, sym, vol, base_px, tp) or 0)
    loss_usd = abs(mt5.order_calc_profit(otype, sym, vol, base_px, sl) or 0)
    now = dt.datetime.now(UTC)
    t = {"label": spec["label"], "direction": direction, "symbol": sym, "entry": entry, "sl": sl, "tp": tp, "now": now_px,
         "rr_now": d_tp / max(d_sl, 1e-9), "hold": spec["hold"], "pos": pos_txt, "be": be,
         "win_usd": f"+{win_usd:.2f} USD ({vol:g} lot)", "loss_usd": f"-{loss_usd:.2f} USD",
         "signal_bd": sig_time.astimezone(BD).strftime("%d %b %Y %H:%M") if sig_time else "-",
         "made": "made " + now.astimezone(BD).strftime("%d %b %Y %H:%M BD")}
    out_dir = ROOT / "reports" / "trade_reports"
    out_dir.mkdir(parents=True, exist_ok=True)
    stem = f"{now.astimezone(BD):%Y-%m-%d_%H%M}_{a.strategy}_{direction}_smc-stats"
    png = out_dir / f"{stem}.png"
    draw_smc_chart(png, s, sym, CHART_TF[tf], direction, entry, sl, tp, now_px, pos_entry)
    pdf = out_dir / f"{stem}.pdf"
    build(pdf, t, items, stats, hist, {"word": word, "why": why, "smc_pass": smc_pass}, png, plan, ctx)
    mt5.shutdown()
    print(json.dumps({"pdf": str(pdf), "verdict": word, "probability": round(stats["p"] * 100), "band": [round(x * 100) for x in stats["band"]],
                      "similar_n": stats["n"], "matched_on": stats["used"], "break_even": round(be * 100), "smc": [(n, m) for n, _, m in items]}, indent=1))


if __name__ == "__main__":
    main()
