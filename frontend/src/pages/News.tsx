import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Newspaper, Radio } from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import "@/components/news/news.css";
import {
  CURRENCIES, dayKey, dayLabel, fmtAgo, fmtLeft, hm, hms, justOut, newsWindow, nextGroup, splitMs, tms, useHeadlines,
  useNewsCalendar, useNow, vsForecast, type HeadlineTopic, type NewsEvent,
} from "@/lib/news";

const NY = "America/New_York";
type View = "gold" | "major" | "all";
const VIEWS: { id: View; label: string; hint: string }[] = [
  { id: "gold", label: "Gold movers", hint: "US high and medium impact, Fed talk, US holidays, big China / ECB news" },
  { id: "major", label: "High + medium", hint: "every currency" },
  { id: "all", label: "All news", hint: "everything on the calendar" },
];
const STATE_TEXT = { window: "NEWS WINDOW", soon: "NEWS SOON", clear: "CLEAR" } as const;

function Impact({ e }: { e: NewsEvent }) {
  return <span className={`nw-imp nw-imp-${e.impact.toLowerCase()}`}>{e.impact === "Holiday" ? "HOLIDAY" : e.impact.toUpperCase()}</span>;
}

function Actual({ e }: { e: NewsEvent }) {
  if (!e.actual) return <span className="nw-dim">—</span>;
  const v = vsForecast(e);
  return (
    <span className={`nw-act ${v ? `nw-act-${v}` : ""}`} title={v === "above" ? "above forecast" : v === "below" ? "below forecast" : v === "inline" ? "as forecast" : ""}>
      {e.actual}
    </span>
  );
}

function BigCountdown({ ms }: { ms: number }) {
  const { d, h, m, s } = splitMs(ms);
  const parts = d > 0 ? [[d, "days"], [h, "hours"], [m, "min"], [s, "sec"]] : [[h, "hours"], [m, "min"], [s, "sec"]];
  return (
    <div className="nw-big" aria-live="off">
      {parts.map(([v, u]) => (
        <div key={u as string} className="nw-big-cell">
          <span className="nw-big-num">{String(v).padStart(2, "0")}</span>
          <span className="nw-big-unit">{u}</span>
        </div>
      ))}
    </div>
  );
}

function GroupLines({ group, showActual }: { group: NewsEvent[]; showActual: boolean }) {
  return (
    <div className="nw-glines">
      {group.map((e) => (
        <div key={e.id} className="nw-gline">
          <span className="nw-cur">{e.currency}</span>
          <Impact e={e} />
          <span className="nw-gtitle">{e.title}</span>
          <span className="nw-gnums">
            {showActual && <span>A <Actual e={e} /></span>}
            <span>F <b>{e.forecast ?? "—"}</b></span>
            <span>P <b>{e.previous ?? "—"}</b></span>
          </span>
        </div>
      ))}
    </div>
  );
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
    <aside className="nw-card nw-heads">
      <div className="nw-card-head">
        <Radio className="nw-ico" />
        <span>Live headlines</span>
        <div className="nw-tabs">
          {(["gold", "macro"] as const).map((t) => (
            <button key={t} className={`nw-tab ${topic === t ? "is-on" : ""}`} onClick={() => setTopic(t)}>
              {t === "gold" ? "Gold" : "Fed & dollar"}
            </button>
          ))}
        </div>
      </div>
      <div className="nw-heads-list">
        {isLoading && <p className="nw-empty">Loading headlines…</p>}
        {error && <p className="nw-empty">Headlines are not reachable right now. Retrying every minute.</p>}
        {items.map((it) => {
          const t = Date.parse(it.time_utc);
          const isNew = (firstSeen.current[it.link] ?? 0) > now - 10 * 60_000 || now - t < 15 * 60_000;
          return (
            <a key={it.link} className="nw-head" href={it.link} target="_blank" rel="noopener noreferrer">
              <span className="nw-head-meta">
                {isNew && <span className="nw-new">NEW</span>}
                <span>{fmtAgo(now - t)}</span>
                <span className="nw-dot">·</span>
                <span className="nw-head-src">{it.source || "news"}</span>
              </span>
              <span className="nw-head-title">
                {it.title}
                <ExternalLink className="nw-ext" />
              </span>
            </a>
          );
        })}
      </div>
      <p className="nw-foot-note">Google News search, refreshed every minute. Opens the article in a new tab.</p>
    </aside>
  );
}

export default function News() {
  const { data, isLoading, error, dataUpdatedAt } = useNewsCalendar();
  const now = useNow(1000);
  const [view, setView] = useState<View>("gold");
  const [curs, setCurs] = useState<string[]>([]);
  const [hidePast, setHidePast] = useState(false);
  const events = data?.events ?? [];

  const win = newsWindow(events, now);
  const hero = nextGroup(events, now, (e) => e.gold >= 2);
  const out = justOut(events, now);
  const nextBig = nextGroup(events, now, (e) => e.gold >= 3);
  const nextAny = nextGroup(events, now, () => true);
  const heroT = hero.length ? tms(hero[0]) : null;

  const shown = useMemo(() => {
    const lo = now - 24 * 3600_000;
    return events.filter((e) => {
      const t = tms(e);
      if (t < lo || (hidePast && t <= now && !e.all_day)) return false;
      if (view === "gold" && e.gold < 1) return false;
      if (view === "major" && !(e.impact === "High" || e.impact === "Medium" || e.gold >= 2)) return false;
      if (curs.length && !curs.includes(e.currency)) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events, view, curs, hidePast, Math.floor(now / 30_000)]);

  const days = useMemo(() => {
    const m = new Map<string, NewsEvent[]>();
    for (const e of shown) {
      const k = dayKey(tms(e));
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(e);
    }
    return [...m.entries()];
  }, [shown]);

  const todayKey = dayKey(now);
  const tomorrowKey = dayKey(now + 86400_000);
  const nextRowId = shown.find((e) => !e.all_day && tms(e) > now)?.id;

  return (
    <PageLayout>
      <div className="nw-page">
        <header className="nw-top">
          <div className="nw-title">
            <Newspaper className="nw-ico-lg" />
            <div>
              <h1>NEWS</h1>
              <p>Every scheduled news event that can move gold, counted down live. Times in Dhaka.</p>
            </div>
          </div>
          <div className="nw-clocks">
            <div><span>DHAKA</span><b>{hms(now)}</b></div>
            <div><span>NEW YORK</span><b>{hms(now, NY)}</b></div>
            <div><span>LONDON</span><b>{hms(now, "Europe/London")}</b></div>
          </div>
          <div className={`nw-status nw-status-${win.state}`} title="No new entries from 30 min before to 15 min after a gold mover">
            <span className="nw-status-dot" />
            {STATE_TEXT[win.state]}
          </div>
        </header>

        {error && !data && <div className="nw-card nw-empty">The news calendar is not reachable right now. Retrying…</div>}
        {isLoading && <div className="nw-card nw-empty">Loading the news calendar…</div>}

        {data && (
          <section className="nw-hero-row">
            {out.length > 0 && (
              <div className="nw-card nw-hero nw-hero-out">
                <div className="nw-hero-label">JUST RELEASED · {fmtAgo(now - tms(out[0]))}</div>
                <div className="nw-hero-when">{dayLabel(tms(out[0]))} · {hm(tms(out[0]))} Dhaka · {hm(tms(out[0]), NY)} New York</div>
                <GroupLines group={out} showActual />
                <p className="nw-rule">Actual vs forecast: green = above, red = below, white = as expected. Spreads and spikes calm down about 15 min after the release.</p>
              </div>
            )}
            <div className={`nw-card nw-hero ${win.state === "window" ? "nw-hero-hot" : win.state === "soon" ? "nw-hero-warm" : ""}`}>
              <div className="nw-hero-label">NEXT GOLD MOVER</div>
              {heroT ? (
                <>
                  <BigCountdown ms={heroT - now} />
                  <div className="nw-hero-when">
                    {dayLabel(heroT)} · <b>{hm(heroT)} Dhaka</b> · {hm(heroT, NY)} New York
                  </div>
                  <GroupLines group={hero} showActual={false} />
                  {hero.some((e) => e.gold >= 3) ? (
                    <p className="nw-rule">
                      Rule: no new gold entries from <b>{hm(heroT - 30 * 60_000)}</b> to <b>{hm(heroT + 15 * 60_000)}</b> Dhaka. Close or protect open trades before it.
                    </p>
                  ) : (
                    <p className="nw-rule">Medium impact: gold can jump. Trade smaller around <b>{hm(heroT)}</b> Dhaka and watch the spread.</p>
                  )}
                </>
              ) : (
                <p className="nw-empty">No gold-moving news on the calendar yet.</p>
              )}
            </div>
            <div className="nw-minis">
              {[{ label: "NEXT BIG US NEWS", g: nextBig }, { label: "NEXT EVENT (ANY)", g: nextAny }].map(({ label, g }) =>
                g.length ? (
                  <div key={label} className="nw-card nw-mini">
                    <div className="nw-hero-label">{label}</div>
                    <div className="nw-mini-left">{fmtLeft(tms(g[0]) - now)}</div>
                    <div className="nw-mini-title">
                      <span className="nw-cur">{g[0].currency}</span> <Impact e={g[0]} /> {g[0].title}
                      {g.length > 1 && <span className="nw-dim"> +{g.length - 1} more</span>}
                    </div>
                    <div className="nw-mini-when">{dayLabel(tms(g[0]))} · {hm(tms(g[0]))} Dhaka</div>
                  </div>
                ) : null,
              )}
            </div>
          </section>
        )}

        {data && (
          <div className="nw-grid">
            <section className="nw-card nw-cal">
              <div className="nw-filters">
                <div className="nw-tabs">
                  {VIEWS.map((v) => (
                    <button key={v.id} className={`nw-tab ${view === v.id ? "is-on" : ""}`} onClick={() => setView(v.id)} title={v.hint}>
                      {v.label}
                    </button>
                  ))}
                </div>
                <div className="nw-curs">
                  <button className={`nw-chip ${curs.length === 0 ? "is-on" : ""}`} onClick={() => setCurs([])}>ALL</button>
                  {CURRENCIES.map((c) => (
                    <button key={c} className={`nw-chip ${curs.includes(c) ? "is-on" : ""}`}
                      onClick={() => setCurs((x) => (x.includes(c) ? x.filter((y) => y !== c) : [...x, c]))}>
                      {c}
                    </button>
                  ))}
                </div>
                <label className="nw-check">
                  <input type="checkbox" checked={hidePast} onChange={(e) => setHidePast(e.target.checked)} />
                  Hide released
                </label>
              </div>

              <div className="nw-table">
                <div className="nw-row nw-row-head">
                  <span>Time</span><span>Left</span><span>Cur</span><span>Impact</span><span>Event</span>
                  <span className="nw-num">Actual</span><span className="nw-num">Forecast</span><span className="nw-num nw-prev">Previous</span>
                </div>
                {days.length === 0 && <p className="nw-empty">Nothing matches this filter.</p>}
                {days.map(([k, evs]) => {
                  let nowShown = false;
                  return (
                    <Fragment key={k}>
                      <div className="nw-day">
                        {dayLabel(tms(evs[0]))}
                        {k === todayKey ? " · today" : k === tomorrowKey ? " · tomorrow" : ""}
                      </div>
                      {evs.map((e) => {
                        const t = tms(e);
                        const past = !e.all_day && t <= now;
                        const hot = !e.all_day && e.gold >= 3 && t - now <= 30 * 60_000 && now - t <= 15 * 60_000;
                        const showNow = k === todayKey && !nowShown && !past;
                        if (showNow) nowShown = true;
                        return (
                          <Fragment key={e.id}>
                            {showNow && <div className="nw-nowline"><span>NOW {hm(now)}</span></div>}
                            <div className={`nw-row ${past ? "is-past" : ""} ${hot ? "is-hot" : ""} ${e.id === nextRowId ? "is-next" : ""} ${e.gold >= 3 ? "is-big" : ""}`}>
                              <span className="nw-time">{e.all_day ? "all day" : hm(t)}</span>
                              <span className={`nw-left ${!past && t - now < 3600_000 ? "is-soon" : ""}`}>
                                {e.all_day ? "" : past ? fmtAgo(now - t) : fmtLeft(t - now)}
                              </span>
                              <span className="nw-cur">{e.currency}</span>
                              <span><Impact e={e} /></span>
                              <span className="nw-ev">
                                {e.title}
                                {e.gold >= 3 && <span className="nw-gold" title="Big gold mover">GOLD</span>}
                                {e.source === "nasdaq" && <span className="nw-src" title="Next week: from Nasdaq, impact estimated">est.</span>}
                              </span>
                              <span className="nw-num"><Actual e={e} /></span>
                              <span className="nw-num">{e.forecast ?? <span className="nw-dim">—</span>}</span>
                              <span className="nw-num nw-prev">{e.previous ?? <span className="nw-dim">—</span>}</span>
                            </div>
                          </Fragment>
                        );
                      })}
                    </Fragment>
                  );
                })}
              </div>
              <p className="nw-foot-note">
                Schedule: Forex Factory weekly calendar · Actual numbers: Nasdaq, usually within minutes of the release · Next week's US
                events marked "est." come from Nasdaq with an estimated impact. Page data checked {fmtAgo(now - (dataUpdatedAt || now))}.
              </p>
            </section>
            <Headlines />
          </div>
        )}
      </div>
    </PageLayout>
  );
}
