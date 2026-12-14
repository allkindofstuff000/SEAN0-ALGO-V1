// Chat with the SEAN bot: the whole history of what you answered (saved on the server, from the dashboard and from
// the SEAN SCHOOL chat), then live questions as chat messages with tap-to-answer buttons.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Trophy, Star, ArrowRight, RotateCcw, Shuffle, Sparkles, CandlestickChart, Check, X } from "lucide-react";
import { SeanBot, type BotMood } from "./SeanBot";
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

export function ChatView({ onBot }: { onBot: (m: BotMood, l: string) => void }) {
  const qc = useQueryClient();
  const [hist, setHist] = useState<ChatItem[]>([]);
  const [more, setMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadingOld, setLoadingOld] = useState(false);
  const [live, setLive] = useState<Live[]>([]);
  const [mode, setMode] = useState<SchoolMode>("smart");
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
  const bot = useRef(onBot);
  bot.current = onBot;

  const ask = useCallback(async (m: SchoolMode) => {
    const tk = key();
    stick.current = true;
    setLive((l) => [...l, { k: tk, type: "typing", text: pick(LINES.typing) }]);
    try {
      const [r] = await Promise.all([
        SchoolApi.next({ kind: "practice", mode: m }, lastId.current ? [lastId.current] : []),
        sleep(650 + Math.random() * 500),
      ]);
      const q = r.questions[0];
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

  const answer = useCallback(async (i: number) => {
    const cur = [...live].reverse().find((x) => x.type === "q") as Extract<Live, { type: "q" }> | undefined;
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
    } catch {
      setLive((l) => l.map((x) => (x.k === cur.k ? { ...x, chosen: undefined } : x)));
      bot.current("sad", "That answer didn't reach the server. Tap it again.");
    } finally {
      setBusy(false);
    }
  }, [live, busy, qc]);

  const lastLive = live[live.length - 1];
  const waitingNext = lastLive && ((lastLive.type === "q" && lastLive.result) || lastLive.type === "pass" || lastLive.type === "bot");
  const openQ = lastLive && lastLive.type === "q" && !lastLive.result ? lastLive : null;

  const nextQ = useCallback((m: SchoolMode = mode) => {
    if (m !== mode) setMode(m);
    ask(m);
  }, [ask, mode]);

  // keys: 1-4 / A-D answer, Enter = next question
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA") return;
      if (openQ) {
        const k = e.key.toUpperCase();
        let idx = ["1", "2", "3", "4"].indexOf(k);
        if (idx < 0) idx = LETTERS.indexOf(k);
        if (idx >= 0 && idx < openQ.q.options.length) {
          e.preventDefault();
          answer(idx);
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

  // history with day separators
  const rows: ReactNode[] = [];
  let lastDay = "";
  for (const it of hist) {
    const d = dayKey(it.at);
    if (d !== lastDay) {
      rows.push(<DaySep key={`d${d}`} label={dayLabel(d)} />);
      lastDay = d;
    }
    rows.push(<HistItem key={it.cursor} it={it} open={Boolean(open[it.cursor])} onWhy={() => setOpen((o) => ({ ...o, [it.cursor]: !o[it.cursor] }))} />);
  }
  const today = dayKey(new Date().toISOString());
  if (live.length && lastDay !== today) rows.push(<DaySep key="dlive" label="Today" />);

  return (
    <div className="ch" ref={box}>
      <div className="ch-head">
        <SeanBot mood="happy" size={34} />
        <div>
          <div className="ch-head-name">SEAN bot</div>
          <div className="ch-head-sub"><span className="ch-dot" /> online · quiz chat · everything is saved</div>
        </div>
        <div className="ch-modes">
          {([["smart", "Smart mix", Sparkles], ["review", "Mistakes", RotateCcw], ["random", "Random", Shuffle]] as const).map(([m, label, Icon]) => (
            <button key={m} type="button" className={`sq-chip${mode === m ? " is-on" : ""}`} onClick={() => setMode(m)} aria-pressed={mode === m}>
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>
      </div>

      <div className="ch-scroll" ref={scroller} onScroll={onScroll} aria-live="polite">
        {more ? (
          <button type="button" className="ch-older" onClick={loadOlder} disabled={loadingOld}>
            {loadingOld ? "Loading…" : "Load older messages"}
          </button>
        ) : loaded && hist.length > 0 ? (
          <div className="ch-start">This is the start of your chat with SEAN bot.</div>
        ) : null}
        {!loaded && <div className="ch-start">Loading your chat history…</div>}
        {rows}
        {live.map((m) => <LiveItem key={m.k} m={m} busy={busy} onAnswer={answer} />)}
        {burst > 0 && <div className="ch-burst"><Confetti key={burst} /></div>}
      </div>

      <div className="ch-replies">
        {openQ ? (
          <span className="sq-keys">Tap an answer above, or press 1-4 / A-D</span>
        ) : waitingNext ? (
          <>
            <button type="button" className="sq-btn" onClick={() => nextQ()} autoFocus>Next question <ArrowRight className="h-4 w-4" /></button>
            {mode !== "review" && <button type="button" className="sq-chip" onClick={() => nextQ("review")}><RotateCcw className="h-3.5 w-3.5" /> My mistakes</button>}
            {mode !== "random" && <button type="button" className="sq-chip" onClick={() => nextQ("random")}><Shuffle className="h-3.5 w-3.5" /> Surprise me</button>}
            {mode !== "smart" && <button type="button" className="sq-chip" onClick={() => nextQ("smart")}><Sparkles className="h-3.5 w-3.5" /> Smart mix</button>}
            <span className="sq-keys">Enter = next</span>
          </>
        ) : (
          <span className="sq-keys">SEAN is thinking…</span>
        )}
      </div>
    </div>
  );
}

function DaySep({ label }: { label: string }) {
  return <div className="ch-day"><span>{label}</span></div>;
}

function BotMsg({ children, at, tone, wide }: { children: ReactNode; at?: string; tone?: "good" | "bad"; wide?: boolean }) {
  return (
    <div className="ch-row is-bot">
      <div className="ch-ava"><SeanBot mood={tone === "bad" ? "sad" : tone === "good" ? "happy" : "idle"} size={28} /></div>
      <div className={`ch-msg${tone ? ` is-${tone}` : ""}${wide ? " is-wide" : ""}`}>
        {children}
        {at && <span className="ch-time">{fmtTime(at)}</span>}
      </div>
    </div>
  );
}

function UserMsg({ children, at, tone }: { children: ReactNode; at?: string; tone?: "good" | "bad" }) {
  return (
    <div className="ch-row is-me">
      <div className={`ch-msg is-me${tone ? ` is-${tone}` : ""}`}>
        {children}
        {at && <span className="ch-time">{fmtTime(at)}</span>}
      </div>
    </div>
  );
}

function PassCard({ lesson, title, stars, xp }: { lesson: number; title?: string | null; stars: number; xp: number }) {
  const w = WORLDS[worldOf(lesson)];
  return (
    <div className="ch-pass" style={{ ["--wh" as string]: String(w?.hue ?? 39) }}>
      <Trophy className="h-5 w-5" />
      <div>
        <div className="ch-pass-title">Level {lesson} complete!</div>
        <div className="ch-pass-sub">{title ? `${title} · ` : ""}World {worldOf(lesson)} · {w?.name}</div>
      </div>
      <span className="ch-pass-stars">{[1, 2, 3].map((i) => <Star key={i} className={i <= stars ? "on" : ""} />)}</span>
      <span className="ch-pass-xp">+{xp} XP</span>
    </div>
  );
}

function Meta({ lesson, level, chart, check, pack }: { lesson?: number | null; level?: string; chart?: boolean; check?: boolean; pack?: string | null }) {
  return (
    <div className="ch-meta">
      {pack ? <span className="sq-pill">Video</span> : lesson ? <span className="sq-pill">Level {lesson}</span> : null}
      {check && <span className="sq-pill">check</span>}
      {level && <span className={`sq-pill lv-${level}`}>{level}</span>}
      {chart && <span className="sq-pill"><CandlestickChart className="sq-inline-ic" /> chart</span>}
    </div>
  );
}

function HistItem({ it, open, onWhy }: { it: ChatItem; open: boolean; onWhy: () => void }) {
  if (it.kind === "pass") return <PassCard lesson={it.lesson} title={it.title} stars={it.stars} xp={it.xp} />;
  const tone = it.correct ? "good" : "bad";
  return (
    <>
      <BotMsg at={it.at}>
        <Meta lesson={it.lesson} level={it.level} chart={it.chart} check={it.check} pack={it.pack_title} />
        <div className="ch-q">{it.question}</div>
      </BotMsg>
      <UserMsg tone={tone}>
        <b>{LETTERS[it.choice] ?? "?"}</b> · {it.options[it.choice] ?? ""}
        {it.source === "chat" && <span className="ch-src">from the school chat</span>}
      </UserMsg>
      <BotMsg tone={tone}>
        {it.correct ? (
          <><Check className="sq-inline-ic" /> Correct! <b>+{it.xp} XP</b>{it.repeat ? " (repeat)" : ""}</>
        ) : (
          <><X className="sq-inline-ic" /> Not quite. It was <b>{LETTERS[it.answer]}</b>: {it.options[it.answer]}</>
        )}
        {it.explain && (
          <button type="button" className="ch-why" onClick={onWhy}>{open ? "Hide why" : "Why?"}</button>
        )}
        {open && <div className="ch-explain">{it.explain}</div>}
      </BotMsg>
    </>
  );
}

function LiveItem({ m, busy, onAnswer }: { m: Live; busy: boolean; onAnswer: (i: number) => void }) {
  if (m.type === "typing") {
    return (
      <div className="ch-row is-bot">
        <div className="ch-ava"><SeanBot mood="think" size={28} /></div>
        <div className="ch-msg ch-typing" aria-label={m.text}><i /><i /><i /><span>{m.text}</span></div>
      </div>
    );
  }
  if (m.type === "bot") return <BotMsg at={m.at} tone={m.mood}>{m.text}</BotMsg>;
  if (m.type === "pass") {
    return <PassCard lesson={m.award.lesson} stars={m.award.stars} xp={m.award.bonus_xp} />;
  }
  const { q, result, chosen } = m;
  const tone = result ? (result.correct ? "good" : "bad") : undefined;
  return (
    <>
      <BotMsg at={m.at} wide={Boolean(q.chart || q.table || q.photo)}>
        <Meta lesson={q.lesson} level={q.level} chart={Boolean(q.chart)} check={q.check} pack={q.pack?.startsWith("video") ? q.pack_title : null} />
        <div className="ch-q">{q.question}</div>
        {q.pack?.startsWith("video") && q.source_url && (
          <a className="ch-link" href={q.source_url} target="_blank" rel="noopener noreferrer">From the video: {q.pack_title}</a>
        )}
        {q.chart && <LessonChart chart={q.chart} reveal={result?.reveal ?? null} height={240} />}
        {q.table && <DataTable table={q.table} />}
        {q.photo && <img className="sq-photo" src={photoUrl(q.photo)} alt="Chart for this question" />}
        {q.hint && !result && <details className="ch-hint"><summary>Need a hint?</summary>{q.hint}</details>}
        <div className="ch-opts" role="group" aria-label="Answers">
          {q.options.map((o, i) => {
            const isRight = result && i === result.answer;
            const isWrong = result && i === chosen && !result.correct;
            const cls = isRight ? " is-right" : isWrong ? " is-wrong" : result || (chosen != null && chosen !== i) ? " is-dim" : "";
            return (
              <button key={i} type="button" className={`ch-opt${cls}${chosen === i && !result ? " is-sent" : ""}`}
                onClick={() => onAnswer(i)} disabled={Boolean(result) || busy || chosen != null}>
                <span className="sq-letter">{LETTERS[i]}</span>
                <span>{o}</span>
              </button>
            );
          })}
        </div>
      </BotMsg>
      {chosen != null && (
        <UserMsg tone={tone}><b>{LETTERS[chosen]}</b> · {q.options[chosen]}</UserMsg>
      )}
      {result && (
        <BotMsg tone={tone} at={new Date().toISOString()}>
          <div className="ch-verdict">
            {result.correct ? <><Check className="sq-inline-ic" /> Correct! <b>+{result.xp} XP</b></>
              : <><X className="sq-inline-ic" /> Not quite. It was <b>{LETTERS[result.answer]}</b>.</>}
            {result.player.combo >= 3 && result.correct && <span className="ch-combo">combo x{result.player.combo}</span>}
          </div>
          <div className="ch-explain">{result.explain || "No explanation was given for this one."}</div>
        </BotMsg>
      )}
    </>
  );
}
