// One level of the course (/school/lesson/N). Layout from the owner's Replit mock-up (LessonView, 2026-12-14):
// SEAN hero with the real player stats, World map / previous level pills, the lesson card (Listen with SEAN = the
// recorded narrator, or Read it myself), homework row, fact-check sources and the level challenge (the real lesson
// check, QuizRunner). Content is the real course from the server, never Replit's sample lessons.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "wouter";
import { AnimatePresence, motion } from "framer-motion";
import { clsx } from "clsx";
import {
  AlertTriangle, ArrowLeft, ArrowRight, BookOpen, CalendarCheck, Check, ChevronLeft, ChevronRight, Flame, Headphones,
  ListChecks, Lock, NotebookPen, RotateCcw, ShieldCheck, Star, Target, Trophy, X, Search, Clapperboard,
} from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import { SeanBot, type BotMood } from "@/components/school/SeanBot";
import { RichText } from "@/components/school/SchoolHero";
import { QuizRunner, DataTable, Confetti } from "@/components/school/QuizRunner";
import { LessonChart } from "@/components/school/LessonChart";
import { LevelComplete } from "@/components/school/LevelComplete";
import { LessonPlayer } from "@/components/school/LessonPlayer";
import { GuessBox, AsideBox, TeachVote } from "@/components/school/TeachParts";
import { BRIEF_LABEL } from "@/lib/lessonScript";
import { sfx, beep, loadPrefs } from "@/lib/speech";
import "@/components/school/school.css";
import { SchoolApi, LINES, pick, WORLDS, worldOf, type LessonAward, type LessonContent, type SchoolPlayer, andList } from "@/lib/school";

export default function SchoolLesson() {
  const params = useParams<{ n: string }>();
  const n = Number(params.n ?? 0);
  const [, setLocation] = useLocation();
  const qc = useQueryClient();
  const [mood, setMood] = useState<BotMood>("idle");
  const [line, setLine] = useState(() => pick(LINES.reading));
  const [checking, setChecking] = useState(false);
  const [ready, setReady] = useState(false);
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
    setReady(false);
    setMood("idle");
    setLine(mode === "listen" ? "Press play and I'll walk you through it. Words light up as I say them." : pick(LINES.reading));
    document.querySelector("main")?.scrollTo({ top: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  const onReady = () => {
    setReady(true);
    bot("party", "Nice work! You're ready for the challenge.");
  };

  const player = path?.player ?? st?.player;
  const total = path?.total || st?.path?.total || 130;
  const passed = path?.passed ?? st?.path?.passed ?? player?.lessons_passed ?? 0;
  const pl = L ? path?.stages.flatMap((s) => s.lessons).find((x) => x.lesson === L.lesson) : undefined;
  const hwGate = !!L && L.status !== "passed" && (L.hw_needed?.length ?? 0) > 0;

  return (
    <PageLayout>
      <div className="max-w-[1100px] mx-auto px-4 md:px-6 py-5 space-y-4">
        <Hero mood={mood} line={line} level={L?.lesson ?? n} total={total} passed={passed} player={player} />

        {/* Nav */}
        <div className="flex items-center gap-2">
          <PillLink href="/school"><ArrowLeft className="h-3.5 w-3.5" /> World map</PillLink>
          {L?.prev && <PillLink href={`/school/lesson/${L.prev}`}><ChevronLeft className="h-3.5 w-3.5" /> Level {L.prev}</PillLink>}
          {L?.next && L.next <= (L.unlocked_upto ?? 0) && (
            <PillLink href={`/school/lesson/${L.next}`}>Level {L.next} <ChevronRight className="h-3.5 w-3.5" /></PillLink>
          )}
        </div>

        {isLoading ? (
          <Empty><SeanBot mood="think" size={96} /><p className="text-sm text-muted-foreground">Opening the lesson…</p></Empty>
        ) : isError || !L ? (
          <Empty>
            <SeanBot mood="sad" size={96} />
            <p className="text-sm text-muted-foreground">This level isn't on the server yet.</p>
            <BackToMap />
          </Empty>
        ) : L.status === "locked" ? (
          <Empty>
            <Lock className="h-8 w-8 text-muted-foreground" />
            <p className="text-sm text-foreground font-semibold">Level {L.lesson}: {L.title}</p>
            <p className="text-sm text-muted-foreground">Level {L.lesson} is locked. Beat level {L.unlocked_upto} first; every level opens the next one.</p>
            <div className="flex items-center justify-center gap-2">
              <Link href={`/school/lesson/${L.unlocked_upto}`}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#F7A600] text-black text-xs font-semibold">
                Play level {L.unlocked_upto} <ArrowRight className="h-3.5 w-3.5" />
              </Link>
              <BackToMap ghost />
            </div>
          </Empty>
        ) : (
          <>
            {/* Lesson card */}
            <section className="rounded-2xl border border-white/[0.08] bg-[#151922] p-4 md:p-5 space-y-4"
              style={{ ["--wh" as string]: String(WORLDS[worldOf(L.lesson)]?.hue ?? 39) }}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono font-semibold uppercase tracking-wider">
                  <span className="px-2 py-1 rounded-md bg-[#F7A600]/15 text-[#F7A600]">
                    World {L.stage} · {WORLDS[L.stage]?.name ?? L.stage_title}
                  </span>
                  <span className="px-2 py-1 rounded-md bg-white/[0.06] text-foreground/80">
                    Level {L.lesson}{L.lesson % 10 === 0 ? " · boss" : ""}
                  </span>
                  <span className="px-2 py-1 rounded-md bg-white/[0.06] text-foreground/80">{L.minutes} min</span>
                  {L.teach && (
                    <span className="px-2 py-1 rounded-md bg-[#5B8DEF]/15 text-[#8FB2FF]"
                      title="Levels 15-20 are taught as a story, 21-25 as detective cases. Rate each one at the end.">
                      {L.teach.name}
                    </span>
                  )}
                  {L.status === "passed" && (
                    <span className="inline-flex items-center gap-0.5 px-2 py-1 rounded-md bg-white/[0.06]" title={`${L.progress.stars} of 3 stars`}>
                      {[0, 1, 2].map((i) => (
                        <Star key={i} className={clsx("h-3 w-3", i < L.progress.stars ? "fill-[#FFD166] text-[#FFD166]" : "text-white/20")} />
                      ))}
                    </span>
                  )}
                </div>
                <div className="flex rounded-xl bg-black/30 border border-white/[0.06] p-1" role="tablist" aria-label="How to learn this level">
                  {([["listen", "Listen with SEAN", Headphones], ["read", "Read it myself", BookOpen]] as const).map(([id, label, Icon]) => (
                    <button key={id} type="button" role="tab" aria-selected={mode === id} onClick={() => setMode(id)}
                      className={clsx("relative inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors",
                        mode === id ? "text-[#F7A600]" : "text-muted-foreground hover:text-foreground")}>
                      {mode === id && (
                        <motion.span layoutId="lesson-mode" className="absolute inset-0 rounded-lg bg-[#F7A600]/10 border border-[#F7A600]/30" />
                      )}
                      <Icon className="relative h-3.5 w-3.5" />
                      <span className="relative">{label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {mode === "listen" ? (
                <LessonPlayer key={L.lesson} lesson={L} onStartCheck={startCheck} onBot={bot} onDone={onReady}
                  active={!checking && !celebrate} />
              ) : (
                <ReadView L={L} done={ready} onDone={onReady} />
              )}

              {/* Homework */}
              {pl?.hw && pl.hw !== "none" && (
                <div className="flex items-start gap-3 rounded-xl border border-white/[0.06] bg-black/20 px-4 py-3">
                  <NotebookPen className="h-5 w-5 text-[#F7A600] shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                      Homework {L.lesson}
                      {pl.hw === "locked" && <Lock className="h-3 w-3 text-muted-foreground" />}
                      {pl.hw === "done" && (
                        <span className="inline-flex items-center gap-0.5">
                          {[0, 1, 2].map((i) => (
                            <Star key={i} className={clsx("h-3 w-3", i < (pl.hw_stars ?? 0) ? "fill-[#FFD166] text-[#FFD166]" : "text-white/20")} />
                          ))}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {pl.hw === "locked" ? "Opens when you beat this level. Practice on your own chart, with a model answer."
                        : pl.hw === "done" ? `Done · ${pl.hw_stars ?? 0} of 3 stars. Open it to see your answers and any teacher feedback.`
                        : pl.hw === "submitted" ? "Handed in. Finish your self-check to get your stars."
                        : "Open now: real-chart tasks and practice on your own TradingView."}
                    </div>
                  </div>
                  {pl.hw !== "locked" && (
                    <Link href={`/school/homework/${L.lesson}`}
                      className="shrink-0 inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full border border-[#F7A600]/40 text-[11px] font-semibold text-[#F7A600] hover:bg-[#F7A600]/10">
                      {pl.hw === "done" ? "View" : pl.hw === "submitted" ? "Finish it" : "Do the homework"} <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  )}
                </div>
              )}

              {/* Sources */}
              {(L.sources?.length ?? 0) > 0 && (
                <details className="group text-xs">
                  <summary className="list-none cursor-pointer inline-flex items-center gap-1.5 font-semibold text-muted-foreground hover:text-foreground">
                    <ShieldCheck className="h-3.5 w-3.5" /> Facts in this lesson were checked against {L.sources!.length}{" "}
                    {L.sources!.length === 1 ? "source" : "sources"}
                    <ChevronRight className="h-3 w-3 transition-transform group-open:rotate-90" />
                  </summary>
                  <ul className="mt-2 pl-5 space-y-1 list-disc text-muted-foreground">
                    {L.sources!.map((s) => (
                      <li key={s.url}>
                        <a href={s.url} target="_blank" rel="noopener noreferrer" className="hover:text-foreground underline-offset-2 hover:underline">
                          {s.title}
                        </a>
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              {/* Challenge (or the homework-first gate) */}
              {!checking && hwGate && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-dashed border-white/[0.15] bg-white/[0.02] px-4 py-3.5">
                  <div>
                    <div className="flex items-center gap-1.5 text-sm font-bold text-foreground"><Lock className="h-3.5 w-3.5" /> Homework first</div>
                    <div className="text-xs text-muted-foreground">
                      Hand in homework {andList(L.hw_needed!)} to open the level {L.lesson} challenge. You can still read and listen to this lesson now.
                    </div>
                  </div>
                  <Link href={`/school/homework/${L.hw_needed![0]}`}
                    className="shrink-0 inline-flex items-center justify-center gap-2 h-10 px-5 rounded-lg bg-[#F7A600] text-black text-sm font-bold uppercase tracking-wide">
                    <NotebookPen className="h-4 w-4" /> Do homework {L.hw_needed![0]}
                  </Link>
                </div>
              )}
              {!checking && !hwGate && (
                <motion.div
                  animate={ready ? { boxShadow: ["0 0 0 0 rgba(247,166,0,0.0)", "0 0 0 6px rgba(247,166,0,0.12)", "0 0 0 0 rgba(247,166,0,0.0)"] } : {}}
                  transition={{ duration: 2, repeat: Infinity }}
                  className={clsx("flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-dashed px-4 py-3.5",
                    ready ? "border-[#F7A600] bg-[#F7A600]/[0.08]" : "border-[#F7A600]/40 bg-[#F7A600]/[0.03]")}>
                  <div>
                    <div className="text-sm font-bold text-foreground">Level {L.lesson} challenge · {L.progress.total} questions</div>
                    <div className="text-xs text-muted-foreground">
                      {L.progress.answered
                        ? `${L.progress.answered}/${L.progress.total} answered · ${Math.round(L.progress.pct * 100)}% right now · need 80%`
                        : "Get 80% or more to beat this level and unlock the next one. Score 95%+ on the first try for all 3 stars."}
                    </div>
                  </div>
                  <motion.button type="button" onClick={startCheck} whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }}
                    className="shrink-0 inline-flex items-center justify-center gap-2 h-10 px-5 rounded-lg bg-[#F7A600] text-black text-sm font-bold uppercase tracking-wide cursor-pointer">
                    {L.status === "passed" ? "Play the challenge again" : L.progress.answered ? "Continue the challenge" : "Start the level challenge"}
                    <ArrowRight className="h-4 w-4" />
                  </motion.button>
                </motion.div>
              )}
            </section>

            {checking && (
              <div ref={checkRef} className="scroll-mt-4">
                <QuizRunner
                  source={{ kind: "check", lesson: L.lesson }}
                  onBot={bot}
                  renderDone={({ progress, award, retry }) => {
                    const won = progress?.passed || Boolean(award);
                    const pct = Math.round((progress?.pct ?? 0) * 100);
                    const stars = award?.stars ?? progress?.stars ?? 0;
                    const next = award?.next_lesson ?? L.next;
                    if (award && shownAward.current !== award.lesson) {
                      shownAward.current = award.lesson;
                      setTimeout(() => setCelebrate({ award, pct, retry }), 0);
                    }
                    return (
                      <div className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#151922] p-6 flex flex-col items-center text-center gap-3">
                        {award && <Confetti />}
                        <SeanBot mood={won ? "party" : "think"} size={104} />
                        {won ? (
                          <>
                            <div className="inline-flex items-center gap-2 text-lg font-bold text-foreground">
                              <Trophy className="h-5 w-5 text-[#F7A600]" /> Level {L.lesson} cleared!
                            </div>
                            <div className="flex items-center gap-1">
                              {[0, 1, 2].map((i) => (
                                <Star key={i} className={clsx("h-7 w-7", i < stars ? "fill-[#FFD166] text-[#FFD166]" : "text-white/20")} />
                              ))}
                            </div>
                            <p className="text-xs text-muted-foreground max-w-md">
                              {pct}% right{award ? ` · +${award.bonus_xp} bonus XP` : ""}. Stars come from your FIRST try: 95%+ = 3 stars,
                              80%+ = 2, otherwise 1.
                            </p>
                            <div className="flex flex-wrap items-center justify-center gap-2">
                              {next ? (
                                <button type="button" onClick={() => { qc.invalidateQueries({ queryKey: ["school-path"] }); setLocation(`/school/lesson/${next}`); }}
                                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#F7A600] text-black text-xs font-bold cursor-pointer">
                                  Next: Level {next} <ArrowRight className="h-3.5 w-3.5" />
                                </button>
                              ) : (
                                <BackToMap />
                              )}
                              <button type="button" onClick={retry}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-white/[0.1] text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer">
                                <RotateCcw className="h-3.5 w-3.5" /> Practise again
                              </button>
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="text-lg font-bold text-foreground">Not yet · {pct}% right, you need 80%</div>
                            <p className="text-xs text-muted-foreground max-w-md">
                              {progress ? `${progress.correct} of ${progress.total} right. ` : ""}Read the explanations, look at the lesson again
                              if you want, then retry the ones you missed. Only the misses come back.
                            </p>
                            <div className="flex flex-wrap items-center justify-center gap-2">
                              <button type="button" onClick={retry}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#F7A600] text-black text-xs font-bold cursor-pointer">
                                <RotateCcw className="h-3.5 w-3.5" /> Retry the misses
                              </button>
                              <button type="button"
                                onClick={() => { setChecking(false); document.querySelector("main")?.scrollTo({ top: 0, behavior: "smooth" }); }}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-white/[0.1] text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer">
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
          homework={!!pl?.hw && pl.hw !== "none"}
          onHomework={() => { setCelebrate(null); qc.invalidateQueries({ queryKey: ["school-path"] }); setLocation(`/school/homework/${L.lesson}`); }}
          onRetry={() => { const r = celebrate.retry; setCelebrate(null); r(); }}
          onClose={() => setCelebrate(null)}
        />
      )}
    </PageLayout>
  );
}

// ── hero: SEAN + speech bubble + level ring + rank + stats (real player data) ──────────────────────────────────────
function Hero({ mood, line, level, total, passed, player }: {
  mood: BotMood; line: string; level: number; total: number; passed: number; player?: SchoolPlayer;
}) {
  const w = worldOf(level);
  const xpPct = player && player.level_need > 0 ? Math.min(100, (player.level_xp / player.level_need) * 100) : 100;
  const acc = player?.accuracy == null ? null : Math.round(player.accuracy * 100);
  return (
    <section className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-gradient-to-br from-[#2a2414] via-[#161a23] to-[#131722] p-4 md:p-5">
      <motion.div className="pointer-events-none absolute -top-16 -left-10 h-48 w-48 rounded-full bg-[#F7A600]/10 blur-3xl"
        animate={{ opacity: [0.4, 0.8, 0.4] }} transition={{ duration: 4, repeat: Infinity }} />
      <div className="relative flex flex-col lg:flex-row gap-4 lg:items-center">
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <motion.div animate={{ y: [0, -4, 0] }} transition={{ duration: 2.4, repeat: Infinity }} className="shrink-0">
            <SeanBot mood={mood} size={72} />
          </motion.div>
          <AnimatePresence mode="wait">
            <motion.div key={line} initial={{ opacity: 0, x: -6, scale: 0.97 }} animate={{ opacity: 1, x: 0, scale: 1 }} exit={{ opacity: 0 }}
              className="relative rounded-xl bg-white/[0.06] border border-white/[0.08] px-3.5 py-2.5 max-w-sm" role="status">
              <span className="absolute -left-1.5 top-5 h-3 w-3 rotate-45 bg-[#1f222b] border-l border-b border-white/[0.08]" />
              <div className="text-[10px] font-mono font-bold tracking-wider text-[#F7A600]">SEAN BOT</div>
              <div className="text-sm text-foreground leading-snug">{line}</div>
            </motion.div>
          </AnimatePresence>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-[auto_1fr] gap-2 lg:w-[440px] shrink-0">
          <div className="col-span-1 flex items-center gap-3 rounded-xl border border-[#F7A600]/40 bg-[#F7A600]/[0.06] px-3 py-2">
            <LevelRing level={level} total={total} />
            <div className="min-w-0">
              <div className="text-[9px] font-mono uppercase tracking-wider text-muted-foreground">World {w}</div>
              <div className="text-sm font-semibold text-foreground leading-tight">{WORLDS[w]?.name ?? ""}</div>
            </div>
          </div>
          <div className="col-span-1 min-w-0 rounded-xl border border-white/[0.08] bg-black/20 px-3 py-2" title={player ? `Next rank: ${player.next_title}` : undefined}>
            <div className="flex items-baseline gap-2 min-w-0">
              <span className="text-[9px] font-mono uppercase tracking-wider text-muted-foreground">Rank</span>
              <span className="text-xl font-bold text-[#F7A600] leading-none" style={{ lineHeight: 1 }}>{player?.level ?? "—"}</span>
              <span className="text-xs font-semibold text-foreground truncate">{player?.title ?? ""}</span>
            </div>
            <div className="mt-1.5 h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
              <motion.div className="h-full rounded-full bg-gradient-to-r from-[#F7A600] to-[#FFD166]"
                initial={{ width: 0 }} animate={{ width: `${player ? xpPct : 0}%` }} transition={{ duration: 1 }} />
            </div>
            <div className="mt-1 text-[10px] font-mono text-muted-foreground truncate">
              {player ? `${player.level_xp} / ${player.level_need} XP · ${player.xp.toLocaleString()} total` : "…"}
            </div>
          </div>
          <div className="col-span-2 grid grid-cols-5 gap-2">
            <StatChip icon={<Trophy className="h-3.5 w-3.5 text-[#F7A600]" />} value={`${passed}`} sub={`/${total}`} label="Beaten" />
            <StatChip icon={<Star className="h-3.5 w-3.5 text-[#FFD166]" />} value={`${player?.stars ?? 0}`} label="Stars" />
            <StatChip icon={<Flame className="h-3.5 w-3.5 text-[#FF7A45]" />} value={`${player?.combo ?? 0}`} label="Combo" />
            <StatChip icon={<CalendarCheck className="h-3.5 w-3.5 text-[#F7A600]" />} value={`${player?.day_streak ?? 0}d`} label="Streak" />
            <StatChip icon={<Target className="h-3.5 w-3.5 text-[#0ECB81]" />} value={acc == null ? "—" : `${acc}%`} label="Accuracy" />
          </div>
        </div>
      </div>
    </section>
  );
}

function LevelRing({ level, total }: { level: number; total: number }) {
  const R = 20;
  const C = 2 * Math.PI * R;
  return (
    <div className="relative h-12 w-12 shrink-0">
      <svg viewBox="0 0 48 48" className="h-12 w-12 -rotate-90">
        <circle cx={24} cy={24} r={R} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth={3} />
        <motion.circle cx={24} cy={24} r={R} fill="none" stroke="#F7A600" strokeWidth={3} strokeLinecap="round" strokeDasharray={C}
          initial={{ strokeDashoffset: C }} animate={{ strokeDashoffset: C - (Math.min(level, total) / total) * C }} transition={{ duration: 1 }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center leading-none">
        <span className="text-[7px] font-mono text-muted-foreground">LEVEL</span>
        <span className="text-base font-bold text-[#F7A600]">{level}</span>
      </div>
    </div>
  );
}

function StatChip({ icon, value, sub, label }: { icon: ReactNode; value: string; sub?: string; label: string }) {
  return (
    <div className="rounded-xl border border-white/[0.08] bg-black/20 px-2 py-1.5 text-center min-w-0">
      <div className="flex items-center justify-center gap-1 font-mono tabular-nums text-sm font-bold text-foreground">
        {icon}
        {value}
        {sub && <span className="text-[10px] font-normal text-muted-foreground">{sub}</span>}
      </div>
      <div className="text-[9px] font-mono uppercase tracking-wider text-muted-foreground truncate">{label}</div>
    </div>
  );
}

function PillLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href}
      className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full border border-white/[0.1] bg-white/[0.03] text-[11px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground hover:bg-white/[0.06] cursor-pointer">
      {children}
    </Link>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="py-24 flex flex-col items-center text-center gap-3">{children}</div>;
}

function BackToMap({ ghost }: { ghost?: boolean }) {
  return (
    <Link href="/school"
      className={ghost
        ? "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-white/[0.1] text-xs font-medium text-muted-foreground hover:text-foreground"
        : "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#F7A600] text-black text-xs font-semibold"}>
      Back to the world map
    </Link>
  );
}

// ── Read it myself: the goal, then every part as a numbered card ───────────────────────────────────────────────────
/** Read mode of a Story / Case level: the same scenes as Listen mode, with the guesses to tap. */
function TeachRead({ L }: { L: LessonContent }) {
  const T = L.teach!;
  const [picks, setPicks] = useState<Record<number, number>>({});
  const choose = (i: number, x: number) => {
    if (picks[i] !== undefined) return;
    setPicks((p) => ({ ...p, [i]: x }));
    const ans = T.scenes[i].guess?.answer;
    const prefs = loadPrefs();
    if (ans == null) {
      if (prefs.beeps) beep("ding");
    } else if (prefs.sfx) sfx(x === ans ? "right" : "wrong");
  };
  return (
    <>
      <div className="flex gap-2.5 rounded-lg border border-[#5B8DEF]/35 bg-[#5B8DEF]/[0.07] px-3.5 py-3 text-sm text-foreground/85">
        {T.style === "case" ? <Search className="h-4 w-4 text-[#8FB2FF] shrink-0 mt-0.5" /> : <Clapperboard className="h-4 w-4 text-[#8FB2FF] shrink-0 mt-0.5" />}
        {T.style === "case"
          ? "This level is a detective case. Guess first, then read on to find out why."
          : "This level is taught as a story. Watch what happens to Rafi, and learn it with him."}
      </div>
      {T.scenes.map((sc, i) => {
        const shown = !sc.guess || picks[i] !== undefined;
        return (
          <div key={i} className="rounded-xl border border-white/[0.06] bg-[#0D1017] p-4 md:p-5 space-y-3">
            <div className="flex items-center gap-2">
              <span className="h-6 w-6 rounded-full bg-[#F7A600]/15 text-[#F7A600] text-[11px] font-bold flex items-center justify-center">{i + 1}</span>
              <h3 className="text-sm font-semibold text-foreground">
                <span className="text-muted-foreground">{sc.label} · </span>{sc.title}
              </h3>
            </div>
            {sc.chart && (
              <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-3">
                <LessonChart chart={sc.chart} reveal={shown ? sc.chart.reveal ?? null : null} height={680} />
              </div>
            )}
            <RichText text={sc.text} />
            {sc.aside && <AsideBox title={sc.aside.title}><RichText text={sc.aside.text} /></AsideBox>}
            {sc.guess && (
              <GuessBox ask={sc.guess.ask} options={sc.guess.options} answer={sc.guess.answer} picked={picks[i]} onChoose={(x) => choose(i, x)}>
                {picks[i] !== undefined && (
                  <div className="border-l-2 border-[#F7A600]/50 pl-3"><RichText text={sc.guess.after} /></div>
                )}
              </GuessBox>
            )}
          </div>
        );
      })}
    </>
  );
}

function ReadView({ L, done, onDone }: { L: LessonContent; done: boolean; onDone: () => void }) {
  const parts: { title: string; body: ReactNode }[] = [];
  if (L.intro) parts.push({ title: "Start", body: <RichText text={L.intro} /> });
  (L.sections ?? []).forEach((s) => parts.push({ title: s.title, body: <RichText text={s.text} /> }));
  if (L.example) {
    parts.push({
      title: L.example.title || "Real example",
      body: (
        <>
          {L.example.text && <RichText text={L.example.text} />}
          {(L.example.chart || L.example.table) && (
            <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-3">
              {L.example.chart && <LessonChart chart={L.example.chart} height={680} />}
              {L.example.table && <DataTable table={L.example.table} />}
            </div>
          )}
          <ol className="space-y-1.5">
            {L.example.steps.map((s, i) => (
              <li key={i} className="flex items-start gap-2.5 text-[15px] leading-relaxed text-foreground/85">
                <span className="h-5 w-5 mt-0.5 shrink-0 rounded-full bg-[#F7A600]/15 text-[#F7A600] text-[11px] font-bold flex items-center justify-center">{i + 1}</span>
                <span>{s}</span>
              </li>
            ))}
          </ol>
        </>
      ),
    });
  }
  const list = (items: string[], icon: ReactNode) => (
    <ul className="space-y-1.5">
      {items.map((r, i) => (
        <li key={i} className="flex items-start gap-2.5 text-[15px] leading-relaxed text-foreground/85">{icon}<span>{r}</span></li>
      ))}
    </ul>
  );
  if (L.rules?.length) parts.push({ title: "Rules to remember", body: list(L.rules, <Check className="h-4 w-4 mt-1 shrink-0 text-[#0ECB81]" />) });
  if (L.mistakes?.length) parts.push({ title: "Common mistakes", body: list(L.mistakes, <X className="h-4 w-4 mt-1 shrink-0 text-[#F6465D]" />) });
  if (L.words?.length) {
    parts.push({
      title: "New words",
      body: (
        <dl className="grid sm:grid-cols-2 gap-2">
          {L.words.map((w, i) => (
            <div key={i} className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2">
              <dt className="text-sm font-bold text-[#F7A600]">{w.word}</dt>
              <dd className="text-[13.5px] text-foreground/85">{w.means}</dd>
            </div>
          ))}
        </dl>
      ),
    });
  }
  // a Story / Case level shows its scenes first; rules and words follow them, the textbook is folded at the end
  const recapTitles = ["Rules to remember", "New words"];
  const card = (p: { title: string; body: ReactNode }, pi: number) => (
    <div key={`${p.title}-${pi}`} className="rounded-xl border border-white/[0.06] bg-[#0D1017] p-4 md:p-5 space-y-3">
      <div className="flex items-center gap-2">
        <span className="h-6 w-6 rounded-full bg-[#F7A600]/15 text-[#F7A600] text-[11px] font-bold flex items-center justify-center">{pi + 1}</span>
        <h3 className="text-sm font-semibold text-foreground">{p.title}</h3>
        {icons[p.title]}
      </div>
      {p.body}
    </div>
  );
  const icons: Record<string, ReactNode> = {
    "Rules to remember": <ListChecks className="h-4 w-4 text-[#0ECB81]" />,
    "Common mistakes": <AlertTriangle className="h-4 w-4 text-[#F6465D]" />,
    "New words": <BookOpen className="h-4 w-4 text-[#F7A600]" />,
  };

  return (
    <div className="space-y-3">
      <h2 className="text-2xl md:text-[28px] font-bold leading-tight text-foreground">{L.title}</h2>
      <div className="flex gap-2.5 rounded-lg border border-[#F7A600]/20 bg-[#F7A600]/[0.06] px-3.5 py-3 text-sm text-foreground/85">
        <Target className="h-4 w-4 text-[#F7A600] shrink-0 mt-0.5" />
        {L.goal}
      </div>
      {L.teach && <TeachRead L={L} />}
      {(L.teach ? parts.filter((p) => recapTitles.includes(p.title)) : parts).map((p, pi) => card(p, pi + (L.teach ? L.teach.scenes.length : 0)))}
      {L.one_line && (
        <div className="inline-flex items-start gap-2 rounded-xl border border-[#0ECB81]/30 bg-[#0ECB81]/10 px-3.5 py-2 text-sm font-semibold text-[#0ECB81]">
          <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5" /> {L.one_line}
        </div>
      )}
      {L.teach?.brief && (
        <AsideBox title={BRIEF_LABEL[L.teach.style] ?? "Before the challenge"} brief>
          <RichText text={L.teach.brief} />
        </AsideBox>
      )}
      {L.teach && <TeachVote lesson={L.lesson} teach={L.teach} />}
      {L.teach && (
        <details className="group rounded-xl border border-white/[0.06] bg-black/20 px-4 py-3">
          <summary className="list-none cursor-pointer inline-flex items-center gap-1.5 text-sm font-semibold text-muted-foreground hover:text-foreground">
            <BookOpen className="h-4 w-4" /> The classic textbook version of this level
            <ChevronRight className="h-3.5 w-3.5 transition-transform group-open:rotate-90" />
          </summary>
          <div className="mt-3 space-y-3">
            {parts.filter((p) => !recapTitles.includes(p.title)).map((p, pi) => card(p, pi))}
          </div>
        </details>
      )}
      <button type="button" onClick={onDone} disabled={done}
        className="w-full h-10 rounded-xl border border-[#0ECB81]/40 text-sm font-semibold text-[#0ECB81] hover:bg-[#0ECB81]/10 disabled:opacity-60 cursor-pointer inline-flex items-center justify-center gap-2">
        <Check className="h-4 w-4" /> {done ? "Lesson read" : "I've read the lesson"}
      </button>
    </div>
  );
}
