"""SEAN ALGO trade report: a printable 2-page PDF for one trade.

  page 1  trade card, probability, 12-point checklist, history of the same signal
  page 2  annotated chart (black / white / gray, print friendly) and the plan

Usage (MetaTrader 5 must be open and logged in):
  python make_report.py                                  latest Gold MACD signal
  python make_report.py --strategy rsi-btc               latest signal of that strategy
  python make_report.py --strategy macd-gold --direction SELL --entry 3633.98 --sl 3662.14 --tp 3577.67

If you hold a position on that symbol in the same direction, its entry, SL and TP are used too.
Output: reports/trade_reports/<date>_<strategy>_<side>.pdf in the SEAN-ALGO folder.
"""
import argparse
import datetime as dt
import json
import math
import urllib.request
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import MetaTrader5 as mt5  # noqa: E402
import pandas as pd  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.lib.pagesizes import A4  # noqa: E402
from reportlab.lib.units import mm  # noqa: E402
from reportlab.pdfbase import pdfmetrics  # noqa: E402
from reportlab.pdfbase.ttfonts import TTFont  # noqa: E402
from reportlab.pdfgen import canvas  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
API = "http://179.66.144.239:8080"
UTC = dt.timezone.utc
BD = dt.timezone(dt.timedelta(hours=6))

STRATS = {
    "rsi-ema":   {"label": "Gold RSI EMA",      "symbol": "XAUUSDm", "tf": "M5", "rr": 1.0, "hold": "until SL/TP"},
    "vwap-st":   {"label": "Gold VWAP + Supertrend", "symbol": "XAUUSDm", "tf": "M5", "rr": 2.0, "hold": "until SL/TP"},
    "macd-gold": {"label": "Gold MACD (day trade)", "symbol": "XAUUSDm", "tf": "H1", "rr": 2.0, "hold": "max 24 market hours"},
    "rsi-btc":   {"label": "BTC RSI EMA",       "symbol": "BTCUSDm", "tf": "M5", "rr": 1.0, "hold": "until SL/TP"},
    "rsi-eth":   {"label": "ETH RSI EMA",       "symbol": "ETHUSDm", "tf": "M5", "rr": 1.0, "hold": "until SL/TP"},
    "rsi-sol":   {"label": "SOL RSI EMA",       "symbol": "SOLUSDm", "tf": "M5", "rr": 1.0, "hold": "until SL/TP"},
    "nyorb-eth": {"label": "ETH NY Open Range", "symbol": "ETHUSDm", "tf": "M5", "rr": 1.5, "hold": "flat 21:00 UTC"},
}
TF = {"M5": mt5.TIMEFRAME_M5, "M15": mt5.TIMEFRAME_M15, "H1": mt5.TIMEFRAME_H1, "H4": mt5.TIMEFRAME_H4, "D1": mt5.TIMEFRAME_D1}
CHART_TF = {"M5": "M15", "H1": "H1"}          # timeframe drawn on page 2

for name, file in (("UI", "segoeui.ttf"), ("UIB", "segoeuib.ttf"), ("MONO", "consola.ttf"), ("MONOB", "consolab.ttf")):
    pdfmetrics.registerFont(TTFont(name, f"C:/Windows/Fonts/{file}"))


# ── data ─────────────────────────────────────────────────────────────────────
def bars(symbol, tf, n):
    r = mt5.copy_rates_from_pos(symbol, TF[tf], 0, n)
    df = pd.DataFrame(r)
    df["t"] = pd.to_datetime(df["time"], unit="s", utc=True)
    return df


def bars_until(symbol, tf, until, n):
    r = mt5.copy_rates_from(symbol, TF[tf], until.replace(tzinfo=None) if until.tzinfo is None else until, n)
    if r is None or len(r) == 0:
        return None
    df = pd.DataFrame(r)
    df["t"] = pd.to_datetime(df["time"], unit="s", utc=True)
    return df


def ema(s, n):
    return s.ewm(span=n, adjust=False).mean()


def atr(df, n=14):
    c = df["close"]
    tr = pd.concat([df["high"] - df["low"], (df["high"] - c.shift()).abs(), (df["low"] - c.shift()).abs()], axis=1).max(axis=1)
    return tr.ewm(alpha=1 / n, adjust=False).mean()


def rsi(s, n=14):
    d = s.diff()
    up = d.clip(lower=0).ewm(alpha=1 / n, adjust=False).mean()
    dn = (-d.clip(upper=0)).ewm(alpha=1 / n, adjust=False).mean()
    return 100 - 100 / (1 + up / dn)


def macd_hist(s):
    m = ema(s, 12) - ema(s, 26)
    return m - m.ewm(span=9, adjust=False).mean(), m


def swings(df, k=3):
    """Swing highs / lows: a bar higher (lower) than k bars on each side."""
    hi, lo = [], []
    h, l = df["high"].to_numpy(), df["low"].to_numpy()
    for i in range(k, len(df) - k):
        if h[i] == max(h[i - k:i + k + 1]):
            hi.append(i)
        if l[i] == min(l[i - k:i + k + 1]):
            lo.append(i)
    return hi, lo


def structure(df, k=3):
    hi, lo = swings(df, k)
    h, l = df["high"].to_numpy(), df["low"].to_numpy()
    if len(hi) < 2 or len(lo) < 2:
        return "UNCLEAR", hi, lo
    hh, hl = h[hi[-1]] > h[hi[-2]], l[lo[-1]] > l[lo[-2]]
    if hh and hl:
        return "UP (higher highs, higher lows)", hi, lo
    if not hh and not hl:
        return "DOWN (lower highs, lower lows)", hi, lo
    return ("RANGE / TURNING (lower high, higher low)" if not hh else "RANGE / TURNING (higher high, lower low)"), hi, lo


def fetch_signals():
    out = []
    try:
        with urllib.request.urlopen(f"{API}/signals?limit=500", timeout=20) as r:
            out += json.load(r).get("signals", [])
    except Exception:
        pass
    rec = ROOT / "recovery" / "FINAL" / "signals_recovered.jsonl"
    if rec.exists():
        for line in rec.read_text(encoding="utf-8").splitlines():
            d = json.loads(line)
            d["strategy"] = d.get("strategy") or d.get("_strategy_inferred")
            d["sent_at"] = d.get("sent_at") or d.get("_fire_time_utc")
            out.append(d)
    seen, uniq = set(), []
    for d in out:
        key = (d.get("strategy"), str(d.get("sent_at"))[:16], d.get("direction"))
        if key in seen or not d.get("sent_at"):
            continue
        seen.add(key)
        uniq.append(d)
    return uniq


def ts(v):
    try:
        t = dt.datetime.fromisoformat(str(v).replace("Z", "+00:00").replace(" ", "T"))
        return t.replace(tzinfo=UTC) if t.tzinfo is None else t.astimezone(UTC)
    except ValueError:
        return None


# ── analysis ─────────────────────────────────────────────────────────────────
def trend_flags(symbol, direction, at=None):
    """Big-picture alignment at a moment (used for today's trade and for past signals)."""
    sell = direction == "SELL"
    h1 = bars_until(symbol, "H1", at, 260) if at else bars(symbol, "H1", 260)
    d1 = bars_until(symbol, "D1", at, 30) if at else bars(symbol, "D1", 30)
    if h1 is None or d1 is None or len(h1) < 210:
        return None
    below200 = h1["close"].iloc[-1] < ema(h1["close"], 200).iloc[-1]
    st, _, _ = structure(d1.iloc[-15:].reset_index(drop=True), 2)
    daily_down = st.startswith("DOWN") or (st.startswith("RANGE") and "lower high" in st)
    return {"ema200": below200 == sell, "daily": daily_down == sell}


def history(strategy, direction, sigs):
    rows = [s for s in sigs if s.get("strategy") == strategy and s.get("outcome") in ("WIN", "LOSS")]
    rows.sort(key=lambda s: str(s["sent_at"]))
    sym = STRATS[strategy]["symbol"]
    w = sum(1 for s in rows if s["outcome"] == "WIN")
    same = [s for s in rows if s.get("direction") == direction]
    ws = sum(1 for s in same if s["outcome"] == "WIN")
    cond = {"aligned": [0, 0], "against": [0, 0]}
    for s in rows[-40:]:
        t = ts(s["sent_at"])
        f = trend_flags(sym, s.get("direction"), t) if t else None
        if not f:
            continue
        k = "aligned" if (f["ema200"] and f["daily"]) else "against"
        cond[k][0] += s["outcome"] == "WIN"
        cond[k][1] += 1
    return {"n": len(rows), "wins": w, "same_n": len(same), "same_w": ws, "cond": cond, "recent": rows[-10:]}


def checklist(symbol, direction, entry, sl, tp, now_px, a1):
    sell = direction == "SELL"
    h1, h4, d1, m15 = bars(symbol, "H1", 300), bars(symbol, "H4", 200), bars(symbol, "D1", 40), bars(symbol, "M15", 120)
    c = h1["close"]
    e50, e200 = ema(c, 50).iloc[-1], ema(c, 200).iloc[-1]
    hist, _ = macd_hist(c)
    r = rsi(c).iloc[-1]
    st_d1, _, _ = structure(d1.iloc[-15:].reset_index(drop=True), 2)
    st_h4, _, _ = structure(h4.iloc[-60:].reset_index(drop=True), 2)
    st_h1, _, _ = structure(h1.iloc[-80:].reset_index(drop=True), 3)
    st_m15, _, _ = structure(m15.iloc[-48:].reset_index(drop=True), 2)
    want = "DOWN" if sell else "UP"

    def struct_mark(st):
        if st.startswith(want):
            return "PASS"
        if st.startswith("RANGE") or st.startswith("UNCLEAR"):
            return "MIXED"
        return "FAIL"
    h4_e50 = ema(h4["close"], 50).iloc[-1]
    d_sl, d_tp = abs(now_px - sl), abs(tp - now_px)
    now_utc = dt.datetime.now(UTC)
    wd = now_utc.weekday()
    hours_to_close = None
    if wd == 4:
        hours_to_close = 22 - (now_utc.hour + now_utc.minute / 60)
    session = 7 <= now_utc.hour < 21
    hist_trend = hist.iloc[-1] < hist.iloc[-3] if sell else hist.iloc[-1] > hist.iloc[-3]
    items = [
        ("Daily trend", f"Daily structure: {st_d1.split(' (')[0].lower()}", struct_mark(st_d1)),
        ("4-hour trend", f"Price {'below' if h4['close'].iloc[-1] < h4_e50 else 'above'} the 4H EMA50 ({h4_e50:.2f}); structure {st_h4.split(' (')[0].lower()}",
         "PASS" if (h4["close"].iloc[-1] < h4_e50) == sell and struct_mark(st_h4) != "FAIL" else ("MIXED" if (h4["close"].iloc[-1] < h4_e50) == sell or struct_mark(st_h4) != "FAIL" else "FAIL")),
        ("1H EMA200", f"Price {'below' if c.iloc[-1] < e200 else 'above'} the 1H EMA200 ({e200:.2f})", "PASS" if (c.iloc[-1] < e200) == sell else "FAIL"),
        ("1H EMA50", f"Price {'below' if c.iloc[-1] < e50 else 'above'} the 1H EMA50 ({e50:.2f})", "PASS" if (c.iloc[-1] < e50) == sell else "FAIL"),
        ("1H structure", st_h1, struct_mark(st_h1)),
        ("15-min structure", st_m15, struct_mark(st_m15)),
        ("Momentum (MACD)", f"MACD bars {'growing' if hist_trend else 'fading'} in the trade's direction ({hist.iloc[-3]:.2f} > {hist.iloc[-1]:.2f})" if sell else f"MACD bars {'growing' if hist_trend else 'fading'} ({hist.iloc[-3]:.2f} > {hist.iloc[-1]:.2f})", "PASS" if hist_trend else "FAIL"),
        ("RSI room", f"1H RSI {r:.0f}: {'room to fall' if sell and r > 35 else 'room to rise' if not sell and r < 65 else 'already stretched'}", "PASS" if (r > 35 if sell else r < 65) else "FAIL"),
        ("Stop size", f"Stop {d_sl:.2f} from price = {d_sl / a1:.1f}x the 1H ATR ({a1:.2f})", "PASS" if d_sl >= a1 else ("MIXED" if d_sl >= 0.6 * a1 else "FAIL")),
        ("Reward left", f"From now: {d_tp:.2f} to target vs {d_sl:.2f} to stop = 1 : {d_tp / max(d_sl, 1e-9):.1f}", "PASS" if d_tp / max(d_sl, 1e-9) >= 1.5 else ("MIXED" if d_tp >= d_sl else "FAIL")),
        ("Session", "London / New York session active" if session else "Quiet hours (Asia / off-session)", "PASS" if session else "MIXED"),
        ("Time risk", f"Weekend close in {hours_to_close:.1f} h: gap risk if held" if hours_to_close is not None and hours_to_close < 24 else "No weekend close before the trade's time limit",
         "FAIL" if hours_to_close is not None and hours_to_close < 6 else ("MIXED" if hours_to_close is not None and hours_to_close < 24 else "PASS")),
    ]
    hi, lo = swings(h1.iloc[-120:].reset_index(drop=True), 3)
    hh = h1.iloc[-120:].reset_index(drop=True)
    res = sorted(v for v in (hh["high"][i] for i in hi) if v > now_px)
    sup = sorted((v for v in (hh["low"][i] for i in lo) if v < now_px), reverse=True)
    facts = {"res": res[0] if res else None, "sup": sup[0] if sup else None, "ema50": e50, "ema200": e200, "rsi": r, "st_d1": st_d1, "st_h1": st_h1, "st_m15": st_m15, "d_sl": d_sl, "d_tp": d_tp,
             "hours_to_close": hours_to_close}
    return items, facts


def probability(hist, items, d_sl, d_tp, rr, aligned_now):
    be = 1 / (1 + rr)
    p_all = (hist["wins"] + 1) / (hist["n"] + 2) if hist["n"] else be
    w, n = hist["cond"]["aligned" if aligned_now else "against"]
    p_cond = (w + 1) / (n + 2) if n >= 5 else p_all
    edge = p_cond / be
    p_geom = d_sl / (d_sl + d_tp)
    p_now = min(0.9, max(0.03, p_geom * edge))
    score = sum(1.0 if m == "PASS" else 0.5 if m == "MIXED" else 0 for _, _, m in items) / len(items)
    p_final = min(0.9, max(0.03, p_now + (score - 0.5) * 0.10))
    return {"be": be, "p_all": p_all, "p_cond": p_cond, "cond_n": n, "p_geom": p_geom, "p_now": p_now, "score": score, "p_final": p_final}


# ── chart (page 2) ───────────────────────────────────────────────────────────
def draw_chart(path, symbol, tfname, direction, entry, sl, tp, now_px, sig_time, pos_entry):
    df = bars(symbol, tfname, 90).reset_index(drop=True)
    c = df["close"]
    e50, e200 = ema(bars(symbol, tfname, 400)["close"], 50).iloc[-90:].to_numpy(), ema(bars(symbol, tfname, 400)["close"], 200).iloc[-90:].to_numpy()
    fig, ax = plt.subplots(figsize=(11.2, 6.3), dpi=170)
    fig.patch.set_facecolor("white")
    ax.set_facecolor("white")
    x = range(len(df))
    for i, r in df.iterrows():
        up = r.close >= r.open
        ax.vlines(i, r.low, r.high, color="#111111", linewidth=0.8, zorder=2)
        ax.add_patch(plt.Rectangle((i - 0.32, min(r.open, r.close)), 0.64, max(abs(r.close - r.open), 1e-9),
                                   facecolor="white" if up else "#111111", edgecolor="#111111", linewidth=0.8, zorder=3))
    ax.plot(x, e50, color="#777777", linewidth=1.0, linestyle=(0, (4, 2)), label="EMA 50")
    ax.plot(x, e200, color="#333333", linewidth=1.3, label="EMA 200")
    hi, lo = swings(df, 3)
    labels = {}
    for seq, kind in ((hi, "H"), (lo, "L")):
        for a, b in zip(seq, seq[1:]):
            v_a = df["high" if kind == "H" else "low"][a]
            v_b = df["high" if kind == "H" else "low"][b]
            labels[b] = ("HH" if v_b > v_a else "LH") if kind == "H" else ("HL" if v_b > v_a else "LL")
    for i, txt in labels.items():
        if i < 6:
            continue
        y = df["high"][i] if txt in ("HH", "LH") else df["low"][i]
        off = 1 if txt in ("HH", "LH") else -1
        ax.annotate(txt, (i, y), xytext=(0, 9 * off), textcoords="offset points", ha="center", va="bottom" if off > 0 else "top",
                    fontsize=7.5, fontweight="bold", color="#222222")
    right = len(df) + 14

    def level(y, text, style="-", lw=1.1, col="#111111"):
        ax.hlines(y, len(df) - 40, right, colors=col, linestyles=style, linewidth=lw, zorder=4)
        ax.text(right + 0.5, y, f"{text}  {y:.2f}", va="center", ha="left", fontsize=8, fontweight="bold", color=col,
                bbox=dict(boxstyle="square,pad=0.25", facecolor="white", edgecolor=col, linewidth=0.7))
    level(sl, "SL")
    level(tp, "TP")
    level(entry, "SIGNAL ENTRY", "--", 0.9, "#555555")
    if pos_entry and abs(pos_entry - entry) > 1e-6:
        level(pos_entry, "YOUR ENTRY", ":", 1.0, "#555555")
    ax.hlines(now_px, 0, right, colors="#999999", linestyles=":", linewidth=0.8)
    ax.text(-1, now_px, f"NOW {now_px:.2f} ", va="center", ha="right", fontsize=7.5, color="#555555")
    # risk / reward shading
    xs = len(df) - 2
    ax.add_patch(plt.Rectangle((xs, min(entry, sl)), right - xs, abs(sl - entry), facecolor="#000000", alpha=0.07, zorder=1))
    ax.add_patch(plt.Rectangle((xs, min(entry, tp)), right - xs, abs(tp - entry), facecolor="#000000", alpha=0.03, zorder=1))
    # signal time
    if sig_time is not None:
        idx = df.index[df["t"] <= sig_time]
        if len(idx):
            i = idx[-1]
            ax.axvline(i, color="#999999", linestyle=(0, (2, 3)), linewidth=0.8)
            ax.text(i, ax.get_ylim()[1], " SIGNAL", fontsize=7.5, color="#555555", va="top", ha="left")
    ticks = list(range(0, len(df), 12))
    ax.set_xticks(ticks)
    ax.set_xticklabels([df["t"][i].astimezone(BD).strftime("%d %b %H:%M") for i in ticks], fontsize=7, color="#333333")
    ax.tick_params(axis="y", labelsize=7, colors="#333333")
    ax.set_xlim(-2, right + 12)
    for s in ("top", "right"):
        ax.spines[s].set_visible(False)
    for s in ("left", "bottom"):
        ax.spines[s].set_color("#999999")
    ax.grid(axis="y", color="#eeeeee", linewidth=0.6)
    ax.legend(loc="upper left", fontsize=7.5, frameon=False)
    ax.set_title(f"{symbol}  ·  {tfname}  ·  {direction}  ·  times in BD (UTC+6)", loc="left", fontsize=9.5, fontweight="bold", color="#111111")
    fig.tight_layout()
    fig.savefig(path, facecolor="white")
    plt.close(fig)


# ── PDF ──────────────────────────────────────────────────────────────────────
INK, MID, LIGHT = colors.HexColor("#111111"), colors.HexColor("#555555"), colors.HexColor("#dddddd")


def text(cv, x, y, s, font="UI", size=9, col=INK):
    cv.setFont(font, size)
    cv.setFillColor(col)
    cv.drawString(x, y, s)


def wrap(cv, x, y, s, width, font="UI", size=9, lead=12, col=INK):
    words, line = s.split(), ""
    for w in words:
        test = (line + " " + w).strip()
        if pdfmetrics.stringWidth(test, font, size) > width:
            text(cv, x, y, line, font, size, col)
            y -= lead
            line = w
        else:
            line = test
    if line:
        text(cv, x, y, line, font, size, col)
        y -= lead
    return y


def mark(cv, x, y, m):
    w = 15 * mm
    fill = {"PASS": INK, "FAIL": colors.white, "MIXED": colors.HexColor("#bbbbbb")}[m]
    cv.setFillColor(fill)
    cv.setStrokeColor(INK)
    cv.rect(x, y - 3, w, 13, fill=1, stroke=1)
    cv.setFont("UIB", 7.5)
    cv.setFillColor(colors.white if m == "PASS" else INK)
    cv.drawCentredString(x + w / 2, y + 0.5, m)


def build_pdf(out, t, items, facts, hist, prob, chart_png, plan):
    W, H = A4
    cv = canvas.Canvas(str(out), pagesize=A4)
    cv.setTitle(f"SEAN ALGO trade report {t['label']} {t['direction']}")
    L, R = 16 * mm, W - 16 * mm
    # ---------------- page 1
    y = H - 18 * mm
    text(cv, L, y, "SEAN ALGO  ·  TRADE REPORT", "UIB", 15)
    text(cv, R - 62 * mm, y, t["made"], "UI", 8.5, MID)
    y -= 6 * mm
    text(cv, L, y, f"{t['label']}  ·  {t['direction']}  ·  {t['symbol']}  ·  signal {t['signal_bd']} BD", "UI", 10, MID)
    y -= 4 * mm
    cv.setStrokeColor(INK)
    cv.setLineWidth(1.2)
    cv.line(L, y, R, y)
    # trade card + probability box
    y -= 8 * mm
    card = [("Entry (signal)", f"{t['entry']:.2f}"), ("Stop loss", f"{t['sl']:.2f}"), ("Take profit", f"{t['tp']:.2f}"),
            ("Reward : risk", f"1 : {t['rr']:g}"), ("Price now", f"{t['now']:.2f}"), ("Hold", t["hold"])]
    if t.get("pos"):
        card.insert(4, ("Your position", t["pos"]))
    yy = y
    for k, v in card:
        text(cv, L, yy, k, "UI", 9, MID)
        text(cv, L + 34 * mm, yy, v, "MONOB", 9.5)
        yy -= 5.2 * mm
    bx = L + 92 * mm
    cv.setLineWidth(1.0)
    cv.rect(bx, yy + 2 * mm, R - bx, y - yy + 3 * mm, stroke=1, fill=0)
    text(cv, bx + 5 * mm, y - 1 * mm, "PROBABILITY TARGET IS HIT FIRST", "UIB", 8.5, MID)
    text(cv, bx + 5 * mm, y - 15 * mm, f"{prob['p_final'] * 100:.0f}%", "UIB", 30)
    text(cv, bx + 40 * mm, y - 9 * mm, f"Break-even win rate  {prob['be'] * 100:.0f}%", "UI", 8.5)
    text(cv, bx + 40 * mm, y - 14 * mm, f"Checklist score  {prob['score'] * 100:.0f}%", "UI", 8.5)
    text(cv, bx + 40 * mm, y - 19 * mm, f"If target hit  {t['win_usd']}", "UI", 8.5)
    text(cv, bx + 40 * mm, y - 24 * mm, f"If stop hit  {t['loss_usd']}", "UI", 8.5)
    good = sum(1 for _, _, m in items if m == "PASS")
    verdict = "STRONG" if prob["score"] >= 0.75 else "AVERAGE" if prob["score"] >= 0.5 else "WEAK"
    text(cv, bx + 5 * mm, y - 21 * mm, f"Setup {verdict}", "UIB", 8.5)
    text(cv, bx + 5 * mm, y - 25.5 * mm, f"{good} of {len(items)} checks pass", "UI", 8, MID)
    y = yy - 6 * mm
    # checklist
    text(cv, L, y, "CHECKLIST", "UIB", 11)
    text(cv, L + 28 * mm, y, f"for a {t['direction']}: PASS = helps the trade, FAIL = against it, MIXED = unclear", "UI", 8, MID)
    y -= 6 * mm
    for i, (name, detail, m) in enumerate(items, 1):
        mark(cv, L, y, m)
        text(cv, L + 18 * mm, y, f"{i:>2}. {name}", "UIB", 9)
        wrap(cv, L + 58 * mm, y, detail, R - L - 58 * mm, "UI", 8.5, 10)
        cv.setStrokeColor(LIGHT)
        cv.setLineWidth(0.5)
        cv.line(L, y - 4, R, y - 4)
        y -= 7.2 * mm
    # history
    y -= 3 * mm
    text(cv, L, y, "SAME SIGNAL, HISTORY", "UIB", 11)
    y -= 6 * mm
    h = hist
    wr = lambda w, n: f"{w}/{n}  ({w / n * 100:.0f}%)" if n else "no data"  # noqa: E731
    a, g = h["cond"]["aligned"], h["cond"]["against"]
    lines = [("All closed signals", wr(h["wins"], h["n"])), (f"{t['direction']} signals only", wr(h["same_w"], h["same_n"])),
             ("Big trend WITH the signal", wr(*a)), ("Big trend AGAINST the signal", wr(*g))]
    for k, v in lines:
        text(cv, L, y, k, "UI", 9, MID)
        text(cv, L + 52 * mm, y, v, "MONOB", 9)
        y -= 5 * mm
    text(cv, L + 105 * mm, y + 20 * mm, "Last 10 results (newest right)", "UI", 8, MID)
    xx = L + 105 * mm
    for s in h["recent"]:
        win = s["outcome"] == "WIN"
        cv.setFillColor(INK if win else colors.white)
        cv.setStrokeColor(INK)
        cv.rect(xx, y + 12 * mm, 6 * mm, 6 * mm, fill=1, stroke=1)
        cv.setFillColor(colors.white if win else INK)
        cv.setFont("UIB", 7)
        cv.drawCentredString(xx + 3 * mm, y + 14 * mm, "W" if win else "L")
        xx += 7 * mm
    y -= 3 * mm
    text(cv, L, y, "HOW THE PROBABILITY IS BUILT", "UIB", 9)
    y -= 4.5 * mm
    expl = (f"The strategy wins {prob['p_all'] * 100:.0f}% of the time overall and {prob['p_cond'] * 100:.0f}% when the big trend is "
            f"{'with' if t['aligned'] else 'against'} the signal (as now). From the current price the stop is {facts['d_sl']:.2f} away and the "
            f"target {facts['d_tp']:.2f}: with no edge price would hit the target first {prob['p_geom'] * 100:.0f}% of the time. "
            f"Edge and checklist together give {prob['p_final'] * 100:.0f}%. This is an estimate, not a promise.")
    wrap(cv, L, y, expl, R - L, "UI", 8.5, 10.5, MID)
    text(cv, L, 10 * mm, "SEAN ALGO  ·  page 1 of 2  ·  study copy, not financial advice", "UI", 7, MID)
    cv.showPage()
    # ---------------- page 2
    y = H - 18 * mm
    text(cv, L, y, "CHART  ·  STRUCTURE  ·  PLAN", "UIB", 15)
    y -= 4 * mm
    cv.setStrokeColor(INK)
    cv.setLineWidth(1.2)
    cv.line(L, y, R, y)
    img_w = R - L
    img_h = img_w * 6.3 / 11.2
    cv.drawImage(str(chart_png), L, y - img_h - 3 * mm, img_w, img_h)
    y = y - img_h - 9 * mm
    text(cv, L, y, "HOW TO READ THE CHART", "UIB", 10)
    y -= 5 * mm
    legend = ["HH / HL = higher high / higher low (buyers in control)   LH / LL = lower high / lower low (sellers in control)",
              "Solid dark line = EMA 200 (big trend)   Dashed gray = EMA 50   Dark shade = risk zone   Light shade = reward zone",
              f"Market structure: daily {facts['st_d1'].lower()}  ·  1H {facts['st_h1'].lower()}  ·  15m {facts['st_m15'].lower()}"]
    for s in legend:
        y = wrap(cv, L, y, s, R - L, "UI", 8.5, 10.5, MID)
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


# ── main ─────────────────────────────────────────────────────────────────────
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--strategy", default="macd-gold", choices=sorted(STRATS))
    ap.add_argument("--direction")
    ap.add_argument("--entry", type=float)
    ap.add_argument("--sl", type=float)
    ap.add_argument("--tp", type=float)
    ap.add_argument("--signal-time", help="UTC, e.g. 2026-11-27T15:00")
    a = ap.parse_args()
    if not mt5.initialize():
        raise SystemExit("Open MetaTrader 5 and log in first.")
    spec = STRATS[a.strategy]
    sym = spec["symbol"]
    mt5.symbol_select(sym, True)
    sigs = fetch_signals()
    latest = sorted([s for s in sigs if s.get("strategy") == a.strategy], key=lambda s: str(s["sent_at"]))
    sig = latest[-1] if latest else {}
    direction = (a.direction or sig.get("direction") or "BUY").upper()
    entry = a.entry or float(sig["entry_price"])
    sl = a.sl or float(sig["stop_loss"])
    tp = a.tp or float(sig["take_profit"])
    sig_time = ts(a.signal_time) if a.signal_time else ts(sig.get("sent_at"))
    tick = mt5.symbol_info_tick(sym)
    now_px = tick.bid if direction == "SELL" else tick.ask
    pos = [p for p in (mt5.positions_get(symbol=sym) or ()) if (p.type == 1) == (direction == "SELL")]
    pos_txt, use_sl, use_tp, pos_entry = None, sl, tp, None
    if pos:
        p = pos[0]
        pos_entry = p.price_open
        use_sl, use_tp = p.sl or sl, p.tp or tp
        pos_txt = f"{p.volume:g} lot @ {p.price_open:.2f}  P/L {p.profit:+.2f}"
    a1 = atr(bars(sym, "H1", 300)).iloc[-1]
    items, facts = checklist(sym, direction, entry, use_sl, use_tp, now_px, a1)
    hist = history(a.strategy, direction, sigs)
    f = trend_flags(sym, direction) or {"ema200": False, "daily": False}
    aligned = f["ema200"] and f["daily"]
    prob = probability(hist, items, facts["d_sl"], facts["d_tp"], spec["rr"], aligned)
    otype = mt5.ORDER_TYPE_SELL if direction == "SELL" else mt5.ORDER_TYPE_BUY
    vol = pos[0].volume if pos else mt5.symbol_info(sym).volume_min
    base = pos_entry or entry
    win_usd = abs(mt5.order_calc_profit(otype, sym, vol, base, use_tp) or 0)
    loss_usd = abs(mt5.order_calc_profit(otype, sym, vol, base, use_sl) or 0)
    sell = direction == "SELL"
    k = "below" if sell else "above"
    plan = [
        f"Keep the stop at {use_sl:.2f}. Never move it further away.",
        (f"If a {'1-hour' if spec['tf'] == 'H1' else '15-minute'} candle closes {'above' if sell else 'below'} {facts['res' if sell else 'sup']:.2f} "
         f"(nearest {'resistance' if sell else 'support'}), the idea is failing: close early to save part of the loss.") if facts['res' if sell else 'sup'] else
        "If price makes a new swing against the trade, the idea is failing: close early to save part of the loss.",
        (f"If price breaks {facts['sup' if sell else 'res']:.2f} (nearest {'support' if sell else 'resistance'}), sellers are in control: "
         f"move the stop to {'your entry' if pos else 'the entry'} ({base:.2f}) and let it run.") if facts['sup' if sell else 'res'] else
        f"If price moves well in your favour, move the stop to the entry ({base:.2f}) and let it run.",
        f"Take half at the halfway point ({(base + use_tp) / 2:.2f}) if the market slows down near it.",
    ]
    if facts["hours_to_close"] is not None and facts["hours_to_close"] < 24:
        plan.append(f"Weekend close in {facts['hours_to_close']:.1f} h. If the trade is not clearly in profit 1 hour before, close it: Monday can gap past the stop.")
    now = dt.datetime.now(UTC)
    t = {"label": spec["label"], "direction": direction, "symbol": sym, "entry": entry, "sl": use_sl, "tp": use_tp, "rr": spec["rr"],
         "now": now_px, "hold": spec["hold"], "pos": pos_txt, "aligned": aligned, "win_usd": f"+{win_usd:.2f} USD", "loss_usd": f"-{loss_usd:.2f} USD",
         "signal_bd": sig_time.astimezone(BD).strftime("%d %b %Y %H:%M") if sig_time else "-",
         "made": "made " + now.astimezone(BD).strftime("%d %b %Y %H:%M BD")}
    out_dir = ROOT / "reports" / "trade_reports"
    out_dir.mkdir(parents=True, exist_ok=True)
    stem = f"{now.astimezone(BD):%Y-%m-%d_%H%M}_{a.strategy}_{direction}"
    png = out_dir / f"{stem}.png"
    draw_chart(png, sym, CHART_TF[spec["tf"]], direction, entry, use_sl, use_tp, now_px, sig_time, pos_entry)
    pdf = out_dir / f"{stem}.pdf"
    build_pdf(pdf, t, items, facts, hist, prob, png, plan)
    mt5.shutdown()
    print(json.dumps({"pdf": str(pdf), "probability": round(prob["p_final"] * 100), "checklist_score": round(prob["score"] * 100),
                      "history": {"n": hist["n"], "wins": hist["wins"], "cond": hist["cond"]}, "items": [(n, m) for n, _, m in items]}, indent=1))


if __name__ == "__main__":
    main()
