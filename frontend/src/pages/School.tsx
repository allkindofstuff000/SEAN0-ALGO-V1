import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import {
  Map as MapIcon, Dumbbell, PlayCircle, Sparkles, RotateCcw, Shuffle, Inbox, Check, X, Lock, Star, ArrowRight, ExternalLink,
} from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import { SeanBot, type BotMood } from "@/components/school/SeanBot";
import { SchoolHero } from "@/components/school/SchoolHero";
import { QuizRunner } from "@/components/school/QuizRunner";
import "@/components/school/school.css";
import { SchoolApi, LINES, pick, type SchoolMode, type PathLesson, type SchoolPack } from "@/lib/school";
import { fmtLocal } from "@/lib/tz";

type Tab = "path" | "practice" | "videos";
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
            <TabBtn on={tab === "path"} onClick={() => setTab("path")} icon={<MapIcon className="h-4 w-4" />} label="Lesson path"
              badge={path?.current ? `L${path.current}` : undefined} />
            <TabBtn on={tab === "practice"} onClick={() => setTab("practice")} icon={<Dumbbell className="h-4 w-4" />} label="Practice"
              badge={st?.counts ? String(st.counts.new + st.counts.review) : undefined} />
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
          ) : tab === "practice" ? (
            <PracticeView onBot={bot} lessons={st?.lessons ?? []} />
          ) : (
            <VideosView onBot={bot} />
          )}
        </div>

        <aside className="sq-side">
          {path && path.total > 0 && (
            <div className="sq-panel">
              <h3>Course progress</h3>
              <div className="sq-bigprog">
                <span className="sq-bigprog-num">{path.passed}</span>
                <span className="sq-muted">/ {path.total} lessons passed</span>
              </div>
              <div className="sq-minibar" style={{ marginTop: 8 }}>
                <span style={{ width: `${Math.round((path.passed / Math.max(1, path.total)) * 100)}%` }} />
              </div>
              {path.stages.map((s) => (
                <div className="sq-lesson" key={s.stage}>
                  <span className="sq-lesson-name">Stage {s.stage} · {s.title}</span>
                  <span className="sq-lesson-num">{s.passed}/{s.lessons.length}</span>
                  <div className="sq-minibar"><span style={{ width: `${Math.round((s.passed / Math.max(1, s.lessons.length)) * 100)}%` }} /></div>
                </div>
              ))}
            </div>
          )}
          <div className="sq-panel">
            <h3>Recent answers</h3>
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

// ── the 100-lesson map ─────────────────────────────────────────────────────────
function PathView({ onBot }: { onBot: (m: BotMood, l: string) => void }) {
  const [, setLocation] = useLocation();
  const { data: path, isLoading } = useQuery({ queryKey: ["school-path"], queryFn: () => SchoolApi.path() });
  const currentStage = useMemo(
    () => path?.stages.find((s) => s.lessons.some((l) => l.lesson === path.current))?.stage ?? 1,
    [path],
  );
  const [open, setOpen] = useState<number | null>(null);
  const shown = open ?? currentStage;

  useEffect(() => {
    if (path && path.total === 0) onBot("sleep", "The lessons are on their way. The SEAN SCHOOL teacher is writing them.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path?.total]);

  if (isLoading || !path) {
    return <div className="sq-card"><div className="sq-empty"><SeanBot mood="think" size={96} /><p>Loading your lesson path…</p></div></div>;
  }
  if (path.total === 0) {
    return (
      <div className="sq-card">
        <div className="sq-empty">
          <SeanBot mood="sleep" size={110} />
          <p>No lessons on the server yet. They appear here as soon as the teacher pushes the course.</p>
        </div>
      </div>
    );
  }
  const cur = path.stages.flatMap((s) => s.lessons).find((l) => l.lesson === path.current);
  return (
    <>
      {cur && (
        <button type="button" className="sq-continue" onClick={() => setLocation(`/school/lesson/${cur.lesson}`)}>
          <div>
            <span className="sq-label">{cur.answered ? "Continue" : "Next up"} · lesson {cur.lesson} of {path.total}</span>
            <div className="sq-continue-title">{cur.title}</div>
            <div className="sq-muted" style={{ fontSize: 12.5 }}>{cur.goal}</div>
          </div>
          <span className="sq-btn">Open lesson <ArrowRight className="h-4 w-4" /></span>
        </button>
      )}
      {path.stages.map((s) => {
        const isOpen = shown === s.stage;
        const locked = s.lessons.every((l) => l.status === "locked");
        return (
          <div className={`sq-stage${isOpen ? " is-open" : ""}${locked ? " is-locked" : ""}`} key={s.stage}>
            <button type="button" className="sq-stage-head" onClick={() => setOpen(isOpen ? -1 : s.stage)} aria-expanded={isOpen}>
              <span className="sq-stage-num">{s.stage}</span>
              <span className="sq-stage-text">
                <span className="sq-stage-title">{s.title}</span>
                <span className="sq-muted sq-stage-about">{s.about}</span>
              </span>
              <span className="sq-diff" title={`Difficulty ${s.stage} of 10`}>
                {Array.from({ length: 10 }, (_, i) => <i key={i} className={i < s.stage ? "on" : ""} />)}
              </span>
              <span className="sq-stage-count">{s.passed}/{s.lessons.length}</span>
            </button>
            {isOpen && (
              <div className="sq-nodes">
                {s.lessons.map((l) => <Node key={l.lesson} l={l} current={l.lesson === path.current} />)}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

function Node({ l, current }: { l: PathLesson; current: boolean }) {
  const body = (
    <>
      <span className={`sq-node-num ${l.status}`}>
        {l.status === "locked" ? <Lock className="h-3.5 w-3.5" /> : l.status === "passed" ? <Check className="h-4 w-4" /> : l.lesson}
      </span>
      <span className="sq-node-text">
        <span className="sq-node-title">{l.lesson}. {l.title}</span>
        <span className="sq-node-sub">
          {l.status === "passed" ? (
            <span className="sq-stars" aria-label={`${l.stars} stars`}>
              {[1, 2, 3].map((i) => <Star key={i} className={`h-3 w-3${i <= l.stars ? " on" : ""}`} />)}
            </span>
          ) : l.status === "open" ? (
            l.answered ? `${l.answered}/${l.total} answered · ${Math.round(l.pct * 100)}%` : `${l.minutes} min · ${l.total} questions`
          ) : (
            "locked"
          )}
        </span>
      </span>
    </>
  );
  if (l.status === "locked") return <div className="sq-node is-locked" title="Pass the lesson before this one first">{body}</div>;
  return <Link href={`/school/lesson/${l.lesson}`} className={`sq-node${current ? " is-current" : ""}`}>{body}</Link>;
}

// ── free practice ─────────────────────────────────────────────────────────────
function PracticeView({ onBot, lessons }: { onBot: (m: BotMood, l: string) => void; lessons: { lesson: number; topic: string; total: number; answered: number }[] }) {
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
      <QuizRunner source={{ kind: "practice", mode, lesson, level }} onBot={onBot} />
    </>
  );
}

// ── video quizzes (made from YouTube videos by the SEAN SCHOOL teacher) ─────────
function VideosView({ onBot }: { onBot: (m: BotMood, l: string) => void }) {
  const { data } = useQuery({ queryKey: ["school-packs"], queryFn: () => SchoolApi.packs(), refetchInterval: 60_000 });
  const [pack, setPack] = useState<SchoolPack | null>(null);
  const packs = data?.packs ?? [];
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
