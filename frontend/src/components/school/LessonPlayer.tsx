// Listen mode: SEAN explains the lesson out loud with the narrator voice of our video lessons (recorded clips, one per
// line, see lib/speech.ts). The words light up karaoke-style as he says them, key words glow, bullets / steps / rules /
// mistakes / new words pop in as cards and the example chart sits on the stage while he walks through it.
// Space = play / pause, arrows = back / next line, Shift + arrows = back / next part.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Play, Pause, SkipBack, SkipForward, ChevronsLeft, ChevronsRight, RotateCcw, Volume2, VolumeX, Headphones,
  ListChecks, AlertTriangle, BookOpen, Quote, Target, ArrowRight, Check, X, Sparkles,
} from "lucide-react";
import { SeanBot, type BotMood } from "./SeanBot";
import { LessonChart } from "./LessonChart";
import { DataTable, Confetti } from "./QuizRunner";
import { WORLDS, worldOf, voiceManifest, voiceUrl, type LessonContent, type VoiceClip } from "@/lib/school";
import { buildScript, type Item, type ItemKind, type Scene } from "@/lib/lessonScript";
import {
  LineSpeaker, canSpeak, loadPrefs, savePrefs, sortVoices, estimateMs, beep, preloadClip,
  unlockNarrator, type SpokenLine, type VoicePrefs, type SoundState, type NarratorClip,
} from "@/lib/speech";

const CARD: ItemKind[] = ["bullet", "step", "rule", "mistake", "word"];
const RATES = [0.75, 1, 1.25, 1.5];
const MUTED_TIP = "Check that this browser tab is not muted (right-click the tab) and that your computer's volume is up.";

/** A plain sentence for the sound warning bar. */
function soundText(s: SoundState): string {
  if (s.kind === "silent" && s.why === "blocked") return "The browser blocked the sound until you click. Press play once more.";
  if (s.kind === "silent") return `This line could not be played, so SEAN is showing the words without sound. ${MUTED_TIP}`;
  return "";
}
const clipOf = (c: VoiceClip | undefined): NarratorClip | null => (c ? { url: voiceUrl(c[0]), ms: c[1], w: c[2] } : null);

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
  // the narrator recordings of this level (null = still loading, {} = none yet)
  const [narr, setNarr] = useState<Record<string, VoiceClip> | null>(null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [sound, setSound] = useState<SoundState | null>(null);
  const [pop, setPop] = useState(0);
  const speaker = useRef<LineSpeaker | null>(null);
  if (!speaker.current) speaker.current = new LineSpeaker();
  const gap = useRef<number | undefined>(undefined);
  const panel = useRef<HTMLDivElement>(null);
  const bot = useRef(onBot);
  bot.current = onBot;

  useEffect(() => {
    let off = false;
    setNarr(null);
    voiceManifest(L.lesson)
      .then((m) => !off && setNarr(m.lines ?? {}))
      .catch(() => !off && setNarr({}));
    return () => {
      off = true;
    };
  }, [L.lesson]);
  // the browser voices are only a backup for a line that has no recording yet (no choice shown)
  useEffect(() => {
    if (!canSpeak) return;
    const load = () => setVoices(sortVoices(window.speechSynthesis.getVoices()));
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", load);
  }, []);
  const onSound = (s: SoundState) => setSound((old) => (old && JSON.stringify(old) === JSON.stringify(s) ? old : s));
  const voice = useMemo(() => voices.find((v) => v.name === prefs.voice) ?? voices[0] ?? null, [voices, prefs.voice]);
  const setPrefs = (p: Partial<VoicePrefs>) =>
    setPrefsState((old) => {
      const n = { ...old, ...p };
      savePrefs(n);
      return n;
    });

  useEffect(() => () => {
    speaker.current?.stop();
    window.clearTimeout(gap.current);
  }, []);
  useEffect(() => {
    if (!active) setPlaying(false);
  }, [active]);

  const cur = flat[Math.min(pos, total - 1)];
  const scene = scenes[cur.si];
  const item = scene.items[cur.ii];

  // say the current line while playing, then move on
  useEffect(() => {
    if (!playing || !item || narr === null) return; // wait for the recordings list
    setWord(-1);
    if (prefs.beeps) {
      if (cur.ii === 0 && pos > 0) beep("blip");
      else if (CARD.includes(item.kind)) beep("pop");
      else if (item.kind === "quote") beep("ding");
    }
    if (CARD.includes(item.kind) || item.kind === "quote" || item.kind === "heading") setPop((p) => p + 1);
    // fetch the next two recordings now, so the next lines start without a gap
    for (const f of flat.slice(pos + 1, pos + 3)) {
      const c = narr[scenes[f.si].items[f.ii].line.speak];
      if (c) preloadClip(voiceUrl(c[0]));
    }
    speaker.current!.say(item.line, {
      clip: clipOf(narr[item.line.speak]),
      voice,
      fallbacks: voices,
      onSound,
      rate: prefs.rate,
      pitch: 1,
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
  }, [playing, pos, run, narr, prefs.rate]);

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
    unlockNarrator();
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
    unlockNarrator();
    LineSpeaker.unlock();
    if (finished) {
      setFinished(false);
      setPos(0);
    }
    setRun((r) => r + 1);
    setPlaying(true);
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

  // time left at the chosen speed (the real recording length when there is one)
  const lineMs = useMemo(() => flat.map(({ si, ii }) => {
    const line = scenes[si].items[ii].line;
    return (narr?.[line.speak]?.[1] ?? estimateMs(line, 1)) + 260;
  }), [flat, scenes, narr]);
  const missing = useMemo(() => (narr ? flat.filter(({ si, ii }) => !narr[scenes[si].items[ii].line.speak]).length : 0),
    [flat, scenes, narr]);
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
            <div className="lp-voice-tag">Voice: SEAN narrator, the voice of our video lessons</div>
            {saved > 0 && (
              <button type="button" className="sq-chip" onClick={() => start(saved)}>
                Continue from part {flat[saved].si + 1}: {scenes[flat[saved].si].label}
              </button>
            )}
            {missing > 0 && (
              <div className="lp-sound">
                {missing === total
                  ? "The narrator voice for this level is still being recorded, so today SEAN reads it with the browser voice."
                  : `${missing} line${missing === 1 ? " is" : "s are"} still being recorded; SEAN reads ${missing === 1 ? "it" : "those"} with the browser voice.`}
              </div>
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
      </div>
      {started && sound?.kind === "silent" && (
        <div className="lp-sound is-bad" role="status">{soundText(sound)}</div>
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
