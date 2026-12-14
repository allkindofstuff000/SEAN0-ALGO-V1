// Listen mode (layout from the owner's Replit mock-up, 2026-12-14): SEAN explains the lesson out loud with the narrator voice of our video lessons (recorded clips, one per
// line, see lib/speech.ts). The words light up karaoke-style as he says them, key words glow, bullets / steps / rules /
// mistakes / new words pop in as cards and the example chart sits on the stage while he walks through it.
// Space = play / pause, arrows = back / next line, Shift + arrows = back / next part.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { clsx } from "clsx";
import {
  Play, Pause, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, RotateCcw, Volume2, VolumeX, Headphones,
  ListChecks, AlertTriangle, BookOpen, Target, ArrowRight, Check, X, Sparkles, ShieldCheck, Search, Clapperboard, Flag,
} from "lucide-react";
import { SeanBot, type BotMood } from "./SeanBot";
import { LessonChart } from "./LessonChart";
import { DataTable, Confetti } from "./QuizRunner";
import { GuessBox, AsideBox, TeachVote } from "./TeachParts";
import { WORLDS, worldOf, voiceManifest, voiceUrl, type LessonContent, type VoiceClip } from "@/lib/school";
import { buildScript, type Item, type ItemKind, type Scene } from "@/lib/lessonScript";
import {
  LineSpeaker, canSpeak, loadPrefs, savePrefs, sortVoices, estimateMs, beep, preloadClip, sfx,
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

export function LessonPlayer({ lesson: L, onStartCheck, onBot, onDone, active = true }: {
  lesson: LessonContent;
  onStartCheck: () => void;
  onBot?: (m: BotMood, l: string) => void;
  /** the whole lesson was heard (lights up the challenge box) */
  onDone?: () => void;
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
  // teaching-style levels: the guess tapped per part (scene index), and "SEAN asked and waits for the tap"
  const [picks, setPicks] = useState<Record<number, number>>({});
  const picksRef = useRef(picks);
  picksRef.current = picks;
  const [waiting, setWaiting] = useState(false);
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
        if (item.kind === "ask" && picksRef.current[cur.si] === undefined) {
          setWaiting(true);
          bot.current?.("think", "Your guess first! Tap an answer.");
          return;
        }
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
    setWaiting(false);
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
  /** a guess was tapped: show the answer + the next candles and let SEAN go on with what really happened */
  const choose = (si: number, idx: number) => {
    if (picksRef.current[si] !== undefined) return;
    const sc = scenes[si];
    const ans = L.teach?.scenes[sc.ti ?? -1]?.guess?.answer ?? null;
    unlockNarrator();
    LineSpeaker.unlock();
    setPicks((p) => ({ ...p, [si]: idx }));
    if (ans == null) {
      if (prefs.beeps) beep("ding");
    } else if (prefs.sfx) sfx(idx === ans ? "right" : "wrong");
    bot.current?.(ans == null ? "happy" : idx === ans ? "party" : "think",
      ans == null ? "Locked in. Let's see what really happened." : idx === ans ? "Nice read! Now see why." : "Not this time. Watch why.");
    const ask = sc.items.findIndex((x) => x.kind === "ask");
    if (!started) setStarted(true);
    go(sc.first + Math.max(0, ask) + 1);
    setPlaying(true);
  };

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
  const mood: BotMood = waiting ? "think" : finished || scene.kind === "oneline" ? "party" : scene.kind === "end" ? "happy" : "idle";
  const status = !started ? "Ready when you are" : finished ? "Lesson done!" : waiting ? "Waiting for your guess" : playing ? "Explaining…" : "Paused";

  // tell the page bubble which part we are on (Replit: "Part 2: Gold's clock")
  useEffect(() => {
    if (started && !finished) bot.current?.("happy", `Part ${cur.si + 1}: ${scene.label}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cur.si, started]);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (finished) done.current?.();
  }, [finished]);

  /** jump to a line from the part track or a click on a line (opens the stage without playing, like Replit) */
  const jump = (p: number) => {
    if (!started) {
      unlockNarrator();
      LineSpeaker.unlock();
      setStarted(true);
    }
    go(p);
  };

  return (
    <div className="space-y-4" style={{ ["--wh" as string]: String(w?.hue ?? 39) }} aria-label={`SEAN explains level ${L.lesson}`}>
      {/* Part track */}
      <div className="flex gap-1" role="tablist" aria-label="Lesson parts">
        {scenes.map((s, si) => {
          const fill = si < cur.si || finished ? 1 : si > cur.si ? 0 : (cur.ii + (word >= 0 ? 0.5 : 0)) / s.items.length;
          const ok = started && (si < cur.si || finished);
          return (
            <button key={si} type="button" role="tab" aria-selected={si === cur.si} title={`${si + 1}. ${s.label}`}
              onClick={() => jump(s.first)} className="group flex-1 min-w-0 cursor-pointer"
              style={{ flexGrow: Math.max(2, s.items.length) }}>
              <div className="h-1.5 rounded-full bg-white/[0.07] overflow-hidden">
                <motion.div className={clsx("h-full rounded-full", ok ? "bg-[#0ECB81]" : "bg-[#F7A600]")}
                  animate={{ width: `${fill * 100}%` }} transition={{ duration: 0.4 }} />
              </div>
              {/* width 0 + min-width 100%: the names never make the track (and so the page) wider than the screen on phones */}
              <div className={clsx("mt-1 text-[9px] font-mono truncate text-left transition-colors",
                si === cur.si ? "text-foreground" : "text-muted-foreground/60 group-hover:text-muted-foreground")}
                style={{ width: 0, minWidth: "100%" }}>
                {ok && <Check className="inline h-2.5 w-2.5 text-[#0ECB81] mr-0.5" />}
                {s.label}
              </div>
            </button>
          );
        })}
      </div>

      {/* Stage */}
      <div className="relative rounded-xl border border-[#F7A600]/25 bg-[#0D1017] overflow-hidden min-h-[380px]">
        <div className="grid md:grid-cols-[180px_1fr] min-h-[380px]">
          <div className="hidden md:flex flex-col items-center justify-between border-r border-white/[0.05] bg-black/20 py-6">
            <motion.div animate={playing ? { y: [0, -6, 0], rotate: [0, -2, 2, 0] } : { y: 0 }}
              transition={{ duration: 0.9, repeat: playing ? Infinity : 0 }}>
              <SeanBot mood={mood} talking={playing} size={104} />
            </motion.div>
            <SoundBars active={playing} />
            <div className="text-center px-2">
              <div className="text-[9px] font-mono uppercase tracking-wider text-muted-foreground">
                Part {cur.si + 1} of {scenes.length}
              </div>
              <div className="text-xs font-semibold text-foreground">{scene.label}</div>
              <div className="mt-1 text-[10px] font-mono text-muted-foreground/70">{status}</div>
            </div>
          </div>

          <div ref={panel} className="relative p-5 md:p-7 space-y-4 md:max-h-[860px] overflow-y-auto">
            <div className="text-[10px] font-mono font-semibold uppercase tracking-wider text-[#F7A600]/80">
              World {worldOf(L.lesson)} · {w?.name} · Level {L.lesson}{L.teach ? ` · ${L.teach.name}` : ""}
            </div>
            <AnimatePresence mode="wait">
              <motion.div key={cur.si} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.25 }} className="space-y-4">
                <SceneView L={L} scene={scene} upto={started ? cur.ii : -1} word={started ? word : -1} live={started}
                  onJump={(i) => jump(scene.first + i)} onStartCheck={onStartCheck} onReplay={() => start(0)} finished={finished}
                  picked={picks[cur.si]} waiting={waiting} onChoose={(i) => choose(cur.si, i)} />
              </motion.div>
            </AnimatePresence>
          </div>
        </div>

        {/* Start overlay */}
        <AnimatePresence>
          {!started && (
            <motion.div initial={{ opacity: 1 }} exit={{ opacity: 0 }}
              className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#0D1017]/75 backdrop-blur-[3px] text-center px-6">
              <motion.button type="button" onClick={() => start(0)} aria-label="Play the lesson"
                whileHover={{ scale: 1.07 }} whileTap={{ scale: 0.95 }}
                animate={{ boxShadow: ["0 0 0 0 rgba(247,166,0,0.5)", "0 0 0 22px rgba(247,166,0,0)"] }}
                transition={{ duration: 1.6, repeat: Infinity }}
                className="h-20 w-20 rounded-full bg-[#F7A600] text-black flex items-center justify-center cursor-pointer">
                <Play className="h-8 w-8 fill-current ml-1" />
              </motion.button>
              <div className="text-lg font-bold text-foreground">Press play. SEAN explains this level out loud.</div>
              <div className="text-xs text-muted-foreground inline-flex items-center gap-1.5">
                <Headphones className="h-3.5 w-3.5" /> Turn your sound on · about {totalMin} min · words light up as he says them
              </div>
              {saved > 0 && (
                <button type="button" onClick={() => start(saved)}
                  className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full border border-[#F7A600]/40 bg-[#F7A600]/[0.06] text-[11px] font-semibold text-[#F7A600] hover:bg-[#F7A600]/10 cursor-pointer">
                  <RotateCcw className="h-3.5 w-3.5" /> Continue from part {flat[saved].si + 1}: {scenes[flat[saved].si].label}
                </button>
              )}
              {missing > 0 && (
                <div className="max-w-md text-[11px] text-muted-foreground">
                  {missing === total
                    ? "The narrator voice for this level is still being recorded, so today SEAN reads it with the browser voice."
                    : `${missing} line${missing === 1 ? " is" : "s are"} still being recorded; SEAN reads ${missing === 1 ? "it" : "those"} with the browser voice.`}
                </div>
              )}
              <div className="text-[10px] font-mono text-muted-foreground/60">Space = play / pause · ← → = line · Shift + ← → = part</div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2">
        <div className="flex items-center gap-1.5">
          <CtrlBtn label="Previous part (Shift + ←)" onClick={prevScene}><ChevronsLeft className="h-4 w-4" /></CtrlBtn>
          <CtrlBtn label="Previous line (←)" onClick={() => go(pos - 1)}><ChevronLeft className="h-4 w-4" /></CtrlBtn>
          <motion.button type="button" onClick={toggle} whileTap={{ scale: 0.92 }} aria-label={playing ? "Pause" : "Play"}
            title="Play / pause (Space)"
            className="h-11 w-11 rounded-full bg-[#F7A600] text-black flex items-center justify-center shadow-[0_0_20px_rgba(247,166,0,0.35)] cursor-pointer">
            {playing ? <Pause className="h-5 w-5 fill-current" /> : finished ? <RotateCcw className="h-5 w-5" /> : <Play className="h-5 w-5 fill-current ml-0.5" />}
          </motion.button>
          <CtrlBtn label="Next line (→)" onClick={() => go(pos + 1)}><ChevronRight className="h-4 w-4" /></CtrlBtn>
          <CtrlBtn label="Next part (Shift + →)" onClick={nextScene}><ChevronsRight className="h-4 w-4" /></CtrlBtn>
          <span className="ml-2 text-xs font-mono text-muted-foreground">{finished ? "Finished" : `~${leftMin} min left`}</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-lg bg-black/30 p-0.5" role="group" aria-label="Speed">
            {RATES.map((r) => (
              <button key={r} type="button"
                onClick={() => { setPrefs({ rate: r }); if (playing) setRun((x) => x + 1); }}
                className={clsx("px-2 py-1 rounded-md text-[11px] font-mono font-semibold cursor-pointer",
                  prefs.rate === r ? "bg-[#F7A600] text-black" : "text-muted-foreground hover:text-foreground")}>
                {r}x
              </button>
            ))}
          </div>
          <CtrlBtn label={prefs.beeps ? "Bot beeps on" : "Bot beeps off"} onClick={() => setPrefs({ beeps: !prefs.beeps })} gold>
            {prefs.beeps ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          </CtrlBtn>
        </div>
      </div>
      {started && sound?.kind === "silent" && (
        <p className="text-[11px] text-[#F7A600]" role="status">{soundText(sound)}</p>
      )}
    </div>
  );
}

function CtrlBtn({ label, onClick, gold, children }: { label: string; onClick: () => void; gold?: boolean; children: ReactNode }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick}
      className={clsx("h-8 w-8 rounded-full flex items-center justify-center cursor-pointer transition-colors",
        gold ? "border border-[#F7A600]/50 text-[#F7A600] hover:bg-[#F7A600]/10"
          : "bg-white/[0.05] text-muted-foreground hover:text-foreground hover:bg-white/[0.1]")}>
      {children}
    </button>
  );
}

function SoundBars({ active }: { active: boolean }) {
  return (
    <div className="flex items-end gap-[3px] h-5" aria-hidden="true">
      {Array.from({ length: 9 }).map((_, i) => (
        <motion.span key={i} className="w-[3px] rounded-full bg-[#F7A600]"
          animate={active ? { height: [4, 6 + ((i * 7) % 14), 4], opacity: 1 } : { height: 3, opacity: 0.35 }}
          transition={{ duration: 0.5 + (i % 3) * 0.15, repeat: active ? Infinity : 0, delay: i * 0.05 }} />
      ))}
    </div>
  );
}

// ── one part of the lesson on the stage (every line shown; said ones fade, the one being said lights up) ────────────
function SceneView({ L, scene, upto, word, live, finished, onJump, onStartCheck, onReplay, picked, waiting, onChoose }: {
  L: LessonContent; scene: Scene; upto: number; word: number; live: boolean; finished: boolean;
  onJump: (i: number) => void; onStartCheck: () => void; onReplay: () => void;
  picked?: number; waiting?: boolean; onChoose?: (i: number) => void;
}) {
  // a Story / Case part: its chart, aside and guess come from the teach scene
  const tsc = scene.kind === "teach" ? L.teach?.scenes[scene.ti ?? -1] : undefined;
  const askIdx = scene.items.findIndex((x) => x.kind === "ask");
  // the guess's answer (chart reveal + SEAN's "after" lines) shows once tapped or once SEAN has moved past the question
  const revealed = askIdx < 0 || picked !== undefined || finished || (live && upto > askIdx);
  const st = (i: number): "said" | "now" | "todo" => (!live ? "todo" : i < upto ? "said" : i === upto ? "now" : "todo");
  const tone = (i: number) => {
    const s = st(i);
    return s === "now" ? "" : s === "said" ? "opacity-60" : live ? "opacity-35" : "";
  };
  const W = (i: number) => <Words line={scene.items[i].line} now={live && i === upto} word={word} />;
  const titleIdx = scene.items.findIndex((x) => x.kind === "title");
  const goalIdx = scene.items.findIndex((x) => x.kind === "goal");
  const nodes: ReactNode[] = [];
  const cardRows: ReactNode[] = [];
  const boxRows: ReactNode[] = [];
  let boxTitle: ReactNode = null;
  let boxBrief = false;
  const flushBox = () => {
    if (!boxRows.length && !boxTitle) return;
    nodes.push(<AsideBox key={`b${nodes.length}`} title={boxTitle ?? "Did you know?"} brief={boxBrief}>{boxRows.splice(0)}</AsideBox>);
    boxTitle = null;
  };
  const flushCards = () => {
    flushBox();
    if (!cardRows.length) return;
    nodes.push(
      <div key={`c${nodes.length}`} className={scene.kind === "words" ? "grid sm:grid-cols-2 gap-2" : "space-y-1.5"}>
        {cardRows.splice(0)}
      </div>,
    );
  };

  scene.items.forEach((it, i) => {
    if (i === titleIdx || i === goalIdx) return;
    const s = st(i);
    const card = (icon: ReactNode, body: ReactNode, cls = "") => (
      <div key={i} data-gi={scene.first + i} onClick={() => onJump(i)}
        className={clsx("flex items-start gap-2.5 rounded-lg border px-3 py-2 text-[14.5px] leading-relaxed cursor-pointer transition-colors",
          s === "now" ? "border-[#F7A600]/40 bg-[#F7A600]/[0.06]" : "border-white/[0.06] bg-white/[0.02]", tone(i), cls)}>
        {icon}
        <span className="min-w-0">{body}</span>
      </div>
    );
    switch (it.kind) {
      case "say":
        flushCards();
        nodes.push(
          <p key={i} data-gi={scene.first + i} onClick={() => onJump(i)}
            className={clsx("text-[15px] leading-relaxed cursor-pointer rounded-md px-2 -mx-2 py-0.5 transition-colors",
              s === "now" ? "bg-white/[0.03]" : s === "said" ? "text-foreground/45" : live ? "text-foreground/30" : "text-foreground/80")}>
            {W(i)}
          </p>,
        );
        break;
      case "heading":
        flushCards();
        nodes.push(
          <h3 key={i} data-gi={scene.first + i}
            className={clsx("flex items-center gap-2 text-base font-semibold text-foreground", tone(i))}>
            {scene.kind === "rules" ? <ListChecks className="h-4 w-4 text-[#0ECB81]" /> : scene.kind === "mistakes"
              ? <AlertTriangle className="h-4 w-4 text-[#F6465D]" /> : scene.kind === "words" ? <BookOpen className="h-4 w-4 text-[#F7A600]" />
              : scene.kind === "example" ? <Sparkles className="h-4 w-4 text-[#F7A600]" />
              : scene.kind === "teach" ? (L.teach?.style === "case" ? <Search className="h-4 w-4 text-[#F7A600]" /> : <Clapperboard className="h-4 w-4 text-[#F7A600]" />)
              : scene.kind === "end" && L.teach ? <Flag className="h-4 w-4 text-[#0ECB81]" /> : null}
            <span>{W(i)}</span>
          </h3>,
        );
        if (tsc?.chart) {
          nodes.push(
            <div key="chart" className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-3">
              <LessonChart chart={tsc.chart} reveal={revealed ? tsc.chart.reveal ?? null : null} height={520} />
            </div>,
          );
        }
        if (scene.kind === "example" && L.example && (L.example.chart || L.example.table)) {
          nodes.push(
            <div key="chart" className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-3">
              {L.example.chart && <LessonChart chart={L.example.chart} height={520} />}
              {L.example.table && <DataTable table={L.example.table} />}
            </div>,
          );
        }
        break;
      case "bullet":
        cardRows.push(card(<Sparkles className="h-4 w-4 mt-1 shrink-0 text-[#F7A600]" />, W(i)));
        break;
      case "step":
        cardRows.push(card(
          <span className="h-5 w-5 mt-0.5 shrink-0 rounded-full bg-[#F7A600]/15 text-[#F7A600] text-[11px] font-bold flex items-center justify-center">{it.n}</span>,
          W(i)));
        break;
      case "rule":
        cardRows.push(card(<Check className="h-4 w-4 mt-1 shrink-0 text-[#0ECB81]" />, W(i)));
        break;
      case "mistake":
        cardRows.push(card(<X className="h-4 w-4 mt-1 shrink-0 text-[#F6465D]" />, W(i)));
        break;
      case "word":
        cardRows.push(card(null, (
          <>
            <span className="block text-sm font-bold text-[#F7A600]">{it.term}</span>
            <span className="block text-[13.5px] text-foreground/85">{W(i)}</span>
          </>
        )));
        break;
      case "asidetitle":
      case "brief":
        if (it.kind === "asidetitle") {
          flushCards();
          boxTitle = W(i);
          boxBrief = false;
          break;
        }
        if (!boxTitle && !boxRows.length) {
          flushCards();
          boxTitle = scene.kind === "end" ? "Before the challenge" : "Did you know?";
          boxBrief = true;
        }
        boxRows.push(<p key={i} data-gi={scene.first + i} onClick={() => onJump(i)} className={clsx("cursor-pointer", tone(i))}>{W(i)}</p>);
        break;
      case "aside":
        boxRows.push(<p key={i} data-gi={scene.first + i} onClick={() => onJump(i)} className={clsx("cursor-pointer", tone(i))}>{W(i)}</p>);
        break;
      case "ask":
        flushCards();
        nodes.push(
          <div key={i} data-gi={scene.first + i}>
            <GuessBox ask={W(i)} options={tsc?.guess?.options ?? []} answer={tsc?.guess?.answer ?? null} picked={picked}
              waiting={waiting && live && i === upto} onChoose={(x) => onChoose?.(x)} />
          </div>,
        );
        break;
      case "after":
        flushCards();
        if (!revealed) {
          if (scene.items[i - 1]?.kind !== "after") {
            nodes.push(<p key={i} className="text-[13px] italic text-muted-foreground">SEAN tells you what really happened after your guess.</p>);
          }
          break;
        }
        nodes.push(
          <p key={i} data-gi={scene.first + i} onClick={() => onJump(i)}
            className={clsx("text-[15px] leading-relaxed cursor-pointer rounded-md border-l-2 border-[#F7A600]/50 pl-3 py-0.5 transition-colors",
              s === "now" ? "bg-white/[0.03]" : s === "said" ? "text-foreground/45" : live ? "text-foreground/30" : "text-foreground/80")}>
            {W(i)}
          </p>,
        );
        break;
      case "quote":
        flushCards();
        nodes.push(
          <div key={i} data-gi={scene.first + i} className={clsx("relative rounded-xl border border-[#0ECB81]/30 bg-[#0ECB81]/10 px-4 py-3", tone(i))}>
            {live && st(i) === "now" && <Confetti />}
            <div className="flex items-center gap-1.5 text-[10px] font-mono font-bold uppercase tracking-wider text-[#0ECB81]">
              <ShieldCheck className="h-3.5 w-3.5" /> In one line
            </div>
            <div className="mt-1 text-[15px] font-semibold leading-relaxed text-foreground">{W(i)}</div>
          </div>,
        );
        break;
      case "outro":
        flushCards();
        nodes.push(
          <div key={i} data-gi={scene.first + i} className="space-y-3">
            {finished && <Confetti />}
            <p className={clsx("text-[15px] leading-relaxed", tone(i))}>{W(i)}</p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={onStartCheck}
                className="inline-flex items-center gap-2 h-10 px-5 rounded-lg bg-[#F7A600] text-black text-sm font-bold uppercase tracking-wide cursor-pointer hover:bg-[#F7A600]/90">
                {L.status === "passed" ? "Play the challenge again" : `Start the level ${L.lesson} challenge`} <ArrowRight className="h-4 w-4" />
              </button>
              <button type="button" onClick={onReplay}
                className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full border border-white/[0.1] bg-white/[0.03] text-[11px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground hover:bg-white/[0.06] cursor-pointer">
                <RotateCcw className="h-3.5 w-3.5" /> Listen again
              </button>
            </div>
            {L.teach && <TeachVote lesson={L.lesson} teach={L.teach} />}
          </div>,
        );
        break;
    }
  });
  flushCards();

  return (
    <>
      <h2 className={clsx("text-2xl md:text-[28px] font-bold leading-tight text-foreground", titleIdx >= 0 && tone(titleIdx))}
        data-gi={titleIdx >= 0 ? scene.first + titleIdx : undefined}>
        {titleIdx >= 0 ? W(titleIdx) : L.title}
      </h2>
      {goalIdx >= 0 && (
        <div data-gi={scene.first + goalIdx}
          className={clsx("flex gap-2.5 rounded-lg border border-[#F7A600]/20 bg-[#F7A600]/[0.06] px-3.5 py-3 text-sm text-foreground/85", tone(goalIdx))}>
          <Target className="h-4 w-4 text-[#F7A600] shrink-0 mt-0.5" />
          <span>{W(goalIdx)}</span>
        </div>
      )}
      {nodes}
    </>
  );
}

function Words({ line, now, word }: { line: SpokenLine; now: boolean; word: number }) {
  return (
    <>
      {line.toks.map((k, i) => (
        <span key={i}>
          <span
            className={clsx(
              "transition-colors duration-150",
              k.bold && "font-semibold",
              now && word >= 0 && i < word && "text-foreground",
              now && i === word && "text-[#FFD166] font-semibold",
              now && (word < 0 || i > word) && "text-foreground/70",
            )}
          >
            {k.t}
          </span>
          {i < line.toks.length - 1 ? " " : ""}
        </span>
      ))}
    </>
  );
}
