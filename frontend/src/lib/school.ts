// SEAN SCHOOL quiz bot: API client, types and the little bot's lines.
import { apiGet, apiPost, apiUrl } from "@/lib/api";

export type SchoolLevel = "easy" | "medium" | "hard" | "expert";

// ── real-candle charts drawn by the dashboard (bars come from OANDA gold data) ──
export type ChartMark = { t: number; text: string; pos: "above" | "below" };
export type ChartLevel = { price: number; text: string; t1?: number; t2?: number };
export type ChartZone = { t1: number | null; t2: number | null; top: number; bottom: number; text: string };
export type ChartDrawings = { marks: ChartMark[]; levels: ChartLevel[]; zones: ChartZone[] };
export type SchoolChart = ChartDrawings & {
  symbol: string;
  tf: string;
  caption?: string;
  bars: [number, number, number, number, number][]; // t (unix s), o, h, l, c
};
export type SchoolTable = { title?: string; cols: string[]; rows: string[][] };

export type SchoolQuestion = {
  id: string;
  lesson: number;
  topic: string;
  level: SchoolLevel;
  question: string;
  options: string[];
  hint?: string | null;
  photo?: string | null;
  chart?: SchoolChart | null;
  table?: SchoolTable | null;
  tags?: string[];
  pack?: string | null;
  pack_title?: string | null;
  source_url?: string | null;
  check?: boolean;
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
  lessons_passed?: number;
  stars?: number;
};

export type SchoolCounts = { total: number; new: number; review: number; all_questions?: number };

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

export type SchoolPathSummary = {
  total: number;
  passed: number;
  unlocked_upto: number;
  current: number | null;
  current_title: string | null;
};

export type SchoolState = {
  player: SchoolPlayer;
  counts: SchoolCounts;
  lessons: { lesson: number; topic: string; total: number; answered: number; correct: number }[];
  recent: SchoolRecent[];
  server_time: string;
  path?: SchoolPathSummary;
};

export type LessonProgress = {
  lesson: number;
  total: number;
  answered: number;
  correct: number;
  pct: number;
  first_try_pct: number;
  passed: boolean;
  stars: number;
  passed_at: string | null;
};

export type LessonStatus = "passed" | "open" | "locked";

export type PathLesson = {
  lesson: number;
  title: string;
  difficulty: number;
  minutes: number;
  goal: string;
  status: LessonStatus;
  stars: number;
  total: number;
  answered: number;
  correct: number;
  pct: number;
};

export type PathStage = { stage: number; title: string; about: string; passed: number; lessons: PathLesson[] };

export type SchoolPath = {
  stages: PathStage[];
  unlocked_upto: number;
  current: number | null;
  passed: number;
  total: number;
  pass_pct: number;
  player: SchoolPlayer;
};

export type LessonContent = {
  lesson: number;
  stage: number;
  stage_title: string;
  stage_about?: string;
  title: string;
  difficulty: number;
  minutes: number;
  goal: string;
  status: LessonStatus;
  progress: LessonProgress;
  unlocked_upto: number;
  message?: string;
  intro?: string;
  sections?: { title: string; text: string }[];
  example?: { title: string; text: string; steps: string[]; chart?: SchoolChart | null; table?: SchoolTable | null };
  rules?: string[];
  mistakes?: string[];
  one_line?: string;
  words?: { word: string; means: string }[];
  prev?: number | null;
  next?: number | null;
};

export type SchoolPack = {
  pack: string;
  title: string;
  url: string | null;
  kind: "video" | "lesson";
  lesson: number | null;
  total: number;
  answered: number;
  correct: number;
  levels: Record<string, number>;
};

export type SchoolNext = {
  questions: SchoolQuestion[];
  counts: SchoolCounts;
  mode: string;
  practice?: boolean;
  progress?: LessonProgress;
};

export type LessonAward = { lesson: number; stars: number; bonus_xp: number; unlocked_upto: number; next_lesson: number | null };

export type SchoolAnswerResult = {
  correct: boolean;
  answer: number;
  explain: string;
  answer_photo: string | null;
  reveal?: ChartDrawings | null;
  xp: number;
  repeat: boolean;
  leveled_up: boolean;
  player: SchoolPlayer;
  counts: SchoolCounts;
  lesson_passed?: LessonAward | null;
  progress?: LessonProgress;
};

export type SchoolMode = "smart" | "new" | "review" | "random";

/** Where the next question comes from: free practice (with filters) or one lesson's check. */
export type QuizSource =
  | { kind: "practice"; mode: SchoolMode; lesson?: number; pack?: string; level?: string }
  | { kind: "check"; lesson: number };

const qs = (o: Record<string, string | number | undefined>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== "" && v !== 0)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join("&");

export const SchoolApi = {
  state: () => apiGet<SchoolState>("/api/school/state"),
  path: () => apiGet<SchoolPath>("/api/school/path"),
  lesson: (n: number) => apiGet<LessonContent>(`/api/school/lesson/${n}`),
  packs: () => apiGet<{ packs: SchoolPack[] }>("/api/school/packs"),
  next: (src: QuizSource, exclude: string[] = []) =>
    apiGet<SchoolNext>(
      "/api/school/next?" +
        qs(
          src.kind === "check"
            ? { check: 1, lesson: src.lesson, n: 1, exclude: exclude.join(",") }
            : { mode: src.mode, lesson: src.lesson, pack: src.pack, level: src.level, n: 1, exclude: exclude.join(",") },
        ),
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
  path: [
    "100 lessons, one at a time. Pass a lesson to unlock the next one.",
    "From candles to the heatmap. Today's stop: your next lesson.",
    "Every pro was once a Candle Rookie. Let's level up.",
  ],
  reading: [
    "Read it slowly. The check at the end needs 80%.",
    "Look at the real chart example. That's real gold, not a drawing.",
    "Small steps. Big trader later.",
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
  passed: [
    "LESSON {n} PASSED! {stars} stars. The next door is open.",
    "Lesson {n} done, {stars} stars! On to the next one, pro.",
  ],
  retry: ["{pct}% so far. You need 80%. Let's fix the ones you missed.", "Close! {pct}%. Retry the misses and the door opens."],
  empty: ["No questions here yet. The SEAN SCHOOL teacher is writing them."],
  cleared: ["You cleared every question here! Practise old ones, or open the next lesson."],
  practice: ["Nothing new right now, so we practise. Repetition builds the eye."],
};

export function pick(list: string[], vars: Record<string, string | number> = {}): string {
  const s = list[Math.floor(Math.random() * list.length)] ?? "";
  return s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
}
