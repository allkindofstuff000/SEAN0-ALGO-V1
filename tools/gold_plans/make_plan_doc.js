// Gold plans Word doc builder (black and white, short bullets, one plan per page).
// Usage: node tools/gold_plans/make_plan_doc.js <plans.json> [out.docx]
// JSON shape (see example_plans.json):
//   { "title": "...", "intro": "...",
//     "sections": [ { "heading": "...", "newPage": false, "items": [ ["Label:", "text"], ["", "text"], "plain line" ] } ],
//     "plans": [ { "title": "PLAN A: ...", "rows": [ ["Wait for:", "..."], ["Entry:", "..."], ... ] } ],
//     "footer": "..." }
// Every plan should carry the standard rows in this order (a warning is printed if one is missing):
//   Wait for, Entry, SL, TP, MT5, Cancel, Orders, CVD check, Bubbles, Pros, Cons
// The market read must have a section whose heading starts with "Structure" (swing labels from
// tools/gold_plans/structure.py) with rows H4, H1, M5, Bias and one "Kills X:" row per plan (X = the plan letter),
// and a section whose heading starts with "Volume profile" (tools/gold_plans/volume_profile.py) with rows
// Yesterday, Today, HVN, LVN (session = SVP), Leg (swing FRVP on the last H1 leg), Now and one "Profile X:" row per plan.
const fs = require("fs");
const path = require("path");
const { Document, Packer, Paragraph, TextRun, Footer, AlignmentType, PageBreak, LevelFormat } = require("docx");

const [, , inFile, outArg] = process.argv;
if (!inFile) { console.error("usage: node make_plan_doc.js <plans.json> [out.docx]"); process.exit(1); }
const spec = JSON.parse(fs.readFileSync(inFile, "utf8"));
const OUT = outArg || spec.out || inFile.replace(/\.json$/i, ".docx");
const F = "Arial";
const STANDARD = ["Wait for", "Entry", "SL", "TP", "MT5", "Cancel", "Orders", "CVD check", "Bubbles", "Pros", "Cons"];

const title = (t) => new Paragraph({ spacing: { after: 120 }, keepNext: true, children: [new TextRun({ text: t, bold: true, size: 30, font: F })] });
const h = (t) => new Paragraph({ spacing: { before: 200, after: 80 }, keepNext: true, children: [new TextRun({ text: t, bold: true, size: 24, font: F })] });
const p = (t) => new Paragraph({ spacing: { after: 80 }, children: [new TextRun({ text: t, size: 21, font: F })] });
const b = (label, text) => new Paragraph({
  numbering: { reference: "dots", level: 0 }, spacing: { after: 60 },
  children: [
    ...(label ? [new TextRun({ text: label + " ", bold: true, size: 21, font: F })] : []),
    new TextRun({ text, size: 21, font: F }),
  ],
});
const brk = () => new Paragraph({ children: [new PageBreak()] });
const item = (it) => (typeof it === "string" ? p(it) : b(it[0], it[1]));

const page1 = [title(spec.title || "Gold plans")];
if (spec.intro) page1.push(p(spec.intro));
// A section with "newPage": true starts a new page. Since the Volume profile section (18 Dec 2026) the market read
// is 2 pages: page 1 = the map (read, Structure, S/R, Volume profile), page 2 = order flow + liquidity map.
for (const s of spec.sections || []) {
  if (s.newPage) page1.push(brk());
  if (s.heading) page1.push(h(s.heading));
  for (const it of s.items || []) page1.push(item(it));
}

const letters = (spec.plans || []).map((pl) => {
  const m = /^PLAN\s+([A-Z])/i.exec(pl.title || "");
  return m ? m[1].toUpperCase() : null;
}).filter(Boolean);
const checkSection = (re, name, tool, rows, perPlan) => {
  const sec = (spec.sections || []).find((s) => re.test(s.heading || ""));
  if (!sec) { console.warn(`warning: no "${name}" section in the market read (run tools/gold_plans/${tool})`); return; }
  const sl = (sec.items || []).map((it) => (Array.isArray(it) ? String(it[0] || "").toLowerCase() : ""));
  const need = rows.concat(letters.map((x) => `${perPlan} ${x}`));
  const miss = need.filter((n) => !sl.some((l) => l.startsWith(n.toLowerCase())));
  if (miss.length) console.warn(`warning: the ${name} section has no row for: ${miss.join(", ")}`);
};
checkSection(/^structure/i, "Structure", "structure.py", ["H4", "H1", "M5", "Bias"], "Kills");
checkSection(/^volume profile/i, "Volume profile", "volume_profile.py", ["Yesterday", "Today", "HVN", "LVN", "Leg", "Now"], "Profile");

const planPages = [];
for (const pl of spec.plans || []) {
  const labels = (pl.rows || []).map((r) => String(r[0] || "").toLowerCase());
  const missing = STANDARD.filter((s) => !labels.some((l) => l.startsWith(s.toLowerCase())));
  if (missing.length) console.warn(`warning: "${pl.title}" has no row for: ${missing.join(", ")}`);
  planPages.push(brk(), title(pl.title), ...(pl.rows || []).map((r) => b(r[0], r[1])));
}

const footerText = spec.footer || "GC1! prices unless marked MT5. Chart read, not financial advice. I'm not a licensed advisor.";
const doc = new Document({
  numbering: { config: [{ reference: "dots", levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 360, hanging: 260 } } } }] }] },
  styles: { default: { document: { run: { font: F, size: 21 } } } },
  sections: [{
    properties: { page: { margin: { top: 1000, bottom: 1000, left: 1100, right: 1100 } } },
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: footerText, size: 16, font: F })] })] }) },
    children: [...page1, ...planPages],
  }],
});
fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
Packer.toBuffer(doc).then((buf) => { fs.writeFileSync(OUT, buf); console.log("wrote", OUT); });
