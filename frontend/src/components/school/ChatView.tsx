// Chat with the SEAN bot: the whole history of what you answered (saved on the server, from the dashboard and from
// the SEAN SCHOOL chat), then live questions with tap-to-answer buttons. Look copied from the owner's Replit
// mock-up (2026-12-14): "SEAN Quiz Stream", one feedback bubble per answer (Why? opens the question + explanation),
// the next question comes straight after an answer.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Trophy, Star, ArrowRight, CheckCircle2, XCircle, ChevronDown, ChevronUp } from "lucide-react";
import { clsx } from "clsx";
import type { BotMood } from "./SeanBot";
import { LessonChart } from "./LessonChart";
import { DataTable, Confetti } from "./QuizRunner";
import {
  SchoolApi, LINES, LETTERS, pick, photoUrl, worldOf, WORLDS,
  type ChatItem, type SchoolQuestion, type SchoolAnswerResult, type SchoolMode, type LessonAward,
} from "@/lib/school";

const TZ = "Asia/Dhaka";
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const dayKey = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
function dayLabel(key: string): string {
  const today = dayKey(new Date().toISOString());
  const yest = dayKey(new Date(Date.now() - 86_400_000).toISOString());
  if (key === today) return "Today";
  if (key === yest) return "Yesterday";
  return new Date(`${key}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Live =
  | { k: string; type: "bot"; text: string; at: string; mood?: "good" | "bad" }
  | { k: string; type: "q"; q: SchoolQuestion; at: string; chosen?: number; result?: SchoolAnswerResult }
  | { k: string; type: "pass"; award: LessonAward; at: string }
  | { k: string; type: "typing"; text: string };

let seq = 0;
const key = () => `l${++seq}`;

export function ChatView({ onBot }: { onBot?: (m: BotMood, l: string) => void }) {
  const qc = useQueryClient();
  const [hist, setHist] = useState<ChatItem[]>([]);
  const [more, setMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadingOld, setLoadingOld] = useState(false);
  const [live, setLive] = useState<Live[]>([]);
  const [mode, setMode] = useState<SchoolMode>("smart");
  const modeRef = useRef<SchoolMode>("smart");
  modeRef.current = mode;
  const liveRef = useRef<Live[]>([]);
  liveRef.current = live;
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [burst, setBurst] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const restore = useRef<number | null>(null);
  /** when WE last scrolled (to the bottom): scroll events in the next moment are ours, not the user's */
  const autoAt = useRef(0);
  const placed = useRef(false);
  const shownAt = useRef(Date.now());
  const lastId = useRef<string | null>(null);
  const bot = useRef(onBot ?? (() => {}));
  bot.current = onBot ?? (() => {});

  /** every ask gets a number; a reply that arrives after a newer ask (mode switch) is dropped */
  const askSeq = useRef(0);

  const ask = useCallback(async (m: SchoolMode) => {
    const tk = key();
    const seq = ++askSeq.current;
    stick.current = true;
    setLive((l) => [...l, { k: tk, type: "typing", text: pick(LINES.typing) }]);
    try {
      const [r] = await Promise.all([
        SchoolApi.next({ kind: "practice", mode: m }, lastId.current ? [lastId.current] : []),
        sleep(650 + Math.random() * 500),
      ]);
      const q = r.questions[0];
      if (seq !== askSeq.current) {                  // a newer question is on its way: drop this one
        setLive((l) => l.filter((x) => x.k !== tk));
        return;
      }
      setLive((l) => {
        const rest = l.filter((x) => x.k !== tk);
        if (!q) {
          return [...rest, {
            k: key(), type: "bot", at: new Date().toISOString(),
            text: m === "review" ? "No mistakes waiting. Clean sheet! Switch to Smart mix or Random."
              : r.counts.total === 0 ? pick(LINES.empty) : pick(LINES.cleared),
          }];
        }
        lastId.current = q.id;
        shownAt.current = Date.now();
        return [...rest, { k: key(), type: "q", q, at: new Date().toISOString() }];
      });
      if (q) bot.current("think", q.was_wrong ? "This one got you last time. Revenge trade? (The good kind.)" : pick(LINES.thinking));
    } catch (e) {
      if (seq !== askSeq.current) {
        setLive((l) => l.filter((x) => x.k !== tk));
        return;
      }
      setLive((l) => [...l.filter((x) => x.k !== tk), {
        k: key(), type: "bot", at: new Date().toISOString(), text: "I can't reach the server right now. Try again in a minute.", mood: "bad",
      }]);
      bot.current("sad", "Connection trouble. Even bots get disconnected.");
      void e;
    }
  }, []);

  // the chat box is taller than what is left of the screen under the hero: bring all of it into view once
  // (again once the history is in: the page under the chat is only full height by then)
  useEffect(() => {
    const id = window.setTimeout(() => box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }), loaded ? 350 : 120);
    return () => window.clearTimeout(id);
  }, [loaded]);

  // first load: history, a hello, the first question
  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        const r = await SchoolApi.chat("", 40);
        if (dead) return;
        setHist(r.items);
        setMore(r.more);
      } catch {
        /* history is a bonus; the live chat still works */
      }
      if (dead) return;
      setLoaded(true);
      setLive([{ k: key(), type: "bot", at: new Date().toISOString(), text: pick(LINES.chat) }]);
      bot.current("happy", pick(LINES.chat));
      ask("smart");
    })();
    return () => {
      dead = true;
    };
  }, [ask]);

  const answer = useCallback(async (i: number, qk?: string) => {
    // the question the click belongs to (by key); keys / no key = the newest question
    const cur = (qk ? live.find((x) => x.k === qk && x.type === "q")
      : [...live].reverse().find((x) => x.type === "q")) as Extract<Live, { type: "q" }> | undefined;
    if (!cur || cur.result || busy) return;
    setBusy(true);
    stick.current = true;
    setLive((l) => l.map((x) => (x.k === cur.k ? { ...x, chosen: i } : x)));
    try {
      const r = await SchoolApi.answer(cur.q.id, i, Date.now() - shownAt.current);
      await sleep(250);
      setLive((l) => {
        const out = l.map((x) => (x.k === cur.k ? { ...x, chosen: i, result: r } : x));
        if (r.lesson_passed) out.push({ k: key(), type: "pass", award: r.lesson_passed, at: new Date().toISOString() });
        return out;
      });
      if (r.lesson_passed) {
        setBurst(Date.now());
        bot.current("party", pick(LINES.passed, { n: r.lesson_passed.lesson, stars: r.lesson_passed.stars }));
      } else if (r.correct) {
        if (r.leveled_up) {
          setBurst(Date.now());
          bot.current("party", pick(LINES.levelUp, { title: r.player.title }));
        } else if (r.player.combo >= 3) bot.current("party", pick(LINES.combo, { n: r.player.combo }));
        else bot.current("happy", pick(LINES.right));
      } else bot.current("sad", pick(LINES.wrong));
      qc.setQueryData(["school-state"], (old: unknown) =>
        old && typeof old === "object" ? { ...(old as object), player: r.player, counts: r.counts } : old);
      qc.invalidateQueries({ queryKey: ["school-state"] });
      qc.invalidateQueries({ queryKey: ["school-path"] });
      window.setTimeout(() => {
        // only if nothing new came meanwhile (Enter / a mode switch already asked)
        const last = liveRef.current[liveRef.current.length - 1];
        if (last && (last.k === cur.k || last.type === "pass")) ask(modeRef.current);
      }, r.lesson_passed ? 1400 : 700);
    } catch {
      setLive((l) => l.map((x) => (x.k === cur.k ? { ...x, chosen: undefined } : x)));
      bot.current("sad", "That answer didn't reach the server. Tap it again.");
    } finally {
      setBusy(false);
    }
  }, [live, busy, qc, ask]);

  const lastLive = live[live.length - 1];
  const waitingNext = lastLive && ((lastLive.type === "q" && lastLive.result) || lastLive.type === "pass" || lastLive.type === "bot");
  const openQ = lastLive && lastLive.type === "q" && !lastLive.result ? lastLive : null;

  const nextQ = useCallback((m: SchoolMode = mode) => {
    if (m !== mode) setMode(m);
    ask(m);
  }, [ask, mode]);
  const switchMode = useCallback((m: SchoolMode) => {
    if (m === mode || busy) return;
    setMode(m);
    modeRef.current = m;
    setLive((l) => l.filter((x) => !(x.type === "q" && x.chosen == null && !x.result) && x.type !== "typing"));
    ask(m);
  }, [mode, busy, ask]);

  // keys: 1-4 / A-D answer, Enter = next question
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.defaultPrevented || el?.closest?.('[role="menu"],[role="menuitem"],[role="listbox"],[role="option"],[role="dialog"]')) return;
      if (openQ) {
        const k = e.key.toUpperCase();
        let idx = ["1", "2", "3", "4"].indexOf(k);
        if (idx < 0) idx = LETTERS.indexOf(k);
        if (idx >= 0 && idx < openQ.q.options.length) {
          e.preventDefault();
          answer(idx, openQ.k);
        }
      } else if (waitingNext && (e.key === "Enter" || e.key.toLowerCase() === "n")) {
        e.preventDefault();
        nextQ();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openQ, waitingNext, answer, nextQ]);

  // scrolling: stay at the bottom for new messages, keep the place when older ones load at the top
  const toBottom = useCallback((smooth: boolean) => {
    const el = scroller.current;
    if (!el) return;
    autoAt.current = Date.now();
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (restore.current != null) {
      el.scrollTop += el.scrollHeight - restore.current;
      restore.current = null;
      return;
    }
    if (!stick.current) return;
    // the first time (history just arrived) jump straight down; after that new messages glide in
    toBottom(placed.current);
    if (loaded) placed.current = true;
  }, [hist, live, loaded, toBottom]);
  // a message that grows after it is drawn (chart, photo, fonts) must not push the newest one out of view
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (!stick.current || restore.current != null) return;
      if (el.scrollHeight - el.scrollTop - el.clientHeight <= 2) return;
      toBottom(placed.current && Date.now() - autoAt.current < 900);   // still gliding: glide on to the new bottom
    });
    for (const child of Array.from(el.children)) ro.observe(child);
    return () => ro.disconnect();
  }, [hist, live, toBottom]);

  const loadOlder = useCallback(async () => {
    if (!more || loadingOld || !hist.length) return;
    setLoadingOld(true);
    try {
      const r = await SchoolApi.chat(hist[0].cursor, 40);
      restore.current = scroller.current?.scrollHeight ?? null;
      stick.current = false;
      setHist((h) => [...r.items, ...h]);
      setMore(r.more);
    } finally {
      setLoadingOld(false);
    }
  }, [more, loadingOld, hist]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    // our own scroll to the bottom passes through the middle (and the top): that is not the user scrolling up
    const ours = Date.now() - autoAt.current < 900;
    if (atBottom) stick.current = true;
    else if (!ours) stick.current = false;
    if (el.scrollTop < 60 && !ours && placed.current) loadOlder();
  };

  const rows: ReactNode[] = hist.map((it) => (
    <HistItem key={it.cursor} it={it} open={Boolean(open[it.cursor])} onWhy={() => setOpen((o) => ({ ...o, [it.cursor]: !o[it.cursor] }))} />
  ));

  return (
    <section ref={box} className="rounded-lg bg-[#131722] border border-white/[0.08] overflow-hidden flex flex-col">
      {/* Compact Header with Mode Selector */}
      <div className="px-4 py-3 border-b border-white/[0.07] bg-black/20 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="h-2 w-2 rounded-full bg-[#0ECB81]" />
          <span className="text-xs font-semibold text-foreground">SEAN Quiz Stream</span>
          <span className="text-[11px] text-muted-foreground">online · answer-only · saved</span>
        </div>

        <div className="inline-flex items-center p-0.5 rounded-md bg-background border border-white/[0.08]">
          {(
            [
              { id: "smart", label: "Smart Mix" },
              { id: "review", label: "Mistakes" },
              { id: "random", label: "Random" },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => switchMode(m.id)}
              className={clsx(
                "px-2.5 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer",
                mode === m.id ? "bg-white/[0.12] text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* Saved History Bubbles + Active Inline Question Card */}
      <div ref={scroller} onScroll={onScroll} aria-live="polite" className="relative p-4 space-y-3 max-h-[540px] overflow-y-auto">
        {more ? (
          <button
            type="button"
            onClick={loadOlder}
            disabled={loadingOld}
            className="block mx-auto text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
          >
            {loadingOld ? "Loading…" : "Load older answers"}
          </button>
        ) : loaded && hist.length > 0 ? (
          <SystemBubble>This is the start of your chat with SEAN.</SystemBubble>
        ) : null}
        {!loaded && <SystemBubble>Loading your chat history…</SystemBubble>}
        {rows}
        {live.map((m) => (
          <LiveItem key={m.k} m={m} busy={busy} onAnswer={(idx) => answer(idx, m.k)} open={Boolean(open[m.k])} onWhy={() => setOpen((o) => ({ ...o, [m.k]: !o[m.k] }))} />
        ))}
        {burst > 0 && <div className="ch-burst"><Confetti key={burst} /></div>}
      </div>

      {/* Footer Shortcut Hint (Answer-Only Mode) */}
      <div className="px-4 py-2.5 border-t border-white/[0.07] bg-black/20 flex items-center justify-between gap-3 text-[11px] font-mono text-muted-foreground">
        {openQ ? (
          <span>Tap an answer above, or press 1–4 / A–D</span>
        ) : waitingNext ? (
          <button type="button" onClick={() => nextQ()} className="inline-flex items-center gap-1 text-[#F7A600] hover:underline cursor-pointer">
            Next question <ArrowRight className="h-3 w-3" />
          </button>
        ) : (
          <span>SEAN is thinking…</span>
        )}
        <span>All answers saved</span>
      </div>
    </section>
  );
}

const fmtStamp = (iso: string) => (dayKey(iso) === dayKey(new Date().toISOString()) ? fmtTime(iso) : `${dayLabel(dayKey(iso))} ${fmtTime(iso)}`);

function SystemBubble({ children, at }: { children: ReactNode; at?: string }) {
  return (
    <div className="rounded-md border px-3.5 py-2.5 text-xs flex items-start justify-between gap-3 max-w-[90%] bg-white/[0.025] border-white/[0.07] text-muted-foreground">
      <span className="leading-snug">{children}</span>
      {at && <span className="font-mono text-[10px] text-muted-foreground/70 shrink-0">{fmtStamp(at)}</span>}
    </div>
  );
}

/** one answer: "Correct (+xp XP) · B: ..." or "Not quite. It was C: ...", Why? opens the question and the explanation */
function Feedback({
  correct, summary, at, open, onWhy, children,
}: {
  correct: boolean;
  summary: ReactNode;
  at?: string;
  open: boolean;
  onWhy: () => void;
  children: ReactNode;
}) {
  return (
    <div
      className={clsx(
        "rounded-md border px-3.5 py-2.5 text-xs flex flex-col gap-1.5 max-w-[90%]",
        correct ? "bg-[#0ECB81]/[0.07] border-[#0ECB81]/25 text-foreground" : "bg-[#F6465D]/[0.07] border-[#F6465D]/25 text-foreground",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2 min-w-0">
          {correct ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-[#0ECB81] shrink-0 mt-0.5" />
          ) : (
            <XCircle className="h-3.5 w-3.5 text-[#F6465D] shrink-0 mt-0.5" />
          )}
          <span className="leading-snug">{summary}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onWhy}
            className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[#F7A600] hover:underline cursor-pointer"
          >
            <span>Why?</span>
            {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
          {at && <span className="font-mono text-[10px] text-muted-foreground/70">{fmtStamp(at)}</span>}
        </div>
      </div>
      {open && <div className="text-[11px] text-muted-foreground leading-relaxed pt-1.5 border-t border-white/[0.06] space-y-1.5">{children}</div>}
    </div>
  );
}

function PassBubble({ lesson, title, stars, xp, at }: { lesson: number; title?: string | null; stars: number; xp: number; at?: string }) {
  const w = WORLDS[worldOf(lesson)];
  return (
    <div className="rounded-md border px-3.5 py-2.5 text-xs flex items-center justify-between gap-3 max-w-[90%] bg-[#F7A600]/[0.07] border-[#F7A600]/25 text-foreground">
      <div className="flex items-center gap-2 min-w-0">
        <Trophy className="h-3.5 w-3.5 text-[#F7A600] shrink-0" />
        <span className="leading-snug">
          <span className="font-semibold">Level {lesson} complete!</span>{" "}
          <span className="text-muted-foreground">
            {title ? `${title} · ` : ""}World {worldOf(lesson)} · {w?.name}
          </span>
        </span>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <span className="flex items-center gap-0.5">
          {[1, 2, 3].map((i) => (
            <Star key={i} className={clsx("h-3 w-3", i <= stars ? "text-[#F7A600] fill-[#F7A600]" : "text-white/15")} />
          ))}
        </span>
        <span className="font-mono text-[11px] text-[#0ECB81]">+{xp} XP</span>
        {at && <span className="font-mono text-[10px] text-muted-foreground/70">{fmtStamp(at)}</span>}
      </div>
    </div>
  );
}

function HistItem({ it, open, onWhy }: { it: ChatItem; open: boolean; onWhy: () => void }) {
  if (it.kind === "pass") return <PassBubble lesson={it.lesson} title={it.title} stars={it.stars} xp={it.xp} at={it.at} />;
  const summary = it.correct ? (
    <>
      Correct (+{it.xp} XP){it.repeat ? " (repeat)" : ""} · {LETTERS[it.choice] ?? "?"}: {it.options[it.choice] ?? ""}
    </>
  ) : (
    <>
      Not quite. It was {LETTERS[it.answer]}: {it.options[it.answer]}
    </>
  );
  return (
    <Feedback correct={it.correct} summary={summary} at={it.at} open={open} onWhy={onWhy}>
      <p className="text-foreground/90">
        {it.lesson ? `Level ${it.lesson} · ` : ""}
        {it.question}
      </p>
      {!it.correct && (
        <p>
          You said {LETTERS[it.choice] ?? "?"}: {it.options[it.choice] ?? ""}
        </p>
      )}
      {it.explain && <p>{it.explain}</p>}
      {it.source === "chat" && <p className="text-muted-foreground/70">Answered in the school chat.</p>}
    </Feedback>
  );
}

function LiveItem({ m, busy, onAnswer, open, onWhy }: { m: Live; busy: boolean; onAnswer: (i: number) => void; open: boolean; onWhy: () => void }) {
  if (m.type === "typing") {
    return <SystemBubble>{m.text}</SystemBubble>;
  }
  if (m.type === "bot") return <SystemBubble at={m.at}>{m.text}</SystemBubble>;
  if (m.type === "pass") {
    return <PassBubble lesson={m.award.lesson} stars={m.award.stars} xp={m.award.bonus_xp} at={m.at} />;
  }
  const { q, result, chosen } = m;
  if (result) {
    const summary = result.correct ? (
      <>
        Correct (+{result.xp} XP) · {LETTERS[chosen ?? result.answer]}: {q.options[chosen ?? result.answer]}
        {result.player.combo >= 3 ? ` · combo x${result.player.combo}` : ""}
      </>
    ) : (
      <>
        Not quite. It was {LETTERS[result.answer]}: {q.options[result.answer]}
      </>
    );
    return (
      <Feedback correct={result.correct} summary={summary} at={m.at} open={open} onWhy={onWhy}>
        <p className="text-foreground/90">
          {q.lesson ? `Level ${q.lesson} · ` : ""}
          {q.question}
        </p>
        {q.chart && <LessonChart chart={q.chart} reveal={result.reveal ?? null} height={220} />}
        <p>{result.explain || "No explanation was given for this one."}</p>
      </Feedback>
    );
  }
  const diff =
    q.level === "easy" ? "text-[#0ECB81]" : q.level === "medium" ? "text-[#F7A600]" : "text-[#F6465D]";
  return (
    <div className="rounded-lg bg-background/70 border border-white/[0.1] p-4 space-y-3">
      <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-wider">
        <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-foreground">{q.lesson ? `Level ${q.lesson}` : "Bonus"}</span>
        <span className="text-muted-foreground">{q.check ? "Check" : q.topic || "Practice"}</span>
        <span className={clsx("font-semibold", diff)}>{q.level}</span>
        {q.was_wrong && <span className="text-[#F7A600]">rematch</span>}
      </div>

      <p className="text-sm font-medium text-foreground leading-snug">{q.question}</p>
      {q.chart && <LessonChart chart={q.chart} reveal={null} height={240} />}
      {q.table && <DataTable table={q.table} />}
      {q.photo && <img className="sq-photo" src={photoUrl(q.photo)} alt="Chart for this question" />}
      {q.hint && (
        <details className="text-[11px] text-muted-foreground">
          <summary className="cursor-pointer text-[#F7A600]">Need a hint?</summary>
          {q.hint}
        </details>
      )}

      <div className="space-y-1.5" role="group" aria-label="Answers">
        {q.options.map((opt, idx) => (
          <button
            key={idx}
            type="button"
            onClick={() => onAnswer(idx)}
            disabled={busy || chosen != null}
            className={clsx(
              "w-full text-left px-3 py-2 rounded-md bg-[#131722] border hover:border-white/25 hover:bg-white/[0.04] text-xs text-foreground transition-colors flex items-center gap-2.5 cursor-pointer",
              chosen === idx ? "border-white/25" : "border-white/[0.08]",
              chosen != null && chosen !== idx && "opacity-55",
            )}
          >
            <span className="h-5 w-5 rounded bg-white/[0.06] font-mono text-[10px] font-semibold flex items-center justify-center shrink-0 text-muted-foreground">
              {LETTERS[idx]}
            </span>
            <span className="leading-snug">{opt}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
