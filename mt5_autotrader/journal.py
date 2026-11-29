"""Trade journal PDF for a closed My Plans trade (win, loss or breakeven).

Page 1: result, the trade card (planned vs actual), the chart of the trade.
Page 2: the review: what the market did, a checklist measured from the candles (higher-timeframe trend,
stop vs ATR, entry vs plan, how far it went our way, did price hit TP after the stop, timing), the
mistakes / what went right, lessons, the original analysis, the timeline and notes.

Used by autotrader.py when a plan trade closes; can also be run by hand:
  .venv-mt5/Scripts/python.exe mt5_autotrader/journal.py <plan_id>        (build + upload + send)
"""
from __future__ import annotations

import base64
import datetime as dt
import json
import sys
import urllib.request
import uuid
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.dates as mdates  # noqa: E402
import matplotlib.pyplot as plt  # noqa: E402
import MetaTrader5 as mt5  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.lib.pagesizes import A4  # noqa: E402
from reportlab.lib.units import mm  # noqa: E402
from reportlab.pdfbase import pdfmetrics  # noqa: E402
from reportlab.pdfbase.ttfonts import TTFont  # noqa: E402
from reportlab.pdfgen import canvas  # noqa: E402

HERE = Path(__file__).resolve().parent
OUT_DIR = HERE / "journals"
UTC = dt.timezone.utc
BD = dt.timezone(dt.timedelta(hours=6))
INK, MID, LIGHT = colors.HexColor("#111111"), colors.HexColor("#555555"), colors.HexColor("#DDDDDD")
GREEN, RED = colors.HexColor("#1B7F3B"), colors.HexColor("#B42318")
for _n, _f in (("UI", "segoeui.ttf"), ("UIB", "segoeuib.ttf"), ("MONO", "consola.ttf")):
    try:
        pdfmetrics.registerFont(TTFont(_n, f"C:/Windows/Fonts/{_f}"))
    except Exception:  # fall back to the built-in fonts
        pass
_FONTS = set(pdfmetrics.getRegisteredFontNames())
F, FB, FM = ("UI" if "UI" in _FONTS else "Helvetica"), ("UIB" if "UIB" in _FONTS else "Helvetica-Bold"), ("MONO" if "MONO" in _FONTS else "Courier")


def ts(v):
    if not v:
        return None
    t = dt.datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    return t if t.tzinfo else t.replace(tzinfo=UTC)


def bd(t):
    return t.astimezone(BD).strftime("%Y-%m-%d %H:%M") if t else "-"


def rates(sym, tf, start, end):
    r = mt5.copy_rates_range(sym, tf, start, end)
    if r is None or not len(r):
        return pd.DataFrame(columns=["time", "open", "high", "low", "close"])
    df = pd.DataFrame(r)
    df["dt"] = pd.to_datetime(df["time"], unit="s", utc=True)
    return df


def ema(s, n):
    return s.ewm(span=n, adjust=False).mean()


def atr(df, n=14):
    pc = df["close"].shift()
    tr = pd.concat([df["high"] - df["low"], (df["high"] - pc).abs(), (df["low"] - pc).abs()], axis=1).max(axis=1)
    return tr.rolling(n).mean()


# ── facts about the trade from MT5 ──────────────────────────────────────────
def trade_facts(plan):
    o = plan.get("order") or {}
    ticket = int(o.get("ticket") or 0)
    deals = list(mt5.history_deals_get(position=ticket) or ()) if ticket else []
    ins = [d for d in deals if d.entry == mt5.DEAL_ENTRY_IN]
    outs = [d for d in deals if d.entry in (mt5.DEAL_ENTRY_OUT, mt5.DEAL_ENTRY_INOUT, mt5.DEAL_ENTRY_OUT_BY)]
    orders = list(mt5.history_orders_get(position=ticket) or ()) if ticket else []
    first = orders[0] if orders else None
    lv = plan.get("levels") or {}
    f = {
        "ticket": ticket, "symbol": plan.get("symbol"), "buy": plan.get("direction") == "BUY",
        "entry": ins[0].price if ins else (plan.get("signal") or {}).get("price"),
        "entry_t": dt.datetime.fromtimestamp(ins[0].time, UTC) if ins else ts((plan.get("order") or {}).get("at")),
        "volume": ins[0].volume if ins else None,
        "sl": (first.sl if first is not None and first.sl else None) or lv.get("stop_loss"),
        "tp": (first.tp if first is not None and first.tp else None) or lv.get("take_profit"),
        "exit": outs[-1].price if outs else (plan.get("result") or {}).get("exit_price"),
        "exit_t": dt.datetime.fromtimestamp(outs[-1].time, UTC) if outs else ts((plan.get("result") or {}).get("closed_at")),
        "pnl": sum(d.profit + d.swap + d.commission for d in outs) if outs else (plan.get("result") or {}).get("pnl"),
        "partials": [(dt.datetime.fromtimestamp(d.time, UTC), d.price, d.volume, d.profit) for d in outs[:-1]],
        "reason": {mt5.DEAL_REASON_SL: "stop loss", mt5.DEAL_REASON_TP: "take profit"}.get(outs[-1].reason, "closed") if outs else "closed",
    }
    return f


def review(plan, f):
    """Measure the trade against the candles. Returns (checks, mistakes, rights, lessons, df, extras)."""
    sym, buy = f["symbol"], f["buy"]
    e, sl, tp, ex = f["entry"], f["sl"], f["tp"], f["exit"]
    t_in, t_out = f["entry_t"], f["exit_t"] or dt.datetime.now(UTC)
    created = ts(plan.get("created_utc")) or t_in
    risk = abs(e - sl) if e and sl else 0
    lv = plan.get("levels") or {}
    df = rates(sym, mt5.TIMEFRAME_M5, min(created, t_in) - dt.timedelta(hours=3), t_out + dt.timedelta(hours=4))
    checks, mistakes, rights, lessons = [], [], [], []
    loss = (f["pnl"] or 0) < 0

    # 1) higher-timeframe trend at entry
    bias = {}
    for name, tf in (("M15", mt5.TIMEFRAME_M15), ("H1", mt5.TIMEFRAME_H1), ("H4", mt5.TIMEFRAME_H4)):
        r = mt5.copy_rates_from(sym, tf, t_in, 300)
        if r is not None and len(r) > 210:
            c = pd.Series(r["close"])
            bias[name] = "up" if ema(c, 50).iloc[-1] >= ema(c, 200).iloc[-1] else "down"
    want = "up" if buy else "down"
    against = [k for k, v in bias.items() if v != want]
    ok = len(against) <= 1
    checks.append((ok, "Trend on the bigger timeframes", ", ".join(f"{k} {v}" for k, v in bias.items()) or "no data"))
    if not ok:
        (mistakes if loss else lessons).append(f"Counter-trend trade: {', '.join(against)} trend was {'down' if buy else 'up'} at entry. "
                                               "Counter-trend set-ups need a stronger confirmation and a closer first target.")
    # 2) stop size vs ATR
    pre = df[df["dt"] <= t_in]
    a14 = float(atr(pre).iloc[-1]) if len(pre) > 20 else 0
    if a14 and risk:
        ratio = risk / a14
        ok = 1.5 <= ratio <= 8
        checks.append((ok, "Stop distance vs normal 5M move (ATR)", f"{risk:.1f} = {ratio:.1f} x ATR {a14:.1f}"))
        if ratio < 1.5:
            mistakes.append(f"Stop too tight: only {ratio:.1f}x the normal 5M move. Normal noise can hit it.")
        elif ratio > 8:
            lessons.append(f"Very wide stop ({ratio:.1f}x ATR): the lot is small and the reward per risk is low.")
    # 3) entry vs plan
    planned = lv.get("entry")
    cond = (plan.get("conditions") or {}).get("fire")
    if planned is None and cond:
        planned = list(cond.values())[0]
    if planned is not None and risk:
        late = (e - planned) if buy else (planned - e)
        ok = late <= 0.25 * abs(planned - sl)
        checks.append((ok, "Entry vs planned entry", f"planned {planned:g}, filled {e:g} ({late:+.1f})"))
        if not ok:
            mistakes.append(f"Late entry: filled {abs(late):.0f} points worse than the plan, which made the stop bigger and the reward smaller.")
    plan_rr = None
    if lv.get("take_profit") and planned is not None and lv.get("stop_loss"):
        d = abs(planned - lv["stop_loss"])
        plan_rr = abs(lv["take_profit"] - planned) / d if d else None
    rr = abs(tp - e) / risk if tp and risk else None
    if rr:
        checks.append((rr >= 1.2, "Reward : risk at entry", f"1:{rr:.2f}" + (f" (plan 1:{plan_rr:.2f})" if plan_rr else "")))
    # 4) excursions during the trade
    during = df[(df["dt"] >= t_in - dt.timedelta(minutes=5)) & (df["dt"] <= t_out)]
    mfe = mae = 0.0
    if len(during) and risk:
        if buy:
            mfe, mae = (during["high"].max() - e) / risk, (e - during["low"].min()) / risk
        else:
            mfe, mae = (e - during["low"].min()) / risk, (during["high"].max() - e) / risk
        tp1 = lv.get("tp1")
        tp1_r = abs(tp1 - e) / risk if tp1 else None
        checks.append((mfe >= 0.5, "Best point in our favour (MFE)", f"{mfe:.2f}R" + (f" (TP1 was {tp1_r:.2f}R)" if tp1_r else "")))
        if loss and mfe >= 0.8:
            mistakes.append(f"The trade was {mfe:.2f}R in profit before it turned. Taking part profit or moving the stop earlier would have saved it.")
        if loss and mfe < 0.2:
            mistakes.append("Price went against us almost immediately: the entry timing or the zone itself was wrong.")
    # 5) what happened after the exit
    after = df[df["dt"] > t_out]
    if loss and len(after) and tp:
        hit_tp = (after["high"].max() >= tp) if buy else (after["low"].min() <= tp)
        tp1 = lv.get("tp1")
        hit_tp1 = tp1 is not None and ((after["high"].max() >= tp1) if buy else (after["low"].min() <= tp1))
        txt = "reached TP" if hit_tp else ("reached TP1" if hit_tp1 else "kept going against us")
        checks.append((not (hit_tp or hit_tp1), "Price in the 4 hours after the stop", txt))
        if hit_tp or hit_tp1:
            mistakes.append(f"Stop hunt: after stopping us out, price {txt}. The idea was right; the stop sat where other traders' stops were (just beyond an obvious level). Next time put the stop beyond the liquidity, or wait for the sweep.")
        else:
            lessons.append("After the stop, price kept going against the plan: the market structure really changed. The stop did its job.")
    # 6) timing
    h, wd = t_in.hour, t_in.weekday()
    thin = wd >= 5 or (wd == 6) or h in (21, 22, 23)
    checks.append((not thin, "Timing of the entry", f"{t_in.strftime('%a %H:%M')} UTC ({bd(t_in)[11:]} BD)" + (" - thin weekend / late session" if thin else "")))
    if thin and loss:
        mistakes.append("Entered in thin liquidity (weekend / late session / around the weekly close): fake moves and stop hunts are more common.")
    # duration
    mins = (t_out - t_in).total_seconds() / 60 if t_in else 0
    if loss:
        lessons.append("Keep risk the same next time: one loss is normal inside an edge. Judge the plan over 20+ trades, not one.")
    else:
        rights.append(f"Plan followed and closed in profit after {mins:.0f} minutes (best point {mfe:.2f}R).")
        if mfe > 0 and rr and mfe < rr:
            lessons.append("Target was ambitious for the move that came: compare the final TP with the nearest liquidity next time.")
    for ok, name, val in checks:
        if ok and loss:
            rights.append(f"{name}: {val}")
    return checks, mistakes, rights, lessons, df, {"mfe": mfe, "mae": mae, "minutes": mins, "rr": rr, "bias": bias, "atr": a14}


def chart(path, plan, f, df):
    sym, buy = f["symbol"], f["buy"]
    lv = plan.get("levels") or {}
    if df.empty:
        return None
    d = df.tail(260)
    fig, ax = plt.subplots(figsize=(10, 4.6), dpi=130)
    x = mdates.date2num(d["dt"].dt.tz_convert(BD).dt.tz_localize(None))
    w = (x[1] - x[0]) * 0.6 if len(x) > 1 else 0.002
    for xi, o, h, low, c in zip(x, d["open"], d["high"], d["low"], d["close"]):
        ax.vlines(xi, low, h, color="#444444", linewidth=0.6)
        ax.add_patch(plt.Rectangle((xi - w / 2, min(o, c)), w, max(abs(c - o), 1e-9), facecolor="#FFFFFF" if c >= o else "#333333",
                                   edgecolor="#333333", linewidth=0.5))
    if lv.get("zone_low") is not None and lv.get("zone_high") is not None:
        ax.axhspan(lv["zone_low"], lv["zone_high"], color="#999999", alpha=0.18)
    for val, lab, ls in ((f["entry"], "ENTRY", "-"), (f["sl"], "SL", "--"), (f["tp"], "TP", "--"), (lv.get("tp1"), "TP1", ":")):
        if val:
            ax.axhline(val, color="#111111", linewidth=0.8, linestyle=ls)
            ax.text(x[-1], val, f" {lab} {val:g}", va="center", fontsize=7, color="#111111")
    for t, p, mk in ((f["entry_t"], f["entry"], "^" if buy else "v"), (f["exit_t"], f["exit"], "x")):
        if t and p:
            ax.plot(mdates.date2num(t.astimezone(BD).replace(tzinfo=None)), p, marker=mk, color="#000000", markersize=8)
    ax.xaxis.set_major_formatter(mdates.DateFormatter("%H:%M"))
    ax.set_title(f"{sym} M5 (Dhaka time)", fontsize=9, loc="left")
    ax.grid(alpha=0.15)
    ax.tick_params(labelsize=7)
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return path


def _wrap(c, txt, x, y, width, font=None, size=9, lead=12.5):
    font = font or F
    for para in str(txt).split("\n"):
        words, line = para.split(), ""
        for wd in words:
            test = (line + " " + wd).strip()
            if pdfmetrics.stringWidth(test, font, size) > width and line:
                c.setFont(font, size)
                c.drawString(x, y, line)
                y -= lead
                line = wd
            else:
                line = test
        c.setFont(font, size)
        c.drawString(x, y, line)
        y -= lead
    return y


def build(plan, out=None):
    """Write the journal PDF for a plan and return its path."""
    f = trade_facts(plan)
    checks, mistakes, rights, lessons, df, ex = review(plan, f)
    OUT_DIR.mkdir(exist_ok=True)
    out = Path(out or OUT_DIR / f"{plan['id']}.pdf")
    img = chart(out.with_suffix(".png"), plan, f, df)
    pnl = f["pnl"] or 0
    band = 0.1 * float((plan.get("order") or {}).get("risk_usd") or 1)
    res = "WIN" if pnl > band else ("LOSS" if pnl < -band else "BREAKEVEN")
    W, H = A4
    c = canvas.Canvas(str(out), pagesize=A4)
    c.setTitle(f"Trade journal - {plan.get('name')}")
    m = 16 * mm
    # page 1
    c.setFont(FB, 16)
    c.setFillColor(INK)
    c.drawString(m, H - m - 4, "TRADE JOURNAL")
    c.setFont(F, 9)
    c.setFillColor(MID)
    c.drawString(m, H - m - 18, f"{plan.get('name')}  ·  {f['symbol']}  ·  plan made {bd(ts(plan.get('created_utc')))} BD")
    c.setFillColor(GREEN if pnl > 0 else RED if pnl < 0 else MID)
    c.setFont(FB, 22)
    c.drawRightString(W - m, H - m - 6, f"{res}  {pnl:+.2f} USD")
    y = H - m - 40
    c.setStrokeColor(LIGHT)
    c.line(m, y, W - m, y)
    y -= 16
    risk = abs((f["entry"] or 0) - (f["sl"] or 0))
    r_mult = (pnl / float((plan.get("order") or {}).get("risk_usd") or 1)) if pnl else 0
    rows = [("Direction", "BUY" if f["buy"] else "SELL"), ("Entry", f"{f['entry']:g}  at {bd(f['entry_t'])}" if f["entry"] else "-"),
            ("Stop loss", f"{f['sl']:g}  ({risk:.1f} points)" if f["sl"] else "-"), ("Take profit", f"{f['tp']:g}" if f["tp"] else "-"),
            ("TP1", f"{(plan.get('levels') or {}).get('tp1', '-')}"), ("Exit", f"{f['exit']:g}  at {bd(f['exit_t'])}  ({f['reason']})" if f["exit"] else "-"),
            ("Size", f"{f['volume']:g} lot" if f["volume"] else "-"), ("Result", f"{pnl:+.2f} USD  ({r_mult:+.2f}R)  ·  {ex['minutes']:.0f} min in trade"),
            ("Best / worst point", f"+{ex['mfe']:.2f}R / -{ex['mae']:.2f}R")]
    for p_ in f["partials"]:
        rows.append(("Partial close", f"{p_[2]:g} lot at {p_[1]:g} ({bd(p_[0])[11:]})  {p_[3]:+.2f} USD"))
    for k, v in rows:
        c.setFont(F, 9)
        c.setFillColor(MID)
        c.drawString(m, y, k)
        c.setFont(FM, 9)
        c.setFillColor(INK)
        c.drawString(m + 40 * mm, y, v)
        y -= 13
    if img:
        h_img = 92 * mm
        c.drawImage(str(img), m, y - h_img - 6, width=W - 2 * m, height=h_img, preserveAspectRatio=True, anchor="w")
        y -= h_img + 14
    c.setFont(FB, 11)
    c.setFillColor(INK)
    c.drawString(m, y, "Checklist (measured from the candles)")
    y -= 14
    for ok, name, val in checks:
        c.setFillColor(GREEN if ok else RED)
        c.setFont(FB, 9)
        c.drawString(m, y, "OK" if ok else "X")
        c.setFillColor(INK)
        c.setFont(F, 9)
        c.drawString(m + 10 * mm, y, name)
        c.setFont(FM, 8.5)
        c.setFillColor(MID)
        c.drawString(m + 72 * mm, y, str(val)[:70])
        y -= 12.5
    c.setFont(F, 7.5)
    c.setFillColor(MID)
    c.drawString(m, 10 * mm, "SEAN ALGO · My Plans journal · generated automatically when the trade closed")
    c.showPage()
    # page 2
    y = H - m
    sections = [("Mistakes / why it lost" if pnl < 0 else "What went right", mistakes if pnl < 0 else rights),
                ("What still went right" if pnl < 0 else "Things to watch", rights if pnl < 0 else mistakes),
                ("Lessons for the next plan", lessons)]
    for title, items in sections:
        c.setFont(FB, 12)
        c.setFillColor(INK)
        c.drawString(m, y, title)
        y -= 15
        for it in items or ["Nothing to note."]:
            c.setFont(FB, 9)
            c.drawString(m, y, "-")
            y = _wrap(c, it, m + 5 * mm, y, W - 2 * m - 5 * mm) - 3
        y -= 6
    c.setFont(FB, 12)
    c.drawString(m, y, "The plan (analysis before the trade)")
    y -= 15
    y = _wrap(c, plan.get("analysis") or plan.get("note") or "-", m, y, W - 2 * m, size=8.5, lead=11.5) - 6
    if plan.get("journal_notes"):
        c.setFont(FB, 12)
        c.drawString(m, y, "Review notes")
        y -= 15
        y = _wrap(c, plan["journal_notes"], m, y, W - 2 * m, size=9) - 6
    c.setFont(FB, 12)
    c.drawString(m, y, "Timeline (Dhaka time)")
    y -= 15
    for ev in (plan.get("events") or [])[-18:]:
        if y < 22 * mm:
            break
        c.setFont(FM, 8)
        c.setFillColor(MID)
        c.drawString(m, y, bd(ts(ev.get("t"))))
        c.setFillColor(INK)
        y = _wrap(c, ev.get("text", ""), m + 34 * mm, y, W - 2 * m - 34 * mm, size=8, lead=10.5) - 2
    c.setFont(F, 7.5)
    c.setFillColor(MID)
    c.drawString(m, 10 * mm, "Estimates from MT5 candles. Not financial advice; judge a plan type over many trades.")
    c.save()
    if img:
        Path(img).unlink(missing_ok=True)
    return out


# ── delivery ─────────────────────────────────────────────────────────────────
def upload(cfg, plan_id, pdf):
    body = json.dumps({"pdf_b64": base64.b64encode(Path(pdf).read_bytes()).decode()}).encode()
    req = urllib.request.Request(f"{cfg['api_base'].rstrip('/')}/api/plans/{plan_id}/journal", data=body,
                                 headers={"Content-Type": "application/json", "X-Placer-Key": cfg["placer_key"],
                                          "User-Agent": "sean-mt5-autotrader"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def send_telegram(cfg, pdf, caption):
    boundary = uuid.uuid4().hex
    parts = []
    for k, v in (("chat_id", str(cfg["telegram_chat_id"])), ("caption", caption[:1000])):
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="document"; filename="{Path(pdf).name}"\r\n'
                 f"Content-Type: application/pdf\r\n\r\n".encode() + Path(pdf).read_bytes() + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode())
    req = urllib.request.Request(f"https://api.telegram.org/bot{cfg['telegram_token']}/sendDocument", data=b"".join(parts),
                                 headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


if __name__ == "__main__":
    cfg = json.loads((HERE / "autotrader.local.json").read_text(encoding="utf-8"))
    plans = json.loads((HERE / "plans.json").read_text(encoding="utf-8"))
    pid = sys.argv[1]
    if not mt5.initialize():
        raise SystemExit("Open MetaTrader 5 first.")
    pdf = build(plans[pid])
    print("built", pdf)
    if "--no-send" not in sys.argv:
        print(upload(cfg, pid, pdf))
