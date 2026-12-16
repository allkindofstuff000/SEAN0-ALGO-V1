// SEAN SCHOOL "Do the task now" (2026-12-17): drawing levels. Each level teaches one skill (swings, HH / HL / LH / LL,
// buy-side / sell-side liquidity, the full mark-up), shows a worked example with SEAN's answer, then gives real gold
// charts to mark on the DrawBoard. The server scores every drawing against its answer key; XP from the first try of a
// task, stars from the best tries; a level opens when the one before it is passed (70% average).
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "wouter";
import {
  ArrowLeft, ArrowRight, Lock, Star, Check, X, RotateCcw, PenLine, Lightbulb, BookOpen, Target, Trophy,
  Volume2, Square, Bell, BellOff, Mic, MicOff,
} from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import { SeanBot, type BotMood } from "@/components/school/SeanBot";
import { SchoolHero } from "@/components/school/SchoolHero";
import { Confetti } from "@/components/school/QuizRunner";
import { DrawBoard } from "@/components/school/DrawBoard";
import "@/components/school/school.css";
import { useNarrator } from "@/components/school/useNarrator";
import { SchoolApi, DRAW_TOOL, type DrawMark, type DrawResult, type DrawTask } from "@/lib/school";
import { SAY, lessonLines, resultLines, sayHint, sayTask } from "@/lib/drawSay";
import { beep, loadPrefs, savePrefs, sfx, warmSfx } from "@/lib/speech";

const AUTO_KEY = "school-draw-voice"; // "off" = SEAN does not read tasks and results by himself

const draftKey = (id: string) => `school-draw-${id}`;
const loadDraft = (id: string): DrawMark[] => {
  try {
    const v = JSON.parse(localStorage.getItem(draftKey(id)) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
const pct = (x?: number | null) => (x == null ? "—" : `${Math.round(x * 100)}%`);

export default function SchoolDraw() {
  const params = useParams<{ n: string }>();
  const n = Number(params.n ?? 0);
  const qc = useQueryClient();
  const [, setLocation] = useLocation();
  const [mood, setMood] = useState<BotMood>("idle");
  const [line, setLine] = useState("Drawing time. Learn the rule, look at my example, then mark the chart yourself.");
  const { data: st } = useQuery({ queryKey: ["school-state"], queryFn: () => SchoolApi.state(), refetchInterval: 30_000 });
  const { data: L, isLoading, error } = useQuery({
    queryKey: ["school-draw", n], queryFn: () => SchoolApi.drawLevel(n), enabled: n > 0, retry: false,
  });
  const locked = error instanceof Error && error.message.startsWith("423");

  const [step, setStep] = useState(0);
  const [marks, setMarks] = useState<Record<string, DrawMark[]>>({});
  const [results, setResults] = useState<Record<string, DrawResult>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [hint, setHint] = useState(false);
  const [award, setAward] = useState<DrawResult["passed_now"]>(null);
  const taskRef = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  // voice + sounds: SEAN reads in the narrator voice; the bubble shows the line he is saying
  const [saying, setSaying] = useState<string | null>(null);
  const voice = useNarrator(setSaying);
  const [sound, setSound] = useState(() => loadPrefs().sfx);
  const [auto, setAuto] = useState(() => localStorage.getItem(AUTO_KEY) !== "off");

  const tasks = L?.tasks ?? [];
  const task: DrawTask | undefined = tasks[step];

  useEffect(() => {
    started.current = false;
    setResults({});
    setErr("");
    setAward(null);
    voice.stop();
    document.querySelector("main")?.scrollTo({ top: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n]);
  // open on the first task not tried yet; load the saved drafts
  useEffect(() => {
    if (!L || started.current) return;
    started.current = true;
    const first = L.tasks.findIndex((t) => !t.tries);
    setStep(first >= 0 ? first : 0);
    setMarks(Object.fromEntries(L.tasks.map((t) => [t.id, loadDraft(t.id)])));
    if (L.summary.status === "passed") {
      setMood("happy");
      setLine(`Level ${n} is passed with ${L.summary.stars} star${L.summary.stars === 1 ? "" : "s"}. Redo any task to beat your best.`);
    }
  }, [L, n]);
  useEffect(() => setHint(false), [step]);

  const cur = task ? marks[task.id] ?? [] : [];
  const res = task ? results[task.id] : undefined;
  const setCur = (m: DrawMark[]) => {
    if (!task) return;
    if (sound && m.length !== cur.length) beep(m.length > cur.length ? "pop" : "blip", 0.035);
    setMarks((x) => ({ ...x, [task.id]: m }));
    localStorage.setItem(draftKey(task.id), JSON.stringify(m));
    setErr("");
  };

  const check = async () => {
    if (!task) return;
    if (!cur.length) {
      setErr("Draw at least one mark first.");
      return;
    }
    setBusy(true);
    setErr("");
    if (sound) warmSfx();
    try {
      const r = await SchoolApi.drawSubmit(n, task.id, cur);
      setResults((x) => ({ ...x, [task.id]: r }));
      const p = r.pct;
      setMood(p >= 90 ? "party" : p >= 70 ? "happy" : p >= 40 ? "think" : "sad");
      setLine(
        p >= 90 ? `${p}%! That is how a pro marks a chart.`
          : p >= 70 ? `${p}%. Good drawing. Look at the amber and gold marks to make it perfect.`
            : p >= 40 ? `${p}%. Read why each red mark is wrong, then try the same chart again.`
              : `${p}%. Go back to the rule and my example, then try again. Everyone starts here.`,
      );
      if (r.passed_now) setAward(r.passed_now);
      if (sound) sfx(r.passed_now ? "win" : p >= 90 ? "combo" : p >= 70 ? "right" : "wrong");
      if (auto) {
        const lines = resultLines(p, r.wrong, r.items, task.k);
        voice.play("result", r.passed_now ? [SAY.passed, ...lines] : lines);
      }
      qc.invalidateQueries({ queryKey: ["school-draw", n] });
      qc.invalidateQueries({ queryKey: ["school-draw-list"] });
      qc.invalidateQueries({ queryKey: ["school-state"] });
      setTimeout(() => taskRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
    } catch (e) {
      setErr(e instanceof Error ? e.message.replace(/^\d+ [^—]*— /, "") : "Could not check it. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const again = () => {
    if (!task) return;
    setResults((x) => {
      const y = { ...x };
      delete y[task.id];
      return y;
    });
  };
  const fresh = () => {
    setCur([]);
    again();
  };
  const go = (i: number) => {
    setStep(i);
    const t = tasks[i];
    if (auto && t) voice.play("task", [sayTask(t, i)]);
    else voice.stop();
    setTimeout(() => taskRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 40);
  };

  const sum = L?.summary;
  const levels = L?.levels ?? [];
  const prev = levels.filter((x) => x < n).pop();
  const next = levels.find((x) => x > n);
  const passLine = Math.round((L?.pass_pct ?? 0.7) * 100);
  // after a check: the next chart, or the first one still not checked when this was the last
  const untried = tasks.findIndex((t, i) => i !== step && t.best == null && !results[t.id]);
  const nextStep = step < tasks.length - 1 ? step + 1 : untried >= 0 ? untried : null;
  const missed = useMemo(() => (res ? res.items.filter((k) => k.status !== "hit") : []), [res]);

  return (
    <PageLayout>
      <div className="sq-page sq-page-lesson">
        <SchoolHero player={st?.player} mood={saying ? "happy" : mood} line={saying ?? line} talking={!!saying} botSize={96} totalLessons={st?.path?.total || undefined} />

        <div className="sq-main">
          <div className="sq-controls">
            <Link href="/school" className="sq-chip" onClick={() => localStorage.setItem("school-tab", "tasks")}>
              <ArrowLeft className="h-3.5 w-3.5" /> All drawing levels
            </Link>
            {prev && <Link href={`/school/draw/${prev}`} className="sq-chip">← Drawing level {prev}</Link>}
            {next && sum?.status === "passed" && <Link href={`/school/draw/${next}`} className="sq-chip">Drawing level {next} →</Link>}
          </div>

          {isLoading ? (
            <div className="sq-card"><div className="sq-empty"><SeanBot mood="think" size={96} /><p>Opening the drawing level…</p></div></div>
          ) : locked ? (
            <div className="sq-card">
              <div className="sq-empty">
                <Lock className="h-8 w-8" style={{ color: "hsl(var(--muted-foreground))" }} />
                <p><b>Drawing level {n} is locked</b></p>
                <p>Pass drawing level {n - 1} first (every task done, {passLine}% average).</p>
                <Link href={`/school/draw/${n - 1}`} className="sq-btn">Go to level {n - 1} <ArrowRight className="h-4 w-4" /></Link>
              </div>
            </div>
          ) : !L ? (
            <div className="sq-card"><div className="sq-empty"><SeanBot mood="sleep" size={96} /><p>Drawing level {n} is not written yet.</p></div></div>
          ) : (
            <>
              <article className="sq-card dr-card">
                <div className="sq-meta">
                  <span className="sq-pill dr-pill"><PenLine className="sq-inline-ic" /> Drawing level {n}</span>
                  <span className="sq-pill">{tasks.length} charts to mark</span>
                  <span className="sq-pill">{sum?.done ?? 0} / {tasks.length} done · best average {pct(sum?.best_avg)}</span>
                  {sum?.status === "passed" && (
                    <span className="sq-pill lv-easy">
                      passed {[1, 2, 3].map((i) => <Star key={i} className={`sq-inline-ic sq-star${i <= (sum?.stars ?? 0) ? " on" : ""}`} />)}
                    </span>
                  )}
                </div>
                <h1 className="sq-lesson-title">{L.title}</h1>
                <p className="sq-goal">{L.goal}</p>
                <div className="dr-voicebar">
                  <button
                    type="button"
                    className={`dr-listen${voice.playing === "lesson" ? " is-on" : ""}`}
                    onClick={() => {
                      if (voice.playing === "lesson") return voice.stop();
                      if (sound) beep("boot");
                      voice.play("lesson", lessonLines(L));
                    }}
                  >
                    {voice.playing === "lesson" ? <Square className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                    {voice.playing === "lesson" ? "Stop SEAN" : "Listen with SEAN"}
                  </button>
                  <button
                    type="button"
                    className={`sq-chip${auto ? " is-on" : ""}`}
                    title="SEAN reads each task when you open it and your result after you check"
                    onClick={() => {
                      const on = !auto;
                      setAuto(on);
                      localStorage.setItem(AUTO_KEY, on ? "on" : "off");
                      if (!on) voice.stop();
                    }}
                  >
                    {auto ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />} SEAN voice {auto ? "on" : "off"}
                  </button>
                  <button
                    type="button"
                    className={`sq-chip${sound ? " is-on" : ""}`}
                    title="Robot beeps when you draw, sounds for your score"
                    onClick={() => {
                      const on = !sound;
                      setSound(on);
                      savePrefs({ ...loadPrefs(), sfx: on });
                      if (on) sfx("right");
                    }}
                  >
                    {sound ? <Bell className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />} Sounds {sound ? "on" : "off"}
                  </button>
                  {voice.mute === "blocked" && <span className="dr-mute">The browser stopped the sound: press the button once more.</span>}
                  {voice.mute === "missing" && (
                    <span className="dr-mute">SEAN's voice for this line is not recorded yet, and this browser has no voice of its own to read it.</span>
                  )}
                </div>
                {L.intro && <p className="sq-p sq-intro">{L.intro}</p>}

                <details className="dr-learn" open={!(sum?.done)}>
                  <summary><BookOpen className="sq-inline-ic" /> The rules, how the board works and common mistakes</summary>
                  <div className="dr-learn-grid">
                    <section>
                      <h3>The rules</h3>
                      <ol>{L.rules.map((r, i) => <li key={i}>{r}</li>)}</ol>
                    </section>
                    {L.steps.length > 0 && (
                      <section>
                        <h3>How the board works</h3>
                        <ul>{L.steps.map((r, i) => <li key={i}>{r}</li>)}</ul>
                      </section>
                    )}
                    {L.mistakes.length > 0 && (
                      <section>
                        <h3>Common mistakes</h3>
                        <ul>{L.mistakes.map((r, i) => <li key={i}>{r}</li>)}</ul>
                      </section>
                    )}
                  </div>
                </details>

                {L.example && (
                  <details className="dr-example" open={!(sum?.done)}>
                    <summary><Target className="sq-inline-ic" /> Example: {L.example.title.replace(/^example:\s*/i, "")}</summary>
                    {L.example.text && <p className="sq-p">{L.example.text}</p>}
                    {L.example.ask && <p className="sq-p sq-muted">{L.example.ask}</p>}
                    <DrawBoard chart={L.example.chart} tools={L.example.tools} answer={L.example.key} prefill={L.example.prefill} height={440} />
                  </details>
                )}
              </article>

              <article className="sq-card dr-card" ref={taskRef}>
                <div className="dr-steps" role="tablist" aria-label="Tasks">
                  {tasks.map((t, i) => {
                    const best = results[t.id]?.best ?? t.best;
                    const cls = best == null ? "" : best >= (L.pass_pct ?? 0.7) ? " is-good" : " is-low";
                    return (
                      <button key={t.id} type="button" role="tab" aria-selected={i === step} className={`dr-step${i === step ? " is-on" : ""}${cls}`} onClick={() => go(i)}>
                        <span>Task {i + 1}</span>
                        <b>{best == null ? "new" : pct(best)}</b>
                      </button>
                    );
                  })}
                </div>

                {task && (
                  <>
                    <div className="sq-meta" style={{ marginTop: 12 }}>
                      <span className={`sq-pill lv-${task.level}`}>{task.level}</span>
                      <span className="sq-pill">tools: {task.tools.map((t) => DRAW_TOOL[t].name).join(", ")}</span>
                      <span className="sq-pill">SEAN's answer has {task.key_n} mark{task.key_n === 1 ? "" : "s"}</span>
                      {task.tries ? <span className="sq-pill">tried {task.tries}x · first {pct(task.first)} · best {pct(task.best)}</span> : null}
                    </div>
                    <div className="dr-task-head">
                      <h2 className="dr-task-title">Task {step + 1}: {task.title}</h2>
                      <button
                        type="button"
                        className={`sq-speak${voice.playing === "task" ? " is-on" : ""}`}
                        onClick={() => voice.playing === "task" ? voice.stop() : voice.play("task", [sayTask(task, step), ...(hint && task.tip ? [sayHint(task.tip)] : [])])}
                      >
                        {voice.playing === "task" ? <Square className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                        <span>{voice.playing === "task" ? "Stop" : "Listen"}</span>
                      </button>
                    </div>
                    <p className="sq-p">{task.ask}</p>
                    {task.tip && (
                      <div className="sq-hint">
                        {hint ? <><Lightbulb className="sq-inline-ic" /> {task.tip}</> : (
                          <button type="button" onClick={() => { setHint(true); if (auto) voice.play("task", [sayHint(task.tip)]); }}>Need a hint?</button>
                        )}
                      </div>
                    )}

                    <DrawBoard
                      chart={task.chart}
                      tools={task.tools}
                      marks={cur}
                      onChange={res ? undefined : setCur}
                      prefill={task.prefill}
                      result={res ? { items: res.items, wrong: res.wrong } : null}
                    />

                    {!res ? (
                      <div className="sq-checkbar">
                        <div>
                          <div className="sq-checkbar-title">{cur.length} mark{cur.length === 1 ? "" : "s"} drawn</div>
                          <div className="sq-muted" style={{ fontSize: 12.5 }}>
                            Right mark = 1 point, right swing with the wrong label = half, every wrong extra mark costs half.
                            XP comes from your first check of each chart.
                          </div>
                        </div>
                        <button type="button" className="sq-btn" onClick={check} disabled={busy || !cur.length}>
                          <Check className="h-4 w-4" /> Check my drawing
                        </button>
                      </div>
                    ) : (
                      <div className={`dr-result${res.pct >= passLine ? " is-good" : ""}`}>
                        <div className="dr-score">
                          <b>{res.pct}%</b>
                          <span>{res.earned} of {res.total} points{res.wrong.length ? ` − ${res.wrong.length * 0.5} for ${res.wrong.length} wrong mark${res.wrong.length === 1 ? "" : "s"}` : ""}</span>
                          <span>{res.first_try ? `+${res.xp} XP (first try)` : `practice try · best ${pct(res.best)}`}</span>
                          <button
                            type="button"
                            className={`sq-speak${voice.playing === "result" ? " is-on" : ""}`}
                            onClick={() => voice.playing === "result" ? voice.stop() : voice.play("result", resultLines(res.pct, res.wrong, res.items, task.k))}
                          >
                            {voice.playing === "result" ? <Square className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                            <span>{voice.playing === "result" ? "Stop" : "Listen"}</span>
                          </button>
                        </div>
                        {(missed.length > 0 || res.wrong.length > 0) ? (
                          <ul className="dr-why">
                            {res.wrong.map((w, i) => (
                              <li key={`w${i}`} className="is-bad"><X className="sq-inline-ic" /> <b>{DRAW_TOOL[w.type].name}</b> at {w.price.toFixed(2)}: {w.why}</li>
                            ))}
                            {missed.map((k, i) => (
                              <li key={`m${i}`} className={k.status === "half" ? "is-half" : "is-miss"}>
                                {k.status === "half" ? <Check className="sq-inline-ic" /> : <Target className="sq-inline-ic" />}{" "}
                                <b>{k.status === "half" ? "Half right" : "Missed"}: {DRAW_TOOL[k.type].name}</b> at {k.price.toFixed(2)}.{k.note ? ` ${k.note}` : ""}{k.why ? ` ${k.why}` : ""}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="sq-p" style={{ color: "hsl(var(--accent))" }}>Every mark is right. Perfect drawing.</p>
                        )}
                        <div className="sq-actions" style={{ marginTop: 10 }}>
                          <button type="button" className="sq-chip" onClick={again}><RotateCcw className="h-3.5 w-3.5" /> Fix my drawing and check again</button>
                          <button type="button" className="sq-chip" onClick={fresh}><PenLine className="h-3.5 w-3.5" /> Start this chart clean</button>
                          {nextStep != null && (
                            <button type="button" className="sq-btn" onClick={() => go(nextStep)}>Task {nextStep + 1} <ArrowRight className="h-4 w-4" /></button>
                          )}
                        </div>
                      </div>
                    )}
                    {err && <p className="sq-muted" style={{ marginTop: 10, color: "hsl(var(--destructive))" }}>{err}</p>}
                  </>
                )}

                <div className="dr-progress">
                  <div className="dr-progress-bar">
                    <span style={{ width: `${Math.round((sum?.best_avg ?? 0) * 100)}%` }} />
                    <i style={{ left: `${passLine}%` }} title={`pass line ${passLine}%`} />
                  </div>
                  <span className="sq-muted">
                    {sum?.status === "passed"
                      ? `Level passed. Stars: 90% average = 3, 80% = 2, ${passLine}% = 1.`
                      : `Pass = every chart checked and a ${passLine}% average of your best tries.`}
                  </span>
                </div>
              </article>
            </>
          )}
        </div>
      </div>

      {award && (
        <div className="dr-done" role="dialog" aria-label={`Drawing level ${award.level} complete`}>
          <Confetti />
          <div className="dr-done-card">
            <SeanBot mood="party" size={110} />
            <div className="dr-done-title"><Trophy className="h-5 w-5" /> Drawing level {award.level} complete</div>
            <div className="dr-done-stars">
              {[1, 2, 3].map((i) => <Star key={i} className={`dr-big-star${i <= award.stars ? " on" : ""}`} />)}
            </div>
            <p className="sq-p">+{award.bonus_xp} bonus XP. You can now draw this on any chart.</p>
            <div className="sq-actions" style={{ justifyContent: "center" }}>
              {award.next_level ? (
                <button type="button" className="sq-btn" onClick={() => { setAward(null); setLocation(`/school/draw/${award.next_level}`); }}>
                  Drawing level {award.next_level} <ArrowRight className="h-4 w-4" />
                </button>
              ) : (
                <button type="button" className="sq-btn" onClick={() => { setAward(null); localStorage.setItem("school-tab", "tasks"); setLocation("/school"); }}>
                  All drawing levels
                </button>
              )}
              <button type="button" className="sq-chip" onClick={() => setAward(null)}>Stay here</button>
            </div>
          </div>
        </div>
      )}
    </PageLayout>
  );
}
