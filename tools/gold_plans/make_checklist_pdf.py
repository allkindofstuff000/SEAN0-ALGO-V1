"""Printable black-and-white checklist of the gold plan method (METHOD.md section 12 + the grade boxes).

    .venv-mt5/Scripts/python.exe tools/gold_plans/make_checklist_pdf.py [out.pdf]

Page 1 = the 25 pre-send checks with tick boxes (one box for the shared map checks, A / B / C boxes for the
per-plan checks). Page 2 = grade boxes per plan, the two volume profiles, entry rules, order flow quick read and
the plan row order. Keep the text in step with METHOD.md when the method changes.
"""
import sys
from pathlib import Path

from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import simpleSplit
from reportlab.pdfgen import canvas

W, H = A4
M = 36                      # page margin
BLACK, GRAY, LIGHT = (0, 0, 0), (0.35, 0.35, 0.35), (0.85, 0.85, 0.85)
F, FB = "Helvetica", "Helvetica-Bold"

# (group title, [(number, title, detail, per_plan)])
CHECKS = [
    ("A. TIME", [
        (1, "Session and daily pause", "No entry in the thin hour before the pause; plans cancelled into it. Friday: flat by 02:00 Dhaka.", False),
        (2, "News", "No new entries 30 min before to 15 min after a US High release (News page).", False),
    ]),
    ("B. MAP", [
        (3, "Daily / H4 range", "The outside pools: PDH / PDL, PWH / PWL, week high / low.", False),
        (4, "H1 trend", "EMA50 vs EMA200, and where the H1 EMA200 sits.", False),
        (5, "Structure labels (structure.py)", "H4 / H1 / M5 swings, the Bias line, a Kills row per plan.", True),
        (6, "Ceilings and floors (L013 / L014)", "H4 / daily first, 2-4 zones, round numbers; a flip needs break + retest; many tests = break warning.", False),
        (7, "Liquidity map", "Buy-side and sell-side pools above and below, each marked swept / not swept.", False),
        (8, "Inside levels", "5m / 15m gaps, the order block, the range middle.", False),
        (9, "Session profile SVP (volume_profile.py)", "Yesterday POC / VAH / VAL, naked POC, today's value, 2-day thick / thin zones, MULTI-PEAK?", False),
        (10, "Swing FRVP on the last H1 leg (+ M15 leg)", "Leg POC, thick / thin zones; OB / gap at a thin-zone edge? price in chop? leg still running? FRVP re-anchored.", True),
        (11, "Flow", "Which pool was taken, which inside level price returns to, which pool is next.", False),
    ]),
    ("C. SETUP", [
        (12, "Entry model", "Sweep -> order block -> gap on the pullback. Never mid-range, never the big candle's close.", True),
        (13, "Trigger", "Which candle CLOSE: 5-min to enter, 15-min = the idea failed.", True),
        (14, "Don't chase", "The price beyond which the plan is missed.", True),
        (15, "SL", "Beyond the protecting pool, the whole zone and the thick / thin zone edge.", True),
        (16, "TP", "TP1 at the nearest pool or before the next thick zone (half off, SL to entry); TP3 next real pool, about 2R.", True),
        (17, "Grade A / B / C", "From the grade boxes (page 2). Against the H1 trend = B- at best.", True),
    ]),
    ("D. ORDER FLOW (BOOKMAP)", [
        (18, "Walls", "Price, lots, both cases (stacked / pulled); counts only when price trades into it and it holds.", True),
        (19, "CVD", "Value now + numbers per plan: SETUP / ENTRY / SKIP, then HOLD / CAREFUL / GET OUT.", True),
        (20, "Bubbles", "Green / red THROUGH a wall (eaten) vs AT a wall (absorbed); wall gone with no bubbles = pulled.", True),
    ]),
    ("E. PLAN ROWS", [
        (21, "MT5 prices", "GC minus the live gap (GC last vs MT5 bid, checked now).", True),
        (22, "Cancel", "The Kills swing, time-out, news.", True),
        (23, "Pros and Cons", "For every plan.", True),
    ]),
    ("F. DELIVERY", [
        (24, "Chat + Word doc", "Fixed format in chat, then make_plan_doc.js + check_pages.py (2 read pages + 1 per plan).", False),
        (25, "TradingView SEAN 7", "Monochrome levels, short labels, red / green box per plan, FRVP on the last H1 leg.", False),
    ]),
]

GRADE_BOXES = [
    "H1 trend agrees",
    "A real pool was swept and price closed back",
    "Strong move away (about 1.2 x ATR or more)",
    "Entry at the gap on the pullback",
    "Stop beyond the sweep",
    "Target 2R or the next pool",
    "Entry at a leg thin-zone edge or a value edge, TP1 before the next thick zone",
]


class Page:
    def __init__(self, c):
        self.c, self.y = c, H - M

    def text(self, x, s, font=F, size=9, color=BLACK, width=None, lead=None):
        """Write s at x (wrapped to width), move y down. Returns lines used."""
        c = self.c
        c.setFont(font, size)
        c.setFillColorRGB(*color)
        lines = simpleSplit(s, font, size, width or (W - M - x))
        for ln in lines:
            self.y -= lead or size * 1.25
            c.drawString(x, self.y, ln)
        return len(lines)

    def rule(self, weight=0.6, color=BLACK, gap=4):
        self.y -= gap
        self.c.setStrokeColorRGB(*color)
        self.c.setLineWidth(weight)
        self.c.line(M, self.y, W - M, self.y)

    def box(self, x, y, s=8.5):
        self.c.setStrokeColorRGB(*BLACK)
        self.c.setLineWidth(0.8)
        self.c.rect(x, y, s, s)


def header(p, title, sub):
    c = p.c
    p.y -= 18
    c.setFont(FB, 17)
    c.setFillColorRGB(*BLACK)
    c.drawString(M, p.y, title)
    p.text(M, sub, size=9, color=GRAY)
    p.rule(1.2, gap=6)


def footer(c, n):
    c.setFont(F, 7.5)
    c.setFillColorRGB(*GRAY)
    c.drawString(M, 22, "SEAN ALGO gold plan method (tools/gold_plans/METHOD.md). Chart read, not financial advice.")
    c.drawRightString(W - M, 22, f"page {n} / 2")


def page_one(c):
    p = Page(c)
    header(p, "GOLD PLAN CHECKLIST: 25 CHECKS BEFORE A PLAN IS SENT",
           "Sweep -> order block -> gap  |  structure + ceilings / floors  |  SVP map + swing FRVP  |  Bookmap walls, CVD, bubbles")
    # fill-in line
    p.y -= 14
    c.setFont(F, 8.5)
    c.setFillColorRGB(*BLACK)
    seg = (W - 2 * M) / 6
    for i, lab in enumerate(("Date", "Time (Dhaka)", "GC", "MT5", "Gap", "Plans")):
        x = M + i * seg
        c.drawString(x, p.y, lab)
        c.setLineWidth(0.5)
        c.line(x + c.stringWidth(lab, F, 8.5) + 3, p.y - 1.5, x + seg - 8, p.y - 1.5)
    p.y -= 4
    c.setFont(F, 7.5)
    c.setFillColorRGB(*GRAY)
    p.y -= 10
    c.drawString(M, p.y, "ALL = one tick for the whole plan set.  A  B  C = tick for each plan.  A \"no\" is an answer, a blank is not.")
    p.y -= 2
    xbox = W - M - 70          # first of the A / B / C boxes; ALL box at xbox + 58
    for g, items in CHECKS:
        p.y -= 13
        c.setFillColorRGB(*LIGHT)
        c.rect(M, p.y - 3.5, W - 2 * M, 13, stroke=0, fill=1)
        c.setFillColorRGB(*BLACK)
        c.setFont(FB, 9)
        c.drawString(M + 4, p.y, g)
        c.setFont(FB, 7.5)
        if any(it[3] for it in items):
            for i, L in enumerate("ABC"):
                c.drawCentredString(xbox + 4.25 + i * 17, p.y, L)
        if not all(it[3] for it in items):
            c.drawCentredString(xbox + 62.25, p.y, "ALL")
        p.y -= 3
        for n, t, d, per in items:
            top = p.y
            p.y -= 11.5
            c.setFont(FB, 9)
            c.setFillColorRGB(*BLACK)
            c.drawRightString(M + 16, p.y, f"{n}.")
            if per:
                for i in range(3):
                    p.box(xbox + i * 17, p.y - 1.5)
            else:
                p.box(xbox + 58, p.y - 1.5)
            c.drawString(M + 22, p.y, t)
            tw = c.stringWidth(t, FB, 9)
            # detail: on the same line if it fits, else below
            dw = xbox - 10 - (M + 22)
            rest = dw - tw - 8
            if c.stringWidth(d, F, 8.3) <= rest:
                c.setFont(F, 8.3)
                c.setFillColorRGB(*GRAY)
                c.drawString(M + 22 + tw + 8, p.y, d)
            else:
                p.text(M + 22, d, size=8.3, color=GRAY, width=dw, lead=10.2)
            p.y -= 3.5
            c.setStrokeColorRGB(*LIGHT)
            c.setLineWidth(0.4)
            c.line(M + 22, p.y, W - M, p.y)
    # closing note
    p.y -= 14
    p.text(M, "Still a C after all 25 checks = draw it as \"C, half size, or skip\". The checklist makes the read complete; "
              "it does not make the edge proven (the method is not backtested).", size=8.3, color=GRAY, lead=10.5)
    footer(c, 1)


def page_two(c):
    p = Page(c)
    header(p, "GRADE, PROFILES, ENTRY, ORDER FLOW", "Page 2: the reference you need while ticking page 1")

    def section(title):
        p.y -= 16
        c.setFillColorRGB(*LIGHT)
        c.rect(M, p.y - 3.5, W - 2 * M, 13, stroke=0, fill=1)
        c.setFillColorRGB(*BLACK)
        c.setFont(FB, 9)
        c.drawString(M + 4, p.y, title)
        p.y -= 2

    def bullets(rows, size=8.6, lead=10.6):
        for b in rows:
            p.y -= 2.5
            if isinstance(b, tuple):
                k, v = b
                c.setFont(FB, size)
                c.setFillColorRGB(*BLACK)
                kw = c.stringWidth(k + "  ", FB, size)
                y0 = p.y - lead
                c.drawString(M + 8, y0, k)
                lines = simpleSplit(v, F, size, W - 2 * M - 8 - kw)
                c.setFont(F, size)
                for i, ln in enumerate(lines):
                    c.drawString(M + 8 + kw, y0 - i * lead, ln)
                p.y = y0 - (len(lines) - 1) * lead
            else:
                c.setFillColorRGB(*BLACK)
                c.circle(M + 10, p.y - lead + 2.8, 1.1, stroke=0, fill=1)
                p.text(M + 16, b, size=size, width=W - 2 * M - 16, lead=lead)

    # grade boxes
    section("GRADE BOXES (more ticks = higher grade)")
    xbox = W - M - 52
    c.setFont(FB, 7.5)
    for i, L in enumerate("ABC"):
        c.drawCentredString(xbox + 4.25 + i * 17, p.y - 9, L)
    p.y -= 9
    for i, g in enumerate(GRADE_BOXES, 1):
        p.y -= 12.5
        c.setFont(F, 8.8)
        c.setFillColorRGB(*BLACK)
        c.drawString(M + 8, p.y, f"{i}.  {g}")
        for j in range(3):
            p.box(xbox + j * 17, p.y - 1.5)
    p.y -= 4
    p.text(M + 8, "6-7 ticks = A  |  4-5 = B  |  3 or fewer = C.  Against the H1 trend = B- at best (half size).",
           font=FB, size=8.6, lead=11)

    section("VOLUME PROFILE: TWO PROFILES, TWO JOBS")
    bullets([
        ("Session SVP = the map:", "yesterday and today POC / VAH / VAL, naked POC (a magnet), 2-day thick (HVN) and thin (LVN) zones. "
                                   "In or out of value, targets."),
        ("Swing FRVP = the entry check:", "the last H1 leg (swing high -> low that broke structure) + the M15 leg: its POC, thick zones "
                                          "(chop) and thin zones (= its gap)."),
        ("Entry:", "OB / gap at the EDGE of a thin zone = good. Middle of a thick zone = chop, noise hits the stop."),
        ("Thin zone = fast lane:", "a 5-min close inside it usually runs to the next thick zone. A limit resting inside it is weak."),
        ("SL / TP:", "SL beyond the zone edge the idea uses. TP1 a little before the next thick zone or POC."),
        ("MULTI-PEAK:", "the 70% value edges are fragile, so the thick / thin zones lead. Leg still running = no pullback = no entry yet."),
    ])

    section("ENTRY RULES")
    bullets([
        "Sweep -> order block -> gap: price takes a pool (the trap), moves away hard (leaves a gap), enter on the pullback into the gap / OB.",
        "Wait for the CLOSE: a wick through a level is not a break (5-min to enter, 15-min = the idea failed).",
        "Break and retest: after a 15-min close through a level, wait for the retest and a 1-min rejection.",
        "Don't chase: past the entry zone = let it go. SL beyond the pool that protects the idea, never just behind an obvious high / low.",
        "TP1 at the nearest pool (half off, SL to entry), TP3 at the next real pool, about 2R.",
    ])

    section("ORDER FLOW QUICK READ (BOOKMAP)")
    bullets([
        ("Walls:", "STACKED = holds and refills. PULLED = cancelled before price gets there. Count a wall only when price trades into it and it holds."),
        ("CVD:", "price and CVD the same way = real move. CVD falls, price holds = buyers soak up selling (bounce). "
                 "CVD rises, price stalls = a sell wall soaks up buying (drop)."),
        ("Bubbles THROUGH a wall:", "the wall shrinks to nothing = EATEN, price breaks that way."),
        ("Bubbles AT a wall:", "the wall refills, price doesn't move = ABSORBED, the wall side wins."),
        ("Wall gone, no bubbles:", "PULLED, not eaten: the move can be fast but often snaps back."),
    ])

    section("PLAN ROWS (ALWAYS THIS ORDER)")
    bullets([
        "Wait for  |  Entry  |  SL (why)  |  TP1 / TP2 / TP3 (R, half off at TP1, SL to entry)  |  MT5 (GC minus gap)  |  Cancel  |  "
        "Orders (stacked vs pulled)  |  CVD check  |  Bubbles  |  Pros  |  Cons",
        "Market read before the plans: Structure (H4 / H1 / M5 / Bias / Kills X) + Volume profile (Yesterday / Today / HVN / LVN / "
        "Leg / Now / Profile X) + Order book + Liquidity map.",
    ])
    footer(c, 2)


def main():
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "reports/gold_plans/Gold_plan_checklist.pdf")
    out.parent.mkdir(parents=True, exist_ok=True)
    c = canvas.Canvas(str(out), pagesize=A4)
    c.setTitle("Gold plan checklist")
    c.setAuthor("SEAN ALGO")
    page_one(c)
    c.showPage()
    page_two(c)
    c.showPage()
    c.save()
    print("wrote", out)


if __name__ == "__main__":
    main()
