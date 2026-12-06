// SEAN SCHOOL quiz bot: API client, types and the little bot's lines.
import { apiGet, apiPost, apiUrl } from "@/lib/api";

export type SchoolLevel = "easy" | "medium" | "hard";

export type SchoolQuestion = {
  id: string;
  lesson: number;
  topic: string;
  level: SchoolLevel;
  question: string;
  options: string[];
  hint?: string | null;
  photo?: string | null;
  tags?: string[];
  seen: boolean;
  was_wrong: boolean;
};

export type SchoolPlayer = {
  xp: number;
  level: number;
  title: string;
  next_title: string;
  level_xp: number;
  level_need: number;
  combo: number;
  best_combo: number;
  day_streak: number;
  answered: number;
  correct: number;
  accuracy: number | null;
  today: number;
};

export type SchoolCounts = { total: number; new: number; review: number };

export type SchoolRecent = {
  id: string;
  at: string;
  correct: boolean;
  choice: number;
  xp: number;
  source: "dashboard" | "chat";
  question: string | null;
  lesson: number | null;
  topic: string | null;
  options: string[] | null;
  answer: number | null;
};

export type SchoolState = {
  player: SchoolPlayer;
  counts: SchoolCounts;
  lessons: { lesson: number; topic: string; total: number; answered: number; correct: number }[];
  recent: SchoolRecent[];
  server_time: string;
};

export type SchoolNext = { questions: SchoolQuestion[]; counts: SchoolCounts; mode: string; practice?: boolean };

export type SchoolAnswerResult = {
  correct: boolean;
  answer: number;
  explain: string;
  answer_photo: string | null;
  xp: number;
  repeat: boolean;
  leveled_up: boolean;
  player: SchoolPlayer;
  counts: SchoolCounts;
};

export type SchoolMode = "smart" | "new" | "review" | "random";

export const SchoolApi = {
  state: () => apiGet<SchoolState>("/api/school/state"),
  next: (mode: SchoolMode, lesson: number, exclude: string[] = []) =>
    apiGet<SchoolNext>(
      `/api/school/next?mode=${mode}&lesson=${lesson}&n=1${exclude.length ? `&exclude=${encodeURIComponent(exclude.join(","))}` : ""}`,
    ),
  answer: (id: string, choice: number, ms: number) =>
    apiPost<SchoolAnswerResult>("/api/school/answer", { id, choice, ms, source: "dashboard" }),
};

export const photoUrl = (name: string) => apiUrl(`/api/school/photo/${encodeURIComponent(name)}`);

export const LETTERS = ["A", "B", "C", "D"];

// ── The bot's voice: simple trading English, a bit cheeky, never mean ─────────
export const LINES = {
  hello: [
    "Market's slow? Perfect. Let's train that brain.",
    "Ready to hunt some liquidity? I brought questions.",
    "No FOMO here. Read the chart, then click.",
    "Welcome back, trader. Your stops are safe with me.",
    "One question a day keeps the stop hunters away.",
  ],
  thinking: [
    "Take your time. The candle isn't closed yet.",
    "Hmm... where would the stops be?",
    "Read it twice, click once.",
    "Patience pays. Ask any sniper.",
  ],
  right: [
    "Clean entry! That's a textbook read.",
    "Sniper! Straight to the target.",
    "You swept that one like a London open.",
    "Profit taken. Next setup!",
    "Smart money would be proud.",
    "That's an A+ setup, boss.",
  ],
  wrong: [
    "Stopped out... but the lesson is the profit.",
    "That was a fake-out. Read the why below.",
    "Even pros get swept. Check the explanation.",
    "Ouch. The market charges tuition sometimes.",
    "No worries, I'll bring this one back later.",
  ],
  combo: [
    "{n} in a row! You're trending. Don't break structure!",
    "{n} streak! Higher highs only.",
    "{n} straight wins. Is this a displacement candle?",
  ],
  levelUp: ["LEVEL UP! Say hello to {title}!", "New rank unlocked: {title}. The charts fear you now."],
  empty: [
    "No questions yet. Tell the SEAN SCHOOL teacher: QUIZ BOT, and I'll get a fresh pack.",
  ],
  cleared: [
    "You cleared every question! Practice old ones, or ask the teacher for a new pack.",
  ],
  practice: ["Nothing new right now, so we practise. Repetition builds the eye."],
};

export function pick(list: string[], vars: Record<string, string | number> = {}): string {
  const s = list[Math.floor(Math.random() * list.length)] ?? "";
  return s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
}
