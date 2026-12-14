// One question at a time: loads from the school API (free practice or a lesson check), answers, explains,
// shows the reveal on chart questions, pops XP and confetti. Card look copied from the owner's Replit mock-up (2026-12-14).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, XCircle, ArrowRight, Bell, BellOff } from "lucide-react";
import { clsx } from "clsx";
import { loadPrefs, savePrefs, sfx, warmSfx } from "@/lib/speech";
import type { BotMood } from "@/components/school/SeanBot";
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
  /** left side of the toolbar above the card (Practice: mode / difficulty / lesson pickers) */
  controls?: ReactNode;
};

export function QuizRunner({ source, onBot, renderDone, empty, controls }: Props) {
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

  /** each load gets a number: a slow reply for an older filter must not replace the newer one */
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    try {
      const exclude = source.kind === "check" ? seen.current : q ? [q.id] : [];
      const r = await SchoolApi.next(source, exclude);
      if (seq !== loadSeq.current) return;          // a newer request is running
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
      if (seq !== loadSeq.current) return;
      setError(e instanceof Error ? e.message : String(e));
      bot.current?.("sad", "I can't reach the server right now. Check the connection and try again.");
    } finally {
      if (seq === loadSeq.current) setLoading(false);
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
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA") return;
      // an open dropdown (difficulty / level menu) owns the keys
      if (e.defaultPrevented || el?.closest?.('[role="menu"],[role="menuitem"],[role="listbox"],[role="option"],[role="dialog"]')) return;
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

  const soundBtn = (
    <button
      type="button"
      onClick={() => {
        const on = !sound;
        setSound(on);
        savePrefs({ ...loadPrefs(), sfx: on });
        if (on) sfx("right");
      }}
      title={sound ? "Mute answer sounds" : "Enable answer sounds"}
      className={clsx(
        "inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs cursor-pointer transition-colors",
        sound ? "bg-[#131722] border-white/[0.08] text-foreground" : "bg-transparent border-white/[0.06] text-muted-foreground",
      )}
    >
      {sound ? <Bell className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />}
      <span className="hidden sm:inline">{sound ? "Sounds On" : "Muted"}</span>
    </button>
  );
  const toolbar = (
    <div className="flex flex-wrap items-center justify-between gap-2.5">
      {controls ?? <span />}
      <div className="flex items-center gap-1.5">
        {q && (
          <SpeakButton
            text={`${q.question} ${q.options.map((o, i) => `${LETTERS[i]}: ${o}.`).join(" ")}`}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#131722] border border-white/[0.08] text-xs text-muted-foreground hover:text-foreground cursor-pointer"
          />
        )}
        {soundBtn}
      </div>
    </div>
  );

  if (loading && !q) {
    return (
      <div className="space-y-4">
        {toolbar}
        <section className="rounded-lg bg-[#131722] border border-white/[0.08] px-6 py-12 text-center text-xs text-muted-foreground">
          Finding you a good question…
        </section>
      </div>
    );
  }
  if (!q) {
    return (
      <div className="space-y-4">
        {toolbar}
        <section className="rounded-lg bg-[#131722] border border-white/[0.08] px-6 py-12 text-center text-xs text-muted-foreground">
          {empty ?? (total ? "Every question here is answered. Pick Random to practise, or open your next level." : "No questions here yet.")}
          {error && <p className="mt-2 text-[#F6465D]">{error}</p>}
        </section>
      </div>
    );
  }

  const checkProgress = source.kind === "check" ? result?.progress : undefined;
  const diffCls =
    q.level === "easy"
      ? "text-[#0ECB81] bg-[#0ECB81]/10 border-[#0ECB81]/25"
      : q.level === "medium"
        ? "text-[#F7A600] bg-[#F7A600]/10 border-[#F7A600]/25"
        : "text-[#F6465D] bg-[#F6465D]/10 border-[#F6465D]/25";
  const pos = Math.min(total || 1, seen.current.length + (result ? 0 : 1));
  return (
    <div className="space-y-4">
      {toolbar}
      <section className="relative rounded-lg bg-[#131722] border border-white/[0.08] p-5 space-y-4" key={q.id}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono uppercase tracking-wider">
            <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-foreground">
              {q.lesson ? `Level ${q.lesson}` : "Bonus"}
              {source.kind === "check" ? " check" : ""}
            </span>
            {q.topic && <span className="text-muted-foreground">{q.topic}</span>}
            <span className={clsx("px-1.5 py-0.5 rounded border font-semibold", diffCls)}>{q.level}</span>
            {q.was_wrong && <span className="text-[#F7A600]">rematch</span>}
            {practice && !q.was_wrong && <span className="text-muted-foreground">practice</span>}
          </div>
          {total > 0 && (
            <span className="text-[11px] font-mono text-muted-foreground tabular-nums">
              {Math.max(1, pos)} / {total}
            </span>
          )}
        </div>

        <h2 className="text-base font-semibold text-foreground leading-snug">{q.question}</h2>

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
          <div className="text-[11px] text-muted-foreground">
            {showHint ? (
              <>Hint: {q.hint}</>
            ) : (
              <button type="button" className="text-[#F7A600] hover:underline cursor-pointer" onClick={() => setShowHint(true)}>
                Need a hint?
              </button>
            )}
          </div>
        )}

        <div className="space-y-2" role="group" aria-label="Answers">
          {q.options.map((opt, i) => {
            const revealed = Boolean(result);
            const isRight = result != null && i === result.answer;
            const isChosen = chosen === i;
            const isWrong = result != null && isChosen && !result.correct;
            return (
              <button
                key={i}
                type="button"
                disabled={revealed || busy}
                onClick={() => answer(i)}
                className={clsx(
                  "w-full text-left px-3.5 py-2.5 rounded-md border text-xs transition-colors flex items-center justify-between gap-3",
                  !revealed && "bg-background/60 border-white/[0.08] hover:border-white/25 hover:bg-white/[0.04] text-foreground cursor-pointer",
                  !revealed && busy && isChosen && "border-white/25",
                  isRight && "bg-[#0ECB81]/10 border-[#0ECB81]/40 text-foreground",
                  isWrong && "bg-[#F6465D]/10 border-[#F6465D]/40 text-foreground",
                  revealed && !isRight && !isWrong && "bg-background/30 border-white/[0.05] text-muted-foreground opacity-55",
                )}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="h-5 w-5 rounded bg-white/[0.06] font-mono text-[10px] font-semibold flex items-center justify-center shrink-0 text-muted-foreground">
                    {LETTERS[i]}
                  </span>
                  <span className="leading-snug">{opt}</span>
                </div>
                {isRight && <CheckCircle2 className="h-4 w-4 text-[#0ECB81] shrink-0" />}
                {isWrong && <XCircle className="h-4 w-4 text-[#F6465D] shrink-0" />}
              </button>
            );
          })}
        </div>

        {result && (
          <div className="rounded-md bg-black/30 border border-white/[0.07] p-3.5 text-xs text-muted-foreground leading-relaxed">
            <span className={clsx("font-semibold mr-1.5", result.correct ? "text-[#0ECB81]" : "text-[#F6465D]")}>
              {result.correct ? `Correct (+${result.xp} XP):` : `Answer ${LETTERS[result.answer]} (+${result.xp} XP):`}
            </span>
            {result.explain || "No explanation was given for this one."}
            {result.repeat ? <span className="text-muted-foreground/70"> (repeat: half XP)</span> : null}
          </div>
        )}
        {result?.answer_photo && (
          <img
            className="sq-photo"
            src={photoUrl(result.answer_photo)}
            alt="Answer chart (click to zoom)"
            onClick={() => setLightbox(photoUrl(result.answer_photo!))}
          />
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-muted-foreground">
          <span className="font-mono">
            {checkProgress
              ? `Level check: ${checkProgress.answered}/${checkProgress.total} answered · ${Math.round(checkProgress.pct * 100)}% right (need 80%)`
              : "Shortcuts: 1–4 / A–D to answer · Enter for next"}
          </span>
          {result && (
            <button
              type="button"
              onClick={next}
              autoFocus
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-foreground text-background hover:bg-foreground/90 text-xs font-semibold cursor-pointer"
            >
              <span>{award && source.kind === "check" ? "See My Result" : "Next Question"}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {pop && result && <span key={pop.k} className={`sq-xp-pop${result.correct ? "" : " is-small"}`}>+{pop.xp} XP</span>}
        {burst > 0 && <Confetti key={burst} />}
        {error && <p className="text-[11px] text-[#F6465D]">{error}</p>}
      </section>
      {lightbox && (
        <div className="sq-lightbox" onClick={() => setLightbox(null)} role="dialog" aria-label="Zoomed chart">
          <img src={lightbox} alt="Zoomed chart" />
        </div>
      )}
    </div>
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
