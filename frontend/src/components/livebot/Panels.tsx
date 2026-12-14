// Live Bot panels, look copied from the owner's Replit mock-up (2026-12-14), fed with real data:
// market watch (/api/market-watch), R equity curve (scored signals), open trades (/api/open-trades) and the
// auto trader status (/api/autotrade). Results are in R only; no account money on this page.
import { useEffect, useRef, useState } from "react";
import { clsx } from "clsx";
import { Sparkline } from "./Sparkline";
import type { AutotradeAll, MarketWatchItem, OpenTradesResponse } from "@/lib/api";
import { fmtAgo, fmtR } from "@/lib/livebot";

export const UP = "#0ECB81";
export const DOWN = "#F6465D";

/** $1,234.56 with a sign (used by Trade Tracking). */
export function fmtUsd(v: number, signed = true) {
  const sign = signed ? (v > 0 ? "+" : v < 0 ? "\u2212" : "") : v < 0 ? "\u2212" : "";
  return `${sign}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function Panel({
  title,
  right,
  children,
  className,
}: {
  title: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={clsx("rounded-lg bg-[#131722] border border-white/[0.08] overflow-hidden", className)}>
      <div className="px-4 py-2.5 border-b border-white/[0.07] flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-foreground">{title}</span>
        {right}
      </div>
      {children}
    </section>
  );
}

const fmtPrice = (v: number | null | undefined, digits = 2) =>
  v == null || !Number.isFinite(v) ? "—" : v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

/* ---------------- Market Watch ---------------- */
export function MarketWatch({ items, loading }: { items: MarketWatchItem[]; loading: boolean }) {
  // remember the previous price per symbol so a change flashes green / red like a ticking quote board
  const prev = useRef<Record<string, number>>({});
  const [dirs, setDirs] = useState<Record<string, "up" | "down" | "flat">>({});
  useEffect(() => {
    const next: Record<string, "up" | "down" | "flat"> = {};
    for (const it of items) {
      const p = prev.current[it.symbol];
      next[it.symbol] = p == null || p === it.price ? "flat" : it.price > p ? "up" : "down";
      prev.current[it.symbol] = it.price;
    }
    setDirs(next);
  }, [items]);

  return (
    <Panel
      title="Market Watch"
      right={
        <span className="inline-flex items-center gap-1 text-[10px] font-mono text-muted-foreground">
          <span className={clsx("h-1.5 w-1.5 rounded-full", items.length ? "bg-[#0ECB81] animate-pulse" : "bg-white/25")} />
          {items.length ? "Live · 10s" : loading ? "Loading" : "No data"}
        </span>
      }
    >
      <div className="divide-y divide-white/[0.05]">
        {!items.length && (
          <div className="px-4 py-6 text-center text-xs text-muted-foreground">
            {loading ? "Loading prices…" : "Prices are not available right now."}
          </div>
        )}
        {items.map((t) => {
          const chg = t.change_pct;
          const dir = dirs[t.symbol] ?? "flat";
          const base = t.prev ?? (t.spark.length ? t.spark[0] : undefined);
          return (
            <div key={t.symbol} className="px-4 py-2 flex items-center gap-3">
              <div className="w-[96px] shrink-0">
                <div className="text-xs font-semibold text-foreground">{t.symbol}</div>
                <div className="text-[10px] text-muted-foreground truncate" title={`${t.name} · ${t.source}`}>
                  {t.name}
                </div>
              </div>
              <div className="flex-1 flex justify-center min-w-0">
                {t.spark.length >= 2 && <Sparkline data={t.spark} width={84} height={24} baseline={base} />}
              </div>
              <div className="w-[92px] text-right font-mono tabular-nums">
                <div
                  key={t.price}
                  className={clsx(
                    "text-xs font-semibold rounded px-1 -mx-1 transition-colors",
                    dir === "up"
                      ? "text-[#0ECB81] animate-[flashUp_0.6s_ease-out]"
                      : dir === "down"
                      ? "text-[#F6465D] animate-[flashDown_0.6s_ease-out]"
                      : "text-foreground"
                  )}
                >
                  {fmtPrice(t.price, t.digits)}
                </div>
                <div
                  className="text-[10px]"
                  style={{ color: chg == null ? undefined : chg >= 0 ? UP : DOWN }}
                  title={t.change_basis === "24h" ? "change over 24 hours" : "change since the last daily close (New York 17:00)"}
                >
                  {chg == null ? "—" : `${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%`}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="px-4 py-2 border-t border-white/[0.05] text-[10px] text-muted-foreground leading-relaxed">
        Gold, NASDAQ, oil: OANDA, change since the New York close. Crypto: Coinbase, change over 24 h. DXY is worked out
        from 6 OANDA currency pairs (the ICE formula). No US 10Y yield feed.
      </div>
    </Panel>
  );
}

/* ---------------- Equity curve (R) ---------------- */
export type CurveWindow = "today" | "7d" | "30d";

export function EquityCurve({
  points,
  window: win,
  onWindow,
  closed,
}: {
  points: { t: number; v: number }[];
  window: CurveWindow;
  onWindow: (w: CurveWindow) => void;
  closed: number;
}) {
  const W = 800;
  const H = 150;
  const vals = points.map((p) => p.v);
  const min = Math.min(0, ...vals);
  const max = Math.max(0, ...vals);
  const range = max - min || 1;
  const t0 = points[0]?.t ?? 0;
  const t1 = points[points.length - 1]?.t ?? 1;
  const x = (t: number) => ((t - t0) / (t1 - t0 || 1)) * W;
  const y = (v: number) => H - 8 - ((v - min) / range) * (H - 16);
  // step line: the result only changes when a trade closes
  let line = "";
  points.forEach((p, i) => {
    if (i === 0) line = `M${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`;
    else line += ` L${x(p.t).toFixed(1)},${y(points[i - 1].v).toFixed(1)} L${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`;
  });
  const last = vals[vals.length - 1] ?? 0;
  const peak = Math.max(0, ...vals);
  const dd = peak - last;
  const color = last >= 0 ? UP : DOWN;
  const gridVals = max === min ? [1, 0, -1] : [max, (max + min) / 2, min];
  const ticks = axisTicks(win, t0, t1);

  return (
    <Panel
      title={`Result in R · ${win === "today" ? "Today" : win === "7d" ? "7 days" : "30 days"}`}
      right={
        <div className="flex items-center gap-4 text-[11px] font-mono tabular-nums">
          <span className="text-muted-foreground">
            Net <span style={{ color }}>{fmtR(last)}</span>
          </span>
          <span className="text-muted-foreground hidden sm:inline">
            Peak <span className="text-foreground">{fmtR(peak)}</span>
          </span>
          <span className="text-muted-foreground hidden md:inline">
            Off peak <span className="text-foreground">{fmtR(-dd)}</span>
          </span>
          <div className="flex items-center rounded-md border border-white/[0.08] p-0.5">
            {(["today", "7d", "30d"] as CurveWindow[]).map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => onWindow(w)}
                className={clsx(
                  "px-2 py-0.5 rounded text-[10px] font-mono uppercase transition-colors cursor-pointer",
                  win === w ? "bg-white/[0.08] text-foreground" : "text-muted-foreground hover:text-foreground"
                )}
              >
                {w === "today" ? "Today" : w}
              </button>
            ))}
          </div>
        </div>
      }
    >
      <div className="relative px-2 pt-3 pb-1">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full h-[150px]">
          <defs>
            <linearGradient id="eqfill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.22} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          {gridVals.map((v, i) => (
            <line key={i} x1={0} x2={W} y1={y(v)} y2={y(v)} stroke="rgba(255,255,255,0.05)" />
          ))}
          <line x1={0} x2={W} y1={y(0)} y2={y(0)} stroke="rgba(255,255,255,0.18)" strokeDasharray="3 4" />
          {points.length > 1 && <path d={`${line} L${W},${H} L0,${H} Z`} fill="url(#eqfill)" />}
          {points.length > 1 && (
            <path d={line} fill="none" stroke={color} strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
          )}
        </svg>
        <div className="absolute right-3 top-3 bottom-5 flex flex-col justify-between text-[9px] font-mono text-muted-foreground/70 pointer-events-none">
          {gridVals.map((v, i) => (
            <span key={i}>{fmtR(v)}</span>
          ))}
        </div>
        {closed === 0 && (
          <div className="absolute inset-x-0 top-[62px] text-center text-[11px] text-muted-foreground pointer-events-none">
            No closed trades {win === "today" ? "yet today" : "in this window"}
          </div>
        )}
        <div className="flex justify-between px-1 text-[9px] font-mono text-muted-foreground/70">
          {ticks.map((t, i) => (
            <span key={i}>{t}</span>
          ))}
        </div>
      </div>
    </Panel>
  );
}

const dhakaFmt = (opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dhaka", hour12: false, ...opts });

function axisTicks(win: CurveWindow, t0: number, t1: number) {
  // labels at the real times of the axis (it runs from Dhaka midnight to now, so fixed
  // 00/06/12/18 labels were in the wrong places)
  const f = win === "today" ? dhakaFmt({ hour: "2-digit", minute: "2-digit" })
    : win === "7d" ? dhakaFmt({ weekday: "short" }) : dhakaFmt({ day: "2-digit", month: "short" });
  const n = win === "7d" ? 7 : 5;
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? "Now" : f.format(new Date(t0 + ((t1 - t0) * i) / (n - 1)))));
}

/* ---------------- Open trades ---------------- */
type Row = {
  key: string; symbol: string; who: string; side: "BUY" | "SELL"; lots: number | null; entry: number | null;
  mark: number | null; sl: number | null; tp: number | null; r: number | null; note: string | null; mt5: boolean;
};

export function openRows(data: OpenTradesResponse | undefined): Row[] {
  if (!data) return [];
  const rows: Row[] = [];
  const linked = new Set<string>();
  for (const s of data.signals) {
    const mt5 = s.on_mt5 ?? [];
    mt5.forEach((p) => linked.add(String(p.ticket)));
    const lots = mt5.reduce((a, p) => a + (p.volume ?? 0), 0);
    rows.push({
      key: `s-${s.id}`, symbol: s.symbol, who: s.name || s.strategy || "", side: s.direction, lots: lots || null,
      entry: s.entry, mark: s.price, sl: s.stop_loss, tp: s.take_profit, r: s.pending ? null : s.r_now,
      note: s.pending ? "limit waiting" : null, mt5: mt5.length > 0,
    });
  }
  if (data.positions_live) {
    for (const p of data.positions) {
      if (linked.has(String(p.ticket))) continue;
      const risk = p.open_price != null && p.sl != null ? Math.abs(p.open_price - p.sl) : null;
      const r =
        risk && p.price != null && p.open_price != null
          ? ((p.price - p.open_price) * (p.side === "BUY" ? 1 : -1)) / risk
          : null;
      rows.push({
        key: `p-${p.ticket}`, symbol: p.symbol, who: p.label || (p.source === "plan" ? "My Plan" : "Manual"),
        side: p.side, lots: p.volume, entry: p.open_price, mark: p.price, sl: p.sl, tp: p.tp, r,
        note: risk ? null : "no stop", mt5: true,
      });
    }
  }
  return rows;
}

const pd = (v: number | null) => (v == null ? 2 : Math.abs(v) >= 1000 ? 1 : Math.abs(v) >= 10 ? 2 : 4);

export function OpenPositions({ rows, mt5Live }: { rows: Row[]; mt5Live: boolean }) {
  return (
    <Panel
      title="Open Trades"
      right={
        <span className="text-[11px] font-mono text-muted-foreground">
          {rows.length} open{mt5Live ? "" : " · MT5 positions not live"}
        </span>
      }
    >
      {rows.length === 0 ? (
        <div className="px-4 py-6 text-center text-xs text-muted-foreground">No open trades.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground border-b border-white/[0.06]">
                <th className="text-left font-normal px-4 py-2">Symbol</th>
                <th className="text-left font-normal px-3 py-2">Side</th>
                <th className="text-right font-normal px-3 py-2">Lots</th>
                <th className="text-right font-normal px-3 py-2">Entry</th>
                <th className="text-right font-normal px-3 py-2">Mark</th>
                <th className="text-left font-normal px-3 py-2 w-[150px]">SL ─ TP</th>
                <th className="text-right font-normal px-4 py-2">Now</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05] font-mono tabular-nums">
              {rows.map((p) => {
                const d = pd(p.entry);
                const can = p.sl != null && p.tp != null && p.tp !== p.sl && p.mark != null && p.entry != null;
                const prog = can ? Math.min(1, Math.max(0, (p.mark! - p.sl!) / (p.tp! - p.sl!))) : 0;
                const entryProg = can ? Math.min(1, Math.max(0, (p.entry! - p.sl!) / (p.tp! - p.sl!))) : 0;
                const good = (p.r ?? 0) >= 0;
                return (
                  <tr key={p.key} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-2.5">
                      <div className="font-sans font-medium text-foreground">{p.symbol}</div>
                      <div className="text-[10px] text-muted-foreground">
                        {p.who}
                        {p.mt5 && <span className="ml-1.5 px-1 rounded bg-white/[0.06] text-foreground/80">MT5</span>}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className="text-[10px] font-semibold px-1.5 py-0.5 rounded"
                        style={{
                          color: p.side === "BUY" ? UP : DOWN,
                          background: p.side === "BUY" ? "rgba(14,203,129,0.1)" : "rgba(246,70,93,0.1)",
                        }}
                      >
                        {p.side}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right text-foreground">{p.lots == null ? "—" : p.lots.toFixed(2)}</td>
                    <td className="px-3 py-2.5 text-right text-muted-foreground">{fmtPrice(p.entry, d)}</td>
                    <td className="px-3 py-2.5 text-right text-foreground">{fmtPrice(p.mark, d)}</td>
                    <td className="px-3 py-2.5">
                      {can ? (
                        <>
                          <div className="relative h-1.5 rounded-full bg-gradient-to-r from-[#F6465D]/40 via-white/[0.08] to-[#0ECB81]/40">
                            <span
                              className="absolute top-1/2 -translate-y-1/2 h-2.5 w-px bg-white/40"
                              style={{ left: `${entryProg * 100}%` }}
                            />
                            <span
                              className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 h-2.5 w-2.5 rounded-full border-2 border-[#131722] transition-all duration-500"
                              style={{ left: `${prog * 100}%`, background: good ? UP : DOWN }}
                            />
                          </div>
                          <div className="flex justify-between text-[9px] text-muted-foreground mt-1">
                            <span>{fmtPrice(p.sl, d)}</span>
                            <span>{fmtPrice(p.tp, d)}</span>
                          </div>
                        </>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right font-semibold" style={{ color: p.r == null ? undefined : good ? UP : DOWN }}>
                      {p.r == null ? <span className="text-muted-foreground font-normal">{p.note ?? "—"}</span> : fmtR(p.r, 2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

/* ---------------- Auto trader (MT5 bridge) ---------------- */
export function AutoTraderPanel({ auto }: { auto: AutotradeAll | undefined }) {
  const p = auto?.placer;
  const on = (auto?.strategies ?? []).filter((s) => s.enabled);
  const rows: [string, React.ReactNode][] = [
    [
      "MT5 bridge",
      <span key="b" className={p?.online ? "text-[#0ECB81]" : "text-[#F6465D]"}>
        {p?.online ? "Online" : "Offline"} · {fmtAgo(p?.age_s)}
      </span>,
    ],
    ["Account", p?.account_type ?? "—"],
    ["Server", <span key="s" className="truncate">{p?.server ?? "—"}</span>],
    [
      "Algo button",
      p?.algo_button == null ? "—" : (
        <span key="a" className={p.algo_button ? "text-[#0ECB81]" : "text-[#F6465D]"}>{p.algo_button ? "ON" : "OFF"}</span>
      ),
    ],
    ["Program", p?.version ? `v${p.version}` : "—"],
    ["Switches on", `${on.length} / ${auto?.strategies.length ?? 0}`],
  ];
  return (
    <Panel
      title="Auto Trader"
      right={<span className="text-[10px] font-mono text-muted-foreground">PC program → MT5</span>}
    >
      <div className="grid grid-cols-2 gap-x-4 gap-y-2 px-4 py-3 text-[11px]">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-center justify-between gap-2 min-w-0">
            <span className="text-muted-foreground shrink-0">{k}</span>
            <span className="font-mono tabular-nums text-foreground truncate">{v}</span>
          </div>
        ))}
      </div>
      <div className="border-t border-white/[0.06] divide-y divide-white/[0.04]">
        {(auto?.strategies ?? []).map((s) => (
          <div key={s.strategy} className="px-4 py-1.5 flex items-center justify-between gap-2 text-[11px]">
            <span className={s.enabled ? "text-foreground" : "text-muted-foreground"}>{s.label}</span>
            <span className="flex items-center gap-2 font-mono">
              <span className="text-muted-foreground">${s.risk_usd.toFixed(0)}/trade</span>
              <span
                className={clsx(
                  "text-[10px] font-semibold px-1.5 py-0.5 rounded",
                  s.enabled ? "bg-[#0ECB81]/10 text-[#0ECB81]" : "bg-white/[0.05] text-muted-foreground"
                )}
              >
                {s.enabled ? "ON" : "OFF"}
              </span>
            </span>
          </div>
        ))}
      </div>
      <div className="px-4 py-2 border-t border-white/[0.06] text-[10px] text-muted-foreground leading-relaxed">
        Switch a strategy ON on its own page (or My Plans): ON needs your PIN. "Pause all" up top turns every switch OFF;
        the bots keep sending signals to Telegram.
      </div>
    </Panel>
  );
}
