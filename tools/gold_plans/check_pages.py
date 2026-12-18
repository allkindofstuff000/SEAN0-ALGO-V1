"""Check a plans .docx: Word saves it as PDF, then each page is rendered to PNG next to the PDF.

Usage (from the repo root, needs Word + pymupdf from .venv-mt5):
    .venv-mt5/Scripts/python.exe tools/gold_plans/check_pages.py <file.docx>
Prints the page count: 2 for the market read ("newPage": true on the Order book section since the Volume profile
section was added, 18 Dec 2026) + 1 per plan, e.g. 5 for 3 plans. Look at the PNGs, then delete them.
"""
import subprocess
import sys
import warnings
from pathlib import Path

warnings.filterwarnings("ignore")
import fitz  # pymupdf

src = Path(sys.argv[1]).resolve()
pdf = src.with_suffix(".pdf")
ps = (
    "$w = New-Object -ComObject Word.Application; $w.Visible = $false; "
    f"try {{ $d = $w.Documents.Open('{src}', $false, $true); $d.SaveAs2('{pdf}', 17); $d.Close($false) }} "
    "finally { $w.Quit() }"
)
subprocess.run(["powershell", "-NoProfile", "-Command", ps], check=True)
doc = fitz.open(pdf)
print("pages", doc.page_count)
for i in range(doc.page_count):
    out = pdf.with_name(f"{pdf.stem}_p{i + 1}.png")
    doc[i].get_pixmap(dpi=70).save(out)
    print(out)
