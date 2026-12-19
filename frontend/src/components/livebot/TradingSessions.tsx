// Trading sessions timeline (copied from the owner's Replit mock-up, 2026-12-14) + our bots' own trading windows
// under the four sessions. Every time is worked out from the real time zones, so daylight saving moves them.
import { useEffect, useMemo, useState } from "react";
import { clsx } from "clsx";

const DISPLAY_TZ = "Asia/Dhaka";

interface SessionDef {
  id: string;
  name: string;
  tz: string;
  openLocal: number; // local hour
  closeLocal: number;
  color: string;
  note: string;
}

const SESSIONS: SessionDef[] = [
  { id: "syd", name: "Sydney", tz: "Australia/Sydney", openLocal: 7, closeLocal: 16, color: "#8B5CF6", note: "Thin liquidity" },
  { id: "tok", name: "Tokyo", tz: "Asia/Tokyo", openLocal: 9, closeLocal: 18, color: "#38BDF8", note: "Asia range build" },
  { id: "lon", name: "London", tz: "Europe/London", openLocal: 8, closeLocal: 17, color: "#F7A600", note: "Range break / trend" },
  { id: "ny", name: "New York", tz: "America/New_York", openLocal: 8, closeLocal: 17, color: "#0ECB81", note: "Peak gold volume" },
];

type Part = { from: number; to: number; kind: "range" | "entry" | "hold" }; // minutes of the bot's own clock
interface BotWindow {
  id: string;
  name: string;
  tz: string;
  parts: Part[];
  color: string;
  weekdaysOnly: boolean;
}

// Hours from the bots' code: gold 12-21 UTC gate (RSI EMA overlap + New York, VWAP+ST), BTC 12-18 UTC drop-in,
// ETH NY range 13:30 UTC + 60 min / entries to 20:00 / flat 21:00, NAS + oil open ranges in New York time.
const BOT_WINDOWS: BotWindow[] = [
  { id: "gold", name: "Gold bots", tz: "UTC", color: "#FFD166", weekdaysOnly: true, parts: [{ from: 720, to: 1260, kind: "entry" }] },
  { id: "btc", name: "BTC", tz: "UTC", color: "#F7931A", weekdaysOnly: false, parts: [{ from: 720, to: 1080, kind: "entry" }] },
  {
    id: "eth", name: "ETH range", tz: "UTC", color: "#8EA2FF", weekdaysOnly: false,
    parts: [{ from: 810, to: 870, kind: "range" }, { from: 870, to: 1200, kind: "entry" }, { from: 1200, to: 1260, kind: "hold" }],
  },
  {
    id: "nas", name: "NASDAQ", tz: "America/New_York", color: "#2DD4BF", weekdaysOnly: true,
    parts: [{ from: 570, to: 630, kind: "range" }, { from: 630, to: 810, kind: "entry" }, { from: 810, to: 930, kind: "hold" }],
  },
  {
    id: "oil", name: "Oil", tz: "America/New_York", color: "#C084FC", weekdaysOnly: true,
    parts: [{ from: 180, to: 240, kind: "range" }, { from: 240, to: 420, kind: "entry" }, { from: 420, to: 540, kind: "hold" }],
  },
];

const KIND_TEXT: Record<Part["kind"], string> = { range: "Range forming", entry: "Entries open", hold: "Holding to flat" };
const KIND_OPACITY: Record<Part["kind"], number> = { range: 0.45, entry: 0.85, hold: 0.3 };

/** Minutes east of UTC for a timezone at a given instant. */
function tzOffsetMin(tz: string, at: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return Math.round((asUtc - Math.floor(at.getTime() / 60000) * 60000) / 60000);
}

const mod = (n: number, m: number) => ((n % m) + m) % m;

function fmtHm(mins: number) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

function fmtClock(minOfDay: number) {
  const m = mod(Math.round(minOfDay), 1440);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** [a, b) on the Dhaka 0..1440 axis, split in two when it wraps past midnight. */
function axisSegs(start: number, len: number): [number, number][] {
  return start + len <= 1440 ? [[start, start + len]] : [[start, 1440], [0, start + len - 1440]];
}

export function TradingSessions() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const dhakaOffset = tzOffsetMin(DISPLAY_TZ, now);
  const utcMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  const nowMin = mod(utcMin + dhakaOffset, 1440); // Dhaka minute-of-day
  // FX / gold week: closed from Friday 17:00 to Sunday 17:00 New York time (22:00 UTC in winter,
  // 21:00 UTC in summer), so work it out in New York time
  const nyAt = new Date(now.getTime() + tzOffsetMin("America/New_York", now) * 60000);
  const nyDow = nyAt.getUTCDay();
  const nyMin = nyAt.getUTCHours() * 60 + nyAt.getUTCMinutes();
  const weekend = (nyDow === 5 && nyMin >= 17 * 60) || nyDow === 6 || (nyDow === 0 && nyMin < 17 * 60);
  const minuteKey = Math.floor(now.getTime() / 60000);

  const rows = useMemo(
    () =>
      SESSIONS.map((s) => {
        const off = tzOffsetMin(s.tz, now);
        const start = mod(s.openLocal * 60 - off + dhakaOffset, 1440);
        const len = (s.closeLocal - s.openLocal) * 60;
        const end = mod(start + len, 1440);
        const sinceOpen = mod(nowMin - start, 1440);
        const open = !weekend && sinceOpen < len;
        const countdown = open ? len - sinceOpen : mod(start - nowMin, 1440);
        const progress = open ? sinceOpen / len : 0;
        const segs = axisSegs(start, len);
        return { ...s, start, end, len, open, countdown, progress, segs };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [minuteKey, dhakaOffset, weekend]
  );

  const bots = useMemo(
    () =>
      BOT_WINDOWS.map((b) => {
        const off = tzOffsetMin(b.tz, now);
        const closed = b.weekdaysOnly && weekend;
        const parts = b.parts.map((p) => {
          const start = mod(p.from - off + dhakaOffset, 1440);
          const len = p.to - p.from;
          const since = mod(nowMin - start, 1440);
          return { ...p, start, len, segs: axisSegs(start, len), active: !closed && since < len, left: len - since };
        });
        const first = parts[0];
        const last = parts[parts.length - 1];
        const active = parts.find((p) => p.active) ?? null;
        const opensIn = mod(first.start - nowMin, 1440);
        const span = `${fmtClock(first.start)}–${fmtClock(last.start + last.len)}`;
        // window time written next to the bar: after its end when there is room, else before its start
        const endPos = last.start + last.len;
        const label = endPos <= 1180 ? { left: `${(endPos / 1440) * 100}%` } : { right: `${100 - (first.start / 1440) * 100}%` };
        return { ...b, parts, active, opensIn, span, closed, label, labelAfter: endPos <= 1180 };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [minuteKey, dhakaOffset, weekend]
  );

  const openNames = rows.filter((r) => r.open).map((r) => r.name);
  const overlap = openNames.length >= 2;
  const phase = weekend
    ? "Market closed · weekend"
    : overlap
    ? `${openNames.join(" + ")} overlap`
    : openNames.length
    ? `${openNames[0]} session`
    : "Between sessions";

  const nowPct = (nowMin / 1440) * 100;
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: DISPLAY_TZ,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(now);

  return (
    <section className="rounded-lg bg-[#131722] border border-white/[0.08] overflow-hidden">
      <div className="px-4 py-2.5 border-b border-white/[0.07] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-foreground">
            Trading Sessions
          </span>
          <span
            className={clsx(
              "inline-flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded",
              weekend
                ? "bg-white/[0.05] text-muted-foreground"
                : overlap
                ? "bg-[#F7A600]/10 text-[#F7A600]"
                : "bg-[#0ECB81]/10 text-[#0ECB81]"
            )}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-current" />
            {phase}
          </span>
        </div>
        <div className="font-mono text-[11px] text-muted-foreground tabular-nums">
          Dhaka <span className="text-foreground">{clock}</span> · GMT+6
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[1fr_300px]">
        {/* Timeline */}
        <div className="px-4 py-3 overflow-x-auto">
          <div className="relative min-w-[560px]">
            {/* Hour axis */}
            <div className="relative h-4 ml-[88px] text-[9px] font-mono text-muted-foreground/70">
              {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => (
                <span
                  key={h}
                  className="absolute -translate-x-1/2"
                  style={{ left: `${(h / 24) * 100}%` }}
                >
                  {String(h).padStart(2, "0")}
                </span>
              ))}
            </div>

            <div className="space-y-1.5">
              {rows.map((r) => (
                <div key={r.id} className="flex items-center gap-2">
                  <div className="w-[80px] shrink-0 flex items-center gap-1.5 text-[11px]">
                    <span
                      className={clsx("h-1.5 w-1.5 rounded-full", !r.open && "opacity-30")}
                      style={{ background: r.color }}
                    />
                    <span className={r.open ? "text-foreground font-medium" : "text-muted-foreground"}>
                      {r.name}
                    </span>
                  </div>
                  <div className="relative flex-1 h-6 rounded bg-white/[0.025]">
                    <HourGrid />
                    {r.segs.map(([a, b], i) => (
                      <div
                        key={i}
                        className="absolute top-1 bottom-1 rounded-sm"
                        style={{
                          left: `${(a / 1440) * 100}%`,
                          width: `${((b - a) / 1440) * 100}%`,
                          background: r.color,
                          opacity: r.open ? 0.85 : 0.22,
                        }}
                      />
                    ))}
                    {r.open && (
                      <span
                        className="absolute top-1/2 -translate-y-1/2 text-[9px] font-mono font-semibold text-black/80 whitespace-nowrap pl-1.5 pointer-events-none"
                        style={{ left: `${(r.segs[0][0] / 1440) * 100}%` }}
                      >
                        {r.note}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Our bots */}
            <div className="mt-3 mb-1.5 flex items-center gap-2">
              <span className="w-[80px] shrink-0 text-[9px] font-mono uppercase tracking-wider text-muted-foreground">
                Our bots
              </span>
              <span className="flex-1 h-px bg-white/[0.07]" />
            </div>
            <div className="space-y-1.5">
              {bots.map((b) => (
                <div key={b.id} className="flex items-center gap-2">
                  <div className="w-[80px] shrink-0 flex items-center gap-1.5 text-[11px]">
                    <span
                      className={clsx("h-1.5 w-1.5 rounded-full", !b.active && "opacity-30")}
                      style={{ background: b.color }}
                    />
                    <span className={b.active ? "text-foreground font-medium" : "text-muted-foreground"}>
                      {b.name}
                    </span>
                  </div>
                  <div className="relative flex-1 h-5 rounded bg-white/[0.025]">
                    <HourGrid />
                    {b.parts.map((p, pi) =>
                      p.segs.map(([a, c], i) => (
                        <div
                          key={`${pi}-${i}`}
                          className="absolute top-1 bottom-1"
                          style={{
                            left: `${(a / 1440) * 100}%`,
                            width: `${((c - a) / 1440) * 100}%`,
                            background: b.color,
                            opacity: b.closed ? 0.12 : p.active ? 1 : KIND_OPACITY[p.kind] * 0.55,
                          }}
                        />
                      ))
                    )}
                    <span
                      className={clsx(
                        "absolute top-1/2 -translate-y-1/2 text-[9px] font-mono whitespace-nowrap pointer-events-none text-foreground/70",
                        b.labelAfter ? "pl-1" : "pr-1"
                      )}
                      style={b.label}
                    >
                      {b.span}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* Now cursor */}
            <div
              className="absolute top-4 bottom-0 pointer-events-none"
              style={{ left: `calc(88px + (100% - 88px) * ${nowPct / 100})` }}
            >
              <div className="absolute -top-1 -translate-x-1/2 px-1 rounded-sm bg-foreground text-background text-[9px] font-mono font-semibold tabular-nums">
                {fmtClock(nowMin)}
              </div>
              <div className="absolute top-3 bottom-0 w-px bg-foreground/80" />
            </div>
          </div>
            <div className="mt-2 ml-[88px] min-w-[472px] text-[10px] text-muted-foreground leading-relaxed">
              Always on: Gold MACD and Gold SMC alerts (gold market hours), ETH and SOL RSI EMA, BTC VWAP Scalp (24/7). Range bots:
              light = range forming, solid = entries open, faint = holding to the flat time.
            </div>
        </div>

        {/* Session + bot status list */}
        <div className="border-t xl:border-t-0 xl:border-l border-white/[0.07] divide-y divide-white/[0.05]">
          {rows.map((r) => (
            <div key={r.id} className="px-4 py-2 flex items-center justify-between gap-3 text-[11px]">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-medium text-foreground">{r.name}</span>
                  <span className="font-mono text-muted-foreground">
                    {fmtClock(r.start)}–{fmtClock(r.end)}
                  </span>
                </div>
                {r.open && (
                  <div className="mt-1 h-0.5 w-28 rounded-full bg-white/[0.08] overflow-hidden">
                    <div className="h-full" style={{ width: `${r.progress * 100}%`, background: r.color }} />
                  </div>
                )}
              </div>
              <div className="text-right font-mono tabular-nums shrink-0">
                <div className={r.open ? "text-[#0ECB81]" : "text-muted-foreground"}>
                  {weekend ? "Closed" : r.open ? "Open" : "Opens in"}
                </div>
                {!weekend && (
                  <div className="text-foreground/80">
                    {r.open ? `closes ${fmtHm(r.countdown)}` : fmtHm(r.countdown)}
                  </div>
                )}
              </div>
            </div>
          ))}
          {bots.map((b) => (
            <div key={b.id} className="px-4 py-1.5 flex items-center justify-between gap-3 text-[11px]">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ background: b.color, opacity: b.active ? 1 : 0.35 }} />
                <span className="text-foreground/90">{b.name}</span>
                <span className="font-mono text-muted-foreground truncate">{b.span}</span>
              </div>
              <div className="text-right font-mono tabular-nums shrink-0">
                {b.closed ? (
                  <span className="text-muted-foreground">Closed</span>
                ) : b.active ? (
                  <span style={{ color: b.color }}>
                    {KIND_TEXT[b.active.kind]} · {fmtHm(b.active.left)}
                  </span>
                ) : (
                  <span className="text-muted-foreground">in {fmtHm(b.opensIn)}</span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function HourGrid() {
  return (
    <>
      {Array.from({ length: 23 }).map((_, i) => (
        <span
          key={i}
          className="absolute top-0 bottom-0 w-px bg-white/[0.035]"
          style={{ left: `${((i + 1) / 24) * 100}%` }}
        />
      ))}
    </>
  );
}
