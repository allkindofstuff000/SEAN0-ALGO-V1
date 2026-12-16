// The course as a game: 14 worlds (10 levels each; world 14 has 2 so far) on a winding road. Passed levels glow gold, the level you are on
// pulses with the SEAN bot standing on it, locked ones wait in the dark. A new unlock animates: the gold road
// draws forward, the new node pops and the bot hops over to it.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { Lock, Check, Star, Crown, ChevronLeft, ChevronRight, Flag, DoorOpen, DoorClosed, Sparkles, NotebookPen } from "lucide-react";
import { SeanBot, type BotMood } from "./SeanBot";
import { WORLDS, LAST_WORLD, LAST_LEVEL, worldOf, pick, LINES, type SchoolPath, type PathLesson, type PathStage } from "@/lib/school";

const STEP = 96; // vertical distance between levels
const TOP = 136; // first level below the world gate (room for the bot above it)
const SEEN_KEY = "school-map-seen";

type Pt = { x: number; y: number };

function layout(n: number, width: number): Pt[] {
  const amp = Math.max(60, Math.min(width * 0.27, 190));
  return Array.from({ length: n }, (_, i) => ({ x: width / 2 + amp * Math.sin(i * 1.1 + 0.5), y: TOP + i * STEP }));
}

/** Smooth road through the points (Catmull-Rom as cubic Beziers), one segment per gap so lengths add up exactly. */
function segments(pts: Pt[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const c1 = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 };
    const c2 = { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 };
    out.push(`C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`);
  }
  return out;
}

type Seen = { level: number };
const readSeen = (): Seen | null => {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) || "null");
  } catch {
    return null;
  }
};

export function GameMap({ path, onBot }: { path: SchoolPath; onBot: (m: BotMood, l: string) => void }) {
  const [, setLocation] = useLocation();
  const game = path.player.game;
  const level = game?.level ?? path.current ?? 1;
  const stages = path.stages;
  const [world, setWorld] = useState(() => worldOf(level));
  const [anim, setAnim] = useState<{ from: number; to: number; phase: 0 | 1 } | null>(null);
  const [toast, setToast] = useState<{ k: number; title: string; sub: string } | null>(null);
  const [shake, setShake] = useState<number | null>(null);

  // unlock animation: compare with the level this browser saw last time
  useEffect(() => {
    const seen = readSeen();
    localStorage.setItem(SEEN_KEY, JSON.stringify({ level }));
    if (!seen || seen.level >= level) return;
    setWorld(worldOf(level));
    setAnim({ from: seen.level, to: level, phase: 0 });
    const t1 = setTimeout(() => setAnim((a) => (a ? { ...a, phase: 1 } : a)), 450);
    const newWorld = worldOf(level) !== worldOf(seen.level);
    const t2 = setTimeout(() => {
      const w = WORLDS[worldOf(level)];
      setToast({
        k: Date.now(),
        title: newWorld ? `World ${worldOf(level)} unlocked` : `Level ${level} unlocked`,
        sub: newWorld ? w.name : (stages.flatMap((s) => s.lessons).find((l) => l.lesson === level)?.title ?? ""),
      });
      onBot("party", newWorld ? pick(LINES.world, { world: w.name }) : pick(LINES.unlocked, { n: level }));
    }, 1200);
    const t3 = setTimeout(() => setAnim(null), 2600);
    return () => [t1, t2, t3].forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3800);
    return () => clearTimeout(t);
  }, [toast]);

  const stage = stages.find((s) => s.stage === world) ?? stages[0];
  const worldNums = Array.from(new Set([...stages.map((s) => s.stage), ...Array.from({ length: LAST_WORLD }, (_, i) => i + 1)])).sort((a, b) => a - b);

  return (
    <div className="gm" style={{ ["--wh" as string]: String(WORLDS[world]?.hue ?? 39) }}>
      <WorldStrip stages={stages} worlds={worldNums} world={world} level={level} onPick={setWorld} />
      {stage ? (
        <WorldMap
          key={world}
          stage={stage}
          level={level}
          anim={anim}
          shake={shake}
          onOpen={(l) => setLocation(`/school/lesson/${l.lesson}`)}
          onHomework={(n) => setLocation(`/school/homework/${n}`)}
          onLocked={(l) => {
            setShake(l.lesson);
            setTimeout(() => setShake(null), 500);
            onBot("sleep", `Level ${l.lesson} is still locked. Beat level ${Math.max(1, l.lesson - 1)} first.`);
          }}
          onWorld={(w) => setWorld(w)}
          hasNextWorld={worldNums.includes(world + 1)}
          hasPrevWorld={world > 1}
        />
      ) : (
        <div className="sq-card gm-empty">
          <SeanBot mood="sleep" size={96} />
          <p>World {world} is still being built. Its levels show up here as soon as they are written.</p>
        </div>
      )}
      {toast && (
        <div className="gm-toast" key={toast.k} role="status">
          <Sparkles className="h-5 w-5" />
          <div>
            <div className="gm-toast-title">{toast.title}</div>
            {toast.sub && <div className="gm-toast-sub">{toast.sub}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

function WorldStrip({ stages, worlds, world, level, onPick }: {
  stages: PathStage[]; worlds: number[]; world: number; level: number; onPick: (w: number) => void;
}) {
  return (
    <div className="gm-strip" role="tablist" aria-label="Worlds">
      {worlds.map((w) => {
        const s = stages.find((x) => x.stage === w);
        const total = s?.lessons.length ?? 0;
        const passed = s?.passed ?? 0;
        const locked = !s || s.lessons.every((l) => l.status === "locked");
        const pct = total ? passed / total : 0;
        const here = worldOf(level) === w;
        return (
          <button
            key={w}
            type="button"
            role="tab"
            aria-selected={w === world}
            className={`gm-chip${w === world ? " is-on" : ""}${locked ? " is-locked" : ""}${here ? " is-here" : ""}`}
            style={{ ["--wh" as string]: String(WORLDS[w]?.hue ?? 39) }}
            onClick={() => onPick(w)}
            title={`World ${w}: ${WORLDS[w]?.name ?? ""}${s ? ` · ${passed}/${total} levels` : ""}`}
          >
            <svg viewBox="0 0 36 36" className="gm-ring" aria-hidden="true">
              <circle cx="18" cy="18" r="15" className="gm-ring-bg" />
              <circle cx="18" cy="18" r="15" className="gm-ring-fg" strokeDasharray={`${(pct * 94.25).toFixed(1)} 94.25`} />
            </svg>
            <span className="gm-chip-num">{locked ? <Lock className="h-3 w-3" /> : w}</span>
          </button>
        );
      })}
    </div>
  );
}

function WorldMap({ stage, level, anim, shake, onOpen, onLocked, onHomework, onWorld, hasNextWorld, hasPrevWorld }: {
  stage: PathStage;
  level: number;
  anim: { from: number; to: number; phase: 0 | 1 } | null;
  shake: number | null;
  onOpen: (l: PathLesson) => void;
  onLocked: (l: PathLesson) => void;
  onHomework?: (n: number) => void;
  onWorld: (w: number) => void;
  hasNextWorld: boolean;
  hasPrevWorld: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const measure = useRef<SVGPathElement>(null);
  const [width, setWidth] = useState(640);
  const [lens, setLens] = useState<number[]>([]);
  const w = WORLDS[stage.stage] ?? WORLDS[1];
  const lessons = stage.lessons;
  const locked = lessons.every((l) => l.status === "locked");
  const stars = lessons.reduce((a, l) => a + l.stars, 0);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth || 640));
    ro.observe(el);
    setWidth(el.clientWidth || 640);
    return () => ro.disconnect();
  }, []);

  const gate: Pt = { x: width / 2, y: 26 };
  const pts = useMemo(() => layout(lessons.length, width), [lessons.length, width]);
  const all = useMemo(() => [gate, ...pts], [gate.x, pts]); // eslint-disable-line react-hooks/exhaustive-deps
  const segs = useMemo(() => segments(all), [all]);
  const d = `M ${all[0].x.toFixed(1)} ${all[0].y.toFixed(1)} ${segs.join(" ")}`;
  const height = TOP + Math.max(0, lessons.length - 1) * STEP + 120;

  // cumulative road length up to each level (index 0 = first level)
  useLayoutEffect(() => {
    const el = measure.current;
    if (!el) return;
    let acc = 0;
    const out: number[] = [];
    segs.forEach((s, i) => {
      el.setAttribute("d", `M ${all[i].x} ${all[i].y} ${s}`);
      acc += el.getTotalLength();
      out.push(acc);
    });
    el.setAttribute("d", "M 0 0");
    setLens(out);
  }, [segs, all]);

  // how far the gold road goes: the last level that is not locked (during an unlock animation: start one step back)
  const reachIdx = (() => {
    let idx = -1;
    lessons.forEach((l, i) => { if (l.status !== "locked") idx = i; });
    if (anim && anim.phase === 0) {
      const fromIdx = lessons.findIndex((l) => l.lesson === anim.from);
      if (lessons.some((l) => l.lesson === anim.to)) idx = fromIdx >= 0 ? fromIdx : -1;
    }
    return idx;
  })();
  const total = lens[lens.length - 1] ?? 0;
  const reachLen = reachIdx < 0 ? 0 : lens[reachIdx] ?? 0;

  // the bot stands on the level you are on (or on the gate / previous level while the unlock animation starts)
  const botIdx = (() => {
    if (anim && anim.phase === 0) {
      const fromIdx = lessons.findIndex((l) => l.lesson === anim.from);
      if (lessons.some((l) => l.lesson === anim.to)) return fromIdx;
    }
    return lessons.findIndex((l) => l.lesson === level);
  })();
  const botAt = botIdx >= 0 ? pts[botIdx] : lessons.some((l) => l.lesson === level) ? gate : null;
  const firstLocked = lessons.find((l) => l.status === "locked");
  const prevBoss = (stage.stage - 1) * 10;
  const bossDone = lessons.length > 0 && lessons[lessons.length - 1].status === "passed";

  return (
    <section className={`gm-world${locked ? " is-locked" : ""}`} aria-label={`World ${stage.stage}: ${w.name}`}>
      <header className="gm-banner">
        <button type="button" className="gm-arrow" onClick={() => onWorld(stage.stage - 1)} disabled={!hasPrevWorld} aria-label="Previous world">
          <ChevronLeft className="h-5 w-5" />
        </button>
        <div className="gm-banner-text">
          <span className="gm-eyebrow">World {stage.stage} · {stage.title}</span>
          <h2 className="gm-title">{w.name}</h2>
          <p className="gm-about">{stage.about}</p>
          <div className="gm-banner-stats">
            <span><Check className="sq-inline-ic" /> {stage.passed}/{lessons.length} levels</span>
            <span><Star className="sq-inline-ic" /> {stars}/{lessons.length * 3} stars</span>
            <span><Crown className="sq-inline-ic" /> Boss: {w.boss}</span>
            <span className="sq-diff" title={`Difficulty ${Math.min(10, stage.stage)} of 10`}>
              {Array.from({ length: 10 }, (_, i) => <i key={i} className={i < Math.min(10, stage.stage) ? "on" : ""} />)}
            </span>
          </div>
        </div>
        <button type="button" className="gm-arrow" onClick={() => onWorld(stage.stage + 1)} disabled={!hasNextWorld} aria-label="Next world">
          <ChevronRight className="h-5 w-5" />
        </button>
      </header>

      <div className="gm-map" ref={box} style={{ height }}>
        <svg className="gm-road" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
          <path ref={measure} d="M 0 0" fill="none" stroke="none" />
          <path d={d} className="gm-road-base" />
          <path d={d} className="gm-road-dash" />
          {total > 0 && (
            <path
              d={d}
              className="gm-road-gold"
              style={{ strokeDasharray: `${total} ${total}`, strokeDashoffset: total - reachLen }}
            />
          )}
        </svg>

        <div className="gm-gate" style={{ left: gate.x, top: gate.y }}>
          <Flag className="h-3.5 w-3.5" /> {stage.stage === 1 ? "START" : `WORLD ${stage.stage}`}
        </div>

        {lessons.map((l, i) => {
          const p = pts[i];
          const boss = i === lessons.length - 1 && l.lesson % 10 === 0;
          const here = l.lesson === level;
          const unlocking = anim?.phase === 1 && anim.to === l.lesson;
          const right = p.x < width / 2;
          const cls = [
            "gm-node", `is-${l.status}`, here ? "is-here" : "", boss ? "is-boss" : "", unlocking ? "is-unlocking" : "",
            shake === l.lesson ? "is-nope" : "",
          ].filter(Boolean).join(" ");
          return (
            <div key={l.lesson} className="gm-spot" style={{ left: p.x, top: p.y, animationDelay: `${i * 45}ms` }}>
              <button
                type="button"
                className={cls}
                onClick={() => (l.status === "locked" ? onLocked(l) : onOpen(l))}
                aria-label={`Level ${l.lesson}: ${l.title} (${l.status === "passed" ? `${l.stars} stars` : l.status})`}
                title={`Level ${l.lesson}: ${l.title}`}
              >
                {boss && <Crown className="gm-crown" />}
                <span className="gm-node-num">
                  {l.status === "locked" ? <Lock className="h-4 w-4" /> : l.lesson}
                </span>
              </button>
              {(l.hw === "open" || l.hw === "submitted" || l.hw === "done") && (
                <button
                  type="button"
                  className={`gm-hw is-${l.hw}`}
                  onClick={() => onHomework?.(l.lesson)}
                  title={l.hw === "done" ? `Homework ${l.lesson} done (${l.hw_stars ?? 0} stars)` : `Homework ${l.lesson} is waiting`}
                  aria-label={l.hw === "done" ? `Homework ${l.lesson} done` : `Open homework ${l.lesson}`}
                >
                  {l.hw === "done" ? <Check className="h-3 w-3" /> : <NotebookPen className="h-3 w-3" />}
                </button>
              )}
              {l.status === "passed" && (
                <span className="gm-stars" aria-hidden="true">
                  {[1, 2, 3].map((k) => <Star key={k} className={k <= l.stars ? "on" : ""} />)}
                </span>
              )}
              <div className={`gm-label${right ? " is-right" : " is-left"}`}>
                <span className="gm-label-lv">{boss ? `Boss · level ${l.lesson}` : `Level ${l.lesson}`}</span>
                <span className="gm-label-title">{l.title}</span>
                {here && l.status !== "passed" && (
                  <span className="gm-label-sub">
                    {l.answered ? `${l.answered}/${l.total} answered · ${Math.round(l.pct * 100)}%` : `${l.minutes} min · ${l.total} questions`}
                  </span>
                )}
              </div>
            </div>
          );
        })}

        {botAt && (
          <div className="gm-bot" style={{ left: botAt.x, top: botAt.y }}>
            <SeanBot mood={anim ? "party" : "happy"} size={52} />
            <span className="gm-bot-tag">YOU</span>
          </div>
        )}

        {lessons.length > 0 && (
          <div className="gm-door" style={{ left: width / 2, top: TOP + (lessons.length - 1) * STEP + 74 }}>
            {hasNextWorld ? (
              <button type="button" className={`gm-door-btn${bossDone ? " is-open" : ""}`} onClick={() => onWorld(stage.stage + 1)}>
                {bossDone ? <DoorOpen className="h-4 w-4" /> : <DoorClosed className="h-4 w-4" />}
                {bossDone ? `Enter World ${stage.stage + 1}: ${WORLDS[stage.stage + 1]?.name ?? ""}` : `World ${stage.stage + 1} opens after the boss`}
              </button>
            ) : stage.stage === LAST_WORLD ? (
              <span className="gm-door-btn is-open"><Crown className="h-4 w-4" /> The summit: beat level {LAST_LEVEL}</span>
            ) : null}
          </div>
        )}

        {locked && (
          <div className="gm-lock">
            <Lock className="h-7 w-7" />
            <div className="gm-lock-title">World {stage.stage} is locked</div>
            <p>
              {firstLocked && prevBoss > 0
                ? `Beat level ${prevBoss} (${WORLDS[stage.stage - 1]?.boss ?? "the boss"}) in World ${stage.stage - 1} to open ${w.name}.`
                : "Beat the levels before it to open this world."}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
