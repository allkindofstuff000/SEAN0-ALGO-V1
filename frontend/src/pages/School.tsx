// SEAN SCHOOL page. Layout copied from the owner's Replit mock-up (2026-12-14): slim progress header, underline tabs,
// Next Level card + winding module map, Modules and Recent Answers rail. Everything is fed by the real school API:
// lessons open on /school/lesson/:n (reader, Listen mode, level check), homework on /school/homework/:n.
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { motion, AnimatePresence } from "framer-motion";
import { clsx } from "clsx";
import {
  Play, CheckCircle2, Lock, Star, Clock, MessageSquare, Trophy, XCircle, RotateCcw, ChevronLeft, ChevronRight,
  Map as MapIcon, List, ChevronDown, ClipboardCheck, PenLine,
} from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import { QuizRunner } from "@/components/school/QuizRunner";
import { ChatView } from "@/components/school/ChatView";
import { BuySellShort } from "@/components/school/BuySellShort";
import { CurriculumMap, type MapLesson } from "@/components/school/CurriculumMap";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import "@/components/school/school.css";
import {
  SchoolApi, WORLDS, LAST_WORLD, worldOf, andList,
  type SchoolMode, type SchoolPath, type PathLesson, type HwItem, type SchoolQuestion, type SchoolState, type DrawSummary,
} from "@/lib/school";

type SchoolTab = "curriculum" | "homework" | "tasks" | "practice" | "buy_sell" | "chat";
const TABS: SchoolTab[] = ["curriculum", "homework", "tasks", "practice", "buy_sell", "chat"];
const OLD_TABS: Record<string, SchoolTab> = { path: "curriculum", bos: "buy_sell" };
const RECENT_ANSWERS_SHOWN = 10;
const noBot = () => {};

/** "2026-12-14 15:20" in Dhaka time (the Replit rail shows yyyy-MM-dd HH:mm) */
const stamp = (iso: string) =>
  new Date(iso)
    .toLocaleString("sv-SE", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
    .slice(0, 16);

/** "Homework 10 (boss): the World 1 exam" -> "The World 1 exam" (the card already says Homework N) */
const hwTitle = (t: string) => {
  const x = t.replace(/^Homework \d+(\s*\(boss\))?:\s*/i, "");
  return x.charAt(0).toUpperCase() + x.slice(1);
};

/** the bonus XP a level check pays with 3 stars (server: 30 + 10 x difficulty + 10 per extra star) */
const levelBonus = (l: PathLesson) => 30 + 10 * (l.difficulty || 1) + 20;

function toMap(l: PathLesson, current: number): MapLesson {
  const hw = l.hw === "open" || l.hw === "submitted" ? "open" : l.hw === "done" ? "done" : "none";
  return {
    level: l.lesson,
    title: l.title,
    state: l.status === "passed" ? "completed" : l.status === "locked" ? "locked" : l.lesson === current ? "current" : "open",
    stars: l.stars,
    isBoss: l.lesson % 10 === 0,
    homeworkStatus: hw,
  };
}

export default function School() {
  const [, setLocation] = useLocation();
  const [activeTab, setActiveTab] = useState<SchoolTab>(() => {
    const saved = localStorage.getItem("school-tab") ?? "";
    const t = (OLD_TABS[saved] ?? saved) as SchoolTab;
    return TABS.includes(t) ? t : "curriculum";
  });
  const [curriculumView, setCurriculumView] = useState<"map" | "list">(() =>
    localStorage.getItem("school-curriculum-view") === "list" ? "list" : "map");
  const [pickedWorld, setPickedWorld] = useState<number | null>(null);

  const stateQ = useQuery({ queryKey: ["school-state"], queryFn: () => SchoolApi.state(), refetchInterval: 30_000 });
  const pathQ = useQuery({ queryKey: ["school-path"], queryFn: () => SchoolApi.path(), refetchInterval: 60_000 });
  const { data: hw } = useQuery({ queryKey: ["school-hw-list"], queryFn: () => SchoolApi.homeworkList(), refetchInterval: 60_000 });
  const { data: draw } = useQuery({ queryKey: ["school-draw-list"], queryFn: () => SchoolApi.drawList(), refetchInterval: 60_000 });
  const st = stateQ.data;
  const path = pathQ.data;

  useEffect(() => localStorage.setItem("school-tab", activeTab), [activeTab]);
  useEffect(() => localStorage.setItem("school-curriculum-view", curriculumView), [curriculumView]);

  if (!st || !path) {
    const failed = stateQ.isError || pathQ.isError;
    return (
      <PageLayout>
        <div className="flex-1 flex items-center justify-center px-4">
          <div className="text-center space-y-3">
            <p className="text-sm text-muted-foreground">
              {failed ? "Couldn't load your saved Sean School progress." : "Loading your Sean School progress…"}
            </p>
            {failed && (
              <button
                type="button"
                onClick={() => {
                  void stateQ.refetch();
                  void pathQ.refetch();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-foreground text-background text-xs font-semibold cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Try again
              </button>
            )}
          </div>
        </div>
      </PageLayout>
    );
  }

  const player = path.player ?? st.player;
  const game = player.game ?? { level: path.current ?? 1, total: path.total, done: false };
  const curWorld = worldOf(game.level);
  const selectedWorldId = pickedWorld ?? curWorld;
  const hwTodo = (hw?.items ?? []).filter((x) => x.status === "open" || x.status === "submitted").length;
  const xpPercent = player.level_need > 0 ? Math.min(100, Math.round((player.level_xp / player.level_need) * 100)) : 100;
  const accuracyPct = player.accuracy == null ? null : Math.round(player.accuracy * 100);
  const totalStars = player.stars ?? path.stages.reduce((a, s) => a + s.lessons.reduce((b, l) => b + l.stars, 0), 0);
  const practiceBadge = st.counts ? String(st.counts.new + st.counts.review) : undefined;

  const openWorld = (w: number) => {
    setPickedWorld(w);
    setActiveTab("curriculum");
  };

  return (
    <PageLayout>
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-[1440px] mx-auto px-4 md:px-6 py-5 space-y-5">
          {/* 1. Compact Academy Progress Header */}
          <section className="rounded-lg bg-[#131722] border border-white/[0.08] overflow-hidden">
            <div className="px-4 md:px-5 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex flex-col sm:flex-row sm:items-center gap-4 min-w-0">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <h1 className="text-base font-semibold tracking-tight text-foreground">Sean School</h1>
                    <span className="text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-white/[0.06] text-foreground/90">
                      Rank {player.level} · {player.title}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {game.done
                      ? `All ${path.total} levels beaten · SEAN Legend`
                      : `Module ${curWorld}: ${WORLDS[curWorld]?.name ?? ""} · Level ${game.level} of ${path.total}`}
                  </p>
                </div>

                <div className="sm:pl-4 sm:border-l sm:border-white/[0.08] w-full sm:w-56 space-y-1.5" title={`Next rank: ${player.next_title}`}>
                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                    <span className="text-foreground font-medium">
                      {player.level_xp} / {player.level_need} XP
                    </span>
                    <span className="text-muted-foreground">{player.xp.toLocaleString()} total</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                    <motion.div
                      className="relative h-full rounded-full bg-gradient-to-r from-[#F7A600] to-[#FFD166] overflow-hidden"
                      initial={{ width: 0 }}
                      animate={{ width: `${xpPercent}%` }}
                      transition={{ duration: 1, ease: "easeOut" }}
                    >
                      <motion.span
                        className="absolute inset-y-0 w-8 bg-gradient-to-r from-transparent via-white/70 to-transparent"
                        animate={{ x: ["-2rem", "16rem"] }}
                        transition={{ duration: 1.8, repeat: Infinity, repeatDelay: 1.2, ease: "easeInOut" }}
                      />
                    </motion.div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-3 sm:gap-5 font-mono tabular-nums text-xs border-t lg:border-t-0 border-white/[0.06] pt-3 lg:pt-0">
                <div>
                  <div className="text-[10px] text-muted-foreground uppercase">Completed</div>
                  <div className="text-sm font-semibold text-foreground mt-0.5">
                    {path.passed}
                    <span className="text-muted-foreground font-normal">/{path.total}</span>
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-muted-foreground uppercase">Stars</div>
                  <div className="text-sm font-semibold text-foreground mt-0.5">{totalStars}</div>
                </div>
                <div>
                  <div className="text-[10px] text-muted-foreground uppercase">Accuracy</div>
                  <div className="text-sm font-semibold text-[#0ECB81] mt-0.5">{accuracyPct === null ? "—" : `${accuracyPct}%`}</div>
                </div>
                <div>
                  <div className="text-[10px] text-muted-foreground uppercase">Streak</div>
                  <div className="text-sm font-semibold text-foreground mt-0.5">{player.day_streak}d</div>
                </div>
              </div>
            </div>
          </section>

          {/* 2. Single-Row Underline Navigation Tabs */}
          <div className="flex items-center justify-between border-b border-white/[0.08] overflow-x-auto no-scrollbar">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: "curriculum", label: "Curriculum", badge: `Lv ${game.level}` },
                  { id: "homework", label: "Homework", badge: String(hwTodo) },
                  {
                    id: "tasks",
                    label: "Do the Task Now",
                    badge: draw?.levels.length ? `${draw.levels.filter((l) => l.status === "passed").length}/${draw.levels.length}` : undefined,
                  },
                  { id: "practice", label: "Practice", badge: practiceBadge },
                  { id: "buy_sell", label: "Buy or Sell?" },
                  { id: "chat", label: "SEAN Chat" },
                ] as { id: SchoolTab; label: string; badge?: string }[]
              ).map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={clsx(
                      "px-3 py-2.5 text-xs font-medium transition-colors whitespace-nowrap relative flex items-center gap-1.5 cursor-pointer",
                      active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <span>{tab.label}</span>
                    {tab.badge && (
                      <span
                        className={clsx(
                          "font-mono text-[10px] px-1.5 py-0.5 rounded",
                          active ? "bg-white/[0.1] text-foreground" : "bg-white/[0.04] text-muted-foreground",
                        )}
                      >
                        {tab.badge}
                      </span>
                    )}
                    {active && <span className="absolute left-2 right-2 bottom-0 h-[2px] bg-[#F7A600] rounded-full" />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Main 2-Column Workspace */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <AnimatePresence mode="wait">
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.22 }}
                className="lg:col-span-8 space-y-5 min-w-0"
              >
                {activeTab === "curriculum" && (
                  <CurriculumTab
                    path={path}
                    current={game.level}
                    done={game.done}
                    worldId={selectedWorldId}
                    setWorldId={setPickedWorld}
                    view={curriculumView}
                    setView={setCurriculumView}
                    open={(n) => setLocation(`/school/lesson/${n}`)}
                    openHw={(n) => setLocation(`/school/homework/${n}`)}
                  />
                )}
                {activeTab === "homework" && (
                  <HomeworkTab
                    items={hw?.items ?? null}
                    done={hw?.done ?? 0}
                    total={hw?.total ?? 0}
                    upToWorld={curWorld}
                    open={(n) => setLocation(`/school/homework/${n}`)}
                  />
                )}
                {activeTab === "tasks" && (
                  <DrawTab levels={draw?.levels ?? null} passPct={draw?.pass_pct ?? 0.7} open={(n) => setLocation(`/school/draw/${n}`)} />
                )}
                {activeTab === "practice" && <PracticeTab st={st} path={path} openHw={(n) => setLocation(`/school/homework/${n}`)} />}
                {activeTab === "buy_sell" && <BuySellTab />}
                {activeTab === "chat" && <ChatView onBot={noBot} />}
              </motion.div>
            </AnimatePresence>

            {/* Right Rail (4 cols): Modules Directory + Recent Answers */}
            <aside className="lg:col-span-4 space-y-4">
              <section className="rounded-lg bg-[#131722] border border-white/[0.08] overflow-hidden">
                <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-foreground">Modules ({path.stages.length})</span>
                  <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
                    {path.passed} / {path.total}
                  </span>
                </div>

                <div className="divide-y divide-white/[0.04] max-h-[340px] overflow-y-auto">
                  {path.stages.map((s) => {
                    const selected = s.stage === selectedWorldId;
                    const unlocked = s.lessons.some((l) => l.status !== "locked");
                    const pct = Math.round((s.passed / Math.max(1, s.lessons.length)) * 100);
                    return (
                      <button
                        key={s.stage}
                        type="button"
                        onClick={() => openWorld(s.stage)}
                        className={clsx(
                          "w-full text-left px-4 py-2.5 transition-colors space-y-1.5 cursor-pointer",
                          selected ? "bg-white/[0.06]" : "hover:bg-white/[0.025]",
                        )}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono text-[10px] text-muted-foreground w-4">{String(s.stage).padStart(2, "0")}</span>
                            <span className={clsx("truncate", unlocked ? "text-foreground font-medium" : "text-muted-foreground")}>
                              {WORLDS[s.stage]?.name ?? s.title}
                            </span>
                          </div>
                          <span className="font-mono text-[11px] tabular-nums text-muted-foreground shrink-0">
                            {s.passed}/{s.lessons.length}
                          </span>
                        </div>
                        <div className="h-1 rounded-full bg-white/[0.06] overflow-hidden">
                          <div className="h-full bg-[#F7A600] rounded-full transition-all duration-300" style={{ width: `${pct}%` }} />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              <RecentAnswers st={st} openChat={() => setActiveTab("chat")} />
            </aside>
          </div>
        </div>
      </div>
    </PageLayout>
  );
}

function RecentAnswers({ st, openChat }: { st: SchoolState; openChat: () => void }) {
  const recent = (st.recent ?? []).slice(0, RECENT_ANSWERS_SHOWN);
  return (
    <section className="rounded-lg bg-[#131722] border border-white/[0.08] overflow-hidden">
      <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wider text-foreground">Recent Answers</span>
        <button
          type="button"
          onClick={openChat}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
        >
          <MessageSquare className="h-3 w-3" />
          <span>Open Chat</span>
        </button>
      </div>

      <div className="divide-y divide-white/[0.05] max-h-[300px] overflow-y-auto">
        {recent.length === 0 && (
          <div className="px-4 py-6 text-center text-xs text-muted-foreground">
            No answers yet. Start a lesson or practice drill to build your history.
          </div>
        )}
        {recent.map((ans) => (
          <div key={ans.id + ans.at} className="px-4 py-2.5 flex items-start gap-2.5 text-xs">
            {ans.correct ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-[#0ECB81] shrink-0 mt-0.5" />
            ) : (
              <XCircle className="h-3.5 w-3.5 text-[#F6465D] shrink-0 mt-0.5" />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-foreground/90 leading-snug line-clamp-2">{ans.question ?? ans.topic ?? "Question removed"}</p>
              <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-muted-foreground">
                <span>
                  {stamp(ans.at)}
                  {ans.source === "chat" ? " · school chat" : ""}
                </span>
                <span className="text-[#0ECB81]">+{ans.xp} XP</span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

// ── Curriculum: Next Level card + the module (map or list) ─────────────────────────────────────────
function CurriculumTab({
  path, current, done, worldId, setWorldId, view, setView, open, openHw,
}: {
  path: SchoolPath;
  current: number;
  done: boolean;
  worldId: number;
  setWorldId: (w: number) => void;
  view: "map" | "list";
  setView: (v: "map" | "list") => void;
  open: (n: number) => void;
  openHw: (n: number) => void;
}) {
  const all = path.stages.flatMap((s) => s.lessons);
  const cur = all.find((l) => l.lesson === current);
  const stage = path.stages.find((s) => s.stage === worldId) ?? path.stages[0];
  const w = WORLDS[stage.stage];
  const lessons = useMemo(() => stage.lessons.map((l) => toMap(l, current)), [stage, current]);
  const unlocked = stage.lessons.some((l) => l.status !== "locked");
  const starsEarned = stage.lessons.reduce((a, l) => a + l.stars, 0);
  const last = path.stages[path.stages.length - 1]?.stage ?? LAST_WORLD;
  const openLesson = (l: MapLesson) => {
    if (l.state !== "locked") open(l.level);
  };
  const footer =
    stage.passed === stage.lessons.length
      ? `Module ${stage.stage} complete · ${starsEarned}/${stage.lessons.length * 3} stars. Replay any level for more stars.`
      : stage.stage < last
        ? `Complete Level ${stage.lessons[stage.lessons.length - 1]?.lesson ?? stage.stage * 10} Capstone (${w?.boss}) to unlock Module ${stage.stage + 1}: ${WORLDS[stage.stage + 1]?.name ?? ""}.`
        : `Complete Level ${stage.lessons[stage.lessons.length - 1]?.lesson ?? stage.stage * 10} to finish the course.`;

  return (
    <>
      {cur && !done && (cur.hw_needed?.length ?? 0) > 0 && (
        <section className="rounded-lg border border-[#F7A600]/25 bg-[#F7A600]/[0.06] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <div className="text-[10px] font-mono font-bold uppercase tracking-widest text-[#F7A600]">Homework first</div>
            <p className="text-xs text-foreground/90">
              Hand in homework {andList(cur.hw_needed!)} to open the level {cur.lesson} check. You can still read level {cur.lesson}.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openHw(cur.hw_needed![0])}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-foreground text-background hover:bg-foreground/90 text-xs font-semibold transition-colors shrink-0 cursor-pointer"
          >
            <ClipboardCheck className="h-3.5 w-3.5" />
            <span>Do Homework {cur.hw_needed![0]}</span>
          </button>
        </section>
      )}

      {/* Next-Up Game Banner */}
      {cur && !done && (
        <motion.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4 }}
          className="relative overflow-hidden rounded-xl border border-[#F7A600]/30 bg-gradient-to-br from-[#2A1F08] via-[#131722] to-[#131722] p-4 md:p-5 flex items-center justify-between gap-4"
        >
          <motion.div
            aria-hidden
            className="absolute -left-16 -top-16 h-48 w-48 rounded-full bg-[#F7A600]/20 blur-3xl"
            animate={{ scale: [1, 1.25, 1], opacity: [0.6, 1, 0.6] }}
            transition={{ duration: 4, repeat: Infinity, ease: "easeInOut" }}
          />
          <div className="relative flex items-center gap-4 min-w-0">
            <motion.div
              className="hidden sm:flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-b from-[#FFD166] to-[#F7A600] text-black font-mono text-2xl font-black shadow-[0_5px_0_#A86E00]"
              animate={{ rotate: [0, -4, 4, 0] }}
              transition={{ duration: 2.5, repeat: Infinity, repeatDelay: 1.5 }}
            >
              {cur.lesson}
            </motion.div>
            <div className="min-w-0 space-y-1">
              <div className="text-[10px] font-mono font-bold uppercase tracking-widest text-[#F7A600]">
                {cur.answered > 0 ? "Continue" : "Next Level"}
              </div>
              <h2 className="text-base md:text-lg font-bold text-foreground truncate">{cur.title}</h2>
              <div className="flex items-center gap-3 text-[11px] font-mono text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3 w-3" />
                  {cur.minutes || 9}m
                </span>
                <span>{cur.total} Q</span>
                <span className="text-[#FFD166]" title="Level bonus with 3 stars">
                  +{levelBonus(cur)} XP
                </span>
              </div>
            </div>
          </div>

          <motion.button
            type="button"
            onClick={() => open(cur.lesson)}
            whileHover={{ scale: 1.06, y: -2 }}
            whileTap={{ scale: 0.94, y: 3 }}
            animate={{
              boxShadow: [
                "0 5px 0 #A86E00, 0 0 0px rgba(247,166,0,0.0)",
                "0 5px 0 #A86E00, 0 0 28px rgba(247,166,0,0.65)",
                "0 5px 0 #A86E00, 0 0 0px rgba(247,166,0,0.0)",
              ],
            }}
            transition={{ boxShadow: { duration: 1.8, repeat: Infinity } }}
            className="relative inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-b from-[#FFD166] to-[#F7A600] text-black text-sm font-black uppercase tracking-wider shrink-0 cursor-pointer"
          >
            <Play className="h-4 w-4 fill-current" />
            <span>Play</span>
          </motion.button>
        </motion.section>
      )}
      {done && (
        <section className="relative overflow-hidden rounded-xl border border-[#F7A600]/30 bg-gradient-to-br from-[#2A1F08] via-[#131722] to-[#131722] p-4 md:p-5 flex items-center gap-4">
          <Trophy className="h-8 w-8 text-[#FFD166] shrink-0" />
          <div className="min-w-0 space-y-1">
            <div className="text-[10px] font-mono font-bold uppercase tracking-widest text-[#F7A600]">Course complete</div>
            <h2 className="text-base md:text-lg font-bold text-foreground">You beat all {path.total} levels</h2>
            <p className="text-[11px] text-muted-foreground">Replay any level for more stars, or keep sharp in Practice and SEAN Chat.</p>
          </div>
        </section>
      )}

      {/* Structured Module Syllabus */}
      <section className="rounded-lg bg-[#131722] border border-white/[0.08] overflow-hidden">
        <div className="px-4 py-3 border-b border-white/[0.07] bg-black/20 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Previous module"
              disabled={stage.stage <= 1}
              onClick={() => setWorldId(Math.max(1, stage.stage - 1))}
              className="h-7 w-7 rounded-md border border-white/[0.08] flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-white/[0.04] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
                Module {stage.stage} · {stage.title}
              </span>
              <h3 className="text-sm font-semibold text-foreground mt-0.5">{w?.name ?? stage.title}</h3>
            </div>
            <button
              type="button"
              aria-label="Next module"
              disabled={stage.stage >= last}
              onClick={() => setWorldId(Math.min(last, stage.stage + 1))}
              className="h-7 w-7 rounded-md border border-white/[0.08] flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-white/[0.04] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-4 text-xs font-mono tabular-nums text-muted-foreground">
            <span>
              <span className="text-foreground font-medium">{stage.passed}</span>/{stage.lessons.length} levels
            </span>
            <span>
              <span className="text-foreground font-medium">{starsEarned}</span>/{stage.lessons.length * 3} stars
            </span>
            <span className="hidden sm:inline">
              Capstone: <span className="text-foreground">{w?.boss}</span>
            </span>
            <div className="flex items-center rounded-md border border-white/[0.08] p-0.5">
              {(
                [
                  { id: "map", label: "Map", Icon: MapIcon },
                  { id: "list", label: "List", Icon: List },
                ] as const
              ).map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setView(id)}
                  className={clsx(
                    "inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-sans cursor-pointer transition-colors",
                    view === id ? "bg-white/[0.08] text-foreground" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon className="h-3 w-3" />
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {unlocked && view === "map" ? (
          <div
            className="px-4 py-6 overflow-hidden"
            style={{ backgroundImage: "radial-gradient(rgba(255,255,255,0.05) 1px, transparent 1px)", backgroundSize: "22px 22px" }}
          >
            <CurriculumMap key={stage.stage} lessons={lessons} onOpenLesson={openLesson} />
          </div>
        ) : unlocked ? (
          <div className="divide-y divide-white/[0.05]">
            {stage.lessons.map((pl) => {
              const lesson = toMap(pl, current);
              return (
                <div
                  key={lesson.level}
                  onClick={() => openLesson(lesson)}
                  className={clsx(
                    "px-4 py-3 flex items-center justify-between gap-3 transition-colors",
                    lesson.state === "locked" ? "opacity-55 cursor-not-allowed" : "cursor-pointer",
                    lesson.state === "current" ? "bg-[#F7A600]/[0.05] hover:bg-[#F7A600]/[0.09]" : "hover:bg-white/[0.02]",
                  )}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-6 flex justify-center shrink-0">
                      {lesson.state === "completed" ? (
                        <CheckCircle2 className="h-4 w-4 text-[#0ECB81]" />
                      ) : lesson.state === "current" || lesson.state === "open" ? (
                        <span className="h-2.5 w-2.5 rounded-full bg-[#F7A600] ring-4 ring-[#F7A600]/20" />
                      ) : lesson.isBoss ? (
                        <Trophy className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <Lock className="h-3.5 w-3.5 text-muted-foreground/70" />
                      )}
                    </div>

                    <span className="font-mono text-[11px] text-muted-foreground w-8 shrink-0">L{String(lesson.level).padStart(2, "0")}</span>

                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={clsx("text-xs font-medium truncate", lesson.state === "current" ? "text-foreground font-semibold" : "text-foreground/90")}>
                          {lesson.title}
                        </span>
                        {lesson.isBoss && (
                          <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#F7A600]/10 border border-[#F7A600]/25 text-[#F7A600] shrink-0">
                            Capstone
                          </span>
                        )}
                      </div>
                      {lesson.state === "current" && <p className="text-[11px] text-muted-foreground mt-0.5 line-clamp-1">{pl.goal}</p>}
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    {lesson.homeworkStatus === "open" && (
                      <span
                        role="link"
                        onClick={(e) => {
                          e.stopPropagation();
                          openHw(lesson.level);
                        }}
                        className="hidden sm:inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#F7A600]/10 border border-[#F7A600]/25 text-[#F7A600]"
                      >
                        <PenLine className="h-2.5 w-2.5" /> HW Open
                      </span>
                    )}
                    {lesson.homeworkStatus === "done" && (
                      <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.04] text-muted-foreground">
                        HW Done
                      </span>
                    )}

                    <div className="flex items-center gap-0.5">
                      {[1, 2, 3].map((s) => (
                        <Star key={s} className={clsx("h-3 w-3", s <= lesson.stars ? "text-[#F7A600] fill-[#F7A600]" : "text-white/15")} />
                      ))}
                    </div>

                    <div className="w-16 text-right">
                      {lesson.state === "current" ? (
                        <span className="text-[11px] font-semibold text-[#F7A600]">Start →</span>
                      ) : lesson.state === "completed" ? (
                        <span className="text-[11px] text-muted-foreground hover:text-foreground">Review</span>
                      ) : lesson.state === "open" ? (
                        <span className="text-[11px] text-muted-foreground hover:text-foreground">Play →</span>
                      ) : (
                        <span className="text-[10px] font-mono text-muted-foreground/60">Locked</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="px-6 py-12 text-center space-y-2">
            <Lock className="h-5 w-5 text-muted-foreground mx-auto" />
            <div className="text-sm font-medium text-foreground">
              Module {stage.stage} unlocks after Module {stage.stage - 1} Capstone
            </div>
            <p className="text-xs text-muted-foreground max-w-md mx-auto">{stage.about}</p>
          </div>
        )}

        <div className="px-4 py-2.5 bg-black/20 border-t border-white/[0.06] flex items-center justify-between text-[11px] text-muted-foreground">
          <span>{footer}</span>
        </div>
      </section>
    </>
  );
}

// ── Homework book (the real homework pages do the work) ─────────────────────────────────────────────
/** "Do the Task Now": the drawing levels (draw on a real gold chart, SEAN scores every mark) */
function DrawTab({ levels, passPct, open }: { levels: DrawSummary[] | null; passPct: number; open: (n: number) => void }) {
  if (!levels) {
    return (
      <section className="rounded-lg bg-[#131722] border border-white/[0.08] px-6 py-12 text-center text-xs text-muted-foreground">
        Setting up the drawing board…
      </section>
    );
  }
  const nextUp = levels.find((l) => l.status === "open");
  const passed = levels.filter((l) => l.status === "passed").length;
  return (
    <div className="space-y-4">
      <section className="rounded-lg bg-[#131722] border border-white/[0.08] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-foreground">Do the Task Now</span>
            <span className="font-mono text-xs tabular-nums text-[#F7A600] font-semibold">
              {passed} / {levels.length} levels
            </span>
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed max-w-2xl">
            Draw on real gold charts with your TradingView tool names: swing highs and lows, HH / HL / LH / LL, buy-side and
            sell-side liquidity, equal highs and lows, the Asian range. SEAN checks every mark, tells you why, and scores it.
          </p>
        </div>
        {nextUp && (
          <button
            type="button"
            onClick={() => open(nextUp.level)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-foreground text-background hover:bg-foreground/90 text-xs font-semibold transition-colors shrink-0 self-start sm:self-center cursor-pointer"
          >
            <PenLine className="h-3.5 w-3.5" />
            <span>{nextUp.done ? "Continue" : "Start"} drawing level {nextUp.level}</span>
          </button>
        )}
      </section>

      {levels.length === 0 && (
        <section className="rounded-lg bg-[#131722] border border-white/[0.08] px-6 py-12 text-center text-xs text-muted-foreground">
          No drawing levels on the server yet.
        </section>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {levels.map((l) => {
          const lockedL = l.status === "locked";
          const avg = Math.round(l.best_avg * 100);
          return (
            <button
              key={l.level}
              type="button"
              disabled={lockedL}
              onClick={() => open(l.level)}
              className={clsx("dr-levelcard", lockedL && "is-locked", l.status === "passed" && "is-passed")}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground">Drawing level {l.level}</span>
                {lockedL ? (
                  <Lock className="h-3.5 w-3.5 text-muted-foreground" />
                ) : l.status === "passed" ? (
                  <span className="flex gap-0.5">
                    {[1, 2, 3].map((i) => (
                      <Star key={i} className={clsx("h-3.5 w-3.5", i <= l.stars ? "text-[#F7A600] fill-[#F7A600]" : "text-white/20")} />
                    ))}
                  </span>
                ) : (
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#F7A600]/15 text-[#F7A600]">OPEN</span>
                )}
              </div>
              <div className="text-sm font-semibold text-foreground mt-1.5">{l.title}</div>
              <p className="text-xs text-muted-foreground leading-relaxed mt-1">{l.goal}</p>
              <div className="dr-levelbar mt-3">
                <span style={{ width: `${avg}%` }} />
                <i style={{ left: `${Math.round(passPct * 100)}%` }} />
              </div>
              <div className="flex items-center justify-between mt-1.5 text-[11px] font-mono text-muted-foreground">
                <span>{l.done} / {l.tasks} charts</span>
                <span>{lockedL ? `pass level ${l.level - 1} first` : `best average ${avg}%`}</span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function HomeworkTab({
  items, done, total, upToWorld, open,
}: {
  items: HwItem[] | null;
  done: number;
  total: number;
  upToWorld: number;
  open: (n: number) => void;
}) {
  if (!items) {
    return (
      <section className="rounded-lg bg-[#131722] border border-white/[0.08] px-6 py-12 text-center text-xs text-muted-foreground">
        Opening your homework book…
      </section>
    );
  }
  const todo = items.filter((x) => x.status === "open" || x.status === "submitted");
  const nextOpen = todo[0];
  const worlds = new Map<number, HwItem[]>();
  items.forEach((x) => worlds.set(worldOf(x.lesson), [...(worlds.get(worldOf(x.lesson)) ?? []), x]));
  const shown = [...worlds.entries()].filter(([wn, list]) => wn <= upToWorld || list.some((x) => x.status !== "locked" && x.status !== "none"));
  const hidden = worlds.size - shown.length;

  return (
    <div className="space-y-4">
      {/* Compact Homework Book Strip */}
      <section className="rounded-lg bg-[#131722] border border-white/[0.08] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-foreground">Homework Book</span>
            <span className="font-mono text-xs tabular-nums text-[#F7A600] font-semibold">
              {done} / {total} done
            </span>
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed max-w-2xl">
            Unlocks as you beat each level. Picks and numbers mark automatically; TradingView chart and journal tasks check against model answers.
          </p>
        </div>

        {nextOpen && (
          <button
            type="button"
            onClick={() => open(nextOpen.lesson)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-foreground text-background hover:bg-foreground/90 text-xs font-semibold transition-colors shrink-0 self-start sm:self-center cursor-pointer"
          >
            <ClipboardCheck className="h-3.5 w-3.5" />
            <span>
              {nextOpen.status === "submitted" ? "Finish" : "Do"} Homework {nextOpen.lesson}
            </span>
          </button>
        )}
      </section>

      {items.length === 0 && (
        <section className="rounded-lg bg-[#131722] border border-white/[0.08] px-6 py-12 text-center text-xs text-muted-foreground">
          No homework on the server yet. Every level gets one, written and fact-checked first.
        </section>
      )}

      {shown.map(([wn, list]) => (
        <section key={wn} className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground">
              World {wn} · {WORLDS[wn]?.name}
            </span>
            <span className="text-[11px] font-mono text-muted-foreground">
              {list.filter((a) => a.status === "open" || a.status === "submitted").length} open
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {list.map((hw) => {
              const isLocked = hw.status === "locked" || hw.status === "none";
              const isDone = hw.status === "done";
              return (
                <button
                  key={hw.lesson}
                  type="button"
                  disabled={isLocked}
                  onClick={() => open(hw.lesson)}
                  className={clsx(
                    "text-left rounded-lg bg-[#131722] border p-4 transition-colors flex flex-col justify-between gap-3",
                    isLocked
                      ? "border-white/[0.05] opacity-50 cursor-not-allowed"
                      : "border-white/[0.08] hover:border-white/20 hover:bg-white/[0.02] cursor-pointer",
                  )}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className={clsx(
                          "h-7 w-7 rounded-md flex items-center justify-center font-mono text-xs font-semibold shrink-0 border",
                          isDone
                            ? "bg-[#0ECB81]/10 border-[#0ECB81]/30 text-[#0ECB81]"
                            : isLocked
                              ? "bg-white/[0.03] border-white/[0.06] text-muted-foreground"
                              : "bg-[#F7A600]/10 border-[#F7A600]/25 text-[#F7A600]",
                        )}
                      >
                        {isDone ? <CheckCircle2 className="h-4 w-4" /> : isLocked ? <Lock className="h-3.5 w-3.5" /> : hw.lesson}
                      </div>
                      <div className="min-w-0">
                        <div className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
                          Homework {hw.lesson}
                          {hw.reviewed ? " · feedback" : ""}
                        </div>
                        <div className="text-xs font-medium text-foreground truncate">{hwTitle(hw.title)}</div>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums pt-2 border-t border-white/[0.05]">
                    {isLocked ? (
                      <span className="text-muted-foreground">Beat level {hw.lesson} first</span>
                    ) : isDone ? (
                      <>
                        <div className="flex items-center gap-2">
                          <div className="flex items-center gap-0.5">
                            {[1, 2, 3].map((s) => (
                              <Star key={s} className={clsx("h-3 w-3", s <= hw.stars ? "text-[#F7A600] fill-[#F7A600]" : "text-white/15")} />
                            ))}
                          </div>
                          <span className="text-muted-foreground">{Math.round((hw.score ?? 0) * 100)}%</span>
                        </div>
                        <span className="text-muted-foreground">Review →</span>
                      </>
                    ) : hw.status === "submitted" ? (
                      <>
                        <span className="text-muted-foreground">Handed in · self-check waiting</span>
                        <span className="text-[#F7A600] font-medium">Finish →</span>
                      </>
                    ) : (
                      <>
                        <span className="text-muted-foreground inline-flex items-center gap-1.5">
                          <Clock className="h-3 w-3" />
                          {hw.minutes} min · {hw.tasks} tasks
                        </span>
                        <span className="text-[#F7A600] font-medium">Start →</span>
                      </>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      ))}
      {hidden > 0 && (
        <p className="text-[11px] font-mono text-muted-foreground">
          {hidden} more world{hidden > 1 ? "s" : ""} of homework open as you beat their levels.
        </p>
      )}
    </div>
  );
}

// ── Practice: compact toolbar + one question card ───────────────────────────────────────────────────
const MODES: { id: SchoolMode; label: string }[] = [
  { id: "smart", label: "Smart Mix" },
  { id: "new", label: "New" },
  { id: "review", label: "Mistakes" },
  { id: "random", label: "Random" },
];
const DIFFS = ["", "easy", "medium", "hard", "expert"];

function PracticeTab({ st, path, openHw }: { st: SchoolState; path: SchoolPath; openHw: (n: number) => void }) {
  const gated = path.stages.flatMap((s) => s.lessons).find((l) => (l.hw_needed?.length ?? 0) > 0);
  const [mode, setMode] = useState<SchoolMode>("smart");
  const [lesson, setLesson] = useState(0);
  const [level, setLevel] = useState("");
  const lessons = (st.lessons ?? []).filter((l) => l.lesson > 0);

  const controls = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex items-center p-0.5 rounded-md bg-[#131722] border border-white/[0.08]">
        {MODES.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setMode(item.id)}
            className={clsx(
              "px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer",
              mode === item.id ? "bg-white/[0.12] text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#131722] border border-white/[0.08] text-xs text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <span>{level ? level.toUpperCase() : "Any Difficulty"}</span>
            <ChevronDown className="h-3.5 w-3.5 opacity-70" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="bg-[#161B26] border-white/[0.1]">
          {DIFFS.map((d) => (
            <DropdownMenuItem key={d || "all"} onClick={() => setLevel(d)} className="text-xs cursor-pointer">
              {d ? d.toUpperCase() : "Any Difficulty"}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#131722] border border-white/[0.08] text-xs text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <span>{lesson ? `Level ${lesson}` : "All Open Lessons"}</span>
            <ChevronDown className="h-3.5 w-3.5 opacity-70" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="bg-[#161B26] border-white/[0.1] max-h-[320px] overflow-y-auto">
          <DropdownMenuItem onClick={() => setLesson(0)} className="text-xs cursor-pointer">
            All Open Lessons
          </DropdownMenuItem>
          {lessons.map((l) => (
            <DropdownMenuItem key={l.lesson} onClick={() => setLesson(l.lesson)} className="text-xs cursor-pointer" title={l.topic}>
              Level {l.lesson} · {l.answered}/{l.total}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  return (
    <div className="space-y-4">
      {gated && (
        <div className="rounded-md border border-white/[0.07] bg-white/[0.025] px-3.5 py-2 text-[11px] text-muted-foreground">
          Level {gated.lesson} questions are closed until you hand in homework {andList(gated.hw_needed!)}.{" "}
          <button type="button" className="text-[#F7A600] hover:underline cursor-pointer" onClick={() => openHw(gated.hw_needed![0])}>
            Do homework {gated.hw_needed![0]} →
          </button>
        </div>
      )}
      <QuizRunner source={{ kind: "practice", mode, lesson, level }} controls={controls} />
    </div>
  );
}

// ── "Buy or Sell?" drills: real gold charts (packs bos-*, never locked) ──────────────────────────────
function BuySellTab() {
  const qc = useQueryClient();
  const { data: packData } = useQuery({ queryKey: ["school-packs"], queryFn: () => SchoolApi.packs(), refetchInterval: 60_000 });
  const [q, setQ] = useState<SchoolQuestion | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "empty" | "error">("loading");
  const [streak, setStreak] = useState(0);
  const seen = useRef<string[]>([]).current;
  const bos = (packData?.packs ?? []).filter((p) => p.kind === "bos");
  const total = bos.reduce((a, p) => a + p.total, 0);
  const answered = bos.reduce((a, p) => a + p.answered, 0);
  const correct = bos.reduce((a, p) => a + p.correct, 0);

  const load = async () => {
    setState("loading");
    try {
      let r = await SchoolApi.next({ kind: "practice", mode: "smart", pack: "bos-*" }, seen.slice(-40));
      if (!r.questions.length && seen.length) {
        seen.length = 0;
        r = await SchoolApi.next({ kind: "practice", mode: "smart", pack: "bos-*" });
      }
      const nq = r.questions.find((x) => x.chart) ?? null;
      setQ(nq);
      setState(nq ? "ready" : "empty");
    } catch {
      setState("error");
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const answer = async (choice: number, ms: number) => {
    const r = await SchoolApi.answer(q!.id, choice, ms);
    seen.push(q!.id);
    setStreak((k) => (r.correct ? k + 1 : 0));
    void qc.invalidateQueries({ queryKey: ["school-state"] });
    void qc.invalidateQueries({ queryKey: ["school-packs"] });
    return r;
  };

  if (state === "ready" && q) {
    return (
      <BuySellShort
        q={q}
        onAnswer={answer}
        onNext={() => void load()}
        stats={{ played: answered, total, pct: answered ? Math.round((correct / answered) * 100) : 0, streak }}
      />
    );
  }
  return (
    <section className="rounded-lg bg-[#131722] border border-white/[0.08] px-6 py-12 text-center text-xs text-muted-foreground">
      {state === "loading"
        ? "Loading a chart…"
        : state === "error"
          ? "The school server isn't answering. Try again in a minute."
          : "No Buy or Sell drills yet. They are written in SEAN SCHOOL and pushed with course_build.py drill-push."}
    </section>
  );
}
