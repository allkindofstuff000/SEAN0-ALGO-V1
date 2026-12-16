// What SEAN says on the "Do the Task Now" drawing pages, in the narrator voice. Every sentence here is FIXED text (no
// live numbers except the key's own prices), so SEAN-SCHOOL/tools/voice_build.py quiz can record each one ahead of time
// (scripts/quiz_lines.ts calls allDrawTexts). The screen keeps the detailed reasons; SEAN says the short version.
// Change a sentence here -> run `python tools/voice_build.py quiz` again (a line without a clip uses the browser voice).
import { DRAW_HIGH, DRAW_TOOL, type DrawType } from "@/lib/school";

export type DrawSayKey = { type: DrawType; price: number; why?: string };
export type DrawSayLevel = {
  level: number;
  title: string;
  goal: string;
  intro: string;
  rules: string[];
  steps: string[];
  mistakes: string[];
  example?: { text?: string } | null;
  tasks: { title: string; ask: string; tip: string; k?: number; key?: DrawSayKey[] }[];
};

const ALL: DrawType[] = Object.keys(DRAW_TOOL) as DrawType[];
const HIGH = new Set<DrawType>(DRAW_HIGH);
const name = (t: DrawType) => DRAW_TOOL[t].name;

export const SAY = {
  start: "Let's learn it. Listen, then draw it yourself.",
  rules: "The rules.",
  steps: "How the board works.",
  mistakes: "Common mistakes.",
  perfect: "Every mark is right. Perfect drawing.",
  band90: "Top drawing. That is how a pro marks a chart.",
  band70: "Good drawing. Look at the amber and gold marks to make it perfect.",
  band40: "Not bad. Read why each red mark is wrong, then try the same chart again.",
  band0: "Go back to the rules and my example, then try again. Everyone starts here.",
  passed: "Level complete! You can now draw this on any chart.",
  pairHalf: "One swing of your pair is right, the other is not.",
};

export const sayIntro = (L: Pick<DrawSayLevel, "level" | "title" | "goal" | "intro">) =>
  `Drawing level ${L.level}. ${L.title}. ${L.goal} ${L.intro}`.trim();
export const sayRule = (r: string, i: number) => `Rule ${i + 1}. ${r}`;
export const sayExample = (text: string) => `Example. ${text}`;
export const sayTask = (t: { title: string; ask: string }, i: number) => `Task ${i + 1}. ${t.title}. ${t.ask}`;
export const sayHint = (tip: string) => `Hint. ${tip}`;
export const sayMissed = (k: DrawSayKey) => `Missed: ${name(k.type)} at ${k.price.toFixed(2)}.`;
export const sayHalf = (k: DrawSayKey) => `Half right: ${name(k.type)} at ${k.price.toFixed(2)}.`;
export const sayYouUsed = (t: DrawType) => `You used ${name(t)}.`;
export const sayWrong = (t: DrawType) => `Wrong ${name(t)}.`;

export type WhyCode =
  | "first" | "unconfirmed" | "left" | "right" | "asia" | "eq_need" | "eq_gap" | "eq_other" | "taken" | "not_asked" | "default";
const CODES: WhyCode[] = ["first", "unconfirmed", "left", "right", "asia", "eq_need", "eq_gap", "eq_other", "taken", "not_asked", "default"];

/** the spoken short version of the server's reason for a wrong mark (web/school.py _draw_reason codes) */
export function whySay(code: string | undefined, t: DrawType, k = 3): string {
  const hi = HIGH.has(t);
  const w = hi ? "high" : "low";
  switch (code as WhyCode) {
    case "first": return `The first ${k} candles can't be a swing. There are not ${k} candles before them to compare.`;
    case "unconfirmed": return `Not confirmed yet. A swing needs ${k} closed candles after it.`;
    case "left": return `Not a swing ${w}. A candle just before it is as ${w} or ${hi ? "higher" : "lower"}.`;
    case "right": return `Not a swing ${w}. A candle just after it goes ${hi ? "higher" : "lower"}.`;
    case "asia": return `The Asian ${w} is the ${hi ? "highest" : "lowest"} wick from 5 AM to 1 PM Dhaka time.`;
    case "eq_need": return "An equal pair needs two swing points.";
    case "eq_gap": return "The two wicks are too far apart. Equal means within one tenth of the ATR.";
    case "eq_other": return "This is not an untaken pair of swings in a row, with nothing beyond in between.";
    case "taken": return `Already taken. Price traded ${hi ? "above" : "below"} it later on this chart.`;
    case "not_asked": return `This task does not ask for ${name(t)}.`;
    default: return "This mark is not in the answer key for this task.";
  }
}

export const bandSay = (pct: number) =>
  pct >= 100 ? SAY.perfect : pct >= 90 ? SAY.band90 : pct >= 70 ? SAY.band70 : pct >= 40 ? SAY.band40 : SAY.band0;

/** "Listen with SEAN": the level's lesson part, line by line */
export function lessonLines(L: DrawSayLevel): string[] {
  const out = [SAY.start, sayIntro(L)];
  if (L.rules.length) out.push(SAY.rules, ...L.rules.map(sayRule));
  if (L.steps.length) out.push(SAY.steps, ...L.steps);
  if (L.mistakes.length) out.push(SAY.mistakes, ...L.mistakes);
  if (L.example?.text) out.push(sayExample(L.example.text));
  return out;
}

/** after "Check my drawing": the score line, then each wrong mark and each missed / half-right key mark */
export function resultLines(
  pct: number,
  wrong: { type: DrawType; code?: string }[],
  keyItems: (DrawSayKey & { status?: string; you?: DrawType })[],
  k = 3,
): string[] {
  const out = [bandSay(pct)];
  for (const w of wrong) out.push(sayWrong(w.type), whySay(w.code, w.type, k));
  for (const it of keyItems) {
    if (it.status === "missed") out.push(sayMissed(it));
    else if (it.status === "half") {
      out.push(sayHalf(it), DRAW_TOOL[it.type].kind === "pair" ? SAY.pairHalf : sayYouUsed(it.you ?? it.type));
    } else continue;
    if (it.why) out.push(it.why);
  }
  return out;
}

/** every sentence the drawing pages can say, for the narrator recorder */
export function allDrawTexts(levels: DrawSayLevel[]): string[] {
  const out = new Set<string>(Object.values(SAY));
  const ks = new Set<number>([3]);
  for (const L of levels) {
    lessonLines(L).forEach((x) => out.add(x));
    L.tasks.forEach((t, i) => {
      out.add(sayTask(t, i));
      if (t.tip) out.add(sayHint(t.tip));
      if (t.k) ks.add(t.k);
      for (const k of t.key ?? []) {
        out.add(sayMissed(k));
        out.add(sayHalf(k));
        if (k.why) out.add(k.why);
      }
    });
  }
  for (const t of ALL) {
    out.add(sayYouUsed(t));
    out.add(sayWrong(t));
    for (const c of CODES) for (const k of ks) out.add(whySay(c, t, k));
  }
  return [...out];
}
