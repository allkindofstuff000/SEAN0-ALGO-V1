import type { ReactNode } from "react";
import { Flame, CalendarCheck, Target, Star, GraduationCap } from "lucide-react";
import { SeanBot, type BotMood } from "@/components/school/SeanBot";
import type { SchoolPlayer } from "@/lib/school";

export function SchoolHero({
  player, mood, line, botSize = 118, totalLessons,
}: { player?: SchoolPlayer; mood: BotMood; line: ReactNode; botSize?: number; totalLessons?: number }) {
  const xpPct = player ? Math.min(100, Math.round((player.level_xp / Math.max(1, player.level_need)) * 100)) : 0;
  return (
    <section className="sq-hero" aria-label="SEAN bot and score">
      <div className="sq-botzone">
        <SeanBot mood={mood} size={botSize} />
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
          <Stat
            icon={<GraduationCap className="sq-ic sq-gold" />}
            value={`${player?.lessons_passed ?? 0}${totalLessons ? `/${totalLessons}` : ""}`}
            label="Lessons"
          />
          <Stat icon={<Star className="sq-ic sq-gold" />} value={player?.stars ?? 0} label="Stars" />
          <Stat icon={<Flame className="sq-ic sq-hot" />} value={player?.combo ?? 0} label="Combo" />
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

function Stat({ icon, value, label }: { icon: ReactNode; value: ReactNode; label: string }) {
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
