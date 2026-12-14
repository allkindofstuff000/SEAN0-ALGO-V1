import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import {
  Map as MapIcon, Dumbbell, PlayCircle, Sparkles, RotateCcw, Shuffle, Inbox, Check, X, ArrowRight, ExternalLink, MessageCircle, Play,
  NotebookPen, Lock, Star, Clock, MessageSquareQuote, CandlestickChart, Flame,
} from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import { SeanBot, type BotMood } from "@/components/school/SeanBot";
import { SchoolHero } from "@/components/school/SchoolHero";
import { QuizRunner } from "@/components/school/QuizRunner";
import { GameMap } from "@/components/school/GameMap";
import { ChatView } from "@/components/school/ChatView";
import { BuySellShort } from "@/components/school/BuySellShort";
import { useQueryClient } from "@tanstack/react-query";
import "@/components/school/school.css";
import { SchoolApi, LINES, pick, WORLDS, worldOf, type SchoolMode, type SchoolPack, type HwItem, type SchoolQuestion, andList } from "@/lib/school";
import { fmtLocal } from "@/lib/tz";

type Tab = "path" | "homework" | "chat" | "practice" | "bos" | "videos";
const MODES: { key: SchoolMode; label: string; icon: typeof Sparkles }[] = [
  { key: "smart", label: "Smart mix", icon: Sparkles },
  { key: "new", label: "New", icon: Inbox },
  { key: "review", label: "Mistakes", icon: RotateCcw },
  { key: "random", label: "Random", icon: Shuffle },
];
const LEVELS = ["", "easy", "medium", "hard", "expert"];

export default function School() {
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem("school-tab") as Tab) || "path");
  const [mood, setMood] = useState<BotMood>("idle");
  const [line, setLine] = useState(() => pick(LINES.path));
  const { data: st, isError: stateError } = useQuery({ queryKey: ["school-state"], queryFn: () => SchoolApi.state(), refetchInterval: 30_000 });
  const { data: path } = useQuery({ queryKey: ["school-path"], queryFn: () => SchoolApi.path(), refetchInterval: 60_000 });
  const { data: hw } = useQuery({ queryKey: ["school-hw-list"], queryFn: () => SchoolApi.homeworkList(), refetchInterval: 60_000 });
  const hwTodo = (hw?.items ?? []).filter((x) => x.status === "open" || x.status === "submitted").length;

  useEffect(() => localStorage.setItem("school-tab", tab), [tab]);
  const bot = (m: BotMood, l: string) => {
    setMood(m);
    setLine(l);
  };

  return (
    <PageLayout>
      <div className="sq-page">
        <SchoolHero player={st?.player ?? path?.player} mood={mood} line={line} totalLessons={path?.total || undefined} />

        <div className="sq-main">
          <div className="sq-tabs" role="tablist">
            <TabBtn on={tab === "path"} onClick={() => setTab("path")} icon={<MapIcon className="h-4 w-4" />} label="Level map"
              badge={path?.player?.game ? `Lv ${path.player.game.level}` : undefined} />
            <TabBtn on={tab === "homework"} onClick={() => setTab("homework")} icon={<NotebookPen className="h-4 w-4" />} label="Homework"
              badge={hwTodo ? String(hwTodo) : undefined} />
            <TabBtn on={tab === "chat"} onClick={() => setTab("chat")} icon={<MessageCircle className="h-4 w-4" />} label="SEAN chat" />
            <TabBtn on={tab === "practice"} onClick={() => setTab("practice")} icon={<Dumbbell className="h-4 w-4" />} label="Practice"
              badge={st?.counts ? String(st.counts.new + st.counts.review) : undefined} />
            <TabBtn on={tab === "bos"} onClick={() => setTab("bos")} icon={<CandlestickChart className="h-4 w-4" />} label="Buy or Sell?" />
            <TabBtn on={tab === "videos"} onClick={() => setTab("videos")} icon={<PlayCircle className="h-4 w-4" />} label="Video quizzes" />
          </div>

          {stateError && !st ? (
            <div className="sq-card">
              <div className="sq-empty">
                <SeanBot mood="sad" size={96} />
                <p>The school server isn't answering. Try again in a minute.</p>
              </div>
            </div>
          ) : tab === "path" ? (
            <PathView onBot={bot} />
          ) : tab === "homework" ? (
            <HomeworkView onBot={bot} />
          ) : tab === "chat" ? (
            <ChatView onBot={bot} />
          ) : tab === "practice" ? (
            <PracticeView onBot={bot} lessons={st?.lessons ?? []} />
          ) : tab === "bos" ? (
            <BuyOrSellView onBot={bot} />
          ) : (
            <VideosView onBot={bot} />
          )}
        </div>

        <aside className="sq-side">
          {path && path.total > 0 && (
            <div className="sq-panel">
              <h3>Worlds</h3>
              <div className="sq-bigprog">
                <span className="sq-bigprog-num">{path.passed}</span>
                <span className="sq-muted">/ {path.total} levels beaten</span>
              </div>
              <div className="sq-minibar" style={{ marginTop: 8 }}>
                <span style={{ width: `${Math.round((path.passed / Math.max(1, path.total)) * 100)}%` }} />
              </div>
              {path.stages.map((s) => (
                <div className="sq-lesson" key={s.stage} style={{ ["--wh" as string]: String(WORLDS[s.stage]?.hue ?? 39) }}>
                  <span className="sq-lesson-name">{s.stage}. {WORLDS[s.stage]?.name ?? s.title}</span>
                  <span className="sq-lesson-num">{s.passed}/{s.lessons.length}</span>
                  <div className="sq-minibar is-world"><span style={{ width: `${Math.round((s.passed / Math.max(1, s.lessons.length)) * 100)}%` }} /></div>
                </div>
              ))}
            </div>
          )}
          <div className="sq-panel">
            <h3>Recent answers {tab !== "chat" && (st?.recent ?? []).length > 0 && (
              <button type="button" className="sq-h3link" onClick={() => setTab("chat")}>open chat</button>
            )}</h3>
            {(st?.recent ?? []).length === 0 && <p className="sq-muted">Nothing yet. Your first answer shows up here.</p>}
            {(st?.recent ?? []).slice(0, 8).map((r) => (
              <div className="sq-recent" key={r.id + r.at}>
                {r.correct ? <Check className="sq-ic sq-good" /> : <X className="sq-ic" style={{ color: "hsl(var(--destructive))" }} />}
                <div style={{ minWidth: 0 }}>
                  <div className="sq-recent-q">{r.question}</div>
                  <span className="sq-muted" style={{ fontSize: 11 }}>{fmtLocal(r.at)} · +{r.xp} XP</span>
                  <span className="sq-src">{r.source === "chat" ? "chat" : "dashboard"}</span>
                </div>
              </div>
            ))}
          </div>
        </aside>
      </div>
    </PageLayout>
  );
}

function TabBtn({ on, onClick, icon, label, badge }: { on: boolean; onClick: () => void; icon: React.ReactNode; label: string; badge?: string }) {
  return (
    <button type="button" role="tab" aria-selected={on} className={`sq-tab${on ? " is-on" : ""}`} onClick={onClick}>
      {icon}
      {label}
      {badge && badge !== "0" ? <span className="sq-chip-count">{badge}</span> : null}
    </button>
  );
}

// ── the 130-level game map ─────────────────────────────────────────────────────
function PathView({ onBot }: { onBot: (m: BotMood, l: string) => void }) {
  const [, setLocation] = useLocation();
  const { data: path, isLoading } = useQuery({ queryKey: ["school-path"], queryFn: () => SchoolApi.path() });

  useEffect(() => {
    if (path && path.total === 0) onBot("sleep", "The levels are on their way. The SEAN SCHOOL teacher is writing them.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path?.total]);

  if (isLoading || !path) {
    return <div className="sq-card"><div className="sq-empty"><SeanBot mood="think" size={96} /><p>Loading the world map…</p></div></div>;
  }
  if (path.total === 0) {
    return (
      <div className="sq-card">
        <div className="sq-empty">
          <SeanBot mood="sleep" size={110} />
          <p>No levels on the server yet. They appear here as soon as the teacher pushes the course.</p>
        </div>
      </div>
    );
  }
  const lvl = path.player.game?.level ?? path.current ?? 1;
  const cur = path.stages.flatMap((s) => s.lessons).find((l) => l.lesson === lvl);
  const w = WORLDS[worldOf(lvl)];
  return (
    <>
      {cur && !path.player.game?.done && (cur.hw_needed?.length ?? 0) > 0 && (
        <button type="button" className="sq-continue gm-continue hw-gate-card" style={{ ["--wh" as string]: String(w?.hue ?? 39) }}
          onClick={() => setLocation(`/school/homework/${cur.hw_needed![0]}`)}>
          <span className="gm-continue-num"><NotebookPen className="h-5 w-5" /></span>
          <div style={{ minWidth: 0 }}>
            <span className="sq-label">Homework first · level {cur.lesson} is waiting</span>
            <div className="sq-continue-title">Hand in homework {andList(cur.hw_needed!)}</div>
            <div className="sq-muted" style={{ fontSize: 12.5 }}>
              The level {cur.lesson} challenge opens when every earlier homework is handed in. You can still read level {cur.lesson}.
            </div>
          </div>
          <span className="sq-btn"><NotebookPen className="h-4 w-4" /> Homework {cur.hw_needed![0]}</span>
        </button>
      )}
      {cur && !path.player.game?.done && (
        <button type="button" className="sq-continue gm-continue" style={{ ["--wh" as string]: String(w?.hue ?? 39) }}
          onClick={() => setLocation(`/school/lesson/${cur.lesson}`)}>
          <span className="gm-continue-num">{cur.lesson}</span>
          <div style={{ minWidth: 0 }}>
            <span className="sq-label">{cur.answered ? "Continue" : "Next up"} · level {cur.lesson} of {path.total} · {w?.name}</span>
            <div className="sq-continue-title">{cur.title}</div>
            <div className="sq-muted" style={{ fontSize: 12.5 }}>{cur.goal}</div>
          </div>
          <span className="sq-btn"><Play className="h-4 w-4" /> Play</span>
        </button>
      )}
      {path.player.game?.done && (
        <div className="sq-card gm-done">
          <SeanBot mood="party" size={100} />
          <div>
            <div className="sq-continue-title">You beat all {path.total} levels!</div>
            <p className="sq-muted">SEAN Legend. Replay any level for more stars, or keep sharp in the chat and practice.</p>
          </div>
        </div>
      )}
      <GameMap path={path} onBot={onBot} />
    </>
  );
}

// ── homework: one per level, opens when the level is beaten ────────────────────
function HomeworkView({ onBot }: { onBot: (m: BotMood, l: string) => void }) {
  const [, setLocation] = useLocation();
  const { data, isLoading } = useQuery({ queryKey: ["school-hw-list"], queryFn: () => SchoolApi.homeworkList() });
  const items = data?.items ?? [];
  const todo = items.filter((x) => x.status === "open" || x.status === "submitted");
  useEffect(() => {
    if (!data) return;
    if (!items.length) onBot("sleep", "The homework is still being written and fact-checked. It shows up here soon.");
    else if (todo.length) onBot("happy", `You have ${todo.length} homework${todo.length > 1 ? "s" : ""} waiting. Real charts, real practice.`);
    else onBot("idle", "No homework waiting. Beat your next level and its homework opens.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.total, todo.length]);

  if (isLoading || !data) {
    return <div className="sq-card"><div className="sq-empty"><SeanBot mood="think" size={96} /><p>Opening your homework book…</p></div></div>;
  }
  if (!items.length) {
    return (
      <div className="sq-card">
        <div className="sq-empty">
          <SeanBot mood="sleep" size={110} />
          <p>No homework on the server yet. Every level gets one: the teacher is writing them and checking every fact first.</p>
        </div>
      </div>
    );
  }
  const worlds = new Map<number, HwItem[]>();
  items.forEach((x) => worlds.set(worldOf(x.lesson), [...(worlds.get(worldOf(x.lesson)) ?? []), x]));
  return (
    <>
      <div className="sq-card hw-intro">
        <div className="hw-intro-num"><span>{data.done}</span><small>/ {data.total} done</small></div>
        <div>
          <div className="sq-continue-title">Your homework book</div>
          <p className="sq-muted" style={{ fontSize: 13 }}>
            Each level has homework. It opens when you beat that level. Picks and numbers are marked at once; chart and journal
            tasks you do on your own TradingView or journal, then check against a model answer. Stars and XP come from your
            first finished try.
          </p>
        </div>
        {todo[0] && (
          <button type="button" className="sq-btn" onClick={() => setLocation(`/school/homework/${todo[0].lesson}`)}>
            <NotebookPen className="h-4 w-4" /> {todo[0].status === "submitted" ? "Finish" : "Do"} homework {todo[0].lesson}
          </button>
        )}
      </div>
      {[...worlds.entries()].map(([wn, list]) => (
        <section key={wn} className="hw-world" style={{ ["--wh" as string]: String(WORLDS[wn]?.hue ?? 39) }}>
          <h3 className="hw-world-title">World {wn} · {WORLDS[wn]?.name}</h3>
          <div className="hw-grid">
            {list.map((x) => (
              <button
                key={x.lesson}
                type="button"
                className={`hw-tile is-${x.status}`}
                onClick={() => setLocation(`/school/homework/${x.lesson}`)}
                title={x.status === "locked" ? `Beat level ${x.lesson} to open it` : x.title}
              >
                <span className="hw-tile-num">{x.status === "locked" ? <Lock className="h-3.5 w-3.5" /> : x.status === "done" ? <Check className="h-4 w-4" /> : x.lesson}</span>
                <span className="hw-tile-body">
                  <span className="hw-tile-lv">Homework {x.lesson}{x.lesson % 10 === 0 ? " · boss" : ""}</span>
                  <span className="hw-tile-title">{x.title.replace(/^Homework \d+:\s*/i, "")}</span>
                  <span className="hw-tile-sub">
                    {x.status === "locked" ? `Beat level ${x.lesson} first`
                      : x.status === "done" ? <>{[1, 2, 3].map((k) => <Star key={k} className={`sq-inline-ic sq-star${k <= x.stars ? " on" : ""}`} />)} {Math.round((x.score ?? 0) * 100)}%</>
                      : x.status === "submitted" ? "Handed in · self-check waiting"
                      : <><Clock className="sq-inline-ic" /> {x.minutes} min · {x.tasks} tasks</>}
                    {x.reviewed && <> · <MessageSquareQuote className="sq-inline-ic" /> feedback</>}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

// ── free practice ─────────────────────────────────────────────────────────────
function PracticeView({ onBot, lessons }: { onBot: (m: BotMood, l: string) => void; lessons: { lesson: number; topic: string; total: number; answered: number }[] }) {
  const { data: path } = useQuery({ queryKey: ["school-path"], queryFn: () => SchoolApi.path() });
  const gated = path?.stages.flatMap((s) => s.lessons).find((l) => (l.hw_needed?.length ?? 0) > 0);
  const [mode, setMode] = useState<SchoolMode>("smart");
  const [lesson, setLesson] = useState(0);
  const [level, setLevel] = useState("");
  return (
    <>
      <div className="sq-controls">
        {MODES.map(({ key, label, icon: Icon }) => (
          <button key={key} type="button" className={`sq-chip${mode === key ? " is-on" : ""}`} onClick={() => setMode(key)} aria-pressed={mode === key}>
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
        <select className="sq-select" value={level} onChange={(e) => setLevel(e.target.value)} aria-label="Difficulty">
          {LEVELS.map((lv) => <option key={lv} value={lv}>{lv ? lv[0].toUpperCase() + lv.slice(1) : "Any level"}</option>)}
        </select>
        <select className="sq-select" value={lesson} onChange={(e) => setLesson(Number(e.target.value))} aria-label="Lesson">
          <option value={0}>All open lessons</option>
          {lessons.map((l) => (
            <option key={l.lesson} value={l.lesson}>
              {l.lesson ? `Lesson ${l.lesson}` : "Bonus"}{l.topic ? ` · ${l.topic}` : ""} ({l.answered}/{l.total})
            </option>
          ))}
        </select>
      </div>
      {gated && (
        <div className="hw-gate-note">
          <Lock className="h-3.5 w-3.5" /> Level {gated.lesson} questions are closed until you hand in homework {andList(gated.hw_needed!)}.{" "}
          <Link href={`/school/homework/${gated.hw_needed![0]}`}>Do homework {gated.hw_needed![0]} →</Link>
        </div>
      )}
      <QuizRunner source={{ kind: "practice", mode, lesson, level }} onBot={onBot} />
    </>
  );
}

// ── "Buy or Sell?" drills: shorts-style chart calls (packs bos-*, never locked) ─────────
function BuyOrSellView({ onBot }: { onBot: (m: BotMood, l: string) => void }) {
  const qc = useQueryClient();
  const { data: packData } = useQuery({ queryKey: ["school-packs"], queryFn: () => SchoolApi.packs(), refetchInterval: 60_000 });
  const [q, setQ] = useState<SchoolQuestion | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "empty" | "error">("loading");
  const [streak, setStreak] = useState(0);
  const [score, setScore] = useState({ right: 0, total: 0 });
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
    setScore((s) => ({ right: s.right + (r.correct ? 1 : 0), total: s.total + 1 }));
    setStreak((k) => (r.correct ? k + 1 : 0));
    onBot(r.correct ? "happy" : "sad", r.correct ? pick(LINES.right) : pick(LINES.wrong));
    void qc.invalidateQueries({ queryKey: ["school-state"] });
    void qc.invalidateQueries({ queryKey: ["school-packs"] });
    return r;
  };

  return (
    <>
      <div className="bs-head">
        <div>
          <h3>Buy or sell?</h3>
          <p className="sq-muted">Real gold charts. 10 seconds to call it, then SEAN shows why and the next candles play out.</p>
        </div>
        <div className="bs-stats">
          {streak >= 2 && <span className="bs-streak"><Flame className="h-4 w-4" /> {streak}</span>}
          {score.total > 0 && <span className="sq-pill">today {score.right}/{score.total}</span>}
          {total > 0 && <span className="sq-pill">{answered}/{total} played{answered ? ` · ${Math.round((correct / answered) * 100)}% right` : ""}</span>}
        </div>
      </div>
      {state === "ready" && q ? (
        <BuySellShort q={q} onAnswer={answer} onNext={() => void load()} />
      ) : (
        <div className="sq-card">
          <div className="sq-empty">
            <SeanBot mood={state === "loading" ? "think" : state === "error" ? "sad" : "sleep"} size={96} />
            <p>
              {state === "loading" ? "Loading a chart..." : state === "error" ? "The school server isn't answering. Try again in a minute."
                : "No Buy or Sell drills yet. They are written in SEAN SCHOOL and pushed with course_build.py drill-push."}
            </p>
          </div>
        </div>
      )}
    </>
  );
}

// ── video quizzes (made from YouTube videos by the SEAN SCHOOL teacher) ─────────
function VideosView({ onBot }: { onBot: (m: BotMood, l: string) => void }) {
  const { data } = useQuery({ queryKey: ["school-packs"], queryFn: () => SchoolApi.packs(), refetchInterval: 60_000 });
  const [pack, setPack] = useState<SchoolPack | null>(null);
  const packs = (data?.packs ?? []).filter((p) => p.kind !== "bos");
  if (pack) {
    return (
      <>
        <div className="sq-controls">
          <button type="button" className="sq-chip" onClick={() => setPack(null)}>← All packs</button>
          <span className="sq-muted" style={{ fontSize: 13 }}>{pack.title}</span>
        </div>
        <QuizRunner source={{ kind: "practice", mode: "smart", pack: pack.pack }} onBot={onBot} />
      </>
    );
  }
  return (
    <div className="sq-card">
      {packs.length === 0 ? (
        <div className="sq-empty">
          <SeanBot mood="sleep" size={100} />
          <p>
            No video quizzes yet. In the SEAN SCHOOL chat, paste a YouTube link and type <code>VIDEO QUIZ</code>: the teacher
            turns the video into questions, easy to very hard, and sends them here.
          </p>
        </div>
      ) : (
        <div className="sq-packs">
          {packs.map((p) => (
            <div className="sq-pack" key={p.pack}>
              <div className="sq-pack-top">
                <span className="sq-pill">{p.kind === "video" ? "Video" : `Lesson ${p.lesson ?? ""} pack`}</span>
                <span className="sq-muted" style={{ fontSize: 12 }}>{p.answered}/{p.total} answered{p.answered ? ` · ${Math.round((p.correct / p.answered) * 100)}% right` : ""}</span>
              </div>
              <div className="sq-pack-title">{p.title}</div>
              <div className="sq-pack-levels">
                {Object.entries(p.levels).map(([lv, n]) => <span key={lv} className={`sq-pill lv-${lv}`}>{n} {lv}</span>)}
              </div>
              <div className="sq-actions" style={{ marginTop: 10 }}>
                <button type="button" className="sq-btn" onClick={() => setPack(p)}>Play <ArrowRight className="h-4 w-4" /></button>
                {p.url && (
                  <a className="sq-link" href={p.url} target="_blank" rel="noopener noreferrer">
                    Watch the video <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
