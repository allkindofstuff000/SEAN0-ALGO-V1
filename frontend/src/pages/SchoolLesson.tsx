import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "wouter";
import { ArrowLeft, ArrowRight, Lock, Clock, Target, ListChecks, AlertTriangle, BookOpen, Star, RotateCcw, Trophy, Headphones, NotebookPen } from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import { SeanBot, type BotMood } from "@/components/school/SeanBot";
import { SchoolHero, RichText } from "@/components/school/SchoolHero";
import { QuizRunner, DataTable, Confetti } from "@/components/school/QuizRunner";
import { LessonChart } from "@/components/school/LessonChart";
import { LevelComplete } from "@/components/school/LevelComplete";
import { LessonPlayer } from "@/components/school/LessonPlayer";
import { SourceList } from "@/pages/SchoolHomework";
import "@/components/school/school.css";
import { SchoolApi, LINES, pick, WORLDS, worldOf, type LessonAward, andList } from "@/lib/school";

export default function SchoolLesson() {
  const params = useParams<{ n: string }>();
  const n = Number(params.n ?? 0);
  const [, setLocation] = useLocation();
  const qc = useQueryClient();
  const [mood, setMood] = useState<BotMood>("idle");
  const [line, setLine] = useState(() => pick(LINES.reading));
  const [checking, setChecking] = useState(false);
  const [mode, setModeState] = useState<"listen" | "read">(() => (localStorage.getItem("school-lesson-mode") === "read" ? "read" : "listen"));
  const setMode = (m: "listen" | "read") => {
    setModeState(m);
    localStorage.setItem("school-lesson-mode", m);
  };
  const [celebrate, setCelebrate] = useState<{ award: LessonAward; pct: number; retry: () => void } | null>(null);
  const shownAward = useRef<number | null>(null);
  const { data: path } = useQuery({ queryKey: ["school-path"], queryFn: () => SchoolApi.path() });
  const checkRef = useRef<HTMLDivElement>(null);
  const { data: st } = useQuery({ queryKey: ["school-state"], queryFn: () => SchoolApi.state(), refetchInterval: 30_000 });
  const { data: L, isLoading, isError } = useQuery({ queryKey: ["school-lesson", n], queryFn: () => SchoolApi.lesson(n), enabled: n > 0 });

  useEffect(() => {
    setChecking(false);
    setCelebrate(null);
    setMood("idle");
    setLine(pick(LINES.reading));
    document.querySelector("main")?.scrollTo({ top: 0 });
  }, [n]);
  useEffect(() => {
    if (L?.status === "locked") {
      setMood("sleep");
      setLine("This door is still locked. Pass the lesson before it first.");
    } else if (L?.status === "open" && (L.hw_needed?.length ?? 0) > 0) {
      setMood("think");
      setLine(`Homework first! Hand in homework ${andList(L.hw_needed!)}, then this level's challenge opens. Reading is allowed meanwhile.`);
    }
  }, [L?.status, L?.hw_needed?.join(",")]);

  const bot = (m: BotMood, l: string) => {
    setMood(m);
    setLine(l);
  };
  const startCheck = () => {
    setChecking(true);
    setMood("think");
    setLine("Level challenge time. 80% opens the next level. No pressure. (Some pressure.)");
    setTimeout(() => checkRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };

  return (
    <PageLayout>
      <div className="sq-page sq-page-lesson">
        <SchoolHero player={st?.player} mood={mood} line={line} botSize={96} totalLessons={st?.path?.total || undefined} />

        <div className="sq-main">
          <div className="sq-controls">
            <Link href="/school" className="sq-chip"><ArrowLeft className="h-3.5 w-3.5" /> World map</Link>
            {L?.prev && <Link href={`/school/lesson/${L.prev}`} className="sq-chip">← Level {L.prev}</Link>}
            {L?.next && L.next <= (L.unlocked_upto ?? 0) && <Link href={`/school/lesson/${L.next}`} className="sq-chip">Level {L.next} →</Link>}
          </div>

          {isLoading ? (
            <div className="sq-card"><div className="sq-empty"><SeanBot mood="think" size={96} /><p>Opening the lesson…</p></div></div>
          ) : isError || !L ? (
            <div className="sq-card"><div className="sq-empty"><SeanBot mood="sad" size={96} /><p>This lesson isn't on the server yet.</p></div></div>
          ) : L.status === "locked" ? (
            <div className="sq-card">
              <div className="sq-empty">
                <Lock className="h-8 w-8" style={{ color: "hsl(var(--muted-foreground))" }} />
                <p><b>Level {L.lesson}: {L.title}</b></p>
                <p>Beat level {L.unlocked_upto} first. Every level opens the next one.</p>
                <Link href={`/school/lesson/${L.unlocked_upto}`} className="sq-btn">Play level {L.unlocked_upto} <ArrowRight className="h-4 w-4" /></Link>
              </div>
            </div>
          ) : (
            <>
              <article className="sq-card sq-lesson-card" style={{ ["--wh" as string]: String(WORLDS[worldOf(L.lesson)]?.hue ?? 39) }}>
                <div className="sq-meta">
                  <span className="sq-pill sq-pill-world">World {L.stage} · {WORLDS[L.stage]?.name ?? L.stage_title}</span>
                  <span className="sq-pill">Level {L.lesson}{L.lesson % 10 === 0 ? " · boss" : ""}</span>
                  <span className="sq-pill"><Clock className="sq-inline-ic" /> {L.minutes} min</span>
                  <span className="sq-diff" title={`Difficulty ${L.difficulty} of 10`}>
                    {Array.from({ length: 10 }, (_, i) => <i key={i} className={i < L.difficulty ? "on" : ""} />)}
                  </span>
                  {L.status === "passed" && (
                    <span className="sq-pill lv-easy">
                      passed {[1, 2, 3].map((i) => <Star key={i} className={`sq-inline-ic sq-star${i <= L.progress.stars ? " on" : ""}`} />)}
                    </span>
                  )}
                </div>
                <div className="lp-mode" role="tablist" aria-label="How to learn this level">
                  <button type="button" role="tab" aria-selected={mode === "listen"} className={`lp-mode-btn${mode === "listen" ? " is-on" : ""}`} onClick={() => setMode("listen")}>
                    <Headphones className="h-4 w-4" /> Listen with SEAN
                  </button>
                  <button type="button" role="tab" aria-selected={mode === "read"} className={`lp-mode-btn${mode === "read" ? " is-on" : ""}`} onClick={() => setMode("read")}>
                    <BookOpen className="h-4 w-4" /> Read it myself
                  </button>
                </div>
                {mode === "listen" ? (
                  <LessonPlayer key={L.lesson} lesson={L} onStartCheck={startCheck} onBot={bot} active={!checking && !celebrate} />
                ) : (<>
                <h1 className="sq-lesson-title">{L.title}</h1>
                <div className="sq-goal"><Target className="sq-inline-ic" /> {L.goal}</div>
                {L.intro && <p className="sq-p sq-intro">{L.intro}</p>}

                {(L.sections ?? []).map((s, i) => (
                  <section className="sq-section" key={i}>
                    <h2>{s.title}</h2>
                    <RichText text={s.text} />
                  </section>
                ))}

                {L.example && (
                  <section className="sq-section sq-example">
                    <h2>{L.example.title}</h2>
                    {L.example.text && <p className="sq-p">{L.example.text}</p>}
                    {L.example.chart && <LessonChart chart={L.example.chart} height={340} />}
                    {L.example.table && <DataTable table={L.example.table} />}
                    <ol className="sq-steps">
                      {L.example.steps.map((s, i) => <li key={i}>{s}</li>)}
                    </ol>
                  </section>
                )}

                <div className="sq-twocol">
                  {(L.rules ?? []).length > 0 && (
                    <section className="sq-box">
                      <h3><ListChecks className="sq-inline-ic" /> Rules to remember</h3>
                      <ul className="sq-ul">{L.rules!.map((r, i) => <li key={i}>{r}</li>)}</ul>
                    </section>
                  )}
                  {(L.mistakes ?? []).length > 0 && (
                    <section className="sq-box">
                      <h3><AlertTriangle className="sq-inline-ic" /> Common mistakes</h3>
                      <ul className="sq-ul">{L.mistakes!.map((r, i) => <li key={i}>{r}</li>)}</ul>
                    </section>
                  )}
                </div>

                {(L.words ?? []).length > 0 && (
                  <section className="sq-box">
                    <h3><BookOpen className="sq-inline-ic" /> New words</h3>
                    <dl className="sq-words">
                      {L.words!.map((w, i) => (
                        <div key={i}><dt>{w.word}</dt><dd>{w.means}</dd></div>
                      ))}
                    </dl>
                  </section>
                )}

                {L.one_line && <div className="sq-oneline"><span className="sq-label">In one line</span>{L.one_line}</div>}
                </>)}

                {(() => {
                  const pl = path?.stages.flatMap((s) => s.lessons).find((x) => x.lesson === L.lesson);
                  if (!pl?.hw || pl.hw === "none") return null;
                  const open = pl.hw !== "locked";
                  return (
                    <div className={`hw-lessonbar is-${pl.hw}`}>
                      <NotebookPen className="h-5 w-5" />
                      <div style={{ minWidth: 0 }}>
                        <div className="sq-checkbar-title">Homework {L.lesson}</div>
                        <div className="sq-muted" style={{ fontSize: 12.5 }}>
                          {pl.hw === "locked" ? "Opens when you beat this level. Practice on your own chart, with a model answer."
                            : pl.hw === "done" ? `Done · ${pl.hw_stars ?? 0} of 3 stars. Open it to see your answers and any teacher feedback.`
                            : pl.hw === "submitted" ? "Handed in. Finish your self-check to get your stars."
                            : "Open now: real-chart tasks and practice on your own TradingView."}
                        </div>
                      </div>
                      {open && (
                        <Link href={`/school/homework/${L.lesson}`} className="sq-chip">
                          {pl.hw === "done" ? "View" : pl.hw === "submitted" ? "Finish it" : "Do the homework"} <ArrowRight className="h-3.5 w-3.5" />
                        </Link>
                      )}
                    </div>
                  );
                })()}

                <SourceList sources={L.sources} what="lesson" />

                {!checking && L.status !== "passed" && (L.hw_needed?.length ?? 0) > 0 && (
                  <div className="sq-checkbar hw-gate">
                    <div>
                      <div className="sq-checkbar-title"><Lock className="sq-inline-ic" /> Homework first</div>
                      <div className="sq-muted" style={{ fontSize: 12.5 }}>
                        Hand in homework {andList(L.hw_needed!)} to open the level {L.lesson} challenge. You can still read and
                        listen to this lesson now.
                      </div>
                    </div>
                    <Link href={`/school/homework/${L.hw_needed![0]}`} className="sq-btn">
                      <NotebookPen className="h-4 w-4" /> Do homework {L.hw_needed![0]}
                    </Link>
                  </div>
                )}
                {!checking && !(L.status !== "passed" && (L.hw_needed?.length ?? 0) > 0) && (
                  <div className="sq-checkbar">
                    <div>
                      <div className="sq-checkbar-title">Level {L.lesson} challenge · {L.progress.total} questions</div>
                      <div className="sq-muted" style={{ fontSize: 12.5 }}>
                        {L.progress.answered
                          ? `${L.progress.answered}/${L.progress.total} answered · ${Math.round(L.progress.pct * 100)}% right now · need 80%`
                          : "Get 80% or more to beat this level and unlock the next one. Wrong ones can be retried."}
                      </div>
                    </div>
                    <button type="button" className="sq-btn" onClick={startCheck}>
                      {L.status === "passed" ? "Play the challenge again" : L.progress.answered ? "Continue the challenge" : "Start the level challenge"}
                      <ArrowRight className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </article>

              {checking && (
                <div ref={checkRef} className="sq-checkzone">
                  <QuizRunner
                    source={{ kind: "check", lesson: L.lesson }}
                    onBot={bot}
                    renderDone={({ progress, award, retry }) => {
                      const passed = progress?.passed || Boolean(award);
                      const pct = Math.round((progress?.pct ?? 0) * 100);
                      const stars = award?.stars ?? progress?.stars ?? 0;
                      const next = award?.next_lesson ?? L.next;
                      if (award && shownAward.current !== award.lesson) {
                        shownAward.current = award.lesson;
                        setTimeout(() => setCelebrate({ award, pct, retry }), 0);
                      }
                      return (
                        <div className="sq-card sq-result">
                          {award && <Confetti />}
                          <SeanBot mood={passed ? "party" : "think"} size={110} />
                          {passed ? (
                            <>
                              <div className="sq-result-title"><Trophy className="sq-inline-ic sq-gold" /> Level {L.lesson} complete!</div>
                              <div className="sq-stars sq-stars-big">
                                {[1, 2, 3].map((i) => <Star key={i} className={`h-7 w-7${i <= stars ? " on" : ""}`} />)}
                              </div>
                              <p className="sq-muted">
                                {pct}% right{award ? ` · +${award.bonus_xp} bonus XP` : ""}. Stars come from your FIRST try:
                                95%+ = 3 stars, 80%+ = 2, otherwise 1.
                              </p>
                              <div className="sq-actions" style={{ justifyContent: "center" }}>
                                {next ? (
                                  <button type="button" className="sq-btn" onClick={() => { qc.invalidateQueries({ queryKey: ["school-path"] }); setLocation(`/school/lesson/${next}`); }}>
                                    Play level {next} <ArrowRight className="h-4 w-4" />
                                  </button>
                                ) : (
                                  <Link href="/school" className="sq-btn">Back to the map <ArrowRight className="h-4 w-4" /></Link>
                                )}
                                <button type="button" className="sq-chip" onClick={retry}><RotateCcw className="h-3.5 w-3.5" /> Practise again</button>
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="sq-result-title">{pct}% right · you need 80%</div>
                              <p className="sq-muted">
                                {progress ? `${progress.correct} of ${progress.total} right.` : ""} Read the explanations, look at the lesson
                                again if you want, then retry the ones you missed. Only the misses come back.
                              </p>
                              <div className="sq-actions" style={{ justifyContent: "center" }}>
                                <button type="button" className="sq-btn" onClick={retry}><RotateCcw className="h-4 w-4" /> Retry the misses</button>
                                <button type="button" className="sq-chip" onClick={() => { setChecking(false); document.querySelector("main")?.scrollTo({ top: 0, behavior: "smooth" }); }}>
                                  Read the lesson again
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    }}
                  />
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {celebrate && L && (
        <LevelComplete
          award={celebrate.award}
          title={L.title}
          pct={celebrate.pct}
          nextTitle={celebrate.award.next_lesson
            ? path?.stages.flatMap((s) => s.lessons).find((x) => x.lesson === celebrate.award.next_lesson)?.title
            : null}
          onNext={() => {
            const nx = celebrate.award.next_lesson;
            setCelebrate(null);
            qc.invalidateQueries({ queryKey: ["school-path"] });
            if (nx) setLocation(`/school/lesson/${nx}`);
          }}
          onMap={() => { setCelebrate(null); setLocation("/school"); }}
          homework={(() => { const h = path?.stages.flatMap((s) => s.lessons).find((x) => x.lesson === L.lesson)?.hw; return !!h && h !== "none"; })()}
          onHomework={() => { setCelebrate(null); qc.invalidateQueries({ queryKey: ["school-path"] }); setLocation(`/school/homework/${L.lesson}`); }}
          onRetry={() => { const r = celebrate.retry; setCelebrate(null); r(); }}
          onClose={() => setCelebrate(null)}
        />
      )}
    </PageLayout>
  );
}
