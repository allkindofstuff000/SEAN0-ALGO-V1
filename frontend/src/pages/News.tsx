import { useEffect, useMemo, useRef, useState } from "react";
import { clsx } from "clsx";
import { AlertTriangle, ChevronDown, ExternalLink, Globe, Newspaper } from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import { Switch } from "@/components/ui/switch";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  dayKey, dayLabel, fmtAgo, fmtLeft, hm, hms, justOut, newsWindow, nextGroup, splitMs, tms, useHeadlines, useNewsCalendar,
  useNow, vsForecast, type HeadlineTopic, type NewsEvent,
} from "@/lib/news";

// NEWS page (design copied from the owner's Replit mock-up, 2026-12-14). Real data from web/news.py: Forex Factory
// schedule, Nasdaq actuals, Google News headlines. Our rule: no new gold entries from 30 min before to 15 min after
// big US news.

const NY = "America/New_York";
const LON = "Europe/London";
type ScopeFilter = "gold" | "high_med" | "all";
const OTHER_CURRENCIES = ["EUR", "GBP", "JPY", "CNY", "CAD", "AUD", "NZD", "CHF"] as const;
const pad = (n: number) => String(n).padStart(2, "0");

function impactBarColor(e: NewsEvent) {
  if (e.impact === "High") return "bg-[#F6465D]";
  if (e.impact === "Medium") return "bg-[#F7A600]";
  return "bg-slate-500/50";
}
function impactTextColor(e: NewsEvent) {
  if (e.impact === "High") return "text-[#F6465D]";
  if (e.impact === "Medium") return "text-[#F7A600]";
  return "text-muted-foreground";
}
const impactWord = (e: NewsEvent) => (e.impact === "Medium" ? "MED" : e.impact === "Holiday" ? "HOLIDAY" : e.impact.toUpperCase());

function Actual({ e }: { e: NewsEvent }) {
  if (!e.actual) return <span className="text-muted-foreground/50">—</span>;
  const v = vsForecast(e);
  return (
    <span
      className={clsx("font-semibold", v === "above" ? "text-[#0ECB81]" : v === "below" ? "text-[#F6465D]" : "text-foreground")}
      title={v === "above" ? "above forecast" : v === "below" ? "below forecast" : v === "inline" ? "as forecast" : ""}
    >
      {e.actual}
    </span>
  );
}

// Forex sessions in their own city time (Mon-Fri): Tokyo 09-18, London 08-17, New York 08-17. "Pre" = the 2 h before the open.
const SESSIONS = [
  { name: "Asia", tz: "Asia/Tokyo", open: 9, close: 18, hint: "Tokyo 09:00-18:00 Tokyo time" },
  { name: "London", tz: LON, open: 8, close: 17, hint: "London 08:00-17:00 London time" },
  { name: "New York", tz: NY, open: 8, close: 17, hint: "New York 08:00-17:00 New York time" },
];
const _wd = new Map<string, Intl.DateTimeFormat>();
function zoneParts(t: number, tz: string) {
  let f = _wd.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
    _wd.set(tz, f);
  }
  const p = f.formatToParts(t).reduce((a, x) => ((a[x.type] = x.value), a), {} as Record<string, string>);
  return { wd: p.weekday, mins: (Number(p.hour) % 24) * 60 + Number(p.minute) };
}
function sessionState(t: number, s: (typeof SESSIONS)[number]): "Open" | "Pre" | "Closed" {
  const { wd, mins } = zoneParts(t, s.tz);
  if (wd === "Sat" || wd === "Sun") return "Closed";
  if (mins >= s.open * 60 && mins < s.close * 60) return "Open";
  if (mins >= (s.open - 2) * 60 && mins < s.open * 60) return "Pre";
  return "Closed";
}

function Headlines() {
  const [topic, setTopic] = useState<HeadlineTopic>("gold");
  const { data, isLoading, error } = useHeadlines(topic);
  const now = useNow(30_000);
  const seen = useRef<Record<string, Set<string>>>({});
  const firstSeen = useRef<Record<string, number>>({});
  const items = data?.items ?? [];
  useEffect(() => {
    if (!items.length) return;
    const known = seen.current[topic];
    for (const it of items) {
      if (known && !known.has(it.link) && !firstSeen.current[it.link]) firstSeen.current[it.link] = Date.now();
    }
    seen.current[topic] = new Set([...(known ?? []), ...items.map((x) => x.link)]);
  }, [items, topic]);

  return (
    <aside className="lg:col-span-4 lg:sticky lg:top-4 rounded-lg bg-[#131722] border border-white/[0.08] overflow-hidden">
      <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Newspaper className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="text-xs font-semibold uppercase tracking-wider text-foreground">Live Headlines</span>
        </div>
        <div className="flex items-center gap-3 text-xs">
          {([
            { id: "gold", label: "Gold" },
            { id: "macro", label: "Fed & Dollar" },
          ] as const).map((tab) => {
            const active = topic === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setTopic(tab.id)}
                className={clsx("pb-0.5 font-medium transition-colors relative", active ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
              >
                {tab.label}
                {active && <span className="absolute left-0 right-0 -bottom-[13px] h-[2px] bg-[#F7A600] rounded-full" />}
              </button>
            );
          })}
        </div>
      </div>

      <div className="divide-y divide-white/[0.05] max-h-[600px] overflow-y-auto">
        {isLoading && <p className="px-4 py-6 text-center text-xs text-muted-foreground">Loading headlines…</p>}
        {error && !items.length && (
          <p className="px-4 py-6 text-center text-xs text-muted-foreground">Headlines are not reachable right now. Retrying every minute.</p>
        )}
        {items.map((it) => {
          const t = Date.parse(it.time_utc);
          const isNew = (firstSeen.current[it.link] ?? 0) > now - 10 * 60_000 || now - t < 15 * 60_000;
          return (
            <a key={it.link} href={it.link} target="_blank" rel="noopener noreferrer" className="block px-4 py-3 hover:bg-white/[0.025] transition-colors group">
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground mb-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  {isNew && <span className="h-1.5 w-1.5 rounded-full bg-[#0ECB81] shrink-0" title="New" />}
                  <span className="truncate">{it.source || "news"}</span>
                  <span className="text-white/20">·</span>
                  <span className="font-mono shrink-0">{fmtAgo(now - t).replace(" ago", "")}</span>
                </div>
                <ExternalLink className="h-3 w-3 opacity-0 group-hover:opacity-70 transition-opacity shrink-0" />
              </div>
              <p className="text-xs text-foreground/90 group-hover:text-foreground leading-snug line-clamp-2">{it.title}</p>
            </a>
          );
        })}
      </div>

      <div className="px-4 py-2 bg-black/20 border-t border-white/[0.06] flex items-center justify-between text-[10px] font-mono text-muted-foreground/70">
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-[#0ECB81]" />
          Auto-refresh 60s
        </span>
        <span>{items.length} items</span>
      </div>
    </aside>
  );
}

export default function News() {
  const { data, isLoading, error, dataUpdatedAt } = useNewsCalendar();
  const now = useNow(1000);
  const [scope, setScope] = useState<ScopeFilter>("gold");
  const [currency, setCurrency] = useState<string>("ALL");
  const [hideReleased, setHideReleased] = useState(false);
  const events = data?.events ?? [];

  const win = newsWindow(events, now);
  const hero = nextGroup(events, now, (e) => e.gold >= 2);
  const heroT = hero.length ? tms(hero[0]) : null;
  const heroBig = hero.some((e) => e.gold >= 3);
  const nextBig = nextGroup(events, now, (e) => e.gold >= 3);
  const nextAny = nextGroup(events, now, () => true);
  const out = justOut(events, now);

  const shown = useMemo(() => {
    const lo = now - 24 * 3600_000;
    return events.filter((e) => {
      const t = tms(e);
      if (t < lo || (hideReleased && t <= now && !e.all_day)) return false;
      if (scope === "gold" && e.gold < 1) return false;
      if (scope === "high_med" && !(e.impact === "High" || e.impact === "Medium" || e.gold >= 2)) return false;
      if (currency !== "ALL" && e.currency !== currency) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events, scope, currency, hideReleased, Math.floor(now / 30_000)]);

  const groups = useMemo(() => {
    const m = new Map<string, NewsEvent[]>();
    for (const e of shown) {
      const key = dayKey(tms(e));
      if (!m.has(key)) m.set(key, []);
      m.get(key)!.push(e);
    }
    return [...m.entries()];
  }, [shown]);

  const todayKey = dayKey(now);
  const tomorrowKey = dayKey(now + 86400_000);
  const nextRowId = shown.find((e) => !e.all_day && tms(e) > now)?.id;
  const cd = heroT ? splitMs(heroT - now) : null;

  const statusPill =
    win.state === "window"
      ? { cls: "bg-[#F6465D]/10 border-[#F6465D]/25 text-[#F6465D]", dot: "bg-[#F6465D] animate-pulse", text: "NEWS WINDOW · NO NEW ENTRIES" }
      : win.state === "soon"
        ? { cls: "bg-[#F7A600]/10 border-[#F7A600]/25 text-[#F7A600]", dot: "bg-[#F7A600]", text: `NEWS SOON${win.at ? ` · ${fmtLeft(win.at - now)}` : ""}` }
        : { cls: "bg-[#0ECB81]/10 border-[#0ECB81]/25 text-[#0ECB81]", dot: "bg-[#0ECB81]", text: "CLEAR TO TRADE" };

  const seg = "inline-flex items-center p-0.5 rounded-md bg-[#131722] border border-white/[0.08]";
  const segBtn = (on: boolean) =>
    clsx("px-2.5 py-1 text-xs rounded transition-colors", on ? "bg-white/[0.12] text-foreground font-semibold" : "text-muted-foreground hover:text-foreground");

  return (
    <PageLayout>
      <div className="max-w-[1440px] w-full mx-auto px-4 md:px-6 py-5 space-y-5">
        {/* Header with live world clocks */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-foreground">News &amp; Economic Calendar</h1>
            <p className="text-xs text-muted-foreground mt-0.5">Scheduled macro releases that move XAUUSD, counted down live in Dhaka time.</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center divide-x divide-white/[0.08] rounded-md bg-[#131722] border border-white/[0.08] text-xs font-mono tabular-nums">
              <div className="px-3 py-1.5 flex items-center gap-2">
                <span className="text-[10px] text-muted-foreground">DAC</span>
                <span className="text-foreground font-medium">{hms(now)}</span>
              </div>
              <div className="px-3 py-1.5 flex items-center gap-2">
                <span className="text-[10px] text-muted-foreground">LON</span>
                <span className="text-muted-foreground">{hms(now, LON)}</span>
              </div>
              <div className="px-3 py-1.5 flex items-center gap-2">
                <span className="text-[10px] text-muted-foreground">NYC</span>
                <span className="text-muted-foreground">{hms(now, NY)}</span>
              </div>
            </div>
            <div
              className={clsx("flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-[11px] font-mono font-medium", statusPill.cls)}
              title="Our rule: no new gold entries from 30 min before to 15 min after big US news"
            >
              <span className={clsx("h-1.5 w-1.5 rounded-full", statusPill.dot)} />
              {statusPill.text}
            </div>
          </div>
        </div>

        {error && !data && (
          <div className="rounded-lg bg-[#131722] border border-white/[0.08] px-4 py-6 text-center text-xs text-muted-foreground">
            The news calendar is not reachable right now. Retrying…
          </div>
        )}
        {isLoading && (
          <div className="rounded-lg bg-[#131722] border border-white/[0.08] px-4 py-6 text-center text-xs text-muted-foreground">Loading the news calendar…</div>
        )}

        {/* Just released (only in the 20 min after a gold mover) */}
        {data && out.length > 0 && (
          <section className="rounded-lg bg-[#131722] border border-[#F7A600]/25 overflow-hidden">
            <div className="px-4 md:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07]">
              <div className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-[#F7A600] animate-pulse" />
                <span className="text-[10px] font-mono font-semibold uppercase tracking-widest text-[#F7A600]">Just Released · {fmtAgo(now - tms(out[0]))}</span>
              </div>
              <span className="text-[11px] font-mono text-muted-foreground">
                {dayLabel(tms(out[0]))} · {hm(tms(out[0]))} Dhaka ({hm(tms(out[0]), NY)} New York)
              </span>
            </div>
            <div className="px-4 md:px-5 divide-y divide-white/[0.06]">
              {out.map((e) => (
                <div key={e.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className={clsx("h-3.5 w-[3px] rounded-full shrink-0", impactBarColor(e))} />
                    <span className="text-[10px] font-mono font-semibold text-foreground/85 shrink-0">{e.currency}</span>
                    <span className="font-medium text-foreground truncate">{e.title}</span>
                  </div>
                  <div className="flex items-center gap-4 font-mono tabular-nums text-[11px] shrink-0">
                    <span className="text-muted-foreground">A <Actual e={e} /></span>
                    <span className="text-muted-foreground">F <span className="text-foreground">{e.forecast ?? "—"}</span></span>
                    <span className="text-muted-foreground">P <span className="text-muted-foreground/90">{e.previous ?? "—"}</span></span>
                  </div>
                </div>
              ))}
            </div>
            <div className="px-4 md:px-5 py-2 bg-black/20 border-t border-white/[0.06] text-[11px] text-muted-foreground">
              Actual vs forecast: green = above, red = below, white = as expected. Spreads and spikes calm down about 15 min after the release.
            </div>
          </section>
        )}

        {/* Hero row: next gold mover + next event and sessions */}
        {data && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <section className="lg:col-span-8 rounded-lg bg-[#131722] border border-white/[0.08] overflow-hidden flex flex-col justify-between">
              <div className="p-4 md:p-5 space-y-4">
                {heroT && cd ? (
                  <>
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] font-mono font-semibold uppercase tracking-widest text-muted-foreground">Next Gold Mover</span>
                          <span
                            className={clsx(
                              "text-[10px] font-mono px-1.5 py-0.5 rounded border font-semibold",
                              heroBig ? "bg-[#F6465D]/10 border-[#F6465D]/25 text-[#F6465D]" : "bg-[#F7A600]/10 border-[#F7A600]/25 text-[#F7A600]",
                            )}
                          >
                            {hero[0].currency} · {heroBig ? "HIGH" : "MEDIUM"} IMPACT
                          </span>
                        </div>
                        <div className="text-sm text-foreground font-medium">
                          {dayLabel(heroT)} · {hm(heroT)} Dhaka <span className="text-muted-foreground font-normal">({hm(heroT, NY)} New York)</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 font-mono tabular-nums">
                        {[
                          { val: pad(cd.d), lbl: "D" },
                          { val: pad(cd.h), lbl: "H" },
                          { val: pad(cd.m), lbl: "M" },
                          { val: pad(cd.s), lbl: "S" },
                        ].map((unit, idx) => (
                          <div key={unit.lbl} className="flex items-center gap-2">
                            <div className="px-2.5 py-1.5 rounded bg-background border border-white/[0.08] text-center min-w-[46px]">
                              <span className="text-base font-semibold text-foreground">{unit.val}</span>
                              <span className="text-[10px] text-muted-foreground ml-0.5">{unit.lbl}</span>
                            </div>
                            {idx < 3 && <span className="text-muted-foreground/40 text-xs">:</span>}
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="divide-y divide-white/[0.06] border-t border-white/[0.07] pt-1">
                      {hero.map((e) => (
                        <div key={e.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className={clsx("h-3.5 w-[3px] rounded-full shrink-0", impactBarColor(e))} />
                            <span className="font-medium text-foreground truncate">{e.title}</span>
                          </div>
                          <div className="flex items-center gap-4 font-mono tabular-nums text-[11px] shrink-0">
                            <span className="text-muted-foreground">F <span className="text-foreground">{e.forecast ?? "—"}</span></span>
                            <span className="text-muted-foreground">P <span className="text-muted-foreground/90">{e.previous ?? "—"}</span></span>
                          </div>
                        </div>
                      ))}
                    </div>
                    {!heroBig && nextBig.length > 0 && (
                      <div className="text-[11px] font-mono text-muted-foreground">
                        Next big US news: <span className="text-foreground">{nextBig[0].title}</span>
                        {nextBig.length > 1 && ` (+${nextBig.length - 1} more)`} · {dayLabel(tms(nextBig[0]))} {hm(tms(nextBig[0]))} Dhaka · in{" "}
                        {fmtLeft(tms(nextBig[0]) - now)}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="py-6 text-center text-xs text-muted-foreground">No gold-moving news on the calendar yet.</div>
                )}
              </div>

              {heroT &&
                (heroBig ? (
                  <div
                    className={clsx(
                      "px-4 md:px-5 py-2.5 border-t flex items-center gap-2.5 text-xs",
                      win.state === "window" ? "bg-[#F6465D]/[0.08] border-[#F6465D]/25" : "bg-[#F7A600]/[0.07] border-[#F7A600]/20",
                    )}
                  >
                    <AlertTriangle className={clsx("h-3.5 w-3.5 shrink-0", win.state === "window" ? "text-[#F6465D]" : "text-[#F7A600]")} />
                    <span className={clsx("font-medium", win.state === "window" ? "text-[#F6465D]" : "text-[#F7A600]")}>Blackout Window:</span>
                    <span className="text-foreground/90">
                      No new gold entries from <span className="font-mono">{hm(heroT - 30 * 60_000)}</span> to{" "}
                      <span className="font-mono">{hm(heroT + 15 * 60_000)}</span> Dhaka. Protect or close open positions beforehand.
                    </span>
                  </div>
                ) : (
                  <div className="px-4 md:px-5 py-2.5 bg-[#F7A600]/[0.07] border-t border-[#F7A600]/20 flex items-center gap-2.5 text-xs">
                    <AlertTriangle className="h-3.5 w-3.5 text-[#F7A600] shrink-0" />
                    <span className="text-[#F7A600] font-medium">Medium Impact:</span>
                    <span className="text-foreground/90">
                      Gold can jump. Trade smaller around <span className="font-mono">{hm(heroT)}</span> Dhaka and watch the spread.
                    </span>
                  </div>
                ))}
            </section>

            <section className="lg:col-span-4 flex flex-col gap-4">
              <div className="rounded-lg bg-[#131722] border border-white/[0.08] p-4 flex-1 flex flex-col justify-between">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-mono font-semibold uppercase tracking-widest text-muted-foreground">Next Event (Any)</span>
                  <span className="font-mono text-sm font-semibold tabular-nums text-foreground">{nextAny.length ? fmtLeft(tms(nextAny[0]) - now) : "—"}</span>
                </div>
                {nextAny.length ? (
                  <div className="mt-3 space-y-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-white/[0.05] text-muted-foreground shrink-0">{nextAny[0].currency}</span>
                      <span className={clsx("text-[10px] font-mono shrink-0", impactTextColor(nextAny[0]))}>{impactWord(nextAny[0])}</span>
                      <span className="text-xs font-medium text-foreground truncate">{nextAny[0].title}</span>
                    </div>
                    <div className="text-[11px] font-mono text-muted-foreground">
                      {dayLabel(tms(nextAny[0]))} · {hm(tms(nextAny[0]))} Dhaka{nextAny.length > 1 ? ` (+${nextAny.length - 1} more)` : ""}
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 text-xs text-muted-foreground">Nothing else on the calendar yet.</div>
                )}
              </div>

              <div className="rounded-lg bg-[#131722] border border-white/[0.08] p-4 space-y-2.5">
                <div className="text-[10px] font-mono font-semibold uppercase tracking-widest text-muted-foreground flex items-center gap-1.5">
                  <Globe className="h-3 w-3" />
                  Market Sessions
                </div>
                <div className="grid grid-cols-3 gap-2 text-xs font-mono">
                  {SESSIONS.map((s) => {
                    const st = sessionState(now, s);
                    return (
                      <div key={s.name} className="px-2.5 py-2 rounded bg-background/70 border border-white/[0.06]" title={s.hint}>
                        <div className="flex items-center gap-1.5">
                          <span className={clsx("h-1.5 w-1.5 rounded-full", st === "Open" ? "bg-[#0ECB81]" : st === "Pre" ? "bg-[#F7A600]" : "bg-slate-500/50")} />
                          <span className="text-[11px] text-foreground font-medium">{s.name}</span>
                        </div>
                        <div className="text-[10px] text-muted-foreground mt-0.5 pl-3">{st}</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>
          </div>
        )}

        {/* Calendar (left) + sticky live headlines (right) */}
        {data && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <section className="lg:col-span-8 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <div className={seg}>
                    {([
                      { id: "gold", label: "Gold Movers", hint: "US high and medium impact, Fed talk, US holidays, big China / ECB news" },
                      { id: "high_med", label: "High + Med", hint: "every currency" },
                      { id: "all", label: "All News", hint: "everything on the calendar" },
                    ] as const).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        title={item.hint}
                        onClick={() => setScope(item.id)}
                        className={clsx("px-2.5 py-1 text-xs font-medium rounded transition-colors", scope === item.id ? "bg-white/[0.12] text-foreground" : "text-muted-foreground hover:text-foreground")}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>

                  <div className={seg}>
                    {["ALL", "USD"].map((cur) => (
                      <button key={cur} type="button" onClick={() => setCurrency(cur)} className={clsx(segBtn(currency === cur), "font-mono")}>
                        {cur}
                      </button>
                    ))}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button type="button" className={clsx(segBtn(currency !== "ALL" && currency !== "USD"), "inline-flex items-center gap-1 font-mono")}>
                          <span>{currency !== "ALL" && currency !== "USD" ? currency : "More"}</span>
                          <ChevronDown className="h-3 w-3" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="bg-[#161B26] border-white/[0.1] min-w-[110px]">
                        {OTHER_CURRENCIES.map((cur) => (
                          <DropdownMenuItem
                            key={cur}
                            onClick={() => setCurrency(cur)}
                            className={clsx("text-xs font-mono cursor-pointer", currency === cur && "text-[#F7A600] font-medium")}
                          >
                            {cur}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>

                <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
                  <Switch checked={hideReleased} onCheckedChange={setHideReleased} className="scale-90 data-[state=checked]:bg-white/30" />
                  <span>Hide released</span>
                </label>
              </div>

              <div className="rounded-lg bg-[#131722] border border-white/[0.08] overflow-hidden">
                <div className="overflow-x-auto">
                  <div className="min-w-[640px]">
                    <div className="grid grid-cols-12 gap-2 px-4 py-2 text-[10px] font-medium uppercase tracking-wider text-muted-foreground border-b border-white/[0.07] bg-black/20">
                      <div className="col-span-2">Time / Left</div>
                      <div className="col-span-1">Cur</div>
                      <div className="col-span-6">Event</div>
                      <div className="col-span-1 text-right">Act</div>
                      <div className="col-span-1 text-right">Fcst</div>
                      <div className="col-span-1 text-right">Prev</div>
                    </div>

                    <div className="divide-y divide-white/[0.05]">
                      {groups.map(([key, evs]) => (
                        <div key={key}>
                          <div className="px-4 py-2 bg-white/[0.02] border-b border-white/[0.05] flex items-center justify-between">
                            <div className="flex items-center gap-2 text-[11px] font-mono font-semibold tracking-wider text-foreground/90">
                              <span>{dayLabel(tms(evs[0])).toUpperCase()}</span>
                              {(key === todayKey || key === tomorrowKey) && (
                                <span className="text-[10px] font-normal px-1.5 py-0.5 rounded bg-white/[0.06] text-muted-foreground">
                                  {key === todayKey ? "TODAY" : "TOMORROW"}
                                </span>
                              )}
                            </div>
                            {key === todayKey && (
                              <div className="flex items-center gap-1.5 text-[10px] font-mono text-[#F7A600]">
                                <span className="h-1.5 w-1.5 rounded-full bg-[#F7A600] animate-pulse" />
                                <span>NOW {hm(now)}</span>
                              </div>
                            )}
                          </div>

                          <div className="divide-y divide-white/[0.04]">
                            {evs.map((e) => {
                              const t = tms(e);
                              const past = !e.all_day && t <= now;
                              const hot = !e.all_day && e.gold >= 3 && t - now <= 30 * 60_000 && now - t <= 15 * 60_000;
                              return (
                                <div
                                  key={e.id}
                                  className={clsx(
                                    "relative grid grid-cols-12 gap-2 px-4 py-2.5 items-center text-xs hover:bg-white/[0.02] transition-colors",
                                    past && !hot && "opacity-60",
                                    hot ? "bg-[#F6465D]/[0.06]" : e.id === nextRowId && "bg-white/[0.03]",
                                  )}
                                >
                                  <span className={clsx("absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r", impactBarColor(e))} />
                                  <div className="col-span-2 font-mono tabular-nums flex items-center gap-2">
                                    <span className="text-foreground font-medium">{e.all_day ? "All day" : hm(t)}</span>
                                    {!e.all_day && (
                                      <span className={clsx("text-[11px]", !past && t - now < 3600_000 ? "text-[#F7A600]" : "text-muted-foreground")}>
                                        {past ? fmtAgo(now - t) : fmtLeft(t - now)}
                                      </span>
                                    )}
                                  </div>
                                  <div className="col-span-1 font-mono text-[11px] font-semibold text-foreground/85">{e.currency}</div>
                                  <div className="col-span-6 flex items-center gap-2 min-w-0">
                                    <span className="text-foreground truncate" title={e.title}>{e.title}</span>
                                    {e.source === "nasdaq" && (
                                      <span className="text-[10px] font-mono text-muted-foreground/70 shrink-0" title="Next week: from Nasdaq, impact estimated">est.</span>
                                    )}
                                    <span className={clsx("text-[10px] font-mono font-semibold shrink-0", impactTextColor(e))}>{impactWord(e)}</span>
                                    {e.gold >= 3 && (
                                      <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#F7A600]/10 border border-[#F7A600]/25 text-[#F7A600] shrink-0" title="Big gold mover">
                                        GOLD
                                      </span>
                                    )}
                                  </div>
                                  <div className="col-span-1 text-right font-mono tabular-nums text-[11px]"><Actual e={e} /></div>
                                  <div className="col-span-1 text-right font-mono tabular-nums text-[11px] text-muted-foreground">{e.forecast ?? "—"}</div>
                                  <div className="col-span-1 text-right font-mono tabular-nums text-[11px] text-muted-foreground/80">{e.previous ?? "—"}</div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}

                      {groups.length === 0 && <div className="px-4 py-10 text-center text-xs text-muted-foreground">No scheduled events match these filters.</div>}
                    </div>
                  </div>
                </div>

                <div className="px-4 py-2.5 bg-black/20 border-t border-white/[0.06] text-[11px] text-muted-foreground/75">
                  Schedule: Forex Factory weekly calendar · Actuals: Nasdaq within minutes of release · Next week US events marked est. · Checked{" "}
                  {fmtAgo(now - (dataUpdatedAt || now))}
                </div>
              </div>
            </section>

            <Headlines />
          </div>
        )}
      </div>
    </PageLayout>
  );
}
