// Listen mode: SEAN explains the lesson out loud with his bot voice. The words light up as he says them, key words
// glow, bullets / steps / rules / mistakes / new words pop in as cards and the example chart sits on the stage while
// he walks through it. Space = play / pause, arrows = back / next line, Shift + arrows = back / next part.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Play, Pause, SkipBack, SkipForward, ChevronsLeft, ChevronsRight, RotateCcw, Volume2, VolumeX, Headphones,
  ListChecks, AlertTriangle, BookOpen, Quote, Target, ArrowRight, Check, X, Sparkles, Settings2,
} from "lucide-react";
import { SeanBot, type BotMood } from "./SeanBot";
import { LessonChart } from "./LessonChart";
import { DataTable, Confetti } from "./QuizRunner";
import { WORLDS, worldOf, type LessonContent } from "@/lib/school";
import {
  LineSpeaker, buildLine, sentences, canSpeak, loadPrefs, savePrefs, sortVoices, shortVoiceName, estimateMs, beep, PITCH,
  failedVoices, isFlakyOnline, type SpokenLine, type VoicePrefs, type VoiceStyle, type SoundState,
} from "@/lib/speech";

type ItemKind = "title" | "goal" | "heading" | "say" | "bullet" | "step" | "rule" | "mistake" | "word" | "quote" | "outro";
type Item = { kind: ItemKind; line: SpokenLine; para?: number; n?: number; term?: string };
type SceneKind = "title" | "text" | "example" | "rules" | "mistakes" | "words" | "oneline" | "end";
type Scene = { kind: SceneKind; label: string; items: Item[]; first: number };

const CARD: ItemKind[] = ["bullet", "step", "rule", "mistake", "word"];
const RATES = [0.75, 1, 1.25, 1.5];
const STYLES: [VoiceStyle, string][] = [["bot", "Bot voice"], ["deep", "Deep bot"], ["natural", "Natural"]];
const MUTED_TIP = "Check that this browser tab is not muted (right-click the tab) and that your computer's volume is up.";

/** A plain sentence about the sound, for the warning bar and the sound test. */
export function soundText(s: SoundState): string {
  if (s.kind === "ok") return `SEAN is talking with the voice ${shortVoiceName(s.voice)}. Can't hear him? ${MUTED_TIP}`;
  if (s.kind === "switched") return `The voice ${shortVoiceName(s.from)} gave no sound here, so SEAN switched to ${shortVoiceName(s.to)}.`;
  if (s.why === "no-voice") return "This browser has no voices, so SEAN can't talk here. Open the dashboard in Google Chrome or Microsoft Edge.";
  if (s.why === "blocked") return "The browser blocked the sound until you click. Press play (or Test sound) once more.";
  return `None of the voices made a sound, so SEAN is showing the words without sound. ${MUTED_TIP} Then open the voice settings (gear button) and press Test sound.`;
}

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

function buildScript(L: LessonContent): Scene[] {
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

  add("title", "Start", [
    { kind: "title", line: buildLine(L.title, `Level ${L.lesson}.`) },
    { kind: "goal", line: buildLine(L.goal, "Your goal.") },
    ...textItems(L.intro ?? ""),
  ]);
  (L.sections ?? []).forEach((s) => add("text", s.title, [{ kind: "heading", line: buildLine(s.title) }, ...textItems(s.text)]));
  if (L.example) {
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
  if (L.mistakes?.length) {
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
  add("end", "Challenge", [{
    kind: "outro",
    line: buildLine(L.status === "passed"
      ? `That is the whole lesson. You already beat level ${L.lesson}. Play the challenge again for more stars, or go on to the next level.`
      : `That is the whole lesson. Now beat the level ${L.lesson} challenge: ${L.progress.total} questions, and 80 percent opens the next level. You can do this!`),
  }]);
  let g = 0;
  scenes.forEach((s) => {
    s.first = g;
    g += s.items.length;
  });
  return scenes;
}

export function LessonPlayer({ lesson: L, onStartCheck, onBot, active = true }: {
  lesson: LessonContent;
  onStartCheck: () => void;
  onBot?: (m: BotMood, l: string) => void;
  active?: boolean;
}) {
  const scenes = useMemo(() => buildScript(L), [L]);
  const flat = useMemo(() => scenes.flatMap((s, si) => s.items.map((_, ii) => ({ si, ii }))), [scenes]);
  const total = flat.length;
  const posKey = `school-listen-${L.lesson}`;
  const [saved] = useState(() => {
    const v = Number(localStorage.getItem(posKey) || 0);
    return v > 0 && v < total - 1 ? v : 0;
  });
  const [pos, setPos] = useState(0);
  const [word, setWord] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [finished, setFinished] = useState(false);
  const [run, setRun] = useState(0);
  const [prefs, setPrefsState] = useState<VoicePrefs>(loadPrefs);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voicesChecked, setVoicesChecked] = useState(false);
  const [sound, setSound] = useState<SoundState | null>(null);
  const [note, setNote] = useState("");
  const [test, setTest] = useState("");
  const [settings, setSettings] = useState(false);
  const [pop, setPop] = useState(0);
  const speaker = useRef<LineSpeaker | null>(null);
  if (!speaker.current) speaker.current = new LineSpeaker();
  const tester = useRef<LineSpeaker | null>(null);
  const noteTimer = useRef<number | undefined>(undefined);
  const gap = useRef<number | undefined>(undefined);
  const panel = useRef<HTMLDivElement>(null);
  const bot = useRef(onBot);
  bot.current = onBot;

  useEffect(() => {
    if (!canSpeak) return;
    const load = () => setVoices(sortVoices(window.speechSynthesis.getVoices()));
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    const t = window.setTimeout(() => setVoicesChecked(true), 1500);
    return () => {
      window.clearTimeout(t);
      window.speechSynthesis.removeEventListener("voiceschanged", load);
    };
  }, []);
  // what the last line sounded like: keep the warning bar honest, remember a switched voice for a while
  const onSound = (s: SoundState) => {
    setSound((old) => (old && JSON.stringify(old) === JSON.stringify(s) ? old : s));
    if (s.kind === "switched") {
      setNote(soundText(s));
      window.clearTimeout(noteTimer.current);
      noteTimer.current = window.setTimeout(() => setNote(""), 9000);
    }
  };
  const voice = useMemo(() => voices.find((v) => v.name === prefs.voice) ?? voices[0] ?? null, [voices, prefs.voice]);
  const setPrefs = (p: Partial<VoicePrefs>) =>
    setPrefsState((old) => {
      const n = { ...old, ...p };
      savePrefs(n);
      return n;
    });

  useEffect(() => () => {
    speaker.current?.stop();
    tester.current?.stop();
    window.clearTimeout(gap.current);
    window.clearTimeout(noteTimer.current);
  }, []);
  useEffect(() => {
    if (!active) setPlaying(false);
  }, [active]);

  const cur = flat[Math.min(pos, total - 1)];
  const scene = scenes[cur.si];
  const item = scene.items[cur.ii];

  // say the current line while playing, then move on
  useEffect(() => {
    if (!playing || !item) return;
    setWord(-1);
    if (prefs.beeps) {
      if (cur.ii === 0 && pos > 0) beep("blip");
      else if (CARD.includes(item.kind)) beep("pop");
      else if (item.kind === "quote") beep("ding");
    }
    if (CARD.includes(item.kind) || item.kind === "quote" || item.kind === "heading") setPop((p) => p + 1);
    speaker.current!.say(item.line, {
      voice,
      fallbacks: voices,
      onSound,
      rate: prefs.rate,
      pitch: PITCH[prefs.style],
      onWord: setWord,
      onEnd: () => {
        const next = pos + 1;
        if (next >= total) {
          setPlaying(false);
          setFinished(true);
          localStorage.removeItem(posKey);
          if (prefs.beeps) beep("done");
          bot.current?.("party", `That's level ${L.lesson} explained. Ready for the challenge?`);
          return;
        }
        gap.current = window.setTimeout(() => setPos(next), flat[next].si !== cur.si ? 750 : 260);
      },
    });
    return () => {
      speaker.current!.stop();
      window.clearTimeout(gap.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, pos, run, voice, prefs.rate, prefs.style]);

  useEffect(() => {
    if (started && pos > 0 && !finished) localStorage.setItem(posKey, String(pos));
  }, [pos, started, finished, posKey]);

  // keep the line being said in view inside the stage panel
  useLayoutEffect(() => {
    const box = panel.current;
    if (!box) return;
    if (cur.ii === 0) {
      box.scrollTop = 0;
      return;
    }
    const el = box.querySelector<HTMLElement>(`[data-gi="${pos}"]`);
    if (!el) return;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (bottom > box.scrollTop + box.clientHeight - 24 || top < box.scrollTop) {
      box.scrollTo({ top: Math.max(0, top - box.clientHeight * 0.3), behavior: "smooth" });
    }
  }, [pos, cur.ii]);

  const go = (p: number) => {
    window.clearTimeout(gap.current);
    setFinished(false);
    setWord(-1);
    setPos(Math.max(0, Math.min(total - 1, p)));
    setRun((r) => r + 1);
  };
  const start = (from: number) => {
    tester.current?.stop();
    LineSpeaker.unlock();
    if (prefs.beeps) beep("boot");
    setStarted(true);
    setFinished(false);
    setPos(from);
    setWord(-1);
    setRun((r) => r + 1);
    window.setTimeout(() => setPlaying(true), 380);
    bot.current?.("happy", `Listen up! I'm explaining level ${L.lesson} below.`);
  };
  const toggle = () => {
    if (!started) return start(0);
    if (playing) return setPlaying(false);
    tester.current?.stop();
    LineSpeaker.unlock();
    if (finished) {
      setFinished(false);
      setPos(0);
    }
    setRun((r) => r + 1);
    setPlaying(true);
  };
  // sound test: forget voices that failed, beep, then say one short line and report what happened
  const testSound = () => {
    LineSpeaker.unlock();
    failedVoices.clear();
    setPlaying(false);
    setSound(null);
    setTest("Testing the sound…");
    beep("blip", 0.08);
    window.setTimeout(() => {
      if (!tester.current) tester.current = new LineSpeaker();
      tester.current.say(buildLine("Hello! I am SEAN. If you can hear me, the sound works."), {
        voice, fallbacks: voices, rate: prefs.rate, pitch: PITCH[prefs.style],
        onWord: () => {},
        onEnd: () => {},
        onSound: (s) => {
          setTest(soundText(s));
          if (s.kind !== "silent") setSound(s);
        },
      });
    }, 200);
  };
  const prevScene = () => go(cur.ii > 0 ? scene.first : scenes[Math.max(0, cur.si - 1)].first);
  const nextScene = () => go(scenes[Math.min(scenes.length - 1, cur.si + 1)].first);

  const api = useRef({ toggle, go, prevScene, nextScene, pos });
  api.current = { toggle, go, prevScene, nextScene, pos };
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && ["INPUT", "SELECT", "TEXTAREA", "BUTTON", "A", "SUMMARY"].includes(t.tagName)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const a = api.current;
      if (e.key === " ") {
        e.preventDefault();
        a.toggle();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (e.shiftKey) a.nextScene();
        else a.go(a.pos + 1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (e.shiftKey) a.prevScene();
        else a.go(a.pos - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);

  // time left at the chosen speed
  const lineMs = useMemo(() => flat.map(({ si, ii }) => estimateMs(scenes[si].items[ii].line, 1) + 260), [flat, scenes]);
  const leftMin = Math.max(1, Math.round(lineMs.slice(pos).reduce((a, b) => a + b, 0) / prefs.rate / 60000));
  const totalMin = Math.max(1, Math.round(lineMs.reduce((a, b) => a + b, 0) / prefs.rate / 60000));

  const w = WORLDS[worldOf(L.lesson)];
  const mood: BotMood = finished || scene.kind === "oneline" ? "party" : scene.kind === "end" ? "happy" : "idle";
  const status = !started ? "Ready when you are" : finished ? "Lesson done!" : playing ? "Explaining…" : "Paused";

  return (
    <section className={`lp${playing ? " is-playing" : ""}`} style={{ ["--wh" as string]: String(w?.hue ?? 39) }}
      aria-label={`SEAN explains level ${L.lesson}`}>
      <div className="lp-chapters" role="tablist" aria-label="Lesson parts">
        {scenes.map((s, si) => {
          const fill = si < cur.si || finished ? 1 : si > cur.si ? 0 : (cur.ii + (word >= 0 ? 0.5 : 0)) / s.items.length;
          return (
            <button key={si} type="button" role="tab" aria-selected={si === cur.si} title={`${si + 1}. ${s.label}`}
              className={`lp-chap${si === cur.si ? " is-on" : ""}${fill >= 1 ? " is-done" : ""}`}
              style={{ flexGrow: Math.max(1, s.items.length) }} onClick={() => go(s.first)}>
              <span className="lp-chap-fill" style={{ transform: `scaleX(${fill})` }} />
            </button>
          );
        })}
      </div>

      <div className="lp-stage">
        <div className="lp-botcol">
          <div className="lp-bot" key={`b${pop}`}>
            <SeanBot mood={mood} talking={playing} size={150} />
          </div>
          <div className={`lp-wave${playing ? " is-on" : ""}`} aria-hidden="true">
            {Array.from({ length: 9 }, (_, i) => <i key={i} style={{ animationDelay: `${(i * 137) % 520}ms` }} />)}
          </div>
          <div className="lp-status">{status}</div>
          <div className="lp-part">
            <span className="sq-label">Part {cur.si + 1} of {scenes.length}</span>
            <b>{scene.label}</b>
          </div>
        </div>

        <div className="lp-panel" ref={panel}>
          <SceneView key={cur.si} L={L} scene={scene} upto={started ? cur.ii : Math.min(1, scene.items.length - 1)}
            word={started ? word : -1} live={started} onStartCheck={onStartCheck} onReplay={() => start(0)} finished={finished} />
        </div>

        {!started && (
          <div className="lp-start">
            <button type="button" className="lp-bigplay" onClick={() => start(0)} aria-label="Play the lesson">
              <Play className="h-9 w-9" />
            </button>
            <div className="lp-start-title">Press play. SEAN explains this level out loud.</div>
            <div className="lp-start-sub">
              <Headphones className="sq-inline-ic" /> Turn your sound on · about {totalMin} min · words light up as he says them
            </div>
            {saved > 0 && (
              <button type="button" className="sq-chip" onClick={() => start(saved)}>
                Continue from part {flat[saved].si + 1}: {scenes[flat[saved].si].label}
              </button>
            )}
            {(!canSpeak || (voicesChecked && !voices.length)) && (
              <div className="lp-sound is-bad">This browser has no voices, so SEAN can't talk here: he will show the words without sound. Open the dashboard in Google Chrome or Microsoft Edge.</div>
            )}
            <div className="lp-keys">Space = play / pause · ← → = line · Shift + ← → = part</div>
          </div>
        )}
      </div>

      <div className="lp-controls">
        <button type="button" className="lp-btn" onClick={prevScene} aria-label="Previous part" title="Previous part (Shift + ←)"><ChevronsLeft className="h-4 w-4" /></button>
        <button type="button" className="lp-btn" onClick={() => go(pos - 1)} aria-label="Previous line" title="Previous line (←)"><SkipBack className="h-4 w-4" /></button>
        <button type="button" className="lp-play" onClick={toggle} aria-label={playing ? "Pause" : "Play"} title="Play / pause (Space)">
          {playing ? <Pause className="h-5 w-5" /> : finished ? <RotateCcw className="h-5 w-5" /> : <Play className="h-5 w-5" />}
        </button>
        <button type="button" className="lp-btn" onClick={() => go(pos + 1)} aria-label="Next line" title="Next line (→)"><SkipForward className="h-4 w-4" /></button>
        <button type="button" className="lp-btn" onClick={nextScene} aria-label="Next part" title="Next part (Shift + →)"><ChevronsRight className="h-4 w-4" /></button>
        <span className="lp-time">{finished ? "done" : `~${leftMin} min left`}</span>
        <div className="lp-rates" role="group" aria-label="Speed">
          {RATES.map((r) => (
            <button key={r} type="button" className={`lp-rate${prefs.rate === r ? " is-on" : ""}`} onClick={() => { setPrefs({ rate: r }); if (playing) setRun((x) => x + 1); }}>
              {r}x
            </button>
          ))}
        </div>
        <button type="button" className={`lp-btn${prefs.beeps ? " is-on" : ""}`} onClick={() => setPrefs({ beeps: !prefs.beeps })}
          aria-label={prefs.beeps ? "Bot beeps on" : "Bot beeps off"} title="Bot beeps">
          {prefs.beeps ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
        </button>
        <button type="button" className={`lp-btn${settings ? " is-on" : ""}`} onClick={() => setSettings((s) => !s)} aria-label="Voice settings" title="Voice settings">
          <Settings2 className="h-4 w-4" />
        </button>
        {settings && (
          <div className="lp-settings">
            <label>
              <span className="sq-label">Voice style</span>
              <select className="sq-select" value={prefs.style} onChange={(e) => setPrefs({ style: e.target.value as VoiceStyle })}>
                {STYLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </label>
            <label>
              <span className="sq-label">Voice</span>
              <select className="sq-select" value={voice?.name ?? ""} disabled={!voices.length}
                onChange={(e) => { failedVoices.delete(e.target.value); setPrefs({ voice: e.target.value }); }}>
                {voices.length ? voices.map((v) => (
                  <option key={v.name} value={v.name}>
                    {shortVoiceName(v.name)}{isFlakyOnline(v) ? " (online)" : ""}{failedVoices.has(v.name) ? " (no sound)" : ""}
                  </option>
                )) : <option value="">No voice in this browser</option>}
              </select>
            </label>
            <button type="button" className="sq-chip lp-test" onClick={testSound}>
              <Volume2 className="sq-inline-ic" /> Test sound
            </button>
            {test && <span className="lp-test-out" role="status">{test}</span>}
            <span className="lp-settings-tip">
              Tip: the Windows voices (Mark, David, Zira) work without internet. Voices marked (online) need Google's server
              and can stay silent. Microsoft Edge has the most natural voices.
            </span>
          </div>
        )}
      </div>
      {started && (note || sound?.kind === "silent") && (
        <div className={`lp-sound${sound?.kind === "silent" ? " is-bad" : ""}`} role="status">
          {sound?.kind === "silent" ? soundText(sound) : note}
          {sound?.kind === "silent" && !settings && (
            <button type="button" className="sq-chip" onClick={() => setSettings(true)}>Open sound settings</button>
          )}
        </div>
      )}
    </section>
  );
}

// ── one part of the lesson on the stage ────────────────────────────────────────────────────────────────────────
function SceneView({ L, scene, upto, word, live, finished, onStartCheck, onReplay }: {
  L: LessonContent; scene: Scene; upto: number; word: number; live: boolean; finished: boolean;
  onStartCheck: () => void; onReplay: () => void;
}) {
  const base = scene.first;
  const st = (i: number) => (i < upto ? "said" : i === upto ? "now" : "todo");
  const nodes: ReactNode[] = [];
  let i = 0;
  while (i <= upto && i < scene.items.length) {
    const it = scene.items[i];
    const gi = base + i;
    const now = live && i === upto;
    if (it.kind === "say") {
      const group: number[] = [];
      const p = it.para;
      while (i <= upto && i < scene.items.length && scene.items[i].kind === "say" && scene.items[i].para === p) group.push(i++);
      nodes.push(
        <p className="lp-p" key={`p${group[0]}`}>
          {group.map((j) => (
            <span key={j} data-gi={base + j} className={`lp-s is-${st(j)}`}>
              <Words line={scene.items[j].line} now={live && j === upto} word={word} />{" "}
            </span>
          ))}
        </p>,
      );
      continue;
    }
    i++;
    switch (it.kind) {
      case "title":
        nodes.push(
          <div key={gi} data-gi={gi} className="lp-titleblock">
            <span className="sq-pill sq-pill-world">World {worldOf(L.lesson)} · {WORLDS[worldOf(L.lesson)]?.name} · Level {L.lesson}</span>
            <h2 className={`lp-title${now && word < 0 ? " is-calling" : ""}`}><Words line={it.line} now={now} word={word} /></h2>
          </div>,
        );
        break;
      case "goal":
        nodes.push(
          <div key={gi} data-gi={gi} className="lp-goal"><Target className="h-4 w-4" /><span><Words line={it.line} now={now} word={word} /></span></div>,
        );
        break;
      case "heading":
        nodes.push(
          <h3 key={gi} data-gi={gi} className="lp-h">
            {scene.kind === "rules" ? <ListChecks className="h-5 w-5" /> : scene.kind === "mistakes" ? <AlertTriangle className="h-5 w-5" />
              : scene.kind === "words" ? <BookOpen className="h-5 w-5" /> : scene.kind === "example" ? <Sparkles className="h-5 w-5" /> : null}
            <span><Words line={it.line} now={now} word={word} /></span>
          </h3>,
        );
        if (scene.kind === "example" && L.example) {
          nodes.push(
            <div key="chart" className="lp-chart">
              {L.example.chart && <LessonChart chart={L.example.chart} height={260} />}
              {L.example.table && <DataTable table={L.example.table} />}
            </div>,
          );
        }
        break;
      case "bullet":
        nodes.push(
          <div key={gi} data-gi={gi} className={`lp-card is-bullet is-${st(i - 1)}`}>
            <Sparkles className="lp-card-ic" /><span><Words line={it.line} now={now} word={word} /></span>
          </div>,
        );
        break;
      case "step":
        nodes.push(
          <div key={gi} data-gi={gi} className={`lp-card is-step is-${st(i - 1)}`}>
            <span className="lp-num">{it.n}</span><span><Words line={it.line} now={now} word={word} /></span>
          </div>,
        );
        break;
      case "rule":
        nodes.push(
          <div key={gi} data-gi={gi} className={`lp-card is-rule is-${st(i - 1)}`}>
            <Check className="lp-card-ic" /><span><Words line={it.line} now={now} word={word} /></span>
          </div>,
        );
        break;
      case "mistake":
        nodes.push(
          <div key={gi} data-gi={gi} className={`lp-card is-mistake is-${st(i - 1)}`}>
            <X className="lp-card-ic" /><span><Words line={it.line} now={now} word={word} /></span>
          </div>,
        );
        break;
      case "word":
        nodes.push(
          <div key={gi} data-gi={gi} className={`lp-flash is-${st(i - 1)}`}>
            <div className={`lp-flash-term${now && word < 0 ? " is-calling" : ""}`}>{it.term}</div>
            <div className="lp-flash-means"><Words line={it.line} now={now} word={word} /></div>
          </div>,
        );
        break;
      case "quote":
        nodes.push(
          <div key={gi} data-gi={gi} className="lp-quote">
            <Confetti />
            <Quote className="lp-quote-ic" />
            <span className="sq-label">In one line</span>
            <div className="lp-quote-text"><Words line={it.line} now={now} word={word} /></div>
          </div>,
        );
        break;
      case "outro":
        nodes.push(
          <div key={gi} data-gi={gi} className="lp-outro">
            {finished && <Confetti />}
            <p className="lp-p"><span className="lp-s is-now"><Words line={it.line} now={now} word={word} /></span></p>
            <div className="lp-outro-actions">
              <button type="button" className="sq-btn" onClick={onStartCheck}>
                {L.status === "passed" ? "Play the challenge again" : `Start the level ${L.lesson} challenge`} <ArrowRight className="h-4 w-4" />
              </button>
              <button type="button" className="sq-chip" onClick={onReplay}><RotateCcw className="h-3.5 w-3.5" /> Listen again</button>
            </div>
          </div>,
        );
        break;
    }
  }
  const cls = `lp-scene is-${scene.kind}${scene.kind === "words" ? " has-grid" : ""}`;
  if (scene.kind === "words") {
    const head = nodes.slice(0, 1);
    return <div className={cls}>{head}<div className="lp-flashgrid">{nodes.slice(1)}</div></div>;
  }
  return <div className={cls}>{nodes}</div>;
}

function Words({ line, now, word }: { line: SpokenLine; now: boolean; word: number }) {
  return (
    <>
      {line.toks.map((k, i) => {
        const state = !now ? "" : i < word ? " is-said" : i === word ? " is-now" : " is-todo";
        return (
          <span key={i}>
            <span className={`lp-w${k.bold ? " is-key" : ""}${state}`}>{k.t}</span>
            {i < line.toks.length - 1 ? " " : ""}
          </span>
        );
      })}
    </>
  );
}
