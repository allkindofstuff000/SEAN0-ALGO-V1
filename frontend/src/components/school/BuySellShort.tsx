// "Buy or Sell?" drill, shorts style: a real gold chart builds up, a 10 second countdown runs and you hit BUY / SELL
// (or WAIT). Then SEAN tells the answer step by step on the chart (narrator voice), and the candles that came next
// play out under the trade box until the target or the stop is hit.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, RotateCcw, SkipForward, Volume2, VolumeX, Bell, BellOff, ArrowRight, Check, X } from "lucide-react";
import { ReplayChart, type ReplayView } from "@/components/school/ReplayChart";
import { LineSpeaker, beep, buildLine, canSpeak, estimateMs, loadPrefs, savePrefs, sfx, sortVoices, warmSfx } from "@/lib/speech";
import { narratorKey } from "@/lib/sha1";
import { voiceUrl, type ChartDrawings, type SchoolAnswerResult, type SchoolQuestion } from "@/lib/school";

type Phase = "intro" | "ask" | "answering" | "stamp" | "story" | "play" | "done";
const THINK_S = 10;
const VOICE_KEY = "school-bos-voice";

const btnKind = (o: string) => (/^BUY/.test(o) ? "is-buy" : /^SELL/.test(o) ? "is-sell" : "is-wait");

/** A trade shown on a WAIT drill ("IF YOU BOUGHT"): the side you should NOT have taken, replayed to show why. */
const isWhatIf = (tr: ChartDrawings["trade"], ans: string) => !!tr && !ans.toUpperCase().startsWith(tr.side.toUpperCase());

/** The last line under the result: what the replay means for your call, in plain words (and honest when the rule lost). */
function verdict(r: SchoolAnswerResult, ans: string): string {
  const tr = r.reveal?.trade;
  if (!tr) return r.correct ? "You called it. That's what happened next." : `The answer was ${ans}. That's what happened next.`;
  const rr = tr.r ?? 0;
  if (isWhatIf(tr, ans)) {
    const what = (tr.label || `if you ${tr.side === "buy" ? "bought" : "sold"}`).toLowerCase();
    if (tr.result === "stop") return r.correct ? `Good wait: ${what}, it cost 1R.` : `The rule said ${ans}, and ${what} it cost 1R.`;
    if (tr.result === "target")
      return r.correct
        ? `The rule said ${ans}, and ${what} it would have paid +${rr}R. Skipping a winner is part of the rules: you can't tell it from the losers before.`
        : `The rule said ${ans}. ${what[0].toUpperCase() + what.slice(1)} it paid +${rr}R this time, but breaking the rule only wins by luck.`;
    return r.correct ? "Waiting cost you nothing here." : `The rule said ${ans}. ${what[0].toUpperCase() + what.slice(1)}, it went nowhere.`;
  }
  if (tr.result === "missed") return "The limit never filled: no trade, no loss. Waiting for your price is part of the plan.";
  if (tr.result === "cancelled") return "The target traded before the fill, so the order was cancelled. You don't chase it.";
  if (tr.result === "open") return `Still open when the replay ends (${rr >= 0 ? "+" : ""}${rr}R).`;
  if (tr.result === "target") return r.correct ? `You called it. Target hit: +${rr}R.` : `${ans} was the call, and it paid +${rr}R.`;
  return r.correct
    ? "Right call, but this one hit the stop. Good trades lose too: one trade proves nothing."
    : `The rule said ${ans}. This time the trade lost: one trade proves nothing either way.`;
}

function resultText(r: SchoolAnswerResult | null, ans: string): { head: string; tone: "win" | "loss" | "flat" } | null {
  const tr = r?.reveal?.trade;
  if (!tr) return null;
  if (isWhatIf(tr, ans)) {
    const lab = (tr.label || (tr.side === "buy" ? "IF YOU BOUGHT" : "IF YOU SOLD")).toUpperCase();
    if (tr.result === "target") return { head: `${lab}: +${tr.r}R`, tone: "flat" };
    if (tr.result === "stop") return { head: `${lab}: STOP -1R`, tone: "flat" };
    return { head: `${lab}: NO RESULT`, tone: "flat" };
  }
  if (tr.result === "target") return { head: `TAKE PROFIT +${tr.r}R`, tone: "win" };
  if (tr.result === "stop") return { head: "STOP LOSS -1R", tone: "loss" };
  if (tr.result === "cancelled") return { head: "CANCELLED: TARGET CAME FIRST", tone: "flat" };
  if (tr.result === "missed") return { head: "LIMIT NOT FILLED", tone: "flat" };
  return { head: `STILL OPEN ${tr.r != null && tr.r >= 0 ? "+" : ""}${tr.r ?? 0}R`, tone: tr.r != null && tr.r > 0 ? "win" : "flat" };
}

export function BuySellShort({
  q, onAnswer, onNext,
}: {
  q: SchoolQuestion;
  onAnswer: (choice: number, ms: number) => Promise<SchoolAnswerResult>;
  onNext: () => void;
}) {
  const chart = q.chart!;
  const nPast = chart.bars.length;
  const [phase, setPhase] = useState<Phase>("intro");
  const [intro, setIntro] = useState(() => Math.max(2, Math.floor(nPast * 0.45)));
  const [left, setLeft] = useState(THINK_S * 10); // tenths of a second
  const [choice, setChoice] = useState<number | null>(null);
  const [res, setRes] = useState<SchoolAnswerResult | null>(null);
  const [err, setErr] = useState("");
  const [step, setStep] = useState(-1);
  const [shown, setShown] = useState(0);
  const [paused, setPaused] = useState(false);
  const [voiceOn, setVoiceOn] = useState(() => localStorage.getItem(VOICE_KEY) !== "0");
  const [soundOn, setSoundOn] = useState(() => loadPrefs().sfx);
  const [stamped, setStamped] = useState(false); // trade result reached during the play-out
  const t0 = useRef(Date.now());
  const sp = useRef<LineSpeaker | null>(null);

  const rv = res?.reveal ?? null;
  const story = rv?.story ?? [];
  const next = rv?.bars ?? null;
  const trade = rv?.trade ?? null;
  const exitIdx = useMemo(() => {
    if (!next || !trade?.exit_t) return -1;
    return next.findIndex((b) => b[0] >= trade.exit_t!);
  }, [next, trade]);

  // reset for every new drill
  useEffect(() => {
    setPhase("intro");
    setIntro(Math.max(2, Math.floor(nPast * 0.45)));
    setLeft(THINK_S * 10);
    setChoice(null);
    setRes(null);
    setErr("");
    setStep(-1);
    setShown(0);
    setPaused(false);
    setStamped(false);
    sp.current?.stop();
  }, [q.id, nPast]);
  useEffect(() => () => sp.current?.stop(), []);

  // 1. the chart builds up (about 1.2 s)
  useEffect(() => {
    if (phase !== "intro") return;
    if (intro >= nPast) {
      setPhase("ask");
      t0.current = Date.now();
      return;
    }
    const per = Math.max(1, Math.ceil((nPast - Math.floor(nPast * 0.45)) / 32));
    const id = window.setTimeout(() => setIntro((n) => Math.min(nPast, n + per)), 38);
    return () => window.clearTimeout(id);
  }, [phase, intro, nPast]);

  // 2. the countdown (it never answers for you: real price just doesn't wait)
  useEffect(() => {
    if (phase !== "ask" || left <= 0) return;
    const id = window.setTimeout(() => {
      setLeft((x) => x - 1);
      if (soundOn && (left === 31 || left === 21 || left === 11)) beep("pop", 0.05);
    }, 100);
    return () => window.clearTimeout(id);
  }, [phase, left, soundOn]);

  const pick = async (i: number) => {
    if (phase !== "intro" && phase !== "ask") return;
    LineSpeaker.unlock();
    warmSfx();
    setIntro(nPast);
    setChoice(i);
    setPhase("answering");
    try {
      const r = await onAnswer(i, Date.now() - t0.current);
      setRes(r);
      if (soundOn) sfx(r.correct ? "right" : "wrong");
      setPhase("stamp");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "could not send the answer");
      setChoice(null);
      setPhase("ask");
    }
  };

  // 3. the answer stamp, then the story
  useEffect(() => {
    if (phase !== "stamp") return;
    const id = window.setTimeout(() => {
      if (story.length) {
        setStep(0);
        setPhase("story");
      } else setPhase(next?.length ? "play" : "done");
    }, 1300);
    return () => window.clearTimeout(id);
  }, [phase, story.length, next]);

  // 4. each story step: SEAN says it (narrator clip, browser voice as fallback), then the next step
  const stepRef = useRef(step);
  stepRef.current = step;
  const advance = useCallback(() => {
    const s = stepRef.current;
    if (s + 1 < story.length) setStep(s + 1);
    else setPhase(next?.length ? "play" : "done");
  }, [story.length, next]);

  useEffect(() => {
    if (phase !== "story" || paused || step < 0 || !story[step]) return;
    const text = story[step].say;
    const line = buildLine(text);
    let gone = false;
    let timer = 0;
    const done = () => {
      if (gone) return;
      gone = true;
      timer = window.setTimeout(advance, 450);
    };
    if (voiceOn) {
      if (!sp.current) sp.current = new LineSpeaker(true);
      const prefs = loadPrefs();
      const voices = canSpeak ? sortVoices(window.speechSynthesis.getVoices()) : [];
      const voice = voices.find((v) => v.name === prefs.voice) ?? voices[0] ?? null;
      const clip = { url: voiceUrl(narratorKey(line.speak)), ms: estimateMs(line, 1), w: [] as [number, number][] };
      sp.current.say(line, { clip, voice, fallbacks: voices, rate: prefs.rate, pitch: 1, onWord: () => {}, onEnd: done });
      // safety net: never get stuck on a line
      timer = window.setTimeout(done, estimateMs(line, 1) + 6000);
    } else {
      timer = window.setTimeout(done, Math.min(7000, Math.max(2400, text.split(/\s+/).length * 330)));
    }
    return () => {
      gone = true;
      window.clearTimeout(timer);
      sp.current?.stop();
    };
  }, [phase, step, paused, voiceOn, story, advance]);

  // 5. the next candles play out
  useEffect(() => {
    if (phase !== "play" || paused || !next) return;
    if (shown >= next.length) {
      setPhase("done");
      return;
    }
    const tick = Math.max(45, Math.min(170, 5200 / next.length));
    const id = window.setTimeout(() => setShown((n) => n + 1), shown === 0 ? 500 : tick);
    return () => window.clearTimeout(id);
  }, [phase, paused, shown, next]);

  useEffect(() => {
    if (stamped || !trade || !next) return;
    const hit = exitIdx >= 0 ? shown > exitIdx : shown >= next.length && phase === "done";
    if (!hit) return;
    setStamped(true);
    if (soundOn) {
      if (isWhatIf(trade, res ? q.options[res.answer] : "")) beep("pop", 0.05);
      else if (trade.result === "target") sfx("win");
      else if (trade.result === "stop") sfx("wrong");
      else beep("pop", 0.05);
    }
  }, [shown, exitIdx, stamped, trade, next, phase, soundOn, res, q.options]);

  const replay = () => {
    sp.current?.stop();
    setShown(0);
    setStamped(false);
    setPaused(false);
    if (story.length) {
      setStep(0);
      setPhase("story");
    } else setPhase("play");
  };
  const skip = () => {
    sp.current?.stop();
    if (phase === "story") advance();
    else if (phase === "play" && next) setShown(next.length);
  };

  // what the chart shows now
  const layers: ChartDrawings[] = useMemo(() => {
    if (!rv) return [];
    const upto = phase === "story" ? story.slice(0, step + 1) : phase === "play" || phase === "done" ? story : [];
    const out: ChartDrawings[] = upto.map((s) => ({ marks: s.marks, levels: s.levels, zones: s.zones }));
    if (phase === "play" || phase === "done") out.push({ marks: rv.marks, levels: rv.levels, zones: rv.zones });
    return out;
  }, [rv, story, step, phase]);
  const view: ReplayView = useMemo(() => ({
    intro,
    // the story is told on the chart as you saw it; room for the next candles opens when they start to play
    next: res && (phase === "play" || phase === "done") ? next : null,
    shown: phase === "play" || phase === "done" ? shown : 0,
    layers,
    trade: phase === "play" || phase === "done" ? trade : null,
    ask: phase === "ask" || phase === "intro",
  }), [intro, res, next, shown, phase, layers, trade]);

  const ansTxt = res ? q.options[res.answer] : null;
  const outcome = stamped ? resultText(res, ansTxt ?? "") : null;
  const secs = Math.ceil(left / 10);
  const caption =
    phase === "story" && story[step] ? story[step].say
      : phase === "play" ? (trade ? `${trade.label || trade.side.toUpperCase()} ${trade.order === "limit" ? "limit " : ""}at ${trade.entry.toFixed(2)}, stop ${trade.stop.toFixed(2)}, target ${trade.target.toFixed(2)}. Watch...` : "Watch what happened next...")
      : phase === "done" && res ? verdict(res, ansTxt ?? "")
      : q.question;

  return (
    <div className="bs-card">
      <div className="bs-top">
        <span className={`bs-level is-${q.level}`}>{q.level}</span>
        <span className="bs-topic">{q.topic}</span>
        <span className="bs-spacer" />
        <button type="button" className={`bs-icon${voiceOn ? "" : " is-off"}`} title={voiceOn ? "Voice on" : "Voice off"}
          onClick={() => {
            const on = !voiceOn;
            setVoiceOn(on);
            localStorage.setItem(VOICE_KEY, on ? "1" : "0");
            if (!on) sp.current?.stop();
          }}>
          {voiceOn ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
        </button>
        <button type="button" className={`bs-icon${soundOn ? "" : " is-off"}`} title={soundOn ? "Sounds on" : "Sounds off"}
          onClick={() => {
            const on = !soundOn;
            setSoundOn(on);
            savePrefs({ ...loadPrefs(), sfx: on });
          }}>
          {soundOn ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
        </button>
        {(phase === "ask" || phase === "intro") && (
          <span className={`bs-clock${left <= 30 ? " is-hot" : ""}`} aria-label={`${secs} seconds`}>
            <svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" className="bs-clock-bg" />
              <circle cx="18" cy="18" r="15" className="bs-clock-fg" style={{ strokeDashoffset: `${94.2 * (1 - left / (THINK_S * 10))}` }} /></svg>
            <b>{left > 0 ? secs : "!"}</b>
          </span>
        )}
      </div>

      <p key={`${phase}-${step}`} className={`bs-caption${phase === "story" ? " is-story" : ""}`}>{caption}</p>

      <div className="bs-answer-row">
        <span className={`bs-pill${res ? " is-right" : ""}`}>
          ANSWER: {ansTxt ?? "???"} {res ? <Check className="h-3.5 w-3.5" /> : null}
        </span>
        {res && (
          <span className={`bs-you ${res.correct ? "is-right" : "is-wrong"}`}>
            {res.correct ? <Check className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}
            you said {q.options[choice ?? 0]} · +{res.xp} XP
          </span>
        )}
      </div>

      <div className="bs-stage">
        <ReplayChart chart={chart} view={view} height={340} />
        {phase === "ask" && left > 0 && left <= 30 && <div key={secs} className="bs-count">{secs}</div>}
        {phase === "ask" && left <= 0 && <div className="bs-count is-time">TIME!</div>}
        {phase === "stamp" && res && (
          <div className={`bs-stamp ${res.correct ? "is-right" : "is-wrong"}`}>{res.correct ? "RIGHT!" : "NOT THIS TIME"}</div>
        )}
        {outcome && <div className={`bs-result is-${outcome.tone}`}>{outcome.head}</div>}
      </div>
      <p className="bs-meta">{chart.caption || `${chart.symbol} ${chart.tf}`} · Dhaka time</p>

      {(phase === "intro" || phase === "ask" || phase === "answering") && (
        <div className={`bs-buttons n${q.options.length}`}>
          {q.options.map((o, i) => (
            <button key={o} type="button" className={`bs-btn ${btnKind(o)}${choice === i ? " is-picked" : ""}`}
              disabled={phase === "answering"} onClick={() => void pick(i)}>
              {o}
            </button>
          ))}
        </div>
      )}
      {err && <p className="bs-err">{err}</p>}
      {q.hint && phase === "ask" && left <= 50 && <p className="bs-hint">Hint: {q.hint}</p>}

      {(phase === "story" || phase === "play") && (
        <div className="bs-controls">
          <button type="button" className="bs-ctl" onClick={() => { setPaused((p) => !p); if (!paused) sp.current?.stop(); }}>
            {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />} {paused ? "Play" : "Pause"}
          </button>
          <button type="button" className="bs-ctl" onClick={skip}><SkipForward className="h-4 w-4" /> Skip</button>
          {phase === "story" && <span className="bs-steps">{step + 1} / {story.length}</span>}
        </div>
      )}

      {phase === "done" && res && (
        <div className="bs-done">
          <div className="bs-why">
            <h4>Why</h4>
            <p>{res.explain}</p>
          </div>
          <div className="bs-done-row">
            <button type="button" className="bs-ctl" onClick={replay}><RotateCcw className="h-4 w-4" /> Replay</button>
            <button type="button" className="bs-next" onClick={onNext}>Next chart <ArrowRight className="h-4 w-4" /></button>
          </div>
        </div>
      )}
    </div>
  );
}
