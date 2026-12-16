import { useEffect, useRef, useState, type ReactNode } from "react";
import { Flame, CalendarCheck, Target, Star, Swords } from "lucide-react";
import { SeanBot, type BotMood } from "@/components/school/SeanBot";
import { useCountUp } from "@/components/school/LevelComplete";
import { WORLDS, worldOf, type SchoolPlayer } from "@/lib/school";

/** Top of every school page: the bot + its speech bubble, the game level (1-100), the XP rank and the stats. */
export function SchoolHero({
  player, mood, line, botSize = 118, totalLessons, talking = false,
}: { player?: SchoolPlayer; mood: BotMood; line: ReactNode; botSize?: number; totalLessons?: number; talking?: boolean }) {
  const xpPct = player ? Math.min(100, Math.round((player.level_xp / Math.max(1, player.level_need)) * 100)) : 0;
  const game = player?.game;
  const total = game?.total || totalLessons || 100;
  const lvl = game?.level ?? 1;
  const passed = player?.lessons_passed ?? 0;
  const ring = Math.min(1, passed / Math.max(1, total));
  const w = WORLDS[worldOf(lvl)];

  // remember the last values to animate changes (count-up, rank-up glow, level pop)
  const prevXp = useRef<number | null>(null);
  const prevRank = useRef<number | null>(null);
  const prevLvl = useRef<number | null>(null);
  const [fromXp, setFromXp] = useState(player?.xp ?? 0);
  const [rankUp, setRankUp] = useState(0);
  const [lvlPop, setLvlPop] = useState(0);
  useEffect(() => {
    if (!player) return;
    if (prevXp.current != null && player.xp !== prevXp.current) setFromXp(prevXp.current);
    if (prevRank.current != null && player.level > prevRank.current) setRankUp(Date.now());
    if (prevLvl.current != null && lvl > prevLvl.current) setLvlPop(Date.now());
    prevXp.current = player.xp;
    prevRank.current = player.level;
    prevLvl.current = lvl;
  }, [player, lvl]);
  const xpShown = useCountUp(player?.xp ?? 0, 900, fromXp);

  return (
    <section className="sq-hero" aria-label="SEAN bot and score" style={{ ["--wh" as string]: String(w?.hue ?? 39) }}>
      <div className="sq-botzone">
        <SeanBot mood={mood} size={botSize} talking={talking} />
        <div className="sq-bubble" aria-live="polite">
          <span className="sq-bubble-name">SEAN BOT</span>
          {line}
        </div>
      </div>
      <div className="sq-hud">
        <div className={`sq-gamelvl${lvlPop ? " is-pop" : ""}`} key={lvlPop} title={`${passed} of ${total} levels beaten`}>
          <svg viewBox="0 0 64 64" className="sq-gamelvl-ring" aria-hidden="true">
            <circle cx="32" cy="32" r="28" className="bg" />
            <circle cx="32" cy="32" r="28" className="fg" strokeDasharray={`${(ring * 175.9).toFixed(1)} 175.9`} />
          </svg>
          <div className="sq-gamelvl-text">
            <span className="sq-label">Level</span>
            <span className="sq-gamelvl-num">{game?.done ? "MAX" : lvl}</span>
            <span className="sq-gamelvl-of">of {total}</span>
          </div>
          <div className="sq-gamelvl-world">
            <span className="sq-label">World {worldOf(lvl)}</span>
            <span className="sq-gamelvl-name">{w?.name}</span>
          </div>
        </div>
        <div className={`sq-levelbox${rankUp ? " is-rankup" : ""}`} key={`r${rankUp}`}>
          <div className="sq-levelrow">
            <span className="sq-label">Rank</span>
            <span className="sq-levelnum">{player?.level ?? 1}</span>
            <span className="sq-leveltitle">{player?.title ?? "Candle Rookie"}</span>
            {rankUp > 0 && <span className="sq-rankup">RANK UP!</span>}
          </div>
          <div className="sq-xpbar" role="progressbar" aria-valuenow={xpPct} aria-valuemin={0} aria-valuemax={100}>
            <div className="sq-xpfill" style={{ width: `${xpPct}%` }} />
          </div>
          <div className="sq-xptext">
            {player ? `${player.level_xp} / ${player.level_need} XP to ${player.next_title}` : "0 XP"} · total {xpShown} XP
          </div>
        </div>
        <div className="sq-stats">
          <Stat icon={<Swords className="sq-ic sq-gold" />} value={`${passed}/${total}`} label="Beaten" />
          <Stat icon={<Star className="sq-ic sq-gold" />} value={player?.stars ?? 0} label="Stars" />
          <Stat icon={<Flame className="sq-ic sq-hot" />} value={player?.combo ?? 0} label="Combo" hot={(player?.combo ?? 0) >= 3} />
          <Stat icon={<CalendarCheck className="sq-ic sq-gold" />} value={`${player?.day_streak ?? 0}d`} label="Streak" />
          <Stat
            icon={<Target className="sq-ic sq-good" />}
            value={player?.accuracy == null ? "-" : `${Math.round(player.accuracy * 100)}%`}
            label="Accuracy"
          />
        </div>
      </div>
    </section>
  );
}

function Stat({ icon, value, label, hot }: { icon: ReactNode; value: ReactNode; label: string; hot?: boolean }) {
  return (
    <div className={`sq-stat${hot ? " is-hot" : ""}`}>
      <div className="sq-stat-top">
        {icon}
        <span className="sq-stat-val">{value}</span>
      </div>
      <span className="sq-label">{label}</span>
    </div>
  );
}

/** Lesson text: paragraphs split by blank lines, "- " bullets, **bold**. */
export function RichText({ text }: { text: string }) {
  const blocks = (text || "").split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  return (
    <>
      {blocks.map((b, i) => {
        const lines = b.split("\n").map((l) => l.trim()).filter(Boolean);
        if (lines.length && lines.every((l) => l.startsWith("- ") || l.startsWith("* "))) {
          return (
            <ul key={i} className="sq-ul">
              {lines.map((l, j) => <li key={j}>{inline(l.slice(2))}</li>)}
            </ul>
          );
        }
        if (lines.some((l) => l.startsWith("- "))) {
          const head = lines.filter((l) => !l.startsWith("- "));
          const items = lines.filter((l) => l.startsWith("- "));
          return (
            <div key={i}>
              {head.map((l, j) => <p key={j} className="sq-p">{inline(l)}</p>)}
              <ul className="sq-ul">{items.map((l, j) => <li key={j}>{inline(l.slice(2))}</li>)}</ul>
            </div>
          );
        }
        return <p key={i} className="sq-p">{lines.map((l, j) => <span key={j}>{j > 0 && <br />}{inline(l)}</span>)}</p>;
      })}
    </>
  );
}

function inline(s: string): ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") ? <strong key={i}>{part.slice(2, -2)}</strong> : <span key={i}>{part}</span>,
  );
}
