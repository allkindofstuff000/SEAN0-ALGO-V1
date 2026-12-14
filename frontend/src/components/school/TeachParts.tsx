// Teaching-style test (levels 15-25, 2026-12-15): the pieces both Listen mode and Read mode use for a Story / Case level.
// GuessBox = "what happens next?" before the answer is told (not scored), AsideBox = the "Did you know?" / "Cricket corner"
// box, TeachVote = "How was this way of teaching?" with the running Story vs Case comparison.
import { useState, type ReactNode } from "react";
import { clsx } from "clsx";
import { Check, X, Lightbulb, HelpCircle, Flame, Meh, Moon, Loader2 } from "lucide-react";
import { SchoolApi, type Teach, type TeachStyleStats } from "@/lib/school";

export function GuessBox({ ask, options, answer, picked, waiting, onChoose, children }: {
  ask: ReactNode;
  options: string[];
  answer: number | null;
  picked: number | undefined;
  /** the narrator has asked and is waiting for the tap */
  waiting?: boolean;
  onChoose: (i: number) => void;
  children?: ReactNode;
}) {
  const done = picked !== undefined;
  const poll = answer == null;
  return (
    <div className={clsx("rounded-xl border px-4 py-3 space-y-3 transition-colors",
      waiting ? "border-[#F7A600] bg-[#F7A600]/[0.08] tc-pulse" : "border-[#F7A600]/30 bg-[#F7A600]/[0.04]")}>
      <div className="flex items-start gap-2">
        <HelpCircle className="h-4 w-4 mt-1 shrink-0 text-[#F7A600]" />
        <div className="min-w-0">
          <div className="text-[10px] font-mono font-bold uppercase tracking-wider text-[#F7A600]">
            {done ? "Your guess" : "Your guess first"}
          </div>
          <div className="text-[15px] font-semibold leading-relaxed text-foreground">{ask}</div>
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((o, i) => {
          const right = done && !poll && i === answer;
          const wrong = done && !poll && i === picked && i !== answer;
          const mine = done && i === picked;
          return (
            <button key={i} type="button" disabled={done} onClick={() => onChoose(i)}
              className={clsx("flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm font-semibold transition-colors",
                !done && "cursor-pointer border-white/[0.12] bg-white/[0.03] hover:border-[#F7A600]/60 hover:bg-[#F7A600]/10 text-foreground",
                right && "border-[#0ECB81]/60 bg-[#0ECB81]/10 text-[#0ECB81]",
                wrong && "border-[#F6465D]/60 bg-[#F6465D]/10 text-[#F6465D]",
                done && poll && mine && "border-[#F7A600]/60 bg-[#F7A600]/10 text-[#F7A600]",
                done && !right && !wrong && !(poll && mine) && "border-white/[0.06] text-muted-foreground opacity-60")}>
              <span className="h-5 w-5 shrink-0 rounded-full bg-black/30 text-[11px] font-bold flex items-center justify-center">
                {right ? <Check className="h-3 w-3" /> : wrong ? <X className="h-3 w-3" /> : "ABCD"[i]}
              </span>
              <span className="min-w-0">{o}</span>
            </button>
          );
        })}
      </div>
      {done && (
        <div className="text-xs font-semibold text-muted-foreground">
          {poll ? "Locked in. Now see what really happened." : picked === answer ? "Nice read! Now see why." : "Not this time. Watch why below."}
        </div>
      )}
      {!done && waiting && <div className="text-xs text-[#F7A600]">Tap your guess. SEAN continues after it (no score, just think first).</div>}
      {children}
    </div>
  );
}

export function AsideBox({ title, children, brief }: { title: ReactNode; children: ReactNode; brief?: boolean }) {
  return (
    <div className={clsx("rounded-xl border px-4 py-3 space-y-1.5",
      brief ? "border-[#0ECB81]/35 bg-[#0ECB81]/[0.06]" : "border-[#5B8DEF]/35 bg-[#5B8DEF]/[0.07]")}>
      <div className={clsx("flex items-center gap-1.5 text-[10px] font-mono font-bold uppercase tracking-wider",
        brief ? "text-[#0ECB81]" : "text-[#8FB2FF]")}>
        <Lightbulb className="h-3.5 w-3.5" /> {title}
      </div>
      <div className="text-[14.5px] leading-relaxed text-foreground/85 space-y-1">{children}</div>
    </div>
  );
}

const VOTES = [
  { score: 1 as const, label: "Boring", Icon: Moon },
  { score: 2 as const, label: "OK", Icon: Meh },
  { score: 3 as const, label: "Loved it", Icon: Flame },
];

/** "How was Story mode?" 1-3, then the Story vs Case comparison (votes + first-try score of the level checks). */
export function TeachVote({ lesson, teach }: { lesson: number; teach: Teach }) {
  const [mine, setMine] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [stats, setStats] = useState<TeachStyleStats[] | null>(null);
  const vote = async (score: 1 | 2 | 3) => {
    setBusy(true);
    setErr("");
    try {
      const r = await SchoolApi.teachVote(lesson, score);
      setMine(score);
      setStats(r.styles);
    } catch {
      setErr("Could not save your vote. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-xl border border-white/[0.08] bg-black/20 px-4 py-3 space-y-2.5">
      <div className="text-sm font-semibold text-foreground">
        How was {teach.name}? <span className="text-xs font-normal text-muted-foreground">We are testing two ways of teaching on levels 15-25.</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {VOTES.map(({ score, label, Icon }) => (
          <button key={score} type="button" disabled={busy} onClick={() => vote(score)}
            className={clsx("inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full border text-xs font-semibold cursor-pointer transition-colors",
              mine === score ? "border-[#F7A600] bg-[#F7A600]/15 text-[#F7A600]" : "border-white/[0.1] text-muted-foreground hover:text-foreground hover:bg-white/[0.05]")}>
            <Icon className="h-3.5 w-3.5" /> {label}
          </button>
        ))}
        {busy && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground self-center" />}
      </div>
      {err && <p className="text-xs text-[#F6465D]">{err}</p>}
      {stats && (
        <div className="grid gap-2 sm:grid-cols-2">
          {stats.map((s) => (
            <div key={s.style} className={clsx("rounded-lg border px-3 py-2 text-xs",
              s.style === teach.style ? "border-[#F7A600]/40 bg-[#F7A600]/[0.05]" : "border-white/[0.06]")}>
              <div className="font-semibold text-foreground">
                {s.name} <span className="font-normal text-muted-foreground">· levels {s.levels.length ? `${s.levels[0]}-${s.levels[s.levels.length - 1]}` : "none"}</span>
              </div>
              <div className="text-muted-foreground tabular-nums">
                {s.votes ? `Your rating ${s.avg_vote?.toFixed(1)} of 3 (${s.votes} level${s.votes === 1 ? "" : "s"})` : "No rating yet"}
                {" · "}
                {s.first_try_pct != null ? `${Math.round(s.first_try_pct * 100)}% right on the first try (${s.answered} questions)` : "no challenge answers yet"}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
