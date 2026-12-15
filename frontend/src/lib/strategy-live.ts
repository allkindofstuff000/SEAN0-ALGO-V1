// Real data for the strategy pages in the owner's Replit design (VWAP + ST first, 2026-12-15; every
// strategy page since). Rows come from /signals (Mongo live_signals, one strategy tag per page) and every
// backtest from that strategy's own backtest endpoint. Nothing here is sample data.
import type { LiveSignal, RsiBacktestResult, RsiMetrics } from "@/lib/api";
import { signalR } from "@/lib/strategy-stats";
import { toUtcDate } from "@/lib/tz";

export type SignalSide = "BUY" | "SELL";
/** WIN / LOSS / EXPIRED from the resolver; NOT_FILLED = a limit idea that never filled (Gold SMC);
 *  PENDING = a limit still waiting for its price; OPEN = a live trade. */
export type OutcomeKind = "WIN" | "LOSS" | "EXPIRED" | "NOT_FILLED" | "PENDING" | "OPEN";
export type TimeframeFilter = "7D" | "30D" | "90D" | "ALL";

/** Dollars per 1R used for the P&L column and the Profit Factor card ("@ $20 risk"). */
export const RISK_USD = 20;

export interface StratSignal {
  id: string;
  /** ISO time (UTC) the signal was sent */
  timestamp: string;
  side: SignalSide;
  entry: number;
  sl: number | null;
  tp: number | null;
  exit: number | null;
  /** Planned R/R: TP distance / SL distance */
  targetRr: number | null;
  /** R of a closed trade (WIN / LOSS); null while open or when it could not be measured */
  realizedR: number | null;
  /** Price points won or lost */
  points: number | null;
  outcome: OutcomeKind;
  /** Pill text: TP Hit, SL Hit, Time exit, Expired, Not filled, Waiting, Open */
  outcomeLabel: string;
  /** R x RISK_USD */
  pnlUsd: number | null;
  atr: number | null;
  /** Minutes from the signal bar to the exit bar (from the resolver's note) */
  heldMin: number | null;
  note: string;
  telegramSent: boolean;
  raw: LiveSignal;
}

export interface SignalStats {
  total: number;
  /** Live trades + limits still waiting */
  openCount: number;
  closedCount: number;
  wins: number;
  losses: number;
  /** EXPIRED + NOT_FILLED (never in the win rate) */
  expired: number;
  winRatePct: number | null;
  avgWinR: number | null;
  /** Average size of a losing trade in R, as a positive number */
  avgLossR: number | null;
  /** Avg win / avg loss (1 : x) */
  avgRrRatio: number | null;
  avgTargetRr: number | null;
  expectancyR: number | null;
  netR: number;
  profitFactor: number | null;
  netPnlUsd: number;
  equityPoints: { idx: number; label: string; cumR: number; r: number }[];
  sessionBuckets: { hourDhaka: string; trades: number; winRate: number; netR: number }[];
}

const REASONS: Record<string, string> = {
  vwap_supertrend_flip: "Supertrend flip confirmed by the daily VWAP",
};

const NOTE_TIME = /\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/;

function exitTimeFromNote(note?: string | null): Date | null {
  const m = NOTE_TIME.exec(note || "");
  return m ? toUtcDate(m[0]) : null;
}

/** Dhaka (UTC+6, no DST) date + time parts for a table cell. */
export function formatDhakaTime(iso: string): { date: string; time: string } {
  const dhaka = new Date(new Date(iso).getTime() + 6 * 3_600_000);
  const mon = dhaka.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  const day = String(dhaka.getUTCDate()).padStart(2, "0");
  const hh = String(dhaka.getUTCHours()).padStart(2, "0");
  const mm = String(dhaka.getUTCMinutes()).padStart(2, "0");
  return { date: `${mon} ${day}`, time: `${hh}:${mm}` };
}

function outcomeOf(s: LiveSignal): { kind: OutcomeKind; label: string } {
  const o = (s.outcome || "").toUpperCase();
  const note = (s.outcome_note || "").toLowerCase();
  if (o === "WIN" || o === "LOSS") {
    if (note.startsWith("tp")) return { kind: o, label: "TP Hit" };
    if (note.startsWith("sl")) return { kind: o, label: "SL Hit" };
    if (note.startsWith("flat at") || note.includes("time exit")) return { kind: o, label: "Time exit" };
    return { kind: o, label: o === "WIN" ? "TP Hit" : "SL Hit" };
  }
  if (o === "EXPIRED") return note.startsWith("not filled") ? { kind: "NOT_FILLED", label: "Not filled" } : { kind: "EXPIRED", label: "Expired" };
  if (o) return { kind: "EXPIRED", label: o.charAt(0) + o.slice(1).toLowerCase() };
  if (s.entry_type === "limit" && !s.filled_at_utc) return { kind: "PENDING", label: "Waiting" };
  return { kind: "OPEN", label: "Open" };
}

/** Map one Mongo signal to a table row. */
export function toStratSignal(s: LiveSignal): StratSignal {
  const side: SignalSide = (s.direction || "").toUpperCase() === "SELL" ? "SELL" : "BUY";
  const sent = toUtcDate(s.sent_at ?? s.candle_time_utc ?? s.timestamp ?? null);
  const { kind, label } = outcomeOf(s);
  const closed = kind === "WIN" || kind === "LOSS";
  const risk = s.stop_loss != null ? Math.abs(s.entry_price - s.stop_loss) : 0;
  const reward = s.take_profit != null ? Math.abs(s.take_profit - s.entry_price) : 0;
  const r = closed ? signalR(s) : null;
  const points =
    closed && s.exit_price != null ? (side === "BUY" ? s.exit_price - s.entry_price : s.entry_price - s.exit_price) : null;
  const barT = toUtcDate(s.candle_time_utc ?? s.sent_at ?? null);
  const exitT = exitTimeFromNote(s.outcome_note);
  const heldMin = barT && exitT && exitT >= barT ? Math.round((exitT.getTime() - barT.getTime()) / 60_000) : null;
  return {
    id: s._id,
    timestamp: (sent ?? new Date(0)).toISOString(),
    side,
    entry: s.entry_price,
    sl: s.stop_loss ?? null,
    tp: s.take_profit ?? null,
    exit: s.exit_price ?? null,
    targetRr: risk > 0 && reward > 0 ? reward / risk : null,
    realizedR: r,
    points,
    outcome: kind,
    outcomeLabel: label,
    pnlUsd: r != null ? r * RISK_USD : null,
    atr: s.atr ?? null,
    heldMin,
    // The resolver writes the exit bar in UTC ("SL hit 2026-12-15 13:00"); show it in Dhaka time like the table.
    note: s.outcome_note
      ? exitT
        ? s.outcome_note.replace(NOTE_TIME, () => {
            const d = formatDhakaTime(exitT.toISOString());
            return `${d.date} ${d.time} (UTC+6)`;
          })
        : s.outcome_note
      : REASONS[s.reason || ""] || s.reason || "",
    telegramSent: s.telegram_sent !== false,
    raw: s,
  };
}

export function filterSignalsByTimeframe(signals: StratSignal[], tf: TimeframeFilter): StratSignal[] {
  if (tf === "ALL") return signals;
  const days = tf === "7D" ? 7 : tf === "30D" ? 30 : 90;
  const cutoff = Date.now() - days * 86_400_000;
  return signals.filter((s) => new Date(s.timestamp).getTime() >= cutoff);
}

export function fmtHeld(min: number | null): string {
  if (min == null) return "—";
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h}h ${min % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Win rate, R/R, expectancy etc. over WIN + LOSS only (same rule as the Live Bot win-rate rings).
 *  `firstHourDhaka` = the hour the "By Dhaka hour" chart starts at (the bot's window opening). */
export function computeSignalStats(signals: StratSignal[], firstHourDhaka = 0): SignalStats {
  const openCount = signals.filter((s) => s.outcome === "OPEN" || s.outcome === "PENDING").length;
  const expired = signals.filter((s) => s.outcome === "EXPIRED" || s.outcome === "NOT_FILLED").length;
  const closed = signals.filter((s) => (s.outcome === "WIN" || s.outcome === "LOSS") && s.realizedR != null);
  const winsArr = closed.filter((s) => s.outcome === "WIN");
  const lossesArr = closed.filter((s) => s.outcome === "LOSS");
  const decided = winsArr.length + lossesArr.length;
  const winRatePct = decided > 0 ? Math.round((winsArr.length / decided) * 1000) / 10 : null;

  const grossWinR = closed.reduce((a, s) => a + Math.max(0, s.realizedR ?? 0), 0);
  const grossLossR = closed.reduce((a, s) => a + Math.abs(Math.min(0, s.realizedR ?? 0)), 0);
  const avgWinR = winsArr.length > 0 ? winsArr.reduce((a, s) => a + (s.realizedR ?? 0), 0) / winsArr.length : null;
  const avgLossR = lossesArr.length > 0 ? Math.abs(lossesArr.reduce((a, s) => a + (s.realizedR ?? 0), 0)) / lossesArr.length : null;
  const avgRrRatio = avgWinR !== null && avgLossR !== null && avgLossR > 0 ? avgWinR / avgLossR : null;
  const withTarget = signals.filter((s) => s.targetRr != null && s.outcome !== "NOT_FILLED");
  const avgTargetRr = withTarget.length ? withTarget.reduce((a, s) => a + (s.targetRr ?? 0), 0) / withTarget.length : null;

  const netR = closed.reduce((a, s) => a + (s.realizedR ?? 0), 0);
  const expectancyR = closed.length > 0 ? netR / closed.length : null;
  const profitFactor = grossLossR > 0 ? grossWinR / grossLossR : grossWinR > 0 ? Infinity : null;

  const chrono = [...closed].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  let cum = 0;
  const equityPoints = chrono.map((s, i) => {
    const r = s.realizedR ?? 0;
    cum = Math.round((cum + r) * 100) / 100;
    return { idx: i + 1, label: formatDhakaTime(s.timestamp).date, cumR: cum, r: Math.round(r * 100) / 100 };
  });

  // Net R per Dhaka hour, starting at the bot's window opening
  const bucket = new Map<number, { wins: number; netR: number; trades: number }>();
  for (const s of closed) {
    const h = new Date(new Date(s.timestamp).getTime() + 6 * 3_600_000).getUTCHours();
    const b = bucket.get(h) ?? { wins: 0, netR: 0, trades: 0 };
    b.trades += 1;
    b.netR += s.realizedR ?? 0;
    if (s.outcome === "WIN") b.wins += 1;
    bucket.set(h, b);
  }
  const sessionBuckets = Array.from({ length: 24 }, (_, i) => (firstHourDhaka + i) % 24)
    .filter((h) => bucket.has(h))
    .map((h) => {
      const b = bucket.get(h)!;
      return {
        hourDhaka: `${String(h).padStart(2, "0")}:00`,
        trades: b.trades,
        winRate: b.trades > 0 ? Math.round((b.wins / b.trades) * 100) : 0,
        netR: Math.round(b.netR * 100) / 100,
      };
    });

  return {
    total: signals.length,
    openCount,
    closedCount: closed.length,
    wins: winsArr.length,
    losses: lossesArr.length,
    expired,
    winRatePct,
    avgWinR,
    avgLossR,
    avgRrRatio,
    avgTargetRr,
    expectancyR,
    netR: Math.round(netR * 100) / 100,
    profitFactor,
    netPnlUsd: Math.round(netR * RISK_USD * 100) / 100,
    equityPoints,
    sessionBuckets,
  };
}

// ── Backtests ────────────────────────────────────────────────────────────────

export type BtValue = number | string | boolean;

/** One backtest window + the strategy's own settings, keyed by the API parameter name. */
export interface BacktestConfig {
  startDate: string;
  endDate: string;
  balanceUsd: number;
  values: Record<string, BtValue>;
}

export const isoDaysAgo = (n: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().split("T")[0];
};

export interface RunSummary {
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  avgRrRatio: number | null;
  expectancyR: number;
  profitFactor: number;
  maxDdR: number;
  netReturnPct: number;
  finalBalanceUsd: number;
  equityCurve: { trade: number; balance: number; cumR: number }[];
}

export interface BacktestRun {
  /** Mongo id of the saved report, or a local id */
  id: string;
  runDate: string;
  mode: "backtest" | "walk-forward";
  windowLabel: string;
  config: BacktestConfig;
  result: RsiBacktestResult;
  startBalance: number;
  summary: RunSummary;
  walkForward?: {
    split: string;
    train: RsiBacktestResult;
    test: RsiBacktestResult;
  };
}

export function summarize(result: RsiBacktestResult, startBalance: number): RunSummary {
  const m: RsiMetrics = result.metrics;
  const trades = result.trades || [];
  const winsR = trades.filter((t) => t.R_multiple > 0).map((t) => t.R_multiple);
  const lossR = trades.filter((t) => t.R_multiple < 0).map((t) => -t.R_multiple);
  const avgW = winsR.length ? winsR.reduce((a, b) => a + b, 0) / winsR.length : null;
  const avgL = lossR.length ? lossR.reduce((a, b) => a + b, 0) / lossR.length : null;
  let cum = 0;
  const equityCurve = [{ trade: 0, balance: Math.round(startBalance * 100) / 100, cumR: 0 }];
  trades.forEach((t, i) => {
    cum += t.R_multiple || 0;
    equityCurve.push({ trade: i + 1, balance: Math.round((t.equity_after ?? 0) * 100) / 100, cumR: Math.round(cum * 100) / 100 });
  });
  const end = m.ending_balance ?? startBalance;
  return {
    trades: m.total_trades ?? trades.length,
    wins: m.wins ?? winsR.length,
    losses: m.losses ?? lossR.length,
    winRatePct: m.win_rate ?? 0,
    avgRrRatio: avgW != null && avgL != null && avgL > 0 ? avgW / avgL : null,
    expectancyR: m.average_r ?? 0,
    profitFactor: m.profit_factor,
    maxDdR: Math.abs(m.max_drawdown_r ?? 0),
    netReturnPct: startBalance ? ((end - startBalance) / startBalance) * 100 : 0,
    finalBalanceUsd: end,
    equityCurve,
  };
}

/** "09/16/26" from "2026-09-16" (Replit's window label format). */
export function fmtShortDate(iso?: string | null): string {
  if (!iso) return "?";
  const [y, m, d] = iso.split("-");
  return `${m}/${d}/${(y || "").slice(2)}`;
}

export const fmtPf = (pf: number | null | undefined): string =>
  pf == null || Number.isNaN(pf) ? "—" : Number.isFinite(pf) ? pf.toFixed(2) : "∞";

/** "+1.25R" / "-0.40R"; rounds first so a tiny negative never shows as "-0.00R". */
export function fmtR(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const f = 10 ** digits;
  const r = Math.round(v * f) / f || 0;
  return `${r >= 0 ? "+" : ""}${r.toFixed(digits)}R`;
}
