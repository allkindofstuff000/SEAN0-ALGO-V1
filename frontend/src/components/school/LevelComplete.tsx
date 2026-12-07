// Full-screen "LEVEL N COMPLETE" moment after a lesson check is passed: stars stamp in one by one, the bonus XP
// counts up, the next level unlocks. Esc / the buttons close it.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Star, ArrowRight, Map as MapIcon, Unlock, RotateCcw, Crown, NotebookPen } from "lucide-react";
import { SeanBot } from "./SeanBot";
import { Confetti } from "./QuizRunner";
import { WORLDS, worldOf, type LessonAward } from "@/lib/school";

export function useCountUp(target: number, ms = 900, from = 0): number {
  const [v, setV] = useState(from);
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setV(target);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      setV(Math.round(from + (target - from) * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms, from]);
  return v;
}

export function LevelComplete({ award, title, pct, nextTitle, homework, onHomework, onNext, onMap, onRetry, onClose }: {
  award: LessonAward;
  /** this level has homework: it just opened */
  homework?: boolean;
  onHomework?: () => void;
  title: string;
  pct: number;
  nextTitle?: string | null;
  onNext: () => void;
  onMap: () => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  const xp = useCountUp(award.bonus_xp, 1100);
  const nextBtn = useRef<HTMLButtonElement>(null);
  const w = WORLDS[worldOf(award.lesson)];
  const next = award.next_lesson;
  const newWorld = next ? worldOf(next) !== worldOf(award.lesson) : false;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const t = setTimeout(() => nextBtn.current?.focus(), 1400);
    return () => {
      window.removeEventListener("keydown", onKey);
      clearTimeout(t);
    };
  }, [onClose]);

  return createPortal(
    <div className="lc-overlay" role="dialog" aria-modal="true" aria-label={`Level ${award.lesson} complete`}
      style={{ ["--wh" as string]: String(w?.hue ?? 39) }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="lc-card">
        <Confetti />
        <div className="lc-rays" aria-hidden="true" />
        <div className="lc-bot"><SeanBot mood="party" size={110} /></div>
        <div className="lc-eyebrow">World {worldOf(award.lesson)} · {w?.name}</div>
        <div className="lc-level">Level {award.lesson}</div>
        <div className="lc-complete">Complete!</div>
        <div className="lc-name">{title}</div>
        <div className="lc-stars" aria-label={`${award.stars} of 3 stars`}>
          {[1, 2, 3].map((i) => (
            <Star key={i} className={`lc-star${i <= award.stars ? " on" : ""}`} style={{ animationDelay: `${0.45 + i * 0.28}s` }} />
          ))}
        </div>
        <div className="lc-xp">+{xp} <span>bonus XP</span></div>
        <div className="lc-small">{pct}% right · stars come from your first try (95%+ = 3, 80%+ = 2)</div>
        {next ? (
          <div className="lc-unlock">
            <Unlock className="h-4 w-4" />
            <span>
              {newWorld ? <><b>World {worldOf(next)}: {WORLDS[worldOf(next)]?.name}</b> unlocked · </> : null}
              Level {next} unlocked{nextTitle ? `: ${nextTitle}` : ""}
            </span>
          </div>
        ) : (
          <div className="lc-unlock"><Crown className="h-4 w-4" /><span>That was the last level on the server. Legend.</span></div>
        )}
        {homework && (
          <div className="lc-unlock lc-hw">
            <NotebookPen className="h-4 w-4" />
            <span><b>Homework {award.lesson}</b> is open: practise this level on your own chart. Hand it in to open the next level's challenge.</span>
          </div>
        )}
        <div className="lc-actions">
          {next && (
            <button type="button" ref={nextBtn} className="sq-btn lc-go" onClick={onNext}>
              Play level {next} <ArrowRight className="h-4 w-4" />
            </button>
          )}
          {homework && onHomework && (
            <button type="button" className="sq-chip" onClick={onHomework}><NotebookPen className="h-3.5 w-3.5" /> Homework {award.lesson}</button>
          )}
          <button type="button" className="sq-chip" onClick={onMap}><MapIcon className="h-3.5 w-3.5" /> World map</button>
          <button type="button" className="sq-chip" onClick={onRetry}><RotateCcw className="h-3.5 w-3.5" /> Practise again</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
