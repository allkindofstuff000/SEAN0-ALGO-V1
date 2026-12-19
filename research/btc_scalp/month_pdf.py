"""month_pdf.py <out.pdf>: 2-page black-and-white A4 report from out/month.json (made by month.py)."""
import io, json, sys
from pathlib import Path
import numpy as np, pandas as pd
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt, matplotlib.dates as md
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas
M = json.loads((Path(__file__).with_name("out") / "month.json").read_text()); T = M["trades"]; H6 = 6 * 3_600_000
iso = lambda t: pd.Timestamp(int(t) + H6, unit="ms"); W, H = A4; L, R = 42, W - 42
win = [x for x in T if x["gross"] > 0]; cnt = lambda q, w: sum(x["why"] == w for x in q); net = lambda q: sum(x["r"] for x in q); gr = lambda q: sum(x["gross"] for x in q)
buys, sells = [x for x in T if x["side"] == 1], [x for x in T if x["side"] == -1]
c = canvas.Canvas(sys.argv[1], pagesize=A4); c.setTitle("BTC VWAP scalp - last month")
def txt(x, y, s, sz=9.5, b=False, al="l"):
    c.setFont("Helvetica-Bold" if b else "Helvetica", sz); (c.drawString if al == "l" else c.drawRightString if al == "r" else c.drawCentredString)(x, y, s)
def head(t, pg):
    txt(L, H - 46, t, 17, True); txt(L, H - 62, f"{iso(M['t0']):%d %b} to {iso(M['end']):%d %b %Y}, Dhaka time. Backtest on Binance BTCUSDT candles, not real trades.", 9)
    c.setLineWidth(1.2); c.line(L, H - 69, R, H - 69); txt(R, 24, f"Page {pg} of 2", 8, al="r"); txt(L, 24, "Past results, not financial advice.", 8)
def table(y, cols, rows, sz=9, rh=14.5, bold0=True):
    c.setFillGray(.88); c.rect(L, y - 4, R - L, rh, 0, 1); c.setFillGray(0)
    for (x, al, h) in cols: txt(x, y, h, sz, True, al)
    for r in rows:
        y -= rh
        for (x, al, _), v in zip(cols, r): txt(x, y, v, sz, bold0 and x == cols[0][0], al)
        c.setLineWidth(.3); c.setStrokeGray(.7); c.line(L, y - 4, R, y - 4); c.setStrokeGray(0)
    return y - rh
head("BTC VWAP scalp: last month", 1)
bw = (R - L - 30) / 4; y = H - 128
k = b = 0
for x in T: k = k + 1 if x["r"] < 0 else 0; b = max(b, k)
eq = np.r_[0, np.cumsum([x["r"] for x in T])]; dd = (np.maximum.accumulate(eq) - eq).max(); dys = (M["end"] - M["t0"]) / 86_400_000
for i, (v, s) in enumerate(((f"{net(T):+.1f}R", "result after costs"), (f"{len(T)}", f"trades, {len(T) / dys:.1f} a day"), (f"{100 * len(win) / len(T):.0f}%", f"win rate ({len(win)} of {len(T)})"), (f"{b}", "losses in a row (worst)"))):
    x = L + i * (bw + 10); c.setLineWidth(1); c.rect(x, y, bw, 48); txt(x + bw / 2, y + 23, v, 18, True, "c"); txt(x + bw / 2, y + 9, s, 8.5, al="c")
y -= 20; txt(L, y, "The rules", 11, True)
for s in ("30-minute chart. Price was at least 1 x ATR away from the daily VWAP in the last 12 candles.", "Buy when a candle closes back above the VWAP. Sell when it closes back below.", "SL 1 x ATR, TP 3 x ATR (3R). Close after 12 hours if neither is hit. One trade at a time."):
    y -= 13; txt(L + 8, y, "-  " + s, 9.2)
plt.rcParams["font.family"] = "Arial"
fig, (a1, a2) = plt.subplots(2, 1, figsize=(7.1, 3.75), dpi=200, sharex=True, gridspec_kw=dict(height_ratios=[1.25, 1], hspace=.12))
px = M["px"]
a1.plot([iso(p[0]) for p in px], [p[1] for p in px], color="black", lw=.9)
for q, m, f, lb in ((buys, "^", "white", "Buy"), (sells, "v", "black", "Sell")): a1.scatter([iso(x["t_in"]) for x in q], [x["entry"] for x in q], marker=m, s=22, facecolor=f, edgecolor="black", lw=.7, zorder=3, label=lb)
a1.set_ylabel("BTC price ($)", fontsize=8); a1.legend(fontsize=7.5, frameon=False, loc="upper right"); a1.yaxis.set_major_formatter(lambda v, _: f"{v:,.0f}")
a2.step([iso(M["t0"])] + [iso(x["t_out"]) for x in T], eq, where="post", color="black", lw=1.4); a2.axhline(0, color="gray", lw=.6); a2.set_ylabel("Total result (R)", fontsize=8)
a2.annotate(f"{eq[-1]:+.1f}R", (iso(T[-1]["t_out"]), eq[-1]), xytext=(4, -3), textcoords="offset points", fontsize=8, fontweight="bold"); a2.xaxis.set_major_locator(md.DayLocator(interval=4)); a2.xaxis.set_major_formatter(md.DateFormatter("%d %b")); a2.set_xlim(iso(M["t0"]), iso(M["end"]) + pd.Timedelta(days=2))
for a in (a1, a2): a.tick_params(labelsize=7.5); a.grid(color="0.9", lw=.5); [a.spines[s].set_visible(False) for s in ("top", "right")]
buf = io.BytesIO(); fig.savefig(buf, bbox_inches="tight"); buf.seek(0); im = ImageReader(buf); iw, ih = im.getSize(); hh = (R - L) * ih / iw
y -= 12 + hh; c.drawImage(im, L, y, R - L, hh); y -= 20
cols = [(L + 6, "l", "Part"), (L + 190, "r", "Trades"), (L + 250, "r", "Win rate"), (L + 300, "r", "TP"), (L + 345, "r", "SL"), (L + 400, "r", "Time exit"), (R - 8, "r", "After costs")]
row = lambda n, q: [n, str(len(q)), f"{100 * sum(x['gross'] > 0 for x in q) / len(q):.0f}%", str(cnt(q, "target")), str(cnt(q, "stop")), str(cnt(q, "time")), f"{net(q):+.1f}R"]
rows = [row("All trades", T), row("Buys", buys), row("Sells", sells)]
for w in range(5):
    q = [x for x in T if (x["t_in"] - M["t0"]) // (7 * 86_400_000) == w]; s = iso(M["t0"] + w * 7 * 86_400_000); e = min(s + pd.Timedelta(days=6), iso(M["end"]))
    if q: rows.append(row(f"Week {w + 1}: {s:%d %b} - {e:%d %b}", q))
y = table(y, cols, rows) - 14
txt(L, y, "What it means", 11, True)
for s in (f"All the profit came from sells ({net(sells):+.1f}R). BTC fell from about ${px[0][1]:,.0f} to ${px[-1][1]:,.0f}. Buys {"made" if net(buys) > 0 else "lost"} {abs(net(buys)):.1f}R.", "This was a better month than usual. A normal 30 days in the last 2 years ended near 0R, and half of them lost.",
          f"Biggest drop on the way: {dd:.1f}R. At $10 risk a trade that is about ${dd * 10:.0f}, and the month made about ${net(T) * 10:.0f}.", "One month is too short to prove a strategy. Test it with alerts before using real money."):
    y -= 13.5; txt(L + 8, y, "-  " + s, 9.2)
p1 = y; c.showPage(); head("Every trade, last month", 2)
half = (len(T) + 1) // 2; cw = (R - L - 16) / 2; y0 = H - 88; rh = (y0 - 70) / (half + 1); rh = min(rh, 16)
for side in (0, 1):
    X = L + side * (cw + 16); xs = [(X + 3, "l"), (X + 21, "l"), (X + 91, "l"), (X + 157, "r"), (X + 199, "r"), (X + cw - 3, "r")]
    c.setFillGray(.88); c.rect(X, y0 - 4, cw, 14, 0, 1); c.setFillGray(0)
    for (x, al), h in zip(xs, ("#", "Entry time", "Side", "Entry", "Exit", "R")): txt(x, y0, h, 8, True, al)
    for i, x in enumerate(T[side * half:(side + 1) * half]):
        yy = y0 - (i + 1) * rh; good = x["gross"] > 0
        for (xx, al), v in zip(xs, (str(side * half + i + 1), f"{iso(x['t_in']):%d %b %H:%M}", "Buy" if x["side"] == 1 else "Sell", f"{x['entry']:,.0f}", {"target": "TP", "stop": "SL", "time": "Time"}[x["why"]], f"{x['r']:+.2f}")): txt(xx, yy, v, 8, good, al)
        c.setLineWidth(.25); c.setStrokeGray(.8); c.line(X, yy - 3.5, X + cw, yy - 3.5); c.setStrokeGray(0)
txt(L, 46, "Bold = winning trade. R is after costs: 0.02% round trip plus the overnight fee on buys. If a candle touched both SL and TP, it counts as SL.", 8)
c.save(); print("bottom of page 1 at", round(p1), "| rows per column", half, "row height", round(rh, 1), "| DD", round(dd, 1))
