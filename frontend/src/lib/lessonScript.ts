// The lesson as SEAN says it: scenes (parts) of spoken lines. Pure (no React), so the narration tool can list every
// line the narrator voice must record (frontend/scripts/lesson_lines.ts) with exactly the same text as the player.
import { buildLine, sentences, type SpokenLine } from "./speech";
import type { LessonContent } from "./school";

export type ItemKind = "title" | "goal" | "heading" | "say" | "bullet" | "step" | "rule" | "mistake" | "word" | "quote" | "outro"
  // teaching styles (levels 15-25): an aside box, the guess question (the player waits for a tap), what SEAN says after
  // the tap, and the brief before the challenge
  | "asidetitle" | "aside" | "ask" | "after" | "brief";
export type Item = { kind: ItemKind; line: SpokenLine; para?: number; n?: number; term?: string };
export type SceneKind = "title" | "text" | "example" | "rules" | "mistakes" | "words" | "oneline" | "end" | "teach";
/** `ti` = the index of the teach scene (L.teach.scenes) this part plays */
export type Scene = { kind: SceneKind; label: string; items: Item[]; first: number; ti?: number };

/** the one line SEAN says about the teaching style at the start (recorded like every other line) */
export const STYLE_INTRO: Record<string, string> = {
  story: "This level is taught as a story. Watch what happens to Rafi, and learn it with him.",
  case: "This level is a detective case. You guess first, then we find out why.",
};
export const BRIEF_LABEL: Record<string, string> = { story: "Your turn", case: "Your case file" };

function paragraphs(text: string): { bullets: boolean; parts: string[] }[] {
  const out: { bullets: boolean; parts: string[] }[] = [];
  (text || "").split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean).forEach((b) => {
    const lines = b.split("\n").map((l) => l.trim()).filter(Boolean);
    const head = lines.filter((l) => !/^[-*] /.test(l));
    const bul = lines.filter((l) => /^[-*] /.test(l)).map((l) => l.slice(2));
    if (head.length) out.push({ bullets: false, parts: [head.join(" ")] });
    if (bul.length) out.push({ bullets: true, parts: bul });
  });
  return out;
}

export function buildScript(L: LessonContent): Scene[] {
  const scenes: Scene[] = [];
  let para = 0;
  const add = (kind: SceneKind, label: string, items: Item[]) => {
    if (items.length) scenes.push({ kind, label, items, first: 0 });
  };
  const textItems = (text: string): Item[] => {
    const items: Item[] = [];
    paragraphs(text).forEach((p) => {
      if (p.bullets) p.parts.forEach((b) => items.push({ kind: "bullet", line: buildLine(b) }));
      else {
        para++;
        sentences(p.parts[0]).forEach((s) => items.push({ kind: "say", line: buildLine(s), para }));
      }
    });
    return items;
  };

  const T = L.teach?.scenes?.length ? L.teach : null;
  add("title", "Start", [
    { kind: "title", line: buildLine(L.title, `Level ${L.lesson}.`) },
    { kind: "goal", line: buildLine(L.goal, "Your goal.") },
    ...(T ? (STYLE_INTRO[T.style] ? [{ kind: "say" as const, line: buildLine(STYLE_INTRO[T.style]), para: ++para }] : [])
      : textItems(L.intro ?? "")),
  ]);
  if (T) {
    // a teaching-style level: the story / case scenes replace the textbook sections and the example
    T.scenes.forEach((sc, ti) => {
      const items: Item[] = [{ kind: "heading", line: buildLine(sc.title) }, ...textItems(sc.text)];
      if (sc.aside?.text) {
        items.push({ kind: "asidetitle", line: buildLine(sc.aside.title || "Did you know?") });
        sentences(sc.aside.text.replace(/\n+/g, " ")).forEach((x) => items.push({ kind: "aside", line: buildLine(x) }));
      }
      if (sc.guess) {
        items.push({ kind: "ask", line: buildLine(sc.guess.ask) });
        sentences(sc.guess.after.replace(/\n+/g, " ")).forEach((x) => items.push({ kind: "after", line: buildLine(x) }));
      }
      if (items.length) scenes.push({ kind: "teach", label: sc.label || sc.title, items, first: 0, ti });
    });
  }
  if (!T) (L.sections ?? []).forEach((s) => add("text", s.title, [{ kind: "heading", line: buildLine(s.title) }, ...textItems(s.text)]));
  if (L.example && !T) {
    add("example", "Real example", [
      { kind: "heading", line: buildLine(L.example.title, "Real example.") },
      ...textItems(L.example.text ?? ""),
      ...L.example.steps.map((s, i) => ({ kind: "step" as const, line: buildLine(s, `Step ${i + 1}.`), n: i + 1 })),
    ]);
  }
  if (L.rules?.length) {
    add("rules", "Rules", [
      { kind: "heading", line: buildLine("Rules to remember") },
      ...L.rules.map((r, i) => ({ kind: "rule" as const, line: buildLine(r, `Rule ${i + 1}.`), n: i + 1 })),
    ]);
  }
  if (L.mistakes?.length && !T) {
    add("mistakes", "Mistakes", [
      { kind: "heading", line: buildLine("Common mistakes to avoid") },
      ...L.mistakes.map((r, i) => ({ kind: "mistake" as const, line: buildLine(r, `Mistake ${i + 1}.`), n: i + 1 })),
    ]);
  }
  if (L.words?.length) {
    add("words", "New words", [
      { kind: "heading", line: buildLine("New words") },
      ...L.words.map((w) => ({ kind: "word" as const, line: buildLine(w.means, `${w.word}.`), term: w.word })),
    ]);
  }
  if (L.one_line) add("oneline", "In one line", [{ kind: "quote", line: buildLine(L.one_line, "In one line.") }]);
  add("end", T ? BRIEF_LABEL[T.style] ?? "Challenge" : "Challenge", [
    ...(T?.brief ? [
      { kind: "heading" as const, line: buildLine(BRIEF_LABEL[T.style] ?? "Before the challenge") },
      ...sentences(T.brief.replace(/\n+/g, " ")).map((x) => ({ kind: "brief" as const, line: buildLine(x) })),
    ] : []),
    {
    kind: "outro",
    line: buildLine(L.status === "passed"
      ? `That is the whole lesson. You already beat level ${L.lesson}. Play the challenge again for more stars, or go on to the next level.`
      : `That is the whole lesson. Now beat the level ${L.lesson} challenge. Answer every question, and 80 percent right opens the next level. You can do this!`),
  }]);
  let g = 0;
  scenes.forEach((s) => {
    s.first = g;
    g += s.items.length;
  });
  return scenes;
}
