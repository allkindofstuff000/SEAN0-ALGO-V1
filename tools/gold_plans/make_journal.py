"""Gold plan journal (Excel): one row per plan, with the swing structure and ceiling / floor fields.

Usage (repo root): .venv-mt5/Scripts/python.exe tools/gold_plans/make_journal.py [out.xlsx] [--force]
Default out = reports/journal/Gold_Plan_Journal.xlsx (reports/ is not in git). Refuses to overwrite an existing
journal (it holds the owner's trades) unless --force. Recalculate in Excel after building (the formulas have no
cached values until then): see recalc_excel() below, run automatically.

Sheets: Guide (how to fill it + the rules), Journal (the log), Stats (win rate / R by every field), Lists (drop-downs).
"""
import subprocess
import sys
from datetime import date, time
from pathlib import Path

from openpyxl import Workbook
from openpyxl.comments import Comment
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

F = "Arial"
FIRST, LAST = 3, 1002          # journal data rows
GREY = PatternFill("solid", fgColor="EDEDED")      # formula cells (do not type)
HEAD = PatternFill("solid", fgColor="262626")
GROUP = PatternFill("solid", fgColor="D9D9D9")
thin = Side(style="thin", color="BFBFBF")
BOX = Border(left=thin, right=thin, top=thin, bottom=thin)

LISTS = {
    "Session": ["Asia", "London", "New York", "London-NY overlap"],
    "Plan": ["A", "B", "C", "D", "E", "F"],
    "Side": ["BUY", "SELL"],
    "Setup": ["Sweep > OB > FVG", "Break and retest", "Range edge fade", "Other"],
    "Grade": ["A", "B", "C"],
    "Structure": ["UP", "DOWN", "SQUEEZE", "WIDENING"],
    "Swept": ["Swing high", "Swing low", "Equal highs", "Equal lows", "PDH", "PDL", "PWH", "PWL", "Asia high",
              "Asia low", "London high", "London low", "Round number", "None"],
    "TF": ["M5", "M15", "H1", "H4", "D", "W"],
    "YesNo": ["Yes", "No"],
    "Zone": ["Ceiling", "Floor", "None (mid-range)"],
    "ZoneTF": ["H1", "H4", "D", "W"],
    "Confluence": ["Round number", "PDH / PDL", "PWH / PWL", "Flip (break + retest)", "Gap / FVG", "Several", "None"],
    "EntryType": ["FVG", "OB", "Retest", "Limit at zone", "Market"],
    "CVD": ["For us (divergence)", "Agrees", "Against", "Not checked"],
    "Walls": ["Stacked (for us)", "Pulled", "Eaten", "None", "Not checked"],
    "Bubbles": ["Through (for us)", "At wall, absorbed (for us)", "Against", "Not checked"],
    "OF": ["Yes", "No", "Not checked"],
    "Status": ["Waiting", "Filled", "Not filled", "Cancelled", "Missed"],
    "Exit": ["SL", "TP1 then BE", "TP2", "TP3", "Manual"],
}

# (group, header, width, kind, list or formula template). Formula templates use {r} for the row.
COLS = [
    ("PLAN", "Date (Dhaka)", 12, "date", None),
    ("PLAN", "Time (Dhaka)", 8, "time", None),
    ("PLAN", "Session", 12, "list", "Session"),
    ("PLAN", "Plan", 6, "list", "Plan"),
    ("PLAN", "Side", 7, "list", "Side"),
    ("PLAN", "Setup", 17, "list", "Setup"),
    ("PLAN", "Grade", 7, "list", "Grade"),
    ("SWING STRUCTURE", "H4 structure", 11, "list", "Structure"),
    ("SWING STRUCTURE", "H1 structure", 11, "list", "Structure"),
    ("SWING STRUCTURE", "Vs H4", 9, "f", '=IF(OR(H{r}="",$E{r}=""),"",IF(OR(H{r}="SQUEEZE",H{r}="WIDENING"),"Range",IF((H{r}="UP")=($E{r}="BUY"),"With","Against")))'),
    ("SWING STRUCTURE", "Vs H1", 9, "f", '=IF(OR(I{r}="",$E{r}=""),"",IF(OR(I{r}="SQUEEZE",I{r}="WIDENING"),"Range",IF((I{r}="UP")=($E{r}="BUY"),"With","Against")))'),
    ("SWING STRUCTURE", "Pool swept", 13, "list", "Swept"),
    ("SWING STRUCTURE", "Swing TF", 8, "list", "TF"),
    ("SWING STRUCTURE", "Swing price", 10, "price", None),
    ("SWING STRUCTURE", "Closed back inside?", 10, "list", "YesNo"),
    ("SWING STRUCTURE", "5m first HH / LL after sweep?", 12, "list", "YesNo"),
    ("SWING STRUCTURE", "Kill swing (15m close)", 10, "price", None),
    ("SWING STRUCTURE", "Kill swing broke before entry?", 12, "list", "YesNo"),
    ("CEILING / FLOOR", "Zone", 13, "list", "Zone"),
    ("CEILING / FLOOR", "Zone low", 9, "price", None),
    ("CEILING / FLOOR", "Zone high", 9, "price", None),
    ("CEILING / FLOOR", "Zone TF", 8, "list", "ZoneTF"),
    ("CEILING / FLOOR", "Tests before", 8, "int", None),
    ("CEILING / FLOOR", "Confluence", 15, "list", "Confluence"),
    ("CEILING / FLOOR", "Swing at the zone?", 10, "f", '=IF(OR(N{r}="",T{r}="",U{r}=""),"",IF(AND(N{r}>=MIN(T{r},U{r})-Guide!$C$6,N{r}<=MAX(T{r},U{r})+Guide!$C$6),"Yes","No"))'),
    ("ENTRY AND RISK", "Entry type", 12, "list", "EntryType"),
    ("ENTRY AND RISK", "Entry", 9, "price", None),
    ("ENTRY AND RISK", "SL", 9, "price", None),
    ("ENTRY AND RISK", "TP1", 9, "price", None),
    ("ENTRY AND RISK", "TP2", 9, "price", None),
    ("ENTRY AND RISK", "TP3", 9, "price", None),
    ("ENTRY AND RISK", "SL size (pts)", 9, "f", '=IF(OR(AA{r}="",AB{r}=""),"",ABS(AA{r}-AB{r}))'),
    ("ENTRY AND RISK", "R at TP1", 8, "f", '=IF(OR(AC{r}="",AF{r}="",AF{r}=0),"",ABS(AC{r}-AA{r})/AF{r})'),
    ("ENTRY AND RISK", "R at TP2", 8, "f", '=IF(OR(AD{r}="",AF{r}="",AF{r}=0),"",ABS(AD{r}-AA{r})/AF{r})'),
    ("ENTRY AND RISK", "R at TP3", 8, "f", '=IF(OR(AE{r}="",AF{r}="",AF{r}=0),"",ABS(AE{r}-AA{r})/AF{r})'),
    ("ENTRY AND RISK", "Move away (x ATR)", 9, "num", None),
    ("ORDER FLOW", "CVD", 15, "list", "CVD"),
    ("ORDER FLOW", "Walls", 14, "list", "Walls"),
    ("ORDER FLOW", "Bubbles", 17, "list", "Bubbles"),
    ("ORDER FLOW", "Order flow agreed?", 10, "list", "OF"),
    ("ORDER FLOW", "News window?", 8, "list", "YesNo"),
    ("RESULT", "Status", 11, "list", "Status"),
    ("RESULT", "Exit", 12, "list", "Exit"),
    ("RESULT", "Manual R", 8, "num", None),
    ("RESULT", "Result R", 8, "f", '=IF(AP{r}<>"Filled","",IF(AR{r}<>"",AR{r},IF(AQ{r}="SL",-1,IF(AQ{r}="TP1 then BE",0.5*AG{r},IF(AQ{r}="TP2",0.5*AG{r}+0.5*AH{r},IF(AQ{r}="TP3",0.5*AG{r}+0.5*AI{r},""))))))'),
    ("RESULT", "Outcome", 8, "f", '=IF(AS{r}="","",IF(AS{r}>0,"Win",IF(AS{r}<0,"Loss","BE")))'),
    ("RESULT", "MT5 ticket / screenshot", 16, "text", None),
    ("RESULT", "Mistakes", 28, "text", None),
    ("RESULT", "Lesson / notes", 40, "text", None),
]
COL = {h: get_column_letter(i + 1) for i, (_, h, *_rest) in enumerate(COLS)}

# Tonight's two plans (18 Dec 2026, 03:20 Dhaka), from reports/gold_plans/Gold_plans_2026-12-18_0320BD_AB.json.
# H4 / H1 = the strict reads of tools/gold_plans/structure.py at plan time.
EXAMPLES = [
    {"Date (Dhaka)": date(2026, 12, 18), "Time (Dhaka)": time(3, 20), "Session": "Asia", "Plan": "A", "Side": "BUY",
     "Setup": "Sweep > OB > FVG", "Grade": "B", "H4 structure": "DOWN", "H1 structure": "WIDENING",
     "Pool swept": "Round number", "Swing price": 3700, "Kill swing (15m close)": 3696, "Zone": "Floor",
     "Zone low": 3700, "Zone high": 3709, "Zone TF": "H1", "Confluence": "Several", "Entry type": "FVG",
     "Entry": 3705, "SL": 3696, "TP1": 3717.5, "TP2": 3726.5, "TP3": 3732.5, "CVD": "Not checked",
     "Walls": "Not checked", "Bubbles": "Not checked", "Order flow agreed?": "Not checked", "News window?": "No",
     "Status": "Waiting",
     "Lesson / notes": "Plan made with the Bookmap feed stuck. Cancel: 15m close under 3696, 3733 first, or no fill by 14:00 Dhaka. MT5 = GC - 20."},
    {"Date (Dhaka)": date(2026, 12, 18), "Time (Dhaka)": time(3, 20), "Session": "Asia", "Plan": "B", "Side": "SELL",
     "Setup": "Sweep > OB > FVG", "Grade": "C", "H4 structure": "DOWN", "H1 structure": "WIDENING",
     "Pool swept": "Equal highs", "Swing TF": "H1", "Swing price": 3739.7, "Kill swing (15m close)": 3741,
     "Zone": "Ceiling", "Zone low": 3733, "Zone high": 3740, "Zone TF": "H4", "Tests before": 5,
     "Confluence": "Several", "Entry type": "Limit at zone", "Entry": 3737.5, "SL": 3745.5, "TP1": 3727.5,
     "TP2": 3719, "TP3": 3709.5, "CVD": "Not checked", "Walls": "Not checked", "Bubbles": "Not checked",
     "Order flow agreed?": "Not checked", "News window?": "No", "Status": "Waiting",
     "Lesson / notes": "5 tests at the ceiling = break warning. Cancel: 15m close above 3741, 3709 first, or no fill by 14:00 Dhaka. MT5 = GC - 20."},
]

GUIDE = [
    ("How to use", None),
    ("1", "One row per plan (A, B, C...), filled or not. Log it when the plan is made, then update the RESULT columns."),
    ("2", "WHITE cells = you type or pick from the drop-down. GREY cells = formulas: never type in them."),
    ("3", "Prices in GC1! (the plan doc prices). Write MT5 prices in the notes if you need them."),
    ("4", "Stats tab fills itself. Judge nothing before 30-50 filled plans."),
    ("Swing structure (school 3-candle rule)", None),
    ("Swing", "A swing high = its wick is above the 3 candles before it and not below the 3 after. Swing low = the mirror."),
    ("Labels", "First one = SH / SL. Then each high vs the last swing high = HH or LH; each low vs the last swing low = HL or LL."),
    ("H4 / H1", "UP = HH + HL, DOWN = LH + LL, SQUEEZE = LH + HL (range), WIDENING = HH + LL. Take them from tools/gold_plans/structure.py."),
    ("Vs H4 / H1", "Filled in for you: With = the plan goes with the structure, Against = it fights it, Range = squeeze / widening."),
    ("Pool swept", "The swing high / low (or equal highs / lows, PDH, Asia high...) the plan needs swept. Swing price = its price."),
    ("Kill swing", "The swing whose 15m close-through ends the plan (the plan's Kills row). 'Broke before entry' = Yes means it should have been cancelled."),
    ("Ceiling / floor (school L013 / L014)", None),
    ("Zone", "Start from H4 / daily, keep 2-4 levels: PDH / PDL, PWH / PWL, round numbers, flips (real break + retest). None = mid-range."),
    ("Tests before", "How many times price already bounced off the zone. Many tests = break warning."),
    ("Swing at the zone?", "Filled in for you: Yes if the swept swing sits inside the zone (plus the tolerance below). This is the test of 'swing alone' vs 'swing at a ceiling / floor'."),
    ("Result", None),
    ("Result R", "SL = -1. TP1 then BE = half at TP1, rest at entry. TP2 / TP3 = half at TP1, the rest at TP2 / TP3. Manual R overrides it (partial closes, early exit)."),
    ("Grade", "A = core + order flow agrees · B = core only · C = against the H4 / H1 structure. Core = structure, a swing pool swept + close back, entry at the FVG / OB, SL beyond the sweep."),
]


def recalc_excel(path: Path) -> None:
    ps = ("$x = New-Object -ComObject Excel.Application; $x.Visible = $false; $x.DisplayAlerts = $false; "
          f"try {{ $w = $x.Workbooks.Open('{path}'); $x.CalculateFull(); $w.Save(); $w.Close($true) }} finally {{ $x.Quit() }}")
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], check=True)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    out = Path(args[0] if args else "reports/journal/Gold_Plan_Journal.xlsx").resolve()
    if out.exists() and "--force" not in sys.argv:
        sys.exit(f"{out} exists (your journal?). Use --force to rebuild it from scratch.")
    out.parent.mkdir(parents=True, exist_ok=True)

    wb = Workbook()
    g = wb.active
    g.title = "Guide"
    j = wb.create_sheet("Journal")
    s = wb.create_sheet("Stats")
    lst = wb.create_sheet("Lists")

    # ---- Lists (drop-down sources)
    ranges = {}
    for ci, (name, vals) in enumerate(LISTS.items(), start=1):
        L = get_column_letter(ci)
        lst[f"{L}1"] = name
        lst[f"{L}1"].font = Font(name=F, bold=True)
        for ri, v in enumerate(vals, start=2):
            lst[f"{L}{ri}"] = v
            lst[f"{L}{ri}"].font = Font(name=F)
        ranges[name] = f"Lists!${L}$2:${L}${len(vals) + 1}"
        lst.column_dimensions[L].width = 22
    lst.sheet_state = "hidden"

    # ---- Guide
    g.column_dimensions["A"].width = 26
    g.column_dimensions["B"].width = 110
    g.column_dimensions["C"].width = 10
    g["A1"] = "Gold plan journal"
    g["A1"].font = Font(name=F, bold=True, size=16)
    g["A2"] = "SEAN gold plan method (tools/gold_plans/METHOD.md): structure + ceiling / floor + liquidity sweep + order flow."
    g["A2"].font = Font(name=F, italic=True, size=10)
    g["A4"] = "Setting"
    g["A4"].font = Font(name=F, bold=True)
    g["A6"] = "Zone tolerance (pts)"
    g["B6"] = "A swept swing up to this many points outside the zone still counts as 'at the zone'. Change the number on the right if you like."
    g["C6"] = 3
    g["C6"].font = Font(name=F, color="0000FF", bold=True)
    g["C6"].fill = PatternFill("solid", fgColor="FFFF00")
    g["C6"].comment = Comment("Your setting (3 points chosen as a start: about a third of a usual 9-point stop).", "journal")
    for c in ("A6", "B6"):
        g[c].font = Font(name=F)
    row = 8
    for a, b in GUIDE:
        if b is None:
            row += 1
            g[f"A{row}"] = a
            g[f"A{row}"].font = Font(name=F, bold=True, size=12)
        else:
            g[f"A{row}"] = a
            g[f"B{row}"] = b
            g[f"A{row}"].font = Font(name=F, bold=True)
            g[f"B{row}"].font = Font(name=F)
            g[f"B{row}"].alignment = Alignment(wrap_text=True, vertical="top")
            g[f"A{row}"].alignment = Alignment(vertical="top")
        row += 1
    row += 1
    g[f"A{row}"] = "Chart read, not financial advice. I'm not a licensed advisor."
    g[f"A{row}"].font = Font(name=F, italic=True, size=9)

    # ---- Journal headers
    prev = None
    start = 1
    for ci, (grp, head, width, kind, extra) in enumerate(COLS, start=1):
        L = get_column_letter(ci)
        j.column_dimensions[L].width = width
        c = j.cell(row=2, column=ci, value=head)
        c.font = Font(name=F, bold=True, color="FFFFFF", size=9)
        c.fill = HEAD
        c.alignment = Alignment(wrap_text=True, horizontal="center", vertical="center")
        c.border = BOX
        if grp != prev:
            if prev is not None and ci - 1 > start:
                j.merge_cells(start_row=1, start_column=start, end_row=1, end_column=ci - 1)
            start = ci
            gc = j.cell(row=1, column=ci, value=grp)
            gc.font = Font(name=F, bold=True, size=10)
            gc.fill = GROUP
            gc.alignment = Alignment(horizontal="center")
            prev = grp
        else:
            j.cell(row=1, column=ci).fill = GROUP
    if len(COLS) > start:
        j.merge_cells(start_row=1, start_column=start, end_row=1, end_column=len(COLS))
    j.row_dimensions[2].height = 42
    j.freeze_panes = "H3"
    j.auto_filter.ref = f"A2:{get_column_letter(len(COLS))}{LAST}"

    # ---- Journal cells: formats, formulas, validations
    for ci, (grp, head, width, kind, extra) in enumerate(COLS, start=1):
        L = get_column_letter(ci)
        rng = f"{L}{FIRST}:{L}{LAST}"
        if kind == "list":
            dv = DataValidation(type="list", formula1=f"={ranges[extra]}", allow_blank=True,
                                showErrorMessage=True, errorTitle="Pick from the list",
                                error="Use the drop-down (the Stats tab counts these exact words).")
            j.add_data_validation(dv)
            dv.add(rng)
        for r in range(FIRST, LAST + 1):
            c = j.cell(row=r, column=ci)
            c.font = Font(name=F, size=9)
            if kind == "f":
                c.value = extra.format(r=r)
                c.fill = GREY
                if head.startswith("R at") or head == "Result R":
                    c.number_format = "0.00"
                elif head == "SL size (pts)":
                    c.number_format = "0.0"
            elif kind == "date":
                c.number_format = "dd-mmm-yy"
            elif kind == "time":
                c.number_format = "hh:mm"
            elif kind == "price":
                c.number_format = "0.0#"
            elif kind == "num":
                c.number_format = "0.00"
            elif kind == "int":
                c.number_format = "0"
            elif kind == "text":
                c.alignment = Alignment(wrap_text=False)

    for k, ex in enumerate(EXAMPLES):
        r = FIRST + k
        for head, v in ex.items():
            j[f"{COL[head]}{r}"] = v
    j[f"A{FIRST}"].comment = Comment("Rows 3-4 = the real 18 Dec plans A and B (still waiting at the time of building). "
                                     "Update their RESULT columns when they fill or cancel.", "journal")

    # ---- Stats
    s.column_dimensions["A"].width = 30
    for L in "BCDEFG":
        s.column_dimensions[L].width = 11
    s["A1"] = "Stats (counts FILLED plans only; Win % = wins / (wins + losses))"
    s["A1"].font = Font(name=F, bold=True, size=14)
    rngs = {h: f"Journal!${COL[h]}${FIRST}:${COL[h]}${LAST}" for h in COL}
    R, ST, OUT = rngs["Result R"], rngs["Status"], rngs["Outcome"]
    summary = [
        ("Plans logged", f"=COUNT({rngs['Date (Dhaka)']})", "0"),
        ("Filled", f'=COUNTIF({ST},"Filled")', "0"),
        ("Fill rate", '=IF(B3=0,"-",B4/B3)', "0%"),
        ("Wins", f'=COUNTIF({OUT},"Win")', "0"),
        ("Losses", f'=COUNTIF({OUT},"Loss")', "0"),
        ("Break-even", f'=COUNTIF({OUT},"BE")', "0"),
        ("Win %", '=IF(B6+B7=0,"-",B6/(B6+B7))', "0%"),
        ("Total R", f"=SUM({R})", "0.00"),
        ("Average R per filled plan", f'=IF(COUNT({R})=0,"-",AVERAGE({R}))', "0.00"),
        ("Profit factor", f'=IF(SUMIF({R},"<0")=0,"-",SUMIF({R},">0")/-SUMIF({R},"<0"))', "0.00"),
    ]
    for i, (lab, f, fmt) in enumerate(summary, start=3):
        s[f"A{i}"] = lab
        s[f"A{i}"].font = Font(name=F)
        s[f"B{i}"] = f
        s[f"B{i}"].number_format = fmt
        s[f"B{i}"].font = Font(name=F, bold=True)

    tables = [
        ("Swing at a ceiling / floor vs swing alone", "Swing at the zone?", ["Yes", "No"]),
        ("Zone", "Zone", LISTS["Zone"]),
        ("With the H4 structure?", "Vs H4", ["With", "Against", "Range"]),
        ("With the H1 structure?", "Vs H1", ["With", "Against", "Range"]),
        ("Grade", "Grade", LISTS["Grade"]),
        ("Pool swept", "Pool swept", LISTS["Swept"]),
        ("Swing timeframe", "Swing TF", LISTS["TF"]),
        ("Closed back inside after the sweep?", "Closed back inside?", ["Yes", "No"]),
        ("5m first HH / LL after the sweep?", "5m first HH / LL after sweep?", ["Yes", "No"]),
        ("Kill swing broke before entry?", "Kill swing broke before entry?", ["Yes", "No"]),
        ("Zone tests before", None, None),
        ("Order flow agreed?", "Order flow agreed?", LISTS["OF"]),
        ("Setup", "Setup", LISTS["Setup"]),
        ("Entry type", "Entry type", LISTS["EntryType"]),
        ("Session", "Session", LISTS["Session"]),
        ("Side", "Side", LISTS["Side"]),
        ("News window?", "News window?", ["Yes", "No"]),
    ]
    row = 15
    hdr = ["Filled", "Wins", "Losses", "Win %", "Avg R", "Total R"]
    for title, head, cats in tables:
        s[f"A{row}"] = title
        s[f"A{row}"].font = Font(name=F, bold=True, size=11)
        for k, hname in enumerate(hdr):
            c = s.cell(row=row, column=2 + k, value=hname)
            c.font = Font(name=F, bold=True, color="FFFFFF", size=9)
            c.fill = HEAD
            c.alignment = Alignment(horizontal="center")
        row += 1
        if head is None:  # tests before: buckets
            T = rngs["Tests before"]
            buckets = [("0-1 tests", ">=0", "<=1"), ("2-3 tests", ">=2", "<=3"), ("4+ tests (break warning)", ">=4", "<=999")]
            for lab, lo, hi in buckets:
                s[f"A{row}"] = lab
                crit = f'{T},"{lo}",{T},"{hi}"'
                s[f"B{row}"] = f'=COUNTIFS({crit},{ST},"Filled")'
                s[f"C{row}"] = f'=COUNTIFS({crit},{OUT},"Win")'
                s[f"D{row}"] = f'=COUNTIFS({crit},{OUT},"Loss")'
                s[f"E{row}"] = f'=IF(C{row}+D{row}=0,"-",C{row}/(C{row}+D{row}))'
                s[f"F{row}"] = f'=IFERROR(AVERAGEIFS({R},{crit},{ST},"Filled"),"-")'
                s[f"G{row}"] = f"=SUMIFS({R},{crit})"
                row += 1
        else:
            X = rngs[head]
            for cat in cats:
                s[f"A{row}"] = cat
                s[f"B{row}"] = f'=COUNTIFS({X},A{row},{ST},"Filled")'
                s[f"C{row}"] = f'=COUNTIFS({X},A{row},{OUT},"Win")'
                s[f"D{row}"] = f'=COUNTIFS({X},A{row},{OUT},"Loss")'
                s[f"E{row}"] = f'=IF(C{row}+D{row}=0,"-",C{row}/(C{row}+D{row}))'
                s[f"F{row}"] = f'=IFERROR(AVERAGEIFS({R},{X},A{row},{ST},"Filled"),"-")'
                s[f"G{row}"] = f"=SUMIFS({R},{X},A{row})"
                row += 1
        for rr in range(row - (len(cats) if cats else 3), row):
            s[f"A{rr}"].font = Font(name=F, size=10)
            for L, fmt in zip("BCDEFG", ["0", "0", "0", "0%", "0.00", "0.00"]):
                s[f"{L}{rr}"].number_format = fmt
                s[f"{L}{rr}"].font = Font(name=F, size=10)
                s[f"{L}{rr}"].alignment = Alignment(horizontal="center")
        row += 1

    # cross table: swing at zone x H4
    s[f"A{row}"] = "Avg R: swing at zone (rows) x H4 structure (columns)"
    s[f"A{row}"].font = Font(name=F, bold=True, size=11)
    for k, cat in enumerate(["With", "Against", "Range"]):
        c = s.cell(row=row, column=2 + k, value=cat)
        c.font = Font(name=F, bold=True, color="FFFFFF", size=9)
        c.fill = HEAD
        c.alignment = Alignment(horizontal="center")
    row += 1
    Z, H4 = rngs["Swing at the zone?"], rngs["Vs H4"]
    for yn in ["Yes", "No"]:
        s[f"A{row}"] = f"Swing at the zone = {yn}"
        s[f"A{row}"].font = Font(name=F, size=10)
        for k, L in enumerate("BCD"):
            hc = f"{L}${row - (1 if yn == 'Yes' else 2)}"
            s[f"{L}{row}"] = f'=IFERROR(AVERAGEIFS({R},{Z},"{yn}",{H4},{hc},{ST},"Filled"),"-")'
            s[f"{L}{row}"].number_format = "0.00"
            s[f"{L}{row}"].font = Font(name=F, size=10)
            s[f"{L}{row}"].alignment = Alignment(horizontal="center")
        row += 1
    s.freeze_panes = "A3"

    wb.active = 1
    wb.save(out)
    recalc_excel(out)
    print("wrote", out)


if __name__ == "__main__":
    main()
