// SEAN SCHOOL quiz bot: API client, types and the little bot's lines.
import { apiGet, apiPost, apiUrl } from "@/lib/api";

export type SchoolLevel = "easy" | "medium" | "hard" | "expert";

// ── real-candle charts drawn by the dashboard (bars come from OANDA gold data) ──
export type ChartMark = { t: number; text: string; pos: "above" | "below" };
export type ChartLevel = { price: number; text: string; t1?: number; t2?: number };
export type ChartZone = { t1: number | null; t2: number | null; top: number; bottom: number; text: string };
export type ChartDrawings = {
  marks: ChartMark[];
  levels: ChartLevel[];
  zones: ChartZone[];
  /** reveal only: the candles that came next (levels 101+), shown after answering */
  bars?: [number, number, number, number, number][];
  /** reveal only ("Buy or Sell?" drills): the answer told in steps, each with its own drawings */
  story?: ChartStep[];
  /** reveal only ("Buy or Sell?" drills): the trade replayed on the next candles by the course builder */
  trade?: ChartTrade | null;
};
export type ChartStep = { say: string; marks: ChartMark[]; levels: ChartLevel[]; zones: ChartZone[] };
export type ChartTrade = {
  side: "buy" | "sell";
  order: "market" | "limit";
  entry: number;
  stop: number;
  target: number;
  rr: number;
  fill_t: number | null;
  exit_t: number | null;
  result: "target" | "stop" | "open" | "cancelled" | "missed";
  r: number | null;
  label: string;
};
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
  /** the course as a level game (1-132): the level you are on */
  game?: { level: number; total: number; done: boolean };
  homework_done?: number;
  homework_stars?: number;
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
  /** homework of this level: none (not written yet), locked (beat the level first), open, submitted (self-check
   * waiting) or done */
  hw?: HwStatus;
  hw_stars?: number;
  /** open level whose questions wait for earlier homework to be handed in (homework first) */
  hw_needed?: number[];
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
  /** passed levels whose homework is not handed in yet */
  hw_missing?: number[];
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
  /** homework to hand in before this level's challenge opens (homework first) */
  hw_needed?: number[];
  intro?: string;
  sections?: { title: string; text: string }[];
  example?: { title: string; text: string; steps: string[]; chart?: SchoolChart | null; table?: SchoolTable | null };
  rules?: string[];
  mistakes?: string[];
  one_line?: string;
  words?: { word: string; means: string }[];
  /** web pages the lesson's facts were checked against */
  sources?: Source[];
  /** teaching-style test (levels 15-25): Listen mode plays these scenes instead of the textbook sections */
  teach?: Teach | null;
  prev?: number | null;
  next?: number | null;
};

export type TeachStyle = "story" | "case";
export type TeachScene = {
  label: string;
  title: string;
  text: string;
  /** the chart's `reveal` (drawings + the next candles) is shown only after the guess */
  chart?: (SchoolChart & { reveal?: ChartDrawings | null }) | null;
  aside?: { title: string; text: string } | null;
  /** not scored: the player waits for a tap, then shows the chart reveal and reads `after` */
  guess?: { ask: string; options: string[]; answer: number | null; after: string } | null;
};
export type Teach = { style: TeachStyle; name: string; scenes: TeachScene[]; brief: string };
export type TeachStyleStats = {
  style: TeachStyle; name: string; levels: number[]; votes: number; avg_vote: number | null;
  answered: number; first_try_pct: number | null;
};

export type SchoolPack = {
  pack: string;
  title: string;
  url: string | null;
  kind: "video" | "lesson" | "bos";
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

/** One line of the bot chat history (from the server, oldest first). */
export type ChatItem =
  | {
      kind: "answer"; n: number; at: string; cursor: string; qid: string; question: string; options: string[];
      choice: number; answer: number; correct: boolean; xp: number; repeat: boolean; source: string; explain: string;
      lesson: number | null; level: string; check: boolean; chart: boolean; pack_title: string | null;
    }
  | {
      kind: "pass"; n: number; at: string; cursor: string; lesson: number; title: string | null; stage: number | null;
      stage_title: string | null; stars: number; xp: number; next_lesson: number | null;
    };

// ── homework (one per level; opens when the level is beaten) ──────────────────
export type Source = { title: string; url: string };
export type HwStatus = "none" | "locked" | "open" | "submitted" | "done";
export type HwWhere = "tradingview" | "bookmap" | "journal" | "calculator";
export type HwField = { key: string; label: string; kind: "number" | "text" | "long" };
export type HwTask = {
  id: string;
  type: "choice" | "number" | "practice";
  level: SchoolLevel;
  question: string;
  hint?: string | null;
  chart?: SchoolChart | null;
  table?: SchoolTable | null;
  options?: string[];
  unit?: string;
  fields?: HwField[];
  where?: HwWhere;
};
export type HwSolution = {
  id: string;
  type: HwTask["type"];
  answer?: number;
  tolerance?: number;
  explain?: string | null;
  model?: string | null;
  checklist?: string[] | null;
  reveal?: ChartDrawings | null;
};
export type HwAnswer = { choice?: number | null; value?: string; fields?: Record<string, string> };
export type HwSub = {
  id: number;
  lesson: number;
  at: string;
  answers: Record<string, HwAnswer>;
  results: Record<string, { correct: boolean }>;
  checks: Record<string, boolean[]>;
  score: number | null;
  stars: number | null;
  done: boolean;
  xp: number;
  done_at: string | null;
  review: string | null;
  reviewed_at: string | null;
};
export type HwItem = {
  lesson: number; title: string; minutes: number; tasks: number; status: HwStatus; stars: number;
  score: number | null; reviewed: boolean; lesson_title: string | null;
};
export type HwContent = {
  lesson: number;
  title: string;
  minutes: number;
  status: HwStatus;
  tasks_count: number;
  lesson_title: string | null;
  message?: string;
  intro?: string;
  sources?: Source[];
  tasks?: HwTask[];
  subs?: HwSub[];
  first_done?: { id: number; score: number; stars: number; at: string } | null;
  solutions?: HwSolution[];
  prev?: number | null;
  next?: number | null;
};
export type HwSubmitResult = {
  sub_id: number;
  results: Record<string, { correct: boolean }>;
  auto_right: number;
  auto_total: number;
  solutions: HwSolution[];
  needs_selfcheck: boolean;
};
export type HwSelfCheckResult = {
  score: number; stars: number; xp: number; first: boolean; player: SchoolPlayer; next?: number | null; already?: boolean;
};
export const HW_WHERE: Record<HwWhere, string> = {
  tradingview: "On your TradingView chart",
  bookmap: "On your Bookmap (write it in words)",
  journal: "In your journal",
  calculator: "Work it out",
};

/** Where the next question comes from: free practice (with filters) or one lesson's check. */
export type QuizSource =
  | { kind: "practice"; mode: SchoolMode; lesson?: number; pack?: string; level?: string }
  | { kind: "check"; lesson: number };

const qs = (o: Record<string, string | number | undefined>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== "" && v !== 0)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join("&");


// ── "Do the task now": drawing levels (2026-12-17). The student draws, the server scores against a key. ──
export type DrawType =
  | "swing_high" | "swing_low" | "hh" | "hl" | "lh" | "ll" | "bsl" | "ssl" | "eqh" | "eql" | "asia_high" | "asia_low";
export const DRAW_HIGH: DrawType[] = ["swing_high", "hh", "lh", "bsl", "eqh", "asia_high"];
export const DRAW_TOOL: Record<DrawType, { name: string; short: string; kind: "point" | "line" | "pair" }> = {
  swing_high: { name: "Swing High", short: "SWING HIGH", kind: "point" },
  swing_low: { name: "Swing Low", short: "SWING LOW", kind: "point" },
  hh: { name: "HH", short: "HH", kind: "point" },
  hl: { name: "HL", short: "HL", kind: "point" },
  lh: { name: "LH", short: "LH", kind: "point" },
  ll: { name: "LL", short: "LL", kind: "point" },
  bsl: { name: "Buyside Liquidity", short: "BUYSIDE LIQ", kind: "line" },
  ssl: { name: "Sellside Liquidity", short: "SELLSIDE LIQ", kind: "line" },
  eqh: { name: "EQL HIGH", short: "EQL HIGH", kind: "pair" },
  eql: { name: "EQL LOW", short: "EQL LOW", kind: "pair" },
  asia_high: { name: "Asian High", short: "ASIAN HIGH", kind: "line" },
  asia_low: { name: "Asian Low", short: "ASIAN LOW", kind: "line" },
};
export type DrawMark = { type: DrawType; t: number; t2?: number };
export type DrawKeyItem = DrawMark & {
  price: number;
  why?: string;
  ok?: DrawType[];
  status?: "hit" | "half" | "missed" | "wrong";
  you?: DrawType;
  /** half right: what was off (wrong label / one swing of a pair) */
  note?: string;
  /** wrong marks: the reason code SEAN says in the narrator voice (lib/drawSay.ts whySay) */
  code?: string;
};
export type DrawPrefill = { type: DrawType | "session"; t: number; t2?: number; price?: number; text?: string };
export type DrawTask = {
  id: string;
  title: string;
  ask: string;
  tip: string;
  level: SchoolLevel;
  tools: DrawType[];
  chart: SchoolChart;
  prefill: DrawPrefill[];
  atr: number;
  k: number;
  key_n: number;
  best?: number | null;
  tries?: number;
  first?: number | null;
};
export type DrawExample = Omit<DrawTask, "id" | "key_n" | "best" | "tries" | "first"> & { key: DrawKeyItem[]; text?: string };
export type DrawSummary = {
  level: number;
  title: string;
  goal: string;
  tasks: number;
  done: number;
  best_avg: number;
  status: "locked" | "open" | "passed";
  stars: number;
};
export type DrawLevel = {
  level: number;
  title: string;
  goal: string;
  intro: string;
  rules: string[];
  steps: string[];
  mistakes: string[];
  example: DrawExample | null;
  tasks: DrawTask[];
  summary: DrawSummary;
  levels: number[];
  pass_pct: number;
};
export type DrawResult = {
  score: number;
  pct: number;
  earned: number;
  total: number;
  items: DrawKeyItem[];
  wrong: DrawKeyItem[];
  xp: number;
  first_try: boolean;
  best: number;
  tries: number;
  level: DrawSummary;
  passed_now: { level: number; stars: number; bonus_xp: number; next_level: number | null } | null;
  player: SchoolPlayer;
};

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
  homeworkList: () => apiGet<{ items: HwItem[]; done: number; total: number; player: SchoolPlayer }>("/api/school/homework"),
  homework: (n: number) => apiGet<HwContent>(`/api/school/homework/${n}`),
  hwSubmit: (n: number, answers: Record<string, HwAnswer>) =>
    apiPost<HwSubmitResult>(`/api/school/homework/${n}/submit`, { answers }),
  hwSelfCheck: (n: number, sub_id: number, checks: Record<string, boolean[]>) =>
    apiPost<HwSelfCheckResult>(`/api/school/homework/${n}/selfcheck`, { sub_id, checks }),
  teachVote: (n: number, score: 1 | 2 | 3) =>
    apiPost<{ ok: boolean; styles: TeachStyleStats[] }>(`/api/school/teach/${n}/vote`, { score }),
  teachTest: () =>
    apiGet<{ styles: TeachStyleStats[]; votes: Record<string, { style: TeachStyle; score: number; at: string }> }>("/api/school/teach"),
  chat: (before = "", limit = 40) =>
    apiGet<{ items: ChatItem[]; more: boolean; player: SchoolPlayer }>("/api/school/chat?" + qs({ before, limit })),
  drawList: () => apiGet<{ levels: DrawSummary[]; pass_pct: number; player: SchoolPlayer }>("/api/school/draw"),
  drawLevel: (n: number) => apiGet<DrawLevel>(`/api/school/draw/${n}`),
  drawSubmit: (n: number, id: string, items: DrawMark[]) =>
    apiPost<DrawResult>(`/api/school/draw/${n}/${encodeURIComponent(id)}/submit`, { items }),
};

/** The stages of the course are the worlds of the game (hue = the world's colour). 11-13 = execution, added 2026-12-13.
 *  14 = Liquidity Lab (2026-12-17): levels 131-132 so far, so the last level is set by hand below. */
export const WORLDS: Record<number, { name: string; hue: number; boss: string }> = {
  1: { name: "Candle Town", hue: 39, boss: "Risk Keeper" },
  2: { name: "Price Action Valley", hue: 165, boss: "The Fakeout" },
  3: { name: "Structure Mountains", hue: 205, boss: "The Workshop" },
  4: { name: "Liquidity Ocean", hue: 188, boss: "The Judas Swing" },
  5: { name: "SMC Zone Fortress", hue: 270, boss: "The Refiner" },
  6: { name: "Sniper Range", hue: 345, boss: "The Grader" },
  7: { name: "Order Flow River", hue: 24, boss: "Sweep Reader" },
  8: { name: "Footprint Forest", hue: 140, boss: "Futures Twin" },
  9: { name: "Heatmap Volcano", hue: 8, boss: "The Trap Master" },
  10: { name: "Mastery Summit", hue: 48, boss: "The Final Exam" },
  11: { name: "Entry Harbor", hue: 300, boss: "The Gatekeeper" },
  12: { name: "Trailstop Canyon", hue: 95, boss: "The Profit Keeper" },
  13: { name: "Trading Floor Arena", hue: 228, boss: "The Full Day" },
  14: { name: "Liquidity Lab", hue: 322, boss: "The Pool Ranker" },
};
export const LAST_WORLD = Math.max(...Object.keys(WORLDS).map(Number));
export const LAST_LEVEL = 132; // world 14 has levels 131-132 so far
export const worldOf = (lesson: number) => Math.min(LAST_WORLD, Math.max(1, Math.ceil(lesson / 10)));

export const photoUrl = (name: string) => apiUrl(`/api/school/photo/${encodeURIComponent(name)}`);

/** Narrator voice of a lesson (Listen mode): spoken line -> [clip key, length ms, [[char in line, ms], ...]]. */
export type VoiceClip = [string, number, [number, number][]];
export type VoiceManifest = { v: number; voice: string; lesson: number; lines: Record<string, VoiceClip> };
export const voiceManifest = (n: number) => apiGet<VoiceManifest>(`/api/school/voice/lesson/${n}`);
export const voiceUrl = (key: string) => apiUrl(`/api/school/voice/f/${key}.mp3`);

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
    "132 levels, 14 worlds. Beat a level to unlock the next one.",
    "From Candle Town to the Heatmap Volcano. Today's stop: your next level.",
    "Every pro was once a Candle Rookie. Let's level up.",
    "Tap the glowing level. I'll be right there with you.",
  ],
  unlocked: [
    "LEVEL {n} UNLOCKED! The road keeps going.",
    "New level open: {n}. Let's go, trader!",
  ],
  world: [
    "Welcome to {world}! New world, new tricks.",
    "{world} unlocked. The boss at the end is waiting.",
  ],
  chat: [
    "Ask me anything? I only speak in quiz questions. Here's one.",
    "Chat mode: I ask, you tap. Everything we say is saved here.",
    "Let's talk charts. One question at a time.",
  ],
  typing: ["SEAN is reading the chart…", "SEAN is typing…", "SEAN is checking the candles…"],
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
    "LEVEL {n} COMPLETE! {stars} stars. The next level is open.",
    "Level {n} beaten, {stars} stars! On to the next one, pro.",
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

/** [1, 2, 3] -> "1, 2 and 3" */
export function andList(xs: number[]): string {
  return xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}
