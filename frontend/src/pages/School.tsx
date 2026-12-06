import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Flame, CalendarCheck, Target, Zap, Sparkles, RotateCcw, Shuffle, Inbox, Check, X, ArrowRight, Image as ImageIcon,
} from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import { SeanBot, type BotMood } from "@/components/school/SeanBot";
import "@/components/school/school.css";
import {
  SchoolApi, LINES, LETTERS, pick, photoUrl,
  type SchoolMode, type SchoolQuestion, type SchoolAnswerResult, type SchoolPlayer,
} from "@/lib/school";
import { fmtLocal } from "@/lib/tz";

const MODES: { key: SchoolMode; label: string; icon: typeof Sparkles }[] = [
  { key: "smart", label: "Smart mix", icon: Sparkles },
  { key: "new", label: "New", icon: Inbox },
  { key: "review", label: "Mistakes", icon: RotateCcw },
  { key: "random", label: "Random", icon: Shuffle },
];

const CONFETTI_COLORS = ["hsl(39 95% 55%)", "hsl(152 88% 45%)", "hsl(200 90% 60%)", "hsl(350 90% 65%)", "hsl(48 100% 65%)"];

export default function School() {
  const qc = useQueryClient();
  const { data: st, isError: stateError } = useQuery({
    queryKey: ["school-state"],
    queryFn: () => SchoolApi.state(),
    refetchInterval: 30_000,
  });

  const [mode, setMode] = useState<SchoolMode>("smart");
  const [lesson, setLesson] = useState(0);
  const [q, setQ] = useState<SchoolQuestion | null>(null);
  const [practice, setPractice] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [result, setResult] = useState<SchoolAnswerResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [mood, setMood] = useState<BotMood>("idle");
  const [line, setLine] = useState(() => pick(LINES.hello));
  const [pop, setPop] = useState<{ xp: number; k: number } | null>(null);
  const [burst, setBurst] = useState(0);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [showHint, setShowHint] = useState(false);
  const shownAt = useRef(Date.now());
  const thinkTimer = useRef<ReturnType<typeof setTimeout>>();

  const player: SchoolPlayer | undefined = result?.player ?? st?.player;
  const counts = result?.counts ?? st?.counts;

  const loadNext = useCallback(
    async (m: SchoolMode = mode, l: number = lesson, skip: string[] = []) => {
      setLoading(true);
      setError(null);
      try {
        const r = await SchoolApi.next(m, l, skip);
        const nq = r.questions[0] ?? null;
        setQ(nq);
        setPractice(Boolean(r.practice));
        setChosen(null);
        setResult(null);
        setShowHint(false);
        shownAt.current = Date.now();
        if (!nq) {
          setMood(r.counts.total === 0 ? "sleep" : "party");
          setLine(pick(r.counts.total === 0 ? LINES.empty : LINES.cleared));
        } else {
          setMood("idle");
          if (r.practice) setLine(pick(LINES.practice));
          else if (nq.was_wrong) setLine("This one got you last time. Revenge trade? (The good kind.)");
          clearTimeout(thinkTimer.current);
          thinkTimer.current = setTimeout(() => {
            setMood((md) => (md === "idle" ? "think" : md));
            setLine((ln) => (Math.random() < 0.6 ? pick(LINES.thinking) : ln));
          }, 12_000);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setMood("sad");
        setLine("I can't reach the server right now. Check the connection and try again.");
      } finally {
        setLoading(false);
      }
    },
    [mode, lesson],
  );

  useEffect(() => {
    loadNext(mode, lesson);
    return () => clearTimeout(thinkTimer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, lesson]);

  const answer = useCallback(
    async (i: number) => {
      if (!q || result || busy) return;
      setBusy(true);
      setChosen(i);
      clearTimeout(thinkTimer.current);
      try {
        const r = await SchoolApi.answer(q.id, i, Date.now() - shownAt.current);
        setResult(r);
        setPop({ xp: r.xp, k: Date.now() });
        const combo = r.player.combo;
        if (r.correct) {
          if (r.leveled_up) {
            setMood("party");
            setLine(pick(LINES.levelUp, { title: r.player.title }));
            setBurst(Date.now());
          } else if (combo >= 3) {
            setMood("party");
            setLine(pick(LINES.combo, { n: combo }));
            if (combo % 5 === 0) setBurst(Date.now());
          } else {
            setMood("happy");
            setLine(pick(LINES.right));
          }
        } else {
          setMood("sad");
          setLine(pick(LINES.wrong));
        }
        qc.setQueryData(["school-state"], (old: unknown) =>
          old && typeof old === "object" ? { ...(old as object), player: r.player, counts: r.counts } : old,
        );
        qc.invalidateQueries({ queryKey: ["school-state"] });
      } catch (e) {
        setChosen(null);
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [q, result, busy, qc],
  );

  const next = useCallback(() => loadNext(mode, lesson, q ? [q.id] : []), [loadNext, mode, lesson, q]);

  // keyboard: 1-4 / A-D answer, Enter / N / Space next
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (lightbox) {
        if (e.key === "Escape") setLightbox(null);
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA") return;
      if (!q) return;
      if (!result) {
        const k = e.key.toUpperCase();
        let idx = ["1", "2", "3", "4"].indexOf(k);
        if (idx < 0) idx = LETTERS.indexOf(k);
        if (idx >= 0 && idx < q.options.length) {
          e.preventDefault();
          answer(idx);
        }
      } else if (e.key === "Enter" || e.key === " " || e.key.toLowerCase() === "n") {
        e.preventDefault();
        next();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [q, result, answer, next, lightbox]);

  const lessonOptions = useMemo(() => st?.lessons ?? [], [st]);
  const xpPct = player ? Math.min(100, Math.round((player.level_xp / Math.max(1, player.level_need)) * 100)) : 0;

  return (
    <PageLayout>
      <div className="sq-page">
        {/* ── hero: the bot + the scoreboard ── */}
        <section className="sq-hero" aria-label="SEAN bot and score">
          <div className="sq-botzone">
            <SeanBot mood={mood} size={118} />
            <div className="sq-bubble" aria-live="polite">
              <span className="sq-bubble-name">SEAN BOT</span>
              {line}
            </div>
          </div>
          <div className="sq-hud">
            <div className="sq-levelbox">
              <div className="sq-levelrow">
                <span className="sq-label">Level</span>
                <span className="sq-levelnum">{player?.level ?? 1}</span>
                <span className="sq-leveltitle">{player?.title ?? "Candle Rookie"}</span>
              </div>
              <div className="sq-xpbar" role="progressbar" aria-valuenow={xpPct} aria-valuemin={0} aria-valuemax={100}>
                <div className="sq-xpfill" style={{ width: `${xpPct}%` }} />
              </div>
              <div className="sq-xptext">
                {player ? `${player.level_xp} / ${player.level_need} XP to ${player.next_title}` : "0 XP"} · total {player?.xp ?? 0} XP
              </div>
            </div>
            <div className="sq-stats">
              <Stat icon={<Flame className="sq-ic sq-hot" />} value={player?.combo ?? 0} label="Combo" />
              <Stat icon={<CalendarCheck className="sq-ic sq-gold" />} value={`${player?.day_streak ?? 0}d`} label="Day streak" />
              <Stat
                icon={<Target className="sq-ic sq-good" />}
                value={player?.accuracy == null ? "-" : `${Math.round(player.accuracy * 100)}%`}
                label="Accuracy"
              />
              <Stat icon={<Zap className="sq-ic sq-gold" />} value={player?.today ?? 0} label="Today" />
            </div>
          </div>
        </section>

        {/* ── the quiz ── */}
        <div className="sq-main">
          <div className="sq-controls">
            {MODES.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                type="button"
                className={`sq-chip${mode === key ? " is-on" : ""}`}
                onClick={() => setMode(key)}
                aria-pressed={mode === key}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
                {key === "new" && counts ? <span className="sq-chip-count">{counts.new}</span> : null}
                {key === "review" && counts ? <span className="sq-chip-count">{counts.review}</span> : null}
              </button>
            ))}
            <select
              className="sq-select"
              value={lesson}
              onChange={(e) => setLesson(Number(e.target.value))}
              aria-label="Lesson"
            >
              <option value={0}>All lessons</option>
              {lessonOptions.map((l) => (
                <option key={l.lesson} value={l.lesson}>
                  Lesson {l.lesson}
                  {l.topic ? ` · ${l.topic}` : ""} ({l.answered}/{l.total})
                </option>
              ))}
            </select>
          </div>

          {stateError && !st ? (
            <div className="sq-card">
              <div className="sq-empty">
                <SeanBot mood="sad" size={96} />
                <p>The quiz server isn't answering yet. If this page is brand new, the server part may still be deploying.</p>
              </div>
            </div>
          ) : loading && !q ? (
            <div className="sq-card">
              <div className="sq-empty">
                <SeanBot mood="think" size={96} />
                <p>Finding you a good question…</p>
              </div>
            </div>
          ) : !q ? (
            <div className="sq-card">
              <div className="sq-empty">
                <SeanBot mood={counts?.total ? "party" : "sleep"} size={110} />
                {counts?.total ? (
                  <>
                    <p>Every question here is answered. Practise old ones, or ask the SEAN SCHOOL teacher for a new pack.</p>
                    <button type="button" className="sq-btn" onClick={() => setMode("random")}>
                      <Shuffle className="h-4 w-4" /> Practise
                    </button>
                  </>
                ) : (
                  <p>
                    No questions yet. In the SEAN SCHOOL lesson chat, type <code>QUIZ BOT</code> and the teacher will
                    send a pack of questions here (some with chart photos).
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="sq-card" key={q.id}>
              <div className="sq-meta">
                <span className="sq-pill">{q.lesson ? `Lesson ${q.lesson}` : "Bonus"}</span>
                {q.topic && <span className="sq-pill">{q.topic}</span>}
                <span className={`sq-pill lv-${q.level}`}>{q.level}</span>
                {q.photo && (
                  <span className="sq-pill">
                    <ImageIcon className="h-3 w-3" style={{ display: "inline", verticalAlign: "-2px" }} /> photo
                  </span>
                )}
                {q.was_wrong && <span className="sq-pill is-review">rematch</span>}
                {practice && !q.was_wrong && <span className="sq-pill">practice</span>}
              </div>

              <div className="sq-question">{q.question}</div>

              {q.photo && (
                <img
                  className="sq-photo"
                  src={photoUrl(q.photo)}
                  alt="Chart for this question (click to zoom)"
                  onClick={() => setLightbox(photoUrl(q.photo!))}
                />
              )}

              {q.hint && !result && (
                <div className="sq-hint">
                  {showHint ? (
                    <>Hint: {q.hint}</>
                  ) : (
                    <button type="button" onClick={() => setShowHint(true)}>Need a hint?</button>
                  )}
                </div>
              )}

              <div className="sq-options" role="group" aria-label="Answers">
                {q.options.map((opt, i) => {
                  const isRight = result && i === result.answer;
                  const isWrong = result && i === chosen && !result.correct;
                  const cls = isRight ? " is-right" : isWrong ? " is-wrong" : result ? " is-dim" : "";
                  return (
                    <button
                      key={i}
                      type="button"
                      className={`sq-opt${cls}`}
                      onClick={() => answer(i)}
                      disabled={Boolean(result) || busy}
                    >
                      <span className="sq-letter">{LETTERS[i]}</span>
                      <span>{opt}</span>
                      {isRight && <Check className="sq-mark sq-good" />}
                      {isWrong && <X className="sq-mark" style={{ color: "hsl(var(--destructive))" }} />}
                    </button>
                  );
                })}
              </div>

              {result && (
                <>
                  <div className={`sq-explain${result.correct ? "" : " is-wrong"}`}>
                    <span className="sq-explain-head" style={{ color: result.correct ? "hsl(var(--accent))" : "hsl(var(--destructive))" }}>
                      {result.correct ? "Correct" : `Not quite. The answer is ${LETTERS[result.answer]}`}
                      {result.repeat ? " · repeat (half XP)" : ""}
                    </span>
                    {result.explain || "No explanation was given for this one."}
                  </div>
                  {result.answer_photo && (
                    <img
                      className="sq-photo"
                      style={{ marginTop: 14 }}
                      src={photoUrl(result.answer_photo)}
                      alt="Answer chart (click to zoom)"
                      onClick={() => setLightbox(photoUrl(result.answer_photo!))}
                    />
                  )}
                  <div className="sq-actions">
                    <button type="button" className="sq-btn" onClick={next} autoFocus>
                      Next question <ArrowRight className="h-4 w-4" />
                    </button>
                    <span className="sq-keys">Enter = next</span>
                  </div>
                </>
              )}
              {!result && <div className="sq-actions"><span className="sq-keys">Keys: 1-4 or A-D to answer</span></div>}

              {pop && result && (
                <span key={pop.k} className={`sq-xp-pop${result.correct ? "" : " is-small"}`}>+{pop.xp} XP</span>
              )}
              {burst > 0 && <Confetti key={burst} />}
              {error && <p className="sq-muted" style={{ marginTop: 10, color: "hsl(var(--destructive))" }}>{error}</p>}
            </div>
          )}
        </div>

        {/* ── side: lessons + recent answers ── */}
        <aside className="sq-side">
          <div className="sq-panel">
            <h3>Lessons</h3>
            {lessonOptions.length === 0 && <p className="sq-muted">Questions appear here lesson by lesson.</p>}
            {lessonOptions.map((l) => (
              <div className="sq-lesson" key={l.lesson}>
                <span className="sq-lesson-name">
                  {l.lesson ? `Lesson ${l.lesson}` : "Bonus"}
                  {l.topic ? ` · ${l.topic}` : ""}
                </span>
                <span className="sq-lesson-num">
                  {l.answered}/{l.total}
                  {l.answered ? ` · ${Math.round((l.correct / l.answered) * 100)}%` : ""}
                </span>
                <div className="sq-minibar">
                  <span style={{ width: `${l.total ? Math.round((l.answered / l.total) * 100) : 0}%` }} />
                </div>
              </div>
            ))}
          </div>
          <div className="sq-panel">
            <h3>Recent answers</h3>
            {(st?.recent ?? []).length === 0 && <p className="sq-muted">Nothing yet. Your first answer shows up here.</p>}
            {(st?.recent ?? []).slice(0, 8).map((r) => (
              <div className="sq-recent" key={r.id + r.at}>
                {r.correct ? <Check className="sq-ic sq-good" /> : <X className="sq-ic" style={{ color: "hsl(var(--destructive))" }} />}
                <div style={{ minWidth: 0 }}>
                  <div className="sq-recent-q">{r.question}</div>
                  <span className="sq-muted" style={{ fontSize: 11 }}>
                    {fmtLocal(r.at)} · +{r.xp} XP
                  </span>
                  <span className="sq-src">{r.source === "chat" ? "chat" : "dashboard"}</span>
                </div>
              </div>
            ))}
          </div>
        </aside>
      </div>

      {lightbox && (
        <div className="sq-lightbox" onClick={() => setLightbox(null)} role="dialog" aria-label="Zoomed chart">
          <img src={lightbox} alt="Zoomed chart" />
        </div>
      )}
    </PageLayout>
  );
}

function Stat({ icon, value, label }: { icon: React.ReactNode; value: React.ReactNode; label: string }) {
  return (
    <div className="sq-stat">
      <div className="sq-stat-top">
        {icon}
        <span className="sq-stat-val">{value}</span>
      </div>
      <span className="sq-label">{label}</span>
    </div>
  );
}

function Confetti() {
  const bits = useMemo(
    () =>
      Array.from({ length: 26 }, (_, i) => {
        const a = (i / 26) * Math.PI * 2 + Math.random() * 0.4;
        const d = 120 + Math.random() * 160;
        return {
          x: `${Math.cos(a) * d}px`,
          y: `${Math.sin(a) * d - 60}px`,
          r: `${Math.round(Math.random() * 720 - 360)}deg`,
          c: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
          delay: `${Math.random() * 0.12}s`,
        };
      }),
    [],
  );
  return (
    <div className="sq-confetti" aria-hidden="true">
      {bits.map((b, i) => (
        <span
          key={i}
          className="sq-bit"
          style={{ ["--x" as string]: b.x, ["--y" as string]: b.y, ["--r" as string]: b.r, ["--c" as string]: b.c, animationDelay: b.delay }}
        />
      ))}
    </div>
  );
}
