// Turns the quiz / homework texts the "Listen" buttons read into the exact spoken lines (the same buildLine the
// button uses), so the narrator tool (SEAN-SCHOOL/tools/voice_build.py quiz) can record one clip per text.
// Build + run:  npx esbuild scripts/quiz_lines.ts --bundle --platform=node --outfile=<tmp>/quiz_lines.cjs
//               node <tmp>/quiz_lines.cjs <texts.json: string[] | {texts, draw}> <out.json: string[]>
// `draw` = the drawing levels (with their answer keys): every sentence the drawing pages can say (lib/drawSay.ts).
import { readFileSync, writeFileSync } from "node:fs";
import { buildLine } from "../src/lib/speech";
import { allDrawTexts, type DrawSayLevel } from "../src/lib/drawSay";

const [inp, out] = process.argv.slice(2);
const raw = JSON.parse(readFileSync(inp, "utf8")) as string[] | { texts: string[]; draw?: DrawSayLevel[] };
const texts: string[] = Array.isArray(raw) ? raw : [...raw.texts, ...allDrawTexts(raw.draw ?? [])];
const lines = new Set<string>();
for (const t of texts) {
  const sp = buildLine(t).speak.trim();
  if (sp) lines.add(sp);
}
writeFileSync(out, JSON.stringify([...lines]), "utf8");
console.log(`quiz lines: ${lines.size} from ${texts.length} texts`);
