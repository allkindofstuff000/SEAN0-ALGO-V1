// SEAN's voice. Lessons play the NARRATOR: one recorded MP3 per line (Kokoro "am_michael", the voice of our video
// lessons, made by SEAN-SCHOOL/tools/voice_build.py) with the start time of every word for the karaoke highlight.
// The browser's own text-to-speech (Web Speech API) is only the backup for a line that has no recording yet, and the
// voice of the quiz "Listen" buttons. Plus trading-word pronunciation and little bot sound effects (Web Audio beeps).

export type Tok = { t: string; bold: boolean; s: number; e: number }; // shown word + its span in the spoken text
export type SpokenLine = { toks: Tok[]; speak: string };

export const canSpeak = typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;

// how SEAN says trading words (the screen keeps the short form)
const SAY: Record<string, string> = {
  XAUUSD: "X A U U S D", XAU: "X A U", USD: "U S D", BD: "Bangladesh time", UTC: "U T C", NY: "New York",
  CHoCH: "change of character", CHoCHs: "changes of character", BOS: "B O S", MSS: "M S S",
  FVG: "F V G", FVGs: "F V Gs", OB: "O B", OBs: "O Bs", BSL: "buy side liquidity", SSL: "sell side liquidity",
  EQH: "equal highs", EQL: "equal lows", EQHs: "equal highs", EQLs: "equal lows", ERL: "E R L", IRL: "I R L",
  SMC: "S M C", ICT: "I C T", OTE: "O T E", ATR: "A T R", POC: "P O C", VAH: "V A H", VAL: "V A L",
  VWAP: "vee wap", AVWAP: "anchored vee wap", CVD: "C V D", HTF: "higher time frame", LTF: "lower time frame",
  RR: "risk to reward", "R:R": "risk to reward", PDH: "previous day high", PDL: "previous day low",
  PWH: "previous week high", PWL: "previous week low", SL: "stop loss", TP: "take profit", TP1: "take profit 1",
  TP2: "take profit 2", BTC: "B T C", ETH: "E T H", NAS100: "NASDAQ 100", GC: "G C", CME: "C M E", MT5: "M T 5",
  OANDA: "Oanda", SEAN: "Sean", ALGO: "Algo", PA: "price action", "R": "R", PD: "P D", DOL: "draw on liquidity",
  D1: "daily", W1: "weekly", MN: "monthly", "vs": "versus", "e.g.": "for example", "i.e.": "that is", "etc.": "and so on",
  POI: "P O I", LVN: "L V N", HVN: "H V N", HH: "higher high", HL: "higher low", LH: "lower high", LL: "lower low",
  HHs: "higher highs", HLs: "higher lows", LHs: "lower highs", LLs: "lower lows", IDM: "inducement", EQ: "equilibrium",
  BPR: "balanced price range", SD: "S D", CE: "C E", MT: "M T", COMEX: "Comex", PO3: "power of 3", IFVG: "inverse F V G",
  IFVGs: "inverse F V Gs", PF: "profit factor", DOM: "D O M", VI: "V I", BE: "break even", OTC: "O T C", GCG7: "G C G 7",
  GCJ7: "G C J 7", GC1: "G C 1", MGC: "M G C", MAE: "M A E", MFE: "M F E", OHLC: "O H L C", ETHUSDT: "E T H U S D T",
  BTCUSDT: "B T C U S D T", EURUSD: "E U R U S D", RSI: "R S I", EMA: "E M A", AMD: "A M D", DST: "daylight saving time",
  CPI: "C P I", NFP: "N F P", FOMC: "F O M C", US: "U S", USA: "U S A", SOL: "Sol", E2: "E 2", T1: "T 1", T2: "T 2", T3: "T 3",
};

function spokenWord(w: string): string {
  const m = w.match(/^([("“‘'[]*)(.*?)([)"”’'\].,;:!?]*)$/);
  const pre = m ? m[1] : "";
  let core = m ? m[2] : w;
  const post = m ? m[3] : "";
  if (SAY[core] != null) core = SAY[core];
  else if (SAY[core + post] != null) return SAY[core + post];
  else if (/^\d:\d(\.\d+)?$/.test(core)) core = core.replace(":", " to ");
  else if (/^-?\d+(\.\d+)?R$/.test(core)) core = `${core.slice(0, -1)} R`;
  else if (/^[MH]\d{1,3}$/.test(core)) core = `${core[0]} ${core.slice(1)}`;
  else if (/^[A-Z]{2,5}s$/.test(core) && SAY[core.slice(0, -1)]) core = `${SAY[core.slice(0, -1)]}s`;
  core = core
    .replace(/->|→/g, " then ").replace(/≥/g, " at least ").replace(/≤/g, " at most ").replace(/^~/, "about ")
    .replace(/&/g, " and ").replace(/\*\*/g, "");
  return `${pre.replace(/["“‘'[]/g, "")}${core}${post.replace(/["”’'\]]/g, "")}`;
}

/** Split "text with **bold** words" into shown words. */
export function parseMarked(text: string): { t: string; bold: boolean }[] {
  const out: { t: string; bold: boolean }[] = [];
  (text || "").split(/(\*\*[^*]+\*\*)/g).forEach((part) => {
    if (!part) return;
    const bold = part.length > 4 && part.startsWith("**") && part.endsWith("**");
    (bold ? part.slice(2, -2) : part).split(/\s+/).filter(Boolean).forEach((t) => out.push({ t, bold }));
  });
  return out;
}

/** One line SEAN says. `prefix` is spoken but not shown (e.g. "Rule 2."). */
export function buildLine(text: string, prefix = ""): SpokenLine {
  let speak = prefix ? parseMarked(prefix).map((k) => spokenWord(k.t)).join(" ") : "";
  const toks = parseMarked(text).map((k) => {
    const sp = spokenWord(k.t);
    if (speak) speak += " ";
    const s = speak.length;
    speak += sp;
    return { ...k, s, e: speak.length };
  });
  return { toks, speak };
}

/** Sentences of a paragraph ("3794.59" and "e.g." stay whole). */
export function sentences(text: string): string[] {
  return (text || "")
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“(*$])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function tokAt(line: SpokenLine, ci: number): number {
  if (!line.toks.length || ci < line.toks[0].s) return -1;
  for (let i = line.toks.length - 1; i >= 0; i--) if (ci >= line.toks[i].s) return i;
  return 0;
}

export function estimateMs(line: SpokenLine, rate: number): number {
  return Math.round(((line.speak.length / 14.5) * 1000) / Math.max(0.5, rate) + 300);
}

// ── preferences ──────────────────────────────────────────────────────────────────────────────────────────────────
export type VoiceStyle = "bot" | "deep" | "natural";
export type VoicePrefs = { voice: string; rate: number; style: VoiceStyle; beeps: boolean; sfx: boolean };
export const PITCH: Record<VoiceStyle, number> = { bot: 1.3, deep: 0.7, natural: 1 };
const PREFS_KEY = "school-voice";

export function loadPrefs(): VoicePrefs {
  const d: VoicePrefs = { voice: "", rate: 1, style: "bot", beeps: true, sfx: true };
  try {
    return { ...d, ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") };
  } catch {
    return d;
  }
}
export function savePrefs(p: VoicePrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* private mode */
  }
}

const RANK = [
  /Microsoft (Andrew|Brian|Guy|Aria|Jenny|Ava|Emma|Christopher|Eric|Steffan|Roger).*Natural/i,
  /Natural/i,
  /Google US English/i,
  /Google UK English Male/i,
  /Google UK English/i,
  /Microsoft (Mark|David|Zira)/i,
  /Samantha|Daniel|Alex|Karen/i,
];
/** Online voices that are not Edge's "Natural" ones (Chrome's Google voices) often stay silent, so they come last. */
export const isFlakyOnline = (v: SpeechSynthesisVoice) => !v.localService && !/Natural/i.test(v.name);
export function sortVoices(list: SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  const en = list.filter((v) => /^en([-_]|$)/i.test(v.lang));
  const score = (v: SpeechSynthesisVoice) => {
    const i = RANK.findIndex((r) => r.test(v.name));
    return (i < 0 ? 50 : i) + (isFlakyOnline(v) ? 100 : 0) + (/^en[-_]US/i.test(v.lang) ? 0 : 0.5);
  };
  return en.sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name));
}

/** Voices that did not play on this page (no start within a few seconds, or an error). Skipped until a sound test. */
export const failedVoices = new Set<string>();

/** What happened to the sound of the last line. */
export type SoundState =
  | { kind: "narrator" }
  | { kind: "ok"; voice: string }
  | { kind: "switched"; from: string; to: string }
  | { kind: "silent"; why: "no-voice" | "blocked" | "failed" };
export const shortVoiceName = (n: string) =>
  n.replace(/^Microsoft\s+/i, "").replace(/\s+Online \(Natural\)/i, " (natural)").replace(/\s+-\s+English.*$/i, "").replace(/^Google\s+/i, "Google ");

// ── the narrator (recorded clips) ────────────────────────────────────────────────────────────────────────────────
/** A recorded line: MP3 url, length, and [char in the spoken text, ms] for every spoken word. */
export type NarratorClip = { url: string; ms: number; w: [number, number][] };

let player: HTMLAudioElement | null = null;
function narrator(): HTMLAudioElement {
  if (!player) {
    player = new Audio();
    player.preload = "auto";
  }
  return player;
}

// clips fetched ahead of time (the next lines), so a line starts without a gap
const warm = new Map<string, string | null>();
export function preloadClip(url: string) {
  if (warm.has(url)) return;
  warm.set(url, null);
  fetch(url)
    .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
    .then((b) => {
      if (warm.has(url)) warm.set(url, URL.createObjectURL(b));
    })
    .catch(() => warm.delete(url));
  while (warm.size > 12) {
    const [k, v] = warm.entries().next().value as [string, string | null];
    if (v) URL.revokeObjectURL(v);
    warm.delete(k);
  }
}

// iOS / Safari only let an audio element play after it once played inside a tap: play a tiny silent sound then
function silentWav(): string {
  const n = 240;
  const b = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o: number, t: string) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); b.setUint32(4, 36 + n * 2, true); str(8, "WAVE"); str(12, "fmt ");
  b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, 24000, true);
  b.setUint32(28, 48000, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); str(36, "data"); b.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([b.buffer], { type: "audio/wav" }));
}
let silent: string | null = null;
export function unlockNarrator() {
  try {
    const a = narrator();
    if (!a.paused) return;
    silent = silent ?? silentWav();
    a.src = silent;
    void a.play().catch(() => {});
  } catch {
    /* ignore */
  }
}

// ── the speaker ──────────────────────────────────────────────────────────────────────────────────────────────────
type SayOpts = {
  /** The recorded narrator line. Without it (not recorded yet) the browser voice says the line. */
  clip?: NarratorClip | null;
  voice?: SpeechSynthesisVoice | null;
  /** Voices to try, in order, when `voice` does not play. */
  fallbacks?: SpeechSynthesisVoice[];
  rate: number;
  pitch: number;
  onWord: (i: number) => void;
  onEnd: () => void;
  onSound?: (s: SoundState) => void;
};

/** Says one line at a time. Word highlight follows the voice's word events, or a timer when the voice has none. */
export class LineSpeaker {
  private token = 0;
  private timers: number[] = [];
  private raf = 0;
  private ownsPlayer = false;
  private own: HTMLAudioElement | null = null;

  /** separate = its own audio element (the quiz "Listen" buttons), so it never cuts into the lesson player */
  constructor(private separate = false) {}

  private audioEl(): HTMLAudioElement {
    if (!this.separate) return narrator();
    if (!this.own) {
      this.own = new Audio();
      this.own.preload = "auto";
    }
    return this.own;
  }

  private clear() {
    this.timers.forEach((t) => window.clearTimeout(t));
    this.timers = [];
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  stop() {
    this.token++;
    this.clear();
    const p = this.separate ? this.own : player;
    if (this.ownsPlayer && p && !p.paused) p.pause();
    this.ownsPlayer = false;
    if (canSpeak) window.speechSynthesis.cancel();
  }

  /** Call inside a click: browsers (iOS) only allow speech that starts from a user tap. */
  static unlock() {
    if (!canSpeak) return;
    try {
      const u = new SpeechSynthesisUtterance(" ");
      u.volume = 0;
      window.speechSynthesis.speak(u);
    } catch {
      /* ignore */
    }
  }

  say(line: SpokenLine, o: SayOpts) {
    this.stop();
    const my = ++this.token;
    const est = estimateMs(line, o.rate);
    let gotWord = false;
    let ended = false;
    const live = () => my === this.token && !ended;
    const later = (fn: () => void, ms: number) => this.timers.push(window.setTimeout(() => live() && fn(), ms));
    const finish = () => {
      if (!live()) return;
      ended = true;
      this.clear();
      o.onWord(line.toks.length);
      o.onEnd();
    };
    // timed highlight: weight each word by how long it is to say
    const timed = (total: number) => {
      const w = line.toks.map((k) => Math.max(2, k.e - k.s) + 1.5);
      const sum = w.reduce((a, b) => a + b, 0) || 1;
      const head = line.toks.length ? (line.toks[0].s / Math.max(1, line.speak.length)) * total : 0;
      let acc = head;
      line.toks.forEach((_, i) => {
        later(() => { if (!gotWord) o.onWord(i); }, acc);
        acc += (w[i] / sum) * (total - head);
      });
    };

    // no sound possible: carry on with the timed highlight so the lesson still moves
    const silent = (why: "no-voice" | "blocked" | "failed") => {
      if (!live()) return;
      o.onSound?.({ kind: "silent", why });
      o.onWord(-1);
      timed(est);
      later(finish, est + 150);
    };
    // the browser voice (backup): try the voices one by one
    const browser = () => {
      if (!canSpeak) return silent("no-voice");
      const seen = new Set<string>();
      const queue = [o.voice, ...(o.fallbacks ?? [])].filter((v): v is SpeechSynthesisVoice => {
        if (!v || seen.has(v.name)) return false;
        seen.add(v.name);
        return !failedVoices.has(v.name);
      });
      if (!queue.length) return silent(seen.size ? "failed" : "no-voice");
      const synth = window.speechSynthesis;

      // try the voices one by one: a voice that does not start within 2.6 s (e.g. Chrome's online Google voices
      // when Google's speech server does not answer) is marked failed and the line is said again with the next one
      const attempt = (k: number) => {
        if (!live()) return;
        if (k >= queue.length) return silent("failed");
        const v = queue[k];
        const u = new SpeechSynthesisUtterance(line.speak);
        u.voice = v;
        u.lang = v.lang;
        u.rate = o.rate;
        u.pitch = o.pitch;
        let started = false;
        let dead = false;
        const fail = () => {
          if (dead || started || !live()) return;
          dead = true;
          failedVoices.add(v.name);
          synth.cancel();
          later(() => attempt(k + 1), 150);
        };
        u.onstart = () => {
          if (!live() || dead) return;
          started = true;
          o.onSound?.(k === 0 ? { kind: "ok", voice: v.name } : { kind: "switched", from: queue[0].name, to: v.name });
          o.onWord(-1);
          later(() => { if (!gotWord) timed(Math.max(400, est - 450)); }, 450);
          later(finish, est * 2.2 + 4000); // watchdog: some engines never fire onend
        };
        u.onboundary = (e) => {
          if (!live() || dead || (e.name && e.name !== "word")) return;
          gotWord = true;
          o.onWord(tokAt(line, e.charIndex));
        };
        u.onend = () => {
          if (dead) return;
          if (started) finish();
          else fail();
        };
        u.onerror = (e) => {
          if (dead || e.error === "interrupted" || e.error === "canceled") return;
          if (e.error === "not-allowed") {
            dead = true; // the browser wants a click first: not the voice's fault
            return silent("blocked");
          }
          if (started) finish();
          else fail();
        };
        later(fail, 2600);
        later(() => {
          if (synth.paused) synth.resume();
          synth.speak(u);
        }, k === 0 ? 60 : 0);
      };
      attempt(0);
    };
    // the narrator: play the recorded line, light up each word at its time in the recording
    if (o.clip) {
      const c = o.clip;
      const a = this.audioEl();
      this.ownsPlayer = true;
      // a missing / broken clip: the browser voice says the line (once, even if both error paths fire)
      let fell = false;
      const fallback = () => {
        if (fell || !live()) return;
        fell = true;
        this.clear();
        browser();
      };
      const at = line.toks.map((k) => {
        let t = 0;
        for (const [ci, ms] of c.w) {
          if (ci > k.s) break;
          t = ms;
        }
        return t;
      });
      let shown = -2;
      const update = () => {
        if (!live()) return false;
        const t = a.currentTime * 1000 + 40;
        let i = -1;
        while (i + 1 < at.length && at[i + 1] <= t) i++;
        if (i !== shown) o.onWord((shown = i));
        return true;
      };
      // two clocks: animation frames (smooth) and a 60 ms timer (frames can be slowed to 1-2 a second when the
      // window is covered or in some embedded browsers); onWord only fires when the word changes
      const tick = () => {
        const frame = () => {
          if (update()) this.raf = requestAnimationFrame(frame);
        };
        frame();
        this.timers.push(window.setInterval(update, 60));
      };
      a.onended = () => {
        if (my === this.token) finish();
      };
      a.onerror = () => {
        if (my === this.token && !ended) fallback(); // the clip did not load
      };
      a.src = warm.get(c.url) || c.url;
      a.defaultPlaybackRate = o.rate; // a new src resets playbackRate to this
      a.playbackRate = o.rate;
      a.preservesPitch = true; // faster, same voice (no chipmunk)
      a.play()
        .then(() => {
          if (!live()) return a.pause();
          o.onSound?.({ kind: "narrator" });
          tick();
          later(finish, (c.ms / Math.max(0.5, o.rate)) * 1.6 + 4000); // watchdog: never hang on a line
        })
        .catch((e: DOMException) => {
          if (!live() || e?.name === "AbortError") return;
          if (e?.name === "NotAllowedError") return silent("blocked");
          fallback();
        });
      return;
    }
    browser();
  }
}

// ── bot sound effects ───────────────────────────────────────────────────────────────────────────────────────────
let ctx: AudioContext | null = null;
function audio(): AudioContext | null {
  try {
    if (!ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

const TUNES: Record<string, { f: number; at: number; d: number; type: OscillatorType }[]> = {
  boot: [{ f: 523, at: 0, d: 0.07, type: "square" }, { f: 784, at: 0.08, d: 0.07, type: "square" }, { f: 1047, at: 0.16, d: 0.12, type: "square" }],
  blip: [{ f: 880, at: 0, d: 0.05, type: "square" }, { f: 1320, at: 0.055, d: 0.06, type: "square" }],
  pop: [{ f: 740, at: 0, d: 0.045, type: "triangle" }],
  ding: [{ f: 1047, at: 0, d: 0.14, type: "sine" }, { f: 1568, at: 0.11, d: 0.3, type: "sine" }],
  done: [{ f: 523, at: 0, d: 0.1, type: "square" }, { f: 659, at: 0.1, d: 0.1, type: "square" }, { f: 784, at: 0.2, d: 0.1, type: "square" }, { f: 1047, at: 0.3, d: 0.32, type: "square" }],
};
export type Beep = keyof typeof TUNES;

export function beep(kind: Beep, volume = 0.045) {
  const ac = audio();
  if (!ac) return;
  const t0 = ac.currentTime + 0.01;
  for (const n of TUNES[kind] ?? []) {
    const o = ac.createOscillator();
    const g = ac.createGain();
    o.type = n.type;
    o.frequency.setValueAtTime(n.f, t0 + n.at);
    g.gain.setValueAtTime(0, t0 + n.at);
    g.gain.linearRampToValueAtTime(volume, t0 + n.at + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + n.at + n.d);
    o.connect(g).connect(ac.destination);
    o.start(t0 + n.at);
    o.stop(t0 + n.at + n.d + 0.02);
  }
}

// ── quiz answer sounds (made here with Web Audio, no sound files) ──────────────────────────────────────────────
type SfxNote = { f: number; to?: number; at: number; d: number; type: OscillatorType; v?: number; lp?: number };
const SFX: Record<"right" | "wrong" | "combo" | "win", SfxNote[]> = {
  // bright two-note "coin" chime with a soft bell under it
  right: [
    { f: 988, at: 0, d: 0.08, type: "square", v: 0.45, lp: 4000 },
    { f: 1319, at: 0.07, d: 0.3, type: "square", v: 0.45, lp: 4000 },
    { f: 1319, at: 0.07, d: 0.45, type: "sine", v: 0.8 },
    { f: 2637, at: 0.07, d: 0.16, type: "sine", v: 0.18 },
  ],
  // low, soft "bonk-bonk" that slides down (not a harsh buzzer)
  wrong: [
    { f: 220, to: 185, at: 0, d: 0.15, type: "sawtooth", v: 0.7, lp: 650 },
    { f: 165, to: 110, at: 0.16, d: 0.36, type: "sawtooth", v: 0.75, lp: 520 },
    { f: 82, at: 0.16, d: 0.3, type: "sine", v: 0.5 },
  ],
  // combo of 3+: quick rising power-up run
  combo: [
    { f: 1047, at: 0, d: 0.07, type: "square", v: 0.4, lp: 4500 },
    { f: 1319, at: 0.055, d: 0.07, type: "square", v: 0.4, lp: 4500 },
    { f: 1568, at: 0.11, d: 0.07, type: "square", v: 0.4, lp: 4500 },
    { f: 2093, at: 0.165, d: 0.35, type: "square", v: 0.4, lp: 4500 },
    { f: 2093, at: 0.165, d: 0.5, type: "sine", v: 0.7 },
  ],
  // level up / level passed: little fanfare ending on a chord
  win: [
    { f: 523, at: 0, d: 0.1, type: "square", v: 0.4, lp: 3500 },
    { f: 659, at: 0.1, d: 0.1, type: "square", v: 0.4, lp: 3500 },
    { f: 784, at: 0.2, d: 0.1, type: "square", v: 0.4, lp: 3500 },
    { f: 1047, at: 0.3, d: 0.6, type: "square", v: 0.35, lp: 3500 },
    { f: 1319, at: 0.3, d: 0.6, type: "sine", v: 0.5 },
    { f: 1568, at: 0.3, d: 0.6, type: "sine", v: 0.45 },
  ],
};
export type Sfx = keyof typeof SFX;

/** Wake the audio engine inside the click itself (Safari only allows sound that starts from a tap). */
export function warmSfx() {
  audio();
}

export function sfx(kind: Sfx, volume = 0.08) {
  const ac = audio();
  if (!ac) return;
  const t0 = ac.currentTime + 0.01;
  for (const n of SFX[kind] ?? []) {
    const o = ac.createOscillator();
    const g = ac.createGain();
    const peak = volume * (n.v ?? 1);
    o.type = n.type;
    o.frequency.setValueAtTime(n.f, t0 + n.at);
    if (n.to) o.frequency.exponentialRampToValueAtTime(n.to, t0 + n.at + n.d);
    g.gain.setValueAtTime(0, t0 + n.at);
    g.gain.linearRampToValueAtTime(peak, t0 + n.at + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + n.at + n.d);
    let node: AudioNode = o;
    if (n.lp) {
      const f = ac.createBiquadFilter();
      f.type = "lowpass";
      f.frequency.value = n.lp;
      node = o.connect(f);
    }
    node.connect(g).connect(ac.destination);
    o.start(t0 + n.at);
    o.stop(t0 + n.at + n.d + 0.03);
  }
}
