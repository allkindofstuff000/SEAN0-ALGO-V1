import { motion } from "framer-motion";
import { Check, Flag, Lock, Star, Trophy, PenLine, Play } from "lucide-react";
import { clsx } from "clsx";
import { MiniBot } from "./MiniBot";

// Winding level map of one module, copied from the owner's Replit mock-up (2026-12-14), fed with the real levels.
/** "open" = unlocked and not passed, but not the level you are on (replay or a free pass). */
export type MapLesson = {
  level: number;
  title: string;
  state: "completed" | "current" | "open" | "locked";
  stars: number;
  isBoss: boolean;
  homeworkStatus: "open" | "done" | "none";
};

interface CurriculumMapProps {
  lessons: MapLesson[];
  onOpenLesson: (lesson: MapLesson) => void;
}

// Horizontal position (0..1) for each node; repeats for longer modules.
const X_PATTERN = [0.6, 0.76, 0.6, 0.36, 0.26, 0.42, 0.64, 0.74, 0.5, 0.34];
const VIEW_W = 600;
const ROW_H = 100;
const TOP = 44;

// Deterministic floating "embers" in the background.
const EMBERS = Array.from({ length: 18 }, (_, i) => ({
  left: (i * 37) % 100,
  top: (i * 53) % 100,
  size: 2 + (i % 3),
  delay: (i % 6) * 0.7,
  duration: 5 + (i % 5),
}));

export function CurriculumMap({ lessons, onOpenLesson }: CurriculumMapProps) {
  const points = lessons.map((_, i) => ({
    x: X_PATTERN[i % X_PATTERN.length] * VIEW_W,
    y: TOP + 84 + i * ROW_H,
  }));
  const start = { x: 0.46 * VIEW_W, y: TOP };
  const height = TOP + 84 + (lessons.length - 1) * ROW_H + 80;

  const all = [start, ...points];
  const segment = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const my = (a.y + b.y) / 2;
    return `C ${a.x} ${my}, ${b.x} ${my}, ${b.x} ${b.y}`;
  };

  const currentIdx = lessons.findIndex((l) => l.state === "current");
  const reachedIdx =
    currentIdx >= 0
      ? currentIdx
      : lessons.reduce((acc, l, i) => (l.state === "completed" ? i : acc), -1);

  const buildPath = (from: number, to: number) => {
    if (to <= from) return "";
    let d = `M ${all[from].x} ${all[from].y}`;
    for (let i = from + 1; i <= to; i++) d += ` ${segment(all[i - 1], all[i])}`;
    return d;
  };
  const travelled = buildPath(0, reachedIdx + 1);
  const remaining = buildPath(Math.max(0, reachedIdx + 1), all.length - 1);
  const drawTime = 0.15 * (reachedIdx + 2);

  return (
    <div
      className="relative w-full max-w-[640px] mx-auto"
      style={{ aspectRatio: `${VIEW_W} / ${height}` }}
    >
      {/* Floating embers */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        {EMBERS.map((e, i) => (
          <motion.span
            key={i}
            className="absolute rounded-full bg-[#F7A600]"
            style={{
              left: `${e.left}%`,
              top: `${e.top}%`,
              width: e.size,
              height: e.size,
            }}
            animate={{ y: [0, -24, 0], opacity: [0, 0.55, 0] }}
            transition={{
              duration: e.duration,
              delay: e.delay,
              repeat: Infinity,
              ease: "easeInOut",
            }}
          />
        ))}
      </div>

      <svg
        viewBox={`0 0 ${VIEW_W} ${height}`}
        className="absolute inset-0 h-full w-full"
        aria-hidden
      >
        <defs>
          <linearGradient id="road" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#FFD166" />
            <stop offset="100%" stopColor="#F7A600" />
          </linearGradient>
        </defs>
        {remaining && (
          <path
            d={remaining}
            fill="none"
            stroke="rgba(255,255,255,0.14)"
            strokeWidth={5}
            strokeLinecap="round"
            strokeDasharray="1 12"
          />
        )}
        {travelled && (
          <>
            <motion.path
              d={travelled}
              fill="none"
              stroke="#F7A600"
              strokeOpacity={0.22}
              strokeWidth={16}
              strokeLinecap="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: drawTime, ease: "easeInOut" }}
            />
            <motion.path
              d={travelled}
              fill="none"
              stroke="url(#road)"
              strokeWidth={6}
              strokeLinecap="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: drawTime, ease: "easeInOut" }}
            />
            {/* Light pulses running along the road */}
            <motion.path
              d={travelled}
              fill="none"
              stroke="#FFF4D6"
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeDasharray="6 34"
              initial={{ strokeDashoffset: 0, opacity: 0 }}
              animate={{ strokeDashoffset: -80, opacity: 0.9 }}
              transition={{
                strokeDashoffset: { duration: 1.6, repeat: Infinity, ease: "linear" },
                opacity: { delay: drawTime, duration: 0.4 },
              }}
            />
          </>
        )}
      </svg>

      {/* Start flag */}
      <motion.div
        className="absolute -translate-x-1/2 -translate-y-1/2"
        style={{
          left: `${(start.x / VIEW_W) * 100}%`,
          top: `${(start.y / height) * 100}%`,
        }}
        initial={{ scale: 0, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: "spring", stiffness: 300, damping: 18 }}
      >
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full border border-[#F7A600]/50 bg-[#0B0E11] text-[10px] font-mono font-bold uppercase tracking-wider text-[#F7A600] shadow-[0_0_16px_rgba(247,166,0,0.25)]">
          <Flag className="h-3 w-3" />
          Start
        </span>
      </motion.div>

      {lessons.map((lesson, i) => {
        const p = points[i];
        const labelLeft = p.x > VIEW_W / 2;
        const isCurrent = lesson.state === "current";
        const isDone = lesson.state === "completed";
        const isOpen = lesson.state === "open";
        const isLocked = lesson.state === "locked";
        const appear = 0.05 + i * 0.05;

        return (
          <div
            key={lesson.level}
            className="absolute -translate-x-1/2 -translate-y-1/2"
            style={{
              left: `${(p.x / VIEW_W) * 100}%`,
              top: `${(p.y / height) * 100}%`,
            }}
          >
            <motion.div
              className="relative"
              initial={{ scale: 0, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{
                delay: appear,
                type: "spring",
                stiffness: 320,
                damping: 16,
              }}
            >
              {/* Current-level pulse rings + YOU marker */}
              {isCurrent && (
                <>
                  {[0, 0.8].map((d) => (
                    <motion.span
                      key={d}
                      className="absolute inset-0 rounded-full border-2 border-[#F7A600] pointer-events-none"
                      animate={{ scale: [1, 1.9], opacity: [0.7, 0] }}
                      transition={{
                        duration: 1.6,
                        delay: d,
                        repeat: Infinity,
                        ease: "easeOut",
                      }}
                    />
                  ))}
                  <motion.div
                    className={clsx(
                      "absolute top-1/2 -mt-[38px] flex flex-col items-center pointer-events-none z-10",
                      labelLeft ? "left-full ml-5" : "right-full mr-5"
                    )}
                    animate={{ y: [0, -6, 0] }}
                    transition={{ duration: 1.4, repeat: Infinity, ease: "easeInOut" }}
                  >
                    <MiniBot size={48} />
                    <span className="px-2 py-0.5 rounded-md bg-[#F7A600] text-[10px] font-mono font-black tracking-wider text-black shadow-[0_4px_14px_rgba(247,166,0,0.5)]">
                      YOU
                    </span>
                  </motion.div>
                </>
              )}

              <motion.button
                type="button"
                disabled={isLocked}
                onClick={() => onOpenLesson(lesson)}
                aria-label={`Level ${lesson.level}: ${lesson.title}`}
                whileHover={isLocked ? { x: [0, -3, 3, -2, 0] } : { scale: 1.12, y: -3 }}
                whileTap={isLocked ? undefined : { scale: 0.92, y: 2 }}
                animate={isCurrent ? { scale: [1, 1.06, 1] } : undefined}
                transition={
                  isCurrent
                    ? { duration: 1.6, repeat: Infinity, ease: "easeInOut" }
                    : { type: "spring", stiffness: 400, damping: 14 }
                }
                className={clsx(
                  "relative flex items-center justify-center rounded-full font-mono font-black tabular-nums",
                  isCurrent
                    ? "h-16 w-16 text-xl text-black bg-gradient-to-b from-[#FFD166] to-[#F7A600] border-[3px] border-[#FFF4D6] shadow-[0_6px_0_#A86E00,0_0_32px_rgba(247,166,0,0.6)] cursor-pointer"
                    : isDone || isOpen
                    ? "h-12 w-12 text-base text-black bg-gradient-to-b from-[#FFD166] to-[#E89B00] shadow-[0_5px_0_#9A6500,0_0_18px_rgba(247,166,0,0.3)] cursor-pointer"
                    : "h-12 w-12 text-sm bg-gradient-to-b from-[#262C3A] to-[#1A1F2B] text-white/40 border border-white/[0.08] shadow-[0_5px_0_#0E1118] cursor-not-allowed"
                )}
              >
                {isLocked ? (
                  lesson.isBoss ? (
                    <Trophy className="h-5 w-5" />
                  ) : (
                    <Lock className="h-4 w-4" />
                  )
                ) : isCurrent ? (
                  <Play className="h-6 w-6 fill-current ml-0.5" />
                ) : (
                  lesson.level
                )}

                {/* Corner badge */}
                {isDone && lesson.homeworkStatus !== "open" && (
                  <span className="absolute -top-1 -right-1 h-5 w-5 rounded-full bg-[#0ECB81] border-2 border-[#0B0E11] flex items-center justify-center">
                    <Check className="h-3 w-3 text-black" strokeWidth={4} />
                  </span>
                )}
                {lesson.homeworkStatus === "open" && (
                  <motion.span
                    title="Homework open"
                    className="absolute -top-1 -right-1 h-5 w-5 rounded-full bg-[#0B0E11] border-2 border-[#F7A600] flex items-center justify-center"
                    animate={{ rotate: [0, -14, 14, 0] }}
                    transition={{ duration: 0.6, repeat: Infinity, repeatDelay: 2.4 }}
                  >
                    <PenLine className="h-2.5 w-2.5 text-[#F7A600]" />
                  </motion.span>
                )}
              </motion.button>

              {/* Stars */}
              {!isLocked && (
                <div className="absolute left-1/2 -translate-x-1/2 top-full mt-2 flex items-center gap-0.5">
                  {[1, 2, 3].map((s) => {
                    const lit = s <= lesson.stars;
                    return (
                      <motion.span
                        key={s}
                        initial={{ scale: 0, rotate: -90 }}
                        animate={{ scale: 1, rotate: 0 }}
                        transition={{
                          delay: appear + 0.25 + s * 0.08,
                          type: "spring",
                          stiffness: 500,
                          damping: 12,
                        }}
                      >
                        <Star
                          className={clsx(
                            "h-3 w-3",
                            lit
                              ? "text-[#FFD166] fill-[#FFD166] drop-shadow-[0_0_4px_rgba(255,209,102,0.8)]"
                              : "text-white/20"
                          )}
                        />
                      </motion.span>
                    );
                  })}
                </div>
              )}
            </motion.div>

            {/* Label (title only) */}
            <motion.div
              className={clsx(
                "absolute top-1/2 -translate-y-1/2 w-[130px] sm:w-[180px] pointer-events-none",
                labelLeft ? "right-full mr-4 text-right" : "left-full ml-4 text-left"
              )}
              initial={{ opacity: 0, x: labelLeft ? 10 : -10 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: appear + 0.2, duration: 0.35 }}
            >
              <div
                className={clsx(
                  "text-[9px] font-mono font-bold uppercase tracking-widest",
                  isLocked ? "text-white/25" : "text-[#F7A600]"
                )}
              >
                {lesson.isBoss ? "Boss" : `Lv ${lesson.level}`}
              </div>
              <div
                className={clsx(
                  "text-xs leading-snug",
                  isLocked
                    ? "text-white/35"
                    : isCurrent
                    ? "text-foreground font-bold"
                    : "text-foreground/90 font-semibold"
                )}
              >
                {lesson.title}
              </div>
            </motion.div>
          </div>
        );
      })}
    </div>
  );
}
