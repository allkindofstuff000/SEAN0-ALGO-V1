// Signal History card of the strategy pages. Layout copied from the owner's Replit mock-up (VWAP + ST page,
// 2026-12-15); rows are the real fired signals from /signals for the page's own strategy tag.
import { Fragment, useMemo, useState } from "react";
import { clsx } from "clsx";
import { ArrowDownRight, ArrowUpRight, ChevronDown, ChevronRight, Search, Radio } from "lucide-react";
import { ResponsiveContainer, AreaChart, Area, BarChart, Bar, Cell, XAxis, YAxis, Tooltip, ReferenceLine } from "recharts";
import { fmtLocal } from "@/lib/tz";
import {
  fmtHeld,
  fmtPf,
  fmtR,
  formatDhakaTime,
  RISK_USD,
  type OutcomeKind,
  type SignalSide,
  type SignalStats,
  type StratSignal,
} from "@/lib/strategy-live";

type OutcomeFilter = "ALL" | "WIN" | "LOSS" | "OPEN";

const TICK = { fill: "#64748b", fontSize: 10, fontFamily: "JetBrains Mono" };
const TIP = {
  background: "#0D1017",
  border: "1px solid rgba(255,255,255,0.1)",
  borderRadius: 8,
  fontSize: 11,
  fontFamily: "JetBrains Mono",
};

function outcomePill(outcome: OutcomeKind) {
  switch (outcome) {
    case "WIN":
      return "text-[#0ECB81] bg-[#0ECB81]/10 border-[#0ECB81]/25";
    case "LOSS":
      return "text-[#F6465D] bg-[#F6465D]/10 border-[#F6465D]/25";
    case "OPEN":
    case "PENDING":
      return "text-[#F7A600] bg-[#F7A600]/10 border-[#F7A600]/30";
    default:
      return "text-slate-300 bg-white/[0.04] border-white/[0.1]";
  }
}

export function SignalHistoryCard({
  signals,
  stats,
  digits = 2,
  name,
  emptyText,
  expanded = false,
  onOpenFullTab,
  loading = false,
}: {
  signals: StratSignal[];
  stats: SignalStats;
  /** Price decimals of the symbol */
  digits?: number;
  /** Strategy short name for the chart captions */
  name: string;
  emptyText: string;
  /** True on the Signal History tab: adds the cumulative R chart and the Dhaka-hour breakdown */
  expanded?: boolean;
  onOpenFullTab?: () => void;
  loading?: boolean;
}) {
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>("ALL");
  const [sideFilter, setSideFilter] = useState<"ALL" | SignalSide>("ALL");
  const [query, setQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const px = (v: number | null | undefined) => (v == null ? "—" : v.toFixed(digits));

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return signals.filter((s) => {
      if (outcomeFilter === "WIN" && s.outcome !== "WIN") return false;
      if (outcomeFilter === "LOSS" && s.outcome !== "LOSS") return false;
      if (outcomeFilter === "OPEN" && s.outcome !== "OPEN" && s.outcome !== "PENDING") return false;
      if (sideFilter !== "ALL" && s.side !== sideFilter) return false;
      if (q) {
        return (
          s.side.toLowerCase().includes(q) ||
          s.outcomeLabel.toLowerCase().includes(q) ||
          s.note.toLowerCase().includes(q) ||
          s.entry.toFixed(digits).includes(q)
        );
      }
      return true;
    });
  }, [signals, outcomeFilter, sideFilter, query, digits]);

  // Oldest on the left, newest on the right
  const recentStreak = useMemo(
    () => signals.filter((s) => s.outcome === "WIN" || s.outcome === "LOSS").slice(0, 18).reverse(),
    [signals],
  );

  return (
    <div className="space-y-4">
      {expanded && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 rounded-xl border border-white/[0.08] bg-[#131722] p-4">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">Cumulative Signal Return (R)</h3>
                <p className="text-[11px] text-muted-foreground mt-0.5">Closed {name} signals in time order</p>
              </div>
              <span className={clsx("font-mono text-sm font-semibold tabular-nums", stats.netR >= 0 ? "text-[#0ECB81]" : "text-[#F6465D]")}>
                {fmtR(stats.netR)}
              </span>
            </div>
            <div className="h-[190px] w-full">
              {stats.equityPoints.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-muted-foreground">No closed signals in this period.</div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={stats.equityPoints} margin={{ top: 6, right: 8, left: -18, bottom: 0 }}>
                    <defs>
                      <linearGradient id="sigCumR" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={stats.netR >= 0 ? "#0ECB81" : "#F6465D"} stopOpacity={0.28} />
                        <stop offset="95%" stopColor={stats.netR >= 0 ? "#0ECB81" : "#F6465D"} stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <XAxis dataKey="label" tick={TICK} axisLine={false} tickLine={false} minTickGap={24} />
                    <YAxis tick={TICK} axisLine={false} tickLine={false} tickFormatter={(v) => `${v}R`} />
                    <ReferenceLine y={0} stroke="rgba(255,255,255,0.08)" strokeDasharray="3 3" />
                    <Tooltip
                      contentStyle={TIP}
                      formatter={(val: number, _n, props: any) => [
                        `${val >= 0 ? "+" : ""}${val.toFixed(2)}R (trade ${props.payload.r >= 0 ? "+" : ""}${props.payload.r}R)`,
                        "Cumulative",
                      ]}
                      labelFormatter={(l) => `${l}`}
                    />
                    <Area type="monotone" dataKey="cumR" stroke={stats.netR >= 0 ? "#0ECB81" : "#F6465D"} strokeWidth={2} fill="url(#sigCumR)" />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-white/[0.08] bg-[#131722] p-4">
            <div className="mb-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">By Dhaka Hour (UTC+6)</h3>
              <p className="text-[11px] text-muted-foreground mt-0.5">Net R per hour the signal was sent</p>
            </div>
            <div className="h-[190px] w-full">
              {stats.sessionBuckets.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-muted-foreground">No closed signals in this period.</div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={stats.sessionBuckets} margin={{ top: 6, right: 6, left: -20, bottom: 0 }}>
                    <XAxis dataKey="hourDhaka" tick={TICK} axisLine={false} tickLine={false} />
                    <YAxis tick={TICK} axisLine={false} tickLine={false} tickFormatter={(v) => `${v}R`} />
                    <ReferenceLine y={0} stroke="rgba(255,255,255,0.08)" />
                    <Tooltip
                      contentStyle={TIP}
                      cursor={{ fill: "rgba(255,255,255,0.03)" }}
                      formatter={(val: number, _n, props: any) => [
                        `${val >= 0 ? "+" : ""}${val.toFixed(2)}R (${props.payload.winRate}% win · ${props.payload.trades} trades)`,
                        "Net R",
                      ]}
                    />
                    <Bar dataKey="netR" radius={[4, 4, 0, 0]}>
                      {stats.sessionBuckets.map((b) => (
                        <Cell key={b.hourDhaka} fill={b.netR >= 0 ? "#0ECB81" : "#F6465D"} fillOpacity={0.85} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>
        </div>
      )}

      <section className="rounded-xl border border-white/[0.08] bg-[#131722] overflow-hidden">
        <div className="px-4 py-3 border-b border-white/[0.07] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-foreground">Signal History</h2>
            <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-white/[0.05] text-muted-foreground tabular-nums">{filtered.length}</span>
            {stats.openCount > 0 && (
              <span className="inline-flex items-center gap-1 font-mono text-[10px] px-2 py-0.5 rounded bg-[#F7A600]/10 border border-[#F7A600]/25 text-[#F7A600]">
                <Radio className="h-2.5 w-2.5 animate-pulse" /> {stats.openCount} live
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg bg-black/30 border border-white/[0.06] p-0.5 text-[11px]">
              {(
                [
                  ["ALL", "All"],
                  ["WIN", "Wins"],
                  ["LOSS", "Losses"],
                  ["OPEN", "Open"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setOutcomeFilter(id)}
                  className={clsx(
                    "px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer",
                    outcomeFilter === id ? "bg-white/[0.1] text-foreground" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="inline-flex rounded-lg bg-black/30 border border-white/[0.06] p-0.5 text-[11px]">
              {(["ALL", "BUY", "SELL"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSideFilter(s)}
                  className={clsx(
                    "px-2 py-1 rounded-md font-mono font-medium transition-colors cursor-pointer",
                    sideFilter === s
                      ? s === "BUY"
                        ? "bg-[#0ECB81]/15 text-[#0ECB81]"
                        : s === "SELL"
                          ? "bg-[#F6465D]/15 text-[#F6465D]"
                          : "bg-white/[0.1] text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {s === "ALL" ? "Both" : s}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter price or note..."
                className="h-7 w-40 rounded-lg border border-white/[0.08] bg-black/30 pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:border-[#F7A600]/50"
              />
            </div>

            {!expanded && onOpenFullTab && (
              <button type="button" onClick={onOpenFullTab} className="text-[11px] font-medium text-[#F7A600] hover:underline cursor-pointer ml-1">
                Full analytics →
              </button>
            )}
          </div>
        </div>

        <div className="px-4 py-2.5 border-b border-white/[0.06] bg-black/15 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">Recent</span>
            <div className="flex items-center gap-1" title="Latest closed signals (left = older, right = newest)">
              {recentStreak.length === 0 && <span className="text-[10px] font-mono text-muted-foreground">—</span>}
              {recentStreak.map((s) => {
                const r = s.realizedR ?? 0;
                const { date, time } = formatDhakaTime(s.timestamp);
                return (
                  <span
                    key={s.id}
                    title={`${date} ${time} · ${s.side} · ${r > 0 ? "+" : ""}${r.toFixed(2)}R (${s.outcomeLabel})`}
                    className={clsx("w-2.5 rounded-sm transition-all", s.outcome === "WIN" ? "h-4 bg-[#0ECB81]" : "h-2.5 bg-[#F6465D]")}
                  />
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono tabular-nums">
            <span className="text-muted-foreground">
              Avg Win <span className="text-[#0ECB81] font-semibold">{stats.avgWinR !== null ? `+${stats.avgWinR.toFixed(2)}R` : "—"}</span>
            </span>
            <span className="text-muted-foreground">
              Avg Loss <span className="text-[#F6465D] font-semibold">{stats.avgLossR !== null ? `-${stats.avgLossR.toFixed(2)}R` : "—"}</span>
            </span>
            <span className="text-muted-foreground">
              Realized R/R{" "}
              <span className="text-foreground font-semibold">{stats.avgRrRatio !== null ? `1 : ${stats.avgRrRatio.toFixed(2)}` : "—"}</span>
            </span>
            {expanded && (
              <span className="text-muted-foreground">
                PF <span className="text-foreground font-semibold">{fmtPf(stats.profitFactor)}</span>
              </span>
            )}
          </div>
        </div>

        <div className={clsx("overflow-x-auto", !expanded && "max-h-[680px] overflow-y-auto")}>
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-[#11151E] border-b border-white/[0.07]">
              <tr className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
                <th className="py-2.5 pl-4 pr-2 w-6" />
                <th className="py-2.5 px-2">Time (UTC+6)</th>
                <th className="py-2.5 px-2">Side</th>
                <th className="py-2.5 px-2 text-right">Entry</th>
                <th className="py-2.5 px-2 text-right">SL / TP</th>
                <th className="py-2.5 px-2 text-right">Exit</th>
                <th className="py-2.5 px-2 text-right">R/R</th>
                <th className="py-2.5 px-2">Outcome</th>
                <th className="py-2.5 pl-2 pr-4 text-right" title={`Result in dollars at $${RISK_USD} risk per trade (R x ${RISK_USD})`}>
                  P&amp;L
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05] text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-muted-foreground">
                    {loading ? "Loading signals…" : signals.length === 0 ? emptyText : "No signals match the current filter."}
                  </td>
                </tr>
              ) : (
                filtered.map((s) => {
                  const { date, time } = formatDhakaTime(s.timestamp);
                  const isOpen = expandedId === s.id;
                  const r = s.realizedR;
                  const live = s.outcome === "OPEN" || s.outcome === "PENDING";
                  const raw = s.raw;
                  return (
                    <Fragment key={s.id}>
                      <tr onClick={() => setExpandedId(isOpen ? null : s.id)} className="hover:bg-white/[0.025] transition-colors cursor-pointer">
                        <td className="py-2.5 pl-4 pr-1 text-muted-foreground">
                          {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                        </td>
                        <td className="py-2.5 px-2 font-mono tabular-nums whitespace-nowrap">
                          <span className="text-foreground">{date}</span> <span className="text-muted-foreground">{time}</span>
                        </td>
                        <td className="py-2.5 px-2">
                          <span
                            className={clsx(
                              "inline-flex items-center gap-0.5 font-mono text-[10px] font-semibold px-2 py-0.5 rounded border",
                              s.side === "BUY"
                                ? "text-[#0ECB81] bg-[#0ECB81]/10 border-[#0ECB81]/25"
                                : "text-[#F6465D] bg-[#F6465D]/10 border-[#F6465D]/25",
                            )}
                          >
                            {s.side === "BUY" ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                            {s.side}
                          </span>
                        </td>
                        <td className="py-2.5 px-2 font-mono tabular-nums text-right text-foreground font-medium">{px(s.entry)}</td>
                        <td className="py-2.5 px-2 font-mono tabular-nums text-right whitespace-nowrap text-[11px]">
                          <span className="text-[#F6465D]/85">{px(s.sl)}</span>
                          <span className="text-white/20 mx-1">/</span>
                          <span className="text-[#0ECB81]/85">{px(s.tp)}</span>
                        </td>
                        <td className="py-2.5 px-2 font-mono tabular-nums text-right text-muted-foreground">
                          {s.exit !== null && s.outcome !== "NOT_FILLED" ? px(s.exit) : "—"}
                        </td>
                        <td className="py-2.5 px-2 font-mono tabular-nums text-right font-semibold whitespace-nowrap">
                          {r !== null ? (
                            <span className={clsx(r > 0 ? "text-[#0ECB81]" : r < 0 ? "text-[#F6465D]" : "text-slate-300")}>
                              {r > 0 ? "+" : ""}
                              {r.toFixed(2)}R
                            </span>
                          ) : (
                            <span className="text-muted-foreground font-normal">{s.targetRr != null ? `1:${s.targetRr.toFixed(1)}` : "—"}</span>
                          )}
                        </td>
                        <td className="py-2.5 px-2 whitespace-nowrap">
                          <span className={clsx("inline-flex items-center text-[10px] font-mono font-medium px-2 py-0.5 rounded border", outcomePill(s.outcome))}>
                            {s.outcomeLabel}
                          </span>
                        </td>
                        <td className="py-2.5 pl-2 pr-4 font-mono tabular-nums text-right font-semibold whitespace-nowrap">
                          {s.pnlUsd !== null ? (
                            <span className={clsx(s.pnlUsd > 0 ? "text-[#0ECB81]" : s.pnlUsd < 0 ? "text-[#F6465D]" : "text-slate-300")}>
                              {s.pnlUsd > 0 ? "+" : s.pnlUsd < 0 ? "-" : ""}${Math.abs(s.pnlUsd).toFixed(2)}
                            </span>
                          ) : (
                            <span className="text-muted-foreground font-normal">{live ? "Live" : "—"}</span>
                          )}
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-black/25">
                          <td colSpan={9} className="px-6 py-3">
                            <div className="flex flex-wrap items-center justify-between gap-4 text-[11px]">
                              <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 font-mono tabular-nums">
                                {s.atr != null && (
                                  <span className="text-muted-foreground">
                                    ATR(14) <span className="text-foreground">{px(s.atr)}</span>
                                  </span>
                                )}
                                <span className="text-muted-foreground">
                                  Stop <span className="text-foreground">{s.sl != null ? Math.abs(s.entry - s.sl).toFixed(digits) : "—"} pts</span>
                                </span>
                                <span className="text-muted-foreground">
                                  Target R/R <span className="text-[#F7A600]">{s.targetRr != null ? `1 : ${s.targetRr.toFixed(2)}` : "—"}</span>
                                </span>
                                {s.points != null && (
                                  <span className="text-muted-foreground">
                                    Result{" "}
                                    <span className={s.points >= 0 ? "text-[#0ECB81]" : "text-[#F6465D]"}>
                                      {s.points >= 0 ? "+" : ""}
                                      {s.points.toFixed(digits)} pts
                                    </span>
                                  </span>
                                )}
                                {raw.entry_type === "limit" && (
                                  <span className="text-muted-foreground">
                                    Limit{" "}
                                    <span className="text-foreground">
                                      {raw.filled_at_utc
                                        ? `filled ${fmtLocal(raw.filled_at_utc)}`
                                        : s.outcome === "NOT_FILLED"
                                          ? "never filled"
                                          : s.outcome === "PENDING"
                                            ? `waiting${raw.order_valid_until_utc ? ` until ${fmtLocal(raw.order_valid_until_utc)}` : ""}`
                                            : "—"}
                                    </span>
                                  </span>
                                )}
                                {raw.flat_at_utc && (
                                  <span className="text-muted-foreground">
                                    Flat by <span className="text-foreground">{fmtLocal(raw.flat_at_utc)}</span>
                                  </span>
                                )}
                                <span className="text-muted-foreground">
                                  Held <span className="text-foreground">{live ? "open" : fmtHeld(s.heldMin)}</span>
                                </span>
                                <span className="text-muted-foreground">
                                  Telegram <span className={s.telegramSent ? "text-[#0ECB81]" : "text-foreground"}>{s.telegramSent ? "sent" : "logged only"}</span>
                                </span>
                              </div>
                              {s.note && <p className="text-muted-foreground font-sans">{s.note}</p>}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
