// Lists every line SEAN says in each lesson (both outro variants), with exactly the text the Listen player builds, so
// the narrator tool (SEAN-SCHOOL/tools/voice_build.py) can record one clip per line.
// Build + run:  npx esbuild scripts/lesson_lines.ts --bundle --platform=node --outfile=<tmp>/lesson_lines.cjs
//               node <tmp>/lesson_lines.cjs <SEAN-SCHOOL/course/lessons> <out.json> [from-to]
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildScript } from "../src/lib/lessonScript";

// the same length caps as web/school.py _clean_lesson, so the lines match what the dashboard receives
const s = (v: unknown, k: number) => String(v ?? "").slice(0, k);
function clean(L: any) {
  const ex = L.example || {};
  return {
    lesson: Number(L.lesson), title: s(L.title, 120), goal: s(L.goal, 400), intro: s(L.intro, 1200),
    sections: (L.sections || []).slice(0, 10).map((x: any) => ({ title: s(x.title, 120), text: s(x.text, 4000) })),
    example: { title: s(ex.title, 160), text: s(ex.text, 1200), steps: (ex.steps || []).slice(0, 12).map((x: any) => s(x, 600)) },
    rules: (L.rules || []).slice(0, 12).map((x: any) => s(x, 300)),
    mistakes: (L.mistakes || []).slice(0, 8).map((x: any) => s(x, 400)),
    one_line: s(L.one_line, 400),
    words: (L.words || []).slice(0, 12).map((w: any) => ({ word: s(w.word, 40), means: s(w.means, 300) })),
    teach: teach(L.teach),
  };
}

// the teaching-style block (levels 15-25), capped like web/school.py _clean_teach (which also trims)
const t = (v: unknown, k: number) => String(v ?? "").trim().slice(0, k);
function teach(T: any) {
  if (!T || !Array.isArray(T.scenes) || !T.scenes.length) return null;
  return {
    style: T.style, name: "", brief: t(T.brief, 1000),
    scenes: T.scenes.slice(0, 10).map((sc: any) => ({
      label: t(sc.label, 24), title: t(sc.title, 120), text: t(sc.text, 2000),
      aside: sc.aside && t(sc.aside.text, 800) ? { title: t(sc.aside.title, 60) || "Did you know?", text: t(sc.aside.text, 800) } : null,
      guess: sc.guess ? { ask: t(sc.guess.ask, 240), options: [], answer: null, after: t(sc.guess.after, 1000) } : null,
    })),
  };
}

const [dir, out, range] = process.argv.slice(2);
const [lo, hi] = (range || "1-1000").split("-").map(Number);
const res: Record<string, string[]> = {};
for (const f of readdirSync(dir).filter((x) => /^L\d{3}\.json$/.test(x)).sort()) {
  const L = clean(JSON.parse(readFileSync(join(dir, f), "utf8")));
  if (L.lesson < lo || L.lesson > hi) continue;
  const lines = new Set<string>();
  for (const status of ["open", "passed"]) {
    const scenes = buildScript({ ...L, status, progress: { total: 0 } } as any);
    scenes.forEach((sc) => sc.items.forEach((it) => it.line.speak.trim() && lines.add(it.line.speak)));
  }
  res[String(L.lesson)] = [...lines];
}
writeFileSync(out, JSON.stringify(res));
const n = Object.values(res).reduce((a, b) => a + b.length, 0);
const ch = Object.values(res).reduce((a, b) => a + b.reduce((x, y) => x + y.length, 0), 0);
console.log(`lessons ${Object.keys(res).length}, lines ${n}, chars ${ch}, about ${Math.round(ch / 14.5 / 60)} min of speech`);
