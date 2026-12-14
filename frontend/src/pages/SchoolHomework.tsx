// SEAN SCHOOL homework: one per level, opens when the level is beaten. The student does the tasks (real-chart picks,
// calculations and practice on their own TradingView / Bookmap / journal), hands it in, sees the marks and the model
// answers, ticks an honest self-check, and gets stars + XP for the first finished try. Drafts are kept in the browser
// so the student can go to their chart and come back.
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "wouter";
import {
  ArrowLeft, ArrowRight, Lock, Clock, Check, X, Star, NotebookPen, Send, RotateCcw, BookOpen, ExternalLink,
  CandlestickChart, Calculator, PenLine, Map as MapIcon, Lightbulb, MessageSquareQuote, ShieldCheck,
} from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import { SeanBot, type BotMood } from "@/components/school/SeanBot";
import { SchoolHero } from "@/components/school/SchoolHero";
import { DataTable, Confetti } from "@/components/school/QuizRunner";
import { LessonChart } from "@/components/school/LessonChart";
import { SpeakButton } from "@/components/school/SpeakButton";
import { useCountUp } from "@/components/school/LevelComplete";
import "@/components/school/school.css";
import {
  SchoolApi, WORLDS, LAST_LEVEL, worldOf, LETTERS, HW_WHERE,
  type HwAnswer, type HwSelfCheckResult, type HwSolution, type HwSub, type HwTask, type Source,
} from "@/lib/school";
import { fmtLocal } from "@/lib/tz";

type Mode = "work" | "check" | "review";
type Marked = { sub_id: number; results: Record<string, { correct: boolean }>; solutions: HwSolution[]; answers: Record<string, HwAnswer> };

const draftKey = (n: number) => `school-hw-draft-${n}`;
const loadDraft = (n: number): Record<string, HwAnswer> => {
  try {
    return JSON.parse(localStorage.getItem(draftKey(n)) || "{}") || {};
  } catch {
    return {};
  }
};
const filled = (t: HwTask, a?: HwAnswer) =>
  !!a && (t.type === "choice" ? a.choice != null : t.type === "number" ? !!a.value?.trim() : Object.values(a.fields ?? {}).some((v) => v.trim()));

export default function SchoolHomework() {
  const params = useParams<{ n: string }>();
  const n = Number(params.n ?? 0);
  const qc = useQueryClient();
  const [, setLocation] = useLocation();
  const [mood, setMood] = useState<BotMood>("idle");
  const [line, setLine] = useState("Homework time. Take your time: do it on your own chart, then hand it in here.");
  const { data: st } = useQuery({ queryKey: ["school-state"], queryFn: () => SchoolApi.state(), refetchInterval: 30_000 });
  const { data: H, isLoading, isError } = useQuery({ queryKey: ["school-hw", n], queryFn: () => SchoolApi.homework(n), enabled: n > 0 });

  const [draft, setDraft] = useState<Record<string, HwAnswer>>(() => loadDraft(n));
  const [marked, setMarked] = useState<Marked | null>(null);
  const [ticks, setTicks] = useState<Record<string, boolean[]>>({});
  const [redo, setRedo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [askEmpty, setAskEmpty] = useState(false);
  const [final, setFinal] = useState<HwSelfCheckResult | null>(null);
  const topRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDraft(loadDraft(n));
    setMarked(null);
    setTicks({});
    setRedo(false);
    setFinal(null);
    setError("");
    document.querySelector("main")?.scrollTo({ top: 0 });
  }, [n]);
  useEffect(() => {
    if (Object.keys(draft).length) localStorage.setItem(draftKey(n), JSON.stringify(draft));
  }, [draft, n]);
  useEffect(() => {
    if (H?.status === "locked") {
      setMood("sleep");
      setLine(`This homework is still locked. Beat level ${n} first.`);
    }
  }, [H?.status, n]);

  const tasks = H?.tasks ?? [];
  const subs = H?.subs ?? [];
  const last: HwSub | undefined = subs[subs.length - 1];
  const sol = useMemo(() => {
    const list = marked?.solutions ?? H?.solutions ?? [];
    return Object.fromEntries(list.map((s) => [s.id, s]));
  }, [marked, H?.solutions]);

  // which screen: working on it, self-checking a marked submission, or looking back at a finished one
  let mode: Mode = "work";
  let shown: { answers: Record<string, HwAnswer>; results: Record<string, { correct: boolean }>; checks: Record<string, boolean[]>; subId?: number } = {
    answers: draft, results: {}, checks: {},
  };
  if (marked) {
    mode = "check";
    shown = { answers: marked.answers, results: marked.results, checks: ticks, subId: marked.sub_id };
  } else if (last && !redo) {
    mode = last.done ? "review" : "check";
    shown = { answers: last.answers, results: last.results, checks: last.done ? last.checks : ticks, subId: last.id };
  }
  const reviews = subs.filter((s) => s.review);
  const w = WORLDS[worldOf(n)];
  const autoTasks = tasks.filter((t) => t.type !== "practice");
  const autoRight = autoTasks.filter((t) => shown.results[t.id]?.correct).length;

  const setAnswer = (id: string, a: HwAnswer) => {
    setDraft((d) => ({ ...d, [id]: { ...d[id], ...a } }));
    setAskEmpty(false);
  };

  const submit = async (force = false) => {
    const empty = tasks.filter((t) => !filled(t, draft[t.id])).length;
    if (empty === tasks.length) {
      setError("Answer at least one task before you hand it in.");
      return;
    }
    if (empty && !force) {
      setAskEmpty(true);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const r = await SchoolApi.hwSubmit(n, draft);
      setMarked({ sub_id: r.sub_id, results: r.results, solutions: r.solutions, answers: draft });
      setTicks({});
      setRedo(false);
      setAskEmpty(false);
      setMood(r.auto_right === r.auto_total ? "happy" : "think");
      setLine(
        r.needs_selfcheck
          ? `Marked: ${r.auto_right} of ${r.auto_total} auto tasks right. Now compare your practice answers with the model and tick only what you really did.`
          : `Marked: ${r.auto_right} of ${r.auto_total} right.`,
      );
      qc.invalidateQueries({ queryKey: ["school-hw", n] });
      qc.invalidateQueries({ queryKey: ["school-hw-list"] });
      qc.invalidateQueries({ queryKey: ["school-path"] });
      qc.invalidateQueries({ queryKey: ["school-state"] });
      qc.invalidateQueries({ queryKey: ["school-lesson"] });
      setTimeout(() => topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
      if (!r.needs_selfcheck) await finish(r.sub_id, {});
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not hand it in. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const finish = async (subId: number, checks: Record<string, boolean[]>) => {
    setBusy(true);
    setError("");
    try {
      const r = await SchoolApi.hwSelfCheck(n, subId, checks);
      setFinal(r);
      setMarked(null);
      setTicks({});
      localStorage.removeItem(draftKey(n));
      setDraft({});
      setMood(r.stars >= 3 ? "party" : r.stars === 2 ? "happy" : "think");
      setLine(r.stars >= 3 ? "Top homework. Teachers love this." : r.stars === 2 ? "Good homework. Read the model answers once more." : "Done. Read the model answers, then try it again for practice.");
      qc.invalidateQueries({ queryKey: ["school-hw", n] });
      qc.invalidateQueries({ queryKey: ["school-hw-list"] });
      qc.invalidateQueries({ queryKey: ["school-state"] });
      qc.invalidateQueries({ queryKey: ["school-path"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the self-check. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageLayout>
      <div className="sq-page sq-page-lesson">
        <SchoolHero player={st?.player} mood={mood} line={line} botSize={96} totalLessons={st?.path?.total || undefined} />

        <div className="sq-main" ref={topRef}>
          <div className="sq-controls">
            <Link href="/school" className="sq-chip" onClick={() => localStorage.setItem("school-tab", "homework")}>
              <ArrowLeft className="h-3.5 w-3.5" /> All homework
            </Link>
            <Link href={`/school/lesson/${n}`} className="sq-chip"><BookOpen className="h-3.5 w-3.5" /> Level {n} lesson</Link>
            {H?.prev && <Link href={`/school/homework/${H.prev}`} className="sq-chip">← Homework {H.prev}</Link>}
            {H?.next && <Link href={`/school/homework/${H.next}`} className="sq-chip">Homework {H.next} →</Link>}
          </div>

          {isLoading ? (
            <div className="sq-card"><div className="sq-empty"><SeanBot mood="think" size={96} /><p>Opening the homework…</p></div></div>
          ) : isError || !H ? (
            <div className="sq-card"><div className="sq-empty"><SeanBot mood="sleep" size={96} /><p>Homework {n} is not written yet. The teacher is on it.</p></div></div>
          ) : H.status === "locked" ? (
            <div className="sq-card">
              <div className="sq-empty">
                <Lock className="h-8 w-8" style={{ color: "hsl(var(--muted-foreground))" }} />
                <p><b>Homework {n}: {H.title}</b></p>
                <p>{H.message}</p>
                <Link href={`/school/lesson/${n}`} className="sq-btn">Play level {n} <ArrowRight className="h-4 w-4" /></Link>
              </div>
            </div>
          ) : (
            <article className="sq-card hw-card" style={{ ["--wh" as string]: String(w?.hue ?? 39) }}>
              <div className="sq-meta">
                <span className="sq-pill sq-pill-world">World {worldOf(n)} · {w?.name}</span>
                <span className="sq-pill"><NotebookPen className="sq-inline-ic" /> Homework {n}{n % 10 === 0 ? " · boss" : ""}</span>
                <span className="sq-pill"><Clock className="sq-inline-ic" /> about {H.minutes} min</span>
                <span className="sq-pill">{tasks.length} tasks</span>
                {H.first_done && (
                  <span className="sq-pill lv-easy">
                    done {[1, 2, 3].map((i) => <Star key={i} className={`sq-inline-ic sq-star${i <= H.first_done!.stars ? " on" : ""}`} />)}
                  </span>
                )}
                {H.intro && <SpeakButton text={`Homework ${n}. ${H.title}. ${H.intro}`} />}
              </div>
              <h1 className="sq-lesson-title">{H.title}</h1>
              {H.intro && <p className="sq-p sq-intro">{H.intro}</p>}

              {mode === "work" && (
                <div className="hw-howto">
                  <ShieldCheck className="sq-inline-ic" />
                  <span>
                    Picks and numbers are marked by SEAN right away. Chart and journal tasks are yours: after you hand in, you see a
                    model answer and tick only what your answer really has. Your answers are saved in this browser while you work.
                    Paper plans only: never place a real order for homework.
                  </span>
                </div>
              )}

              {mode !== "work" && (
                <div className={`hw-scorebar${mode === "review" ? " is-done" : ""}`}>
                  <div>
                    <div className="sq-checkbar-title">
                      {mode === "review"
                        ? `Handed in ${fmtLocal(last?.done_at ?? last?.at ?? "")} · score ${Math.round((last?.score ?? 0) * 100)}%`
                        : "Marked. Now your self-check"}
                    </div>
                    <div className="sq-muted" style={{ fontSize: 12.5 }}>
                      {autoTasks.length > 0 && `${autoRight} of ${autoTasks.length} picks and numbers right. `}
                      {mode === "check"
                        ? "Read each model answer and tick only the checks your answer really passes. Honest ticks = real learning."
                        : H.first_done && last && H.first_done.id !== last.id
                          ? `Stars and XP come from your first finished try (${Math.round(H.first_done.score * 100)}%). Extra tries are practice.`
                          : "Stars: 90%+ = 3, 70%+ = 2, otherwise 1."}
                    </div>
                  </div>
                  {mode === "review" && (
                    <button type="button" className="sq-chip" onClick={() => { setRedo(true); setDraft(loadDraft(n)); }}>
                      <RotateCcw className="h-3.5 w-3.5" /> Do it again (practice)
                    </button>
                  )}
                </div>
              )}

              {reviews.length > 0 && (
                <div className="hw-review">
                  <MessageSquareQuote className="sq-inline-ic" />
                  <div>
                    <span className="sq-label">Teacher's feedback</span>
                    {reviews.slice(-2).map((r) => (
                      <p key={r.id} className="sq-p" style={{ whiteSpace: "pre-line", margin: "4px 0" }}>{r.review}</p>
                    ))}
                  </div>
                </div>
              )}

              <ol className="hw-tasks">
                {tasks.map((t, i) => (
                  <TaskCard
                    key={t.id}
                    i={i}
                    t={t}
                    mode={mode}
                    answer={shown.answers[t.id]}
                    result={shown.results[t.id]}
                    solution={sol[t.id]}
                    ticks={shown.checks[t.id]}
                    onAnswer={(a) => setAnswer(t.id, a)}
                    onTick={(k, v) => setTicks((x) => {
                      const len = sol[t.id]?.checklist?.length ?? 0;
                      const cur = [...(x[t.id] ?? Array(len).fill(false))];
                      cur[k] = v;
                      return { ...x, [t.id]: cur };
                    })}
                  />
                ))}
              </ol>

              {mode === "work" && (
                <div className="sq-checkbar hw-submitbar">
                  <div>
                    <div className="sq-checkbar-title">
                      {tasks.filter((t) => filled(t, draft[t.id])).length} of {tasks.length} tasks answered
                    </div>
                    <div className="sq-muted" style={{ fontSize: 12.5 }}>
                      {askEmpty ? "Some tasks are still empty. Empty tasks score 0. Hand it in anyway?" : "Check your work once more, then hand it in."}
                    </div>
                  </div>
                  <div className="sq-actions" style={{ marginTop: 0 }}>
                    {askEmpty && <button type="button" className="sq-chip" onClick={() => setAskEmpty(false)}>Keep working</button>}
                    <button type="button" className="sq-btn" onClick={() => submit(askEmpty)} disabled={busy}>
                      <Send className="h-4 w-4" /> {askEmpty ? "Yes, hand it in" : "Hand in homework"}
                    </button>
                  </div>
                </div>
              )}

              {mode === "check" && shown.subId != null && (
                <div className="sq-checkbar hw-submitbar">
                  <div>
                    <div className="sq-checkbar-title">Finish the self-check</div>
                    <div className="sq-muted" style={{ fontSize: 12.5 }}>
                      Score = every task counts the same: picks and numbers right or wrong, practice tasks by the share of checks you ticked.
                    </div>
                  </div>
                  <button type="button" className="sq-btn" onClick={() => finish(shown.subId!, ticks)} disabled={busy}>
                    <Check className="h-4 w-4" /> Finish and get my stars
                  </button>
                </div>
              )}
              {error && <p className="sq-muted" style={{ marginTop: 10, color: "hsl(var(--destructive))" }}>{error}</p>}

              <SourceList sources={H.sources} what="homework" />
            </article>
          )}
        </div>
      </div>
      {final && H && (
        <HomeworkDone
          n={n}
          title={H.title}
          r={final}
          onNext={() => { setFinal(null); setLocation(n < LAST_LEVEL ? `/school/lesson/${n + 1}` : "/school"); }}
          onList={() => { setFinal(null); localStorage.setItem("school-tab", "homework"); setLocation("/school"); }}
          onClose={() => setFinal(null)}
        />
      )}
    </PageLayout>
  );
}

// ── one task ─────────────────────────────────────────────────────────────────
function TaskCard({ i, t, mode, answer, result, solution, ticks, onAnswer, onTick }: {
  i: number; t: HwTask; mode: Mode; answer?: HwAnswer; result?: { correct: boolean }; solution?: HwSolution;
  ticks?: boolean[]; onAnswer: (a: HwAnswer) => void; onTick: (k: number, v: boolean) => void;
}) {
  const [hint, setHint] = useState(false);
  const work = mode === "work";
  const auto = t.type !== "practice";
  const state = !work && auto ? (result?.correct ? " is-right" : " is-wrong") : "";
  const Icon = t.type === "choice" ? CandlestickChart : t.type === "number" ? Calculator : PenLine;
  const say = `Task ${i + 1}. ${t.question} ${(t.options ?? []).map((o, k) => `${LETTERS[k]}: ${o}.`).join(" ")}`;
  return (
    <li className={`hw-task${state}`} style={{ animationDelay: `${i * 60}ms` }}>
      <div className="hw-task-head">
        <span className="hw-task-num">{!work && auto ? (result?.correct ? <Check className="h-4 w-4" /> : <X className="h-4 w-4" />) : i + 1}</span>
        <span className="sq-pill"><Icon className="sq-inline-ic" /> {t.type === "choice" ? "Pick one" : t.type === "number" ? "Work it out" : HW_WHERE[t.where ?? "journal"]}</span>
        <span className={`sq-pill lv-${t.level}`}>{t.level}</span>
        <SpeakButton text={say} />
      </div>
      <div className="sq-question hw-q">{t.question}</div>
      {t.chart && <LessonChart chart={t.chart} reveal={!work ? solution?.reveal ?? null : null} height={560} />}
      {t.table && <DataTable table={t.table} />}
      {t.hint && work && (
        <div className="sq-hint">
          {hint ? <><Lightbulb className="sq-inline-ic" /> {t.hint}</> : <button type="button" onClick={() => setHint(true)}>Need a hint?</button>}
        </div>
      )}

      {t.type === "choice" && (
        <div className="sq-options" role="group" aria-label={`Task ${i + 1} answers`}>
          {(t.options ?? []).map((o, k) => {
            const picked = answer?.choice === k;
            const right = !work && solution?.answer === k;
            const wrong = !work && picked && !right;
            const cls = work ? (picked ? " is-picked" : "") : right ? " is-right" : wrong ? " is-wrong" : " is-dim";
            return (
              <button key={k} type="button" className={`sq-opt${cls}`} disabled={!work} aria-pressed={picked} onClick={() => onAnswer({ choice: k })}>
                <span className="sq-letter">{LETTERS[k]}</span>
                <span>{o}</span>
                {right && <Check className="sq-mark sq-good" />}
                {wrong && <X className="sq-mark" style={{ color: "hsl(var(--destructive))" }} />}
              </button>
            );
          })}
        </div>
      )}

      {t.type === "number" && (
        <div className="hw-numrow">
          <input
            className="hw-input hw-input-num"
            inputMode="decimal"
            value={answer?.value ?? ""}
            readOnly={!work}
            placeholder="your answer"
            aria-label={`Task ${i + 1} answer`}
            onChange={(e) => onAnswer({ value: e.target.value.slice(0, 40) })}
          />
          {t.unit && <span className="hw-unit">{t.unit}</span>}
          {!work && solution?.answer != null && (
            <span className={`hw-truth${result?.correct ? " is-right" : ""}`}>
              Answer: <b>{fmtNum(solution.answer)}</b>{t.unit ? ` ${t.unit}` : ""}
              {solution.tolerance ? ` (± ${fmtNum(solution.tolerance)} accepted)` : ""}
            </span>
          )}
        </div>
      )}

      {t.type === "practice" && (
        <div className="hw-fields">
          {(t.fields ?? []).map((f) => {
            const v = answer?.fields?.[f.key] ?? "";
            const set = (val: string) => onAnswer({ fields: { ...(answer?.fields ?? {}), [f.key]: val.slice(0, 4000) } });
            return (
              <label key={f.key} className={`hw-field is-${f.kind}`}>
                <span className="hw-field-label">{f.label}</span>
                {work ? (
                  f.kind === "long" ? (
                    <textarea className="hw-input" rows={4} value={v} onChange={(e) => set(e.target.value)} />
                  ) : (
                    <input className="hw-input" inputMode={f.kind === "number" ? "decimal" : "text"} value={v} onChange={(e) => set(e.target.value)} />
                  )
                ) : (
                  <div className="hw-given">{v.trim() ? v : <span className="sq-muted">(empty)</span>}</div>
                )}
              </label>
            );
          })}
        </div>
      )}

      {!work && solution && (
        <div className={`sq-explain hw-solution${auto && !result?.correct ? " is-wrong" : ""}`}>
          {auto ? (
            <>
              <span className="sq-explain-head" style={{ color: result?.correct ? "hsl(var(--accent))" : "hsl(var(--destructive))" }}>
                {result?.correct ? "Correct" : t.type === "choice" && solution.answer != null ? `Not quite. The answer is ${LETTERS[solution.answer]}` : "Not quite"}
              </span>
              {solution.explain}
            </>
          ) : (
            <>
              <span className="sq-explain-head">Model answer</span>
              {solution.model}
              {(solution.checklist ?? []).length > 0 && (
                <div className="hw-checklist">
                  <span className="sq-label">{mode === "check" ? "Tick only what your answer really has" : "Your self-check"}</span>
                  {(solution.checklist ?? []).map((c, k) => (
                    <label key={k} className={`hw-check${ticks?.[k] ? " is-on" : ""}`}>
                      <input type="checkbox" checked={!!ticks?.[k]} disabled={mode !== "check"} onChange={(e) => onTick(k, e.target.checked)} />
                      <span className="hw-box" aria-hidden="true">{ticks?.[k] && <Check className="h-3.5 w-3.5" />}</span>
                      <span>{c}</span>
                    </label>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </li>
  );
}

const fmtNum = (x: number) => (Math.abs(x) >= 1000 ? x.toLocaleString("en-US", { maximumFractionDigits: 4 }) : String(+x.toFixed(6)));

/** "Facts checked against" list under a lesson or homework. */
export function SourceList({ sources, what }: { sources?: Source[]; what: string }) {
  if (!sources?.length) return null;
  return (
    <details className="hw-sources">
      <summary><ShieldCheck className="sq-inline-ic" /> Facts in this {what} were checked against {sources.length} source{sources.length > 1 ? "s" : ""}</summary>
      <ul>
        {sources.map((s) => (
          <li key={s.url}>
            <a href={s.url} target="_blank" rel="noopener noreferrer">{s.title} <ExternalLink className="sq-inline-ic" /></a>
          </li>
        ))}
      </ul>
    </details>
  );
}

// ── the "homework done" stamp ────────────────────────────────────────────────
function HomeworkDone({ n, title, r, onNext, onList, onClose }: {
  n: number; title: string; r: HwSelfCheckResult; onNext: () => void; onList: () => void; onClose: () => void;
}) {
  const xp = useCountUp(r.xp, 1000);
  const pct = useCountUp(Math.round(r.score * 100), 900);
  const w = WORLDS[worldOf(n)];
  const nextLevel = n < 100 ? n + 1 : null;
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return createPortal(
    <div className="lc-overlay" role="dialog" aria-modal="true" aria-label={`Homework ${n} done`}
      style={{ ["--wh" as string]: String(w?.hue ?? 39) }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="lc-card">
        {r.stars >= 2 && <Confetti />}
        <div className="lc-rays" aria-hidden="true" />
        <div className="lc-bot"><SeanBot mood={r.stars >= 3 ? "party" : r.stars === 2 ? "happy" : "think"} size={104} /></div>
        <div className="lc-eyebrow">World {worldOf(n)} · {w?.name}</div>
        <div className="hw-stamp" aria-hidden="true"><NotebookPen className="h-5 w-5" /> Homework {n} done</div>
        <div className="lc-name">{title}</div>
        <div className="lc-stars" aria-label={`${r.stars} of 3 stars`}>
          {[1, 2, 3].map((i) => (
            <Star key={i} className={`lc-star${i <= r.stars ? " on" : ""}`} style={{ animationDelay: `${0.55 + i * 0.28}s` }} />
          ))}
        </div>
        <div className="lc-xp">+{xp} <span>{r.first ? "homework XP" : "practice, no XP"}</span></div>
        <div className="lc-small">score {pct}% · 90%+ = 3 stars, 70%+ = 2 · {r.first ? "this first try sets your stars" : "your stars stay from the first try"}</div>
        <div className="lc-actions">
          {nextLevel ? (
            <button type="button" className="sq-btn lc-go" onClick={onNext} autoFocus>Play level {nextLevel} <ArrowRight className="h-4 w-4" /></button>
          ) : (
            <button type="button" className="sq-btn lc-go" onClick={onNext} autoFocus><MapIcon className="h-4 w-4" /> Back to the map</button>
          )}
          <button type="button" className="sq-chip" onClick={onList}><NotebookPen className="h-3.5 w-3.5" /> All homework</button>
          <button type="button" className="sq-chip" onClick={onClose}>See my answers</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

