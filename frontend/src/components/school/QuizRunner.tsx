// One question at a time: loads from the school API (free practice or a lesson check), answers, explains,
// shows the reveal on chart questions, pops XP and confetti. The page around it drives the big bot.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, X, ArrowRight, Image as ImageIcon, CandlestickChart, Table2, PlayCircle, Bell, BellOff } from "lucide-react";
import { loadPrefs, savePrefs, sfx, warmSfx } from "@/lib/speech";
import { SeanBot, type BotMood } from "@/components/school/SeanBot";
import { LessonChart } from "@/components/school/LessonChart";
import { SpeakButton } from "@/components/school/SpeakButton";
import {
  SchoolApi, LINES, LETTERS, pick, photoUrl,
  type QuizSource, type SchoolQuestion, type SchoolAnswerResult, type LessonProgress, type LessonAward, type SchoolTable,
} from "@/lib/school";

const CONFETTI_COLORS = ["hsl(39 95% 55%)", "hsl(152 88% 45%)", "hsl(200 90% 60%)", "hsl(350 90% 65%)", "hsl(48 100% 65%)"];

type Props = {
  source: QuizSource;
  onBot?: (mood: BotMood, line: string) => void;
  /** check mode: called when the round has no more questions (or the lesson was just passed) */
  renderDone?: (p: { progress?: LessonProgress; award?: LessonAward | null; retry: () => void }) => ReactNode;
  empty?: ReactNode;
};

export function QuizRunner({ source, onBot, renderDone, empty }: Props) {
  const qc = useQueryClient();
  const [q, setQ] = useState<SchoolQuestion | null>(null);
  const [practice, setPractice] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [result, setResult] = useState<SchoolAnswerResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [pop, setPop] = useState<{ xp: number; k: number } | null>(null);
  const [burst, setBurst] = useState(0);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [showHint, setShowHint] = useState(false);
  const [done, setDone] = useState<{ progress?: LessonProgress; award?: LessonAward | null } | null>(null);
  const [award, setAward] = useState<LessonAward | null>(null);
  const [total, setTotal] = useState(0);
  const [sound, setSound] = useState(() => loadPrefs().sfx);
  const soundOn = useRef(sound);
  soundOn.current = sound;
  const seen = useRef<string[]>([]);
  const shownAt = useRef(Date.now());
  const thinkTimer = useRef<ReturnType<typeof setTimeout>>();
  const bot = useRef(onBot);
  bot.current = onBot;
  const srcKey = JSON.stringify(source);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const exclude = source.kind === "check" ? seen.current : q ? [q.id] : [];
      const r = await SchoolApi.next(source, exclude);
      const nq = r.questions[0] ?? null;
      setTotal(r.counts.total);
      setChosen(null);
      setResult(null);
      setShowHint(false);
      setPractice(Boolean(r.practice));
      shownAt.current = Date.now();
      if (!nq && source.kind === "check") {
        setQ(null);
        setDone({ progress: r.progress, award });
        const pct = Math.round((r.progress?.pct ?? 0) * 100);
        if (r.progress?.passed) bot.current?.("party", pick(LINES.passed, { n: source.lesson, stars: r.progress.stars }));
        else bot.current?.("think", pick(LINES.retry, { pct }));
        return;
      }
      setQ(nq);
      if (!nq) {
        bot.current?.(r.counts.total === 0 ? "sleep" : "party", pick(r.counts.total === 0 ? LINES.empty : LINES.cleared));
      } else {
        if (r.practice) bot.current?.("idle", pick(LINES.practice));
        else if (nq.was_wrong) bot.current?.("idle", "This one got you last time. Revenge trade? (The good kind.)");
        clearTimeout(thinkTimer.current);
        thinkTimer.current = setTimeout(() => {
          if (Math.random() < 0.6) bot.current?.("think", pick(LINES.thinking));
        }, 14_000);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      bot.current?.("sad", "I can't reach the server right now. Check the connection and try again.");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [srcKey, q, award]);

  // new source (mode / lesson / pack changed): start fresh
  useEffect(() => {
    seen.current = [];
    setDone(null);
    setAward(null);
    setQ(null);
    load();
    return () => clearTimeout(thinkTimer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [srcKey]);

  const answer = useCallback(
    async (i: number) => {
      if (!q || result || busy) return;
      setBusy(true);
      setChosen(i);
      clearTimeout(thinkTimer.current);
      if (soundOn.current) warmSfx();
      try {
        const r = await SchoolApi.answer(q.id, i, Date.now() - shownAt.current);
        seen.current = [...seen.current, q.id];
        setResult(r);
        setPop({ xp: r.xp, k: Date.now() });
        const combo = r.player.combo;
        if (soundOn.current) {
          sfx(r.lesson_passed || (r.correct && r.leveled_up) ? "win" : !r.correct ? "wrong" : combo >= 3 ? "combo" : "right");
        }
        if (r.lesson_passed) {
          setAward(r.lesson_passed);
          bot.current?.("party", pick(LINES.passed, { n: r.lesson_passed.lesson, stars: r.lesson_passed.stars }));
          setBurst(Date.now());
        } else if (r.correct) {
          if (r.leveled_up) {
            bot.current?.("party", pick(LINES.levelUp, { title: r.player.title }));
            setBurst(Date.now());
          } else if (combo >= 3) {
            bot.current?.("party", pick(LINES.combo, { n: combo }));
            if (combo % 5 === 0) setBurst(Date.now());
          } else {
            bot.current?.("happy", pick(LINES.right));
          }
        } else {
          bot.current?.("sad", pick(LINES.wrong));
        }
        qc.setQueryData(["school-state"], (old: unknown) =>
          old && typeof old === "object" ? { ...(old as object), player: r.player, counts: r.counts } : old,
        );
        qc.invalidateQueries({ queryKey: ["school-state"] });
        qc.invalidateQueries({ queryKey: ["school-path"] });
        if (source.kind === "check") qc.invalidateQueries({ queryKey: ["school-lesson", source.lesson] });
      } catch (e) {
        setChosen(null);
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [q, result, busy, qc, source],
  );

  const next = useCallback(() => {
    if (award && source.kind === "check") {
      setQ(null);
      setDone({ progress: result?.progress, award });
      return;
    }
    load();
  }, [award, source.kind, load, result]);

  const retry = useCallback(() => {
    seen.current = [];
    setDone(null);
    load();
  }, [load]);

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

  if (done && renderDone) return <>{renderDone({ ...done, retry })}</>;

  if (loading && !q) {
    return (
      <div className="sq-card">
        <div className="sq-empty">
          <SeanBot mood="think" size={96} />
          <p>Finding you a good question…</p>
        </div>
      </div>
    );
  }
  if (!q) {
    return (
      <div className="sq-card">
        {empty ?? (
          <div className="sq-empty">
            <SeanBot mood={total ? "party" : "sleep"} size={110} />
            <p>{total ? "Every question here is answered. Pick Random to practise, or open your next lesson." : "No questions here yet."}</p>
          </div>
        )}
        {error && <p className="sq-muted" style={{ marginTop: 10, color: "hsl(var(--destructive))" }}>{error}</p>}
      </div>
    );
  }

  const checkProgress = source.kind === "check" ? result?.progress : undefined;
  return (
    <>
    <div className="sq-card" key={q.id}>
      <div className="sq-meta">
        {source.kind === "check" ? <span className="sq-pill is-check">Level {q.lesson} challenge</span>
          : <span className="sq-pill">{q.pack?.startsWith("video") ? "Video" : q.lesson ? `Level ${q.lesson}` : "Bonus"}</span>}
        {q.topic && <span className="sq-pill">{q.topic}</span>}
        <span className={`sq-pill lv-${q.level}`}>{q.level}</span>
        {q.chart && <span className="sq-pill"><CandlestickChart className="sq-inline-ic" /> real chart</span>}
        {q.photo && <span className="sq-pill"><ImageIcon className="sq-inline-ic" /> photo</span>}
        {q.table && <span className="sq-pill"><Table2 className="sq-inline-ic" /> numbers</span>}
        {q.was_wrong && <span className="sq-pill is-review">rematch</span>}
        {practice && !q.was_wrong && <span className="sq-pill">practice</span>}
        <SpeakButton text={`${q.question} ${q.options.map((o, i) => `${LETTERS[i]}: ${o}.`).join(" ")}`} />
        <button type="button" className={`sq-speak sq-sfx${sound ? "" : " is-off"}`}
          onClick={() => {
            const on = !sound;
            setSound(on);
            savePrefs({ ...loadPrefs(), sfx: on });
            if (on) sfx("right");
          }}
          aria-label={sound ? "Answer sounds on (click to turn off)" : "Answer sounds off (click to turn on)"}
          title={sound ? "Answer sounds on" : "Answer sounds off"}>
          {sound ? <Bell className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />}
          <span>{sound ? "Sounds" : "Muted"}</span>
        </button>
      </div>

      <div className="sq-question">{q.question}</div>

      {q.pack?.startsWith("video") && q.pack_title && (
        <div className="sq-source">
          <PlayCircle className="sq-inline-ic" /> From the video: {q.source_url
            ? <a href={q.source_url} target="_blank" rel="noopener noreferrer">{q.pack_title}</a>
            : q.pack_title}
        </div>
      )}

      {q.chart && <LessonChart chart={q.chart} reveal={result?.reveal ?? null} height={280} />}
      {q.table && <DataTable table={q.table} />}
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
          {showHint ? <>Hint: {q.hint}</> : <button type="button" onClick={() => setShowHint(true)}>Need a hint?</button>}
        </div>
      )}

      <div className="sq-options" role="group" aria-label="Answers">
        {q.options.map((opt, i) => {
          const isRight = result && i === result.answer;
          const isWrong = result && i === chosen && !result.correct;
          const cls = isRight ? " is-right" : isWrong ? " is-wrong" : result ? " is-dim" : "";
          return (
            <button key={i} type="button" className={`sq-opt${cls}`} onClick={() => answer(i)} disabled={Boolean(result) || busy}>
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
              {award && source.kind === "check" ? "See my result" : "Next question"} <ArrowRight className="h-4 w-4" />
            </button>
            <span className="sq-keys">Enter = next</span>
            {checkProgress && (
              <span className="sq-keys" style={{ marginLeft: "auto" }}>
                Level challenge: {checkProgress.answered}/{checkProgress.total} answered · {Math.round(checkProgress.pct * 100)}% right (need 80%)
              </span>
            )}
          </div>
        </>
      )}
      {!result && <div className="sq-actions"><span className="sq-keys">Keys: 1-4 or A-D to answer</span></div>}

      {pop && result && <span key={pop.k} className={`sq-xp-pop${result.correct ? "" : " is-small"}`}>+{pop.xp} XP</span>}
      {burst > 0 && <Confetti key={burst} />}
      {error && <p className="sq-muted" style={{ marginTop: 10, color: "hsl(var(--destructive))" }}>{error}</p>}
    </div>
    {lightbox && (
      <div className="sq-lightbox" onClick={() => setLightbox(null)} role="dialog" aria-label="Zoomed chart">
        <img src={lightbox} alt="Zoomed chart" />
      </div>
    )}
    </>
  );
}

export function DataTable({ table }: { table: SchoolTable }) {
  return (
    <div className="sq-table-wrap">
      {table.title && <div className="sq-table-title">{table.title}</div>}
      <table className="sq-table">
        <thead>
          <tr>{table.cols.map((c, i) => <th key={i}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {table.rows.map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Confetti() {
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
