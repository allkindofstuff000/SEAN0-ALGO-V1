// Trade Tracking stats (copied from the owner's Replit mock-up, 2026-12-14).
import type { TrackingDashboard, TrackedTrade } from "@/lib/api";

// rounded to cents: 0.3 - 0.1 - 0.2 is -2.8e-17 in floating point, which would count a breakeven trade as a loss
export const netOf = (t: TrackedTrade) => Math.round((t.profit + t.commission + t.swap) * 100) / 100;

/** yyyy-mm-dd in the viewer's local time zone. */
export function dayKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export interface DayStat {
  key: string;
  date: Date;
  pnl: number;
  trades: number;
  wins: number;
}

export interface TrackingStats {
  netPnl: number;
  trades: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRate: number;
  grossWin: number;
  grossLoss: number;
  profitFactor: number | null;
  avgWin: number;
  avgLoss: number;
  avgWinLoss: number | null;
  daysTraded: number;
  dayWins: number;
  dayLosses: number;
  dayBreakeven: number;
  dayWinRate: number;
  maxDrawdown: number;
  recoveryFactor: number | null;
  days: DayStat[];
  dayMap: Map<string, DayStat>;
  cumulative: { key: string; label: string; value: number }[];
  drawdown: { key: string; label: string; value: number }[];
  balance: { key: string; label: string; balance: number; flow: number }[];
  timeScatter: { x: number; y: number }[];
  durationScatter: { x: number; y: number; secs: number }[];
  score: { axis: string; value: number }[];
  overallScore: number;
}

const clamp = (v: number) => Math.max(0, Math.min(100, v));
const shortLabel = (d: Date) =>
  `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}/${String(d.getFullYear()).slice(2)}`;

export function computeStats(data: TrackingDashboard): TrackingStats {
  const trades = [...data.trades].sort(
    (a, b) => new Date(a.closedAt).getTime() - new Date(b.closedAt).getTime()
  );
  const nets = trades.map(netOf);
  const winsArr = nets.filter((n) => n > 0);
  const lossArr = nets.filter((n) => n < 0);
  const grossWin = winsArr.reduce((s, n) => s + n, 0);
  const grossLoss = Math.abs(lossArr.reduce((s, n) => s + n, 0));
  const netPnl = grossWin - grossLoss;
  const avgWin = winsArr.length ? grossWin / winsArr.length : 0;
  const avgLoss = lossArr.length ? grossLoss / lossArr.length : 0;

  // Per day
  const dayMap = new Map<string, DayStat>();
  trades.forEach((t, i) => {
    const d = new Date(t.closedAt);
    const key = dayKey(d);
    const cur = dayMap.get(key) ?? {
      key,
      date: new Date(d.getFullYear(), d.getMonth(), d.getDate()),
      pnl: 0,
      trades: 0,
      wins: 0,
    };
    cur.pnl += nets[i];
    cur.trades += 1;
    if (nets[i] > 0) cur.wins += 1;
    dayMap.set(key, cur);
  });
  const days = [...dayMap.values()].sort((a, b) => a.date.getTime() - b.date.getTime());

  // Cumulative + drawdown per day
  let cum = 0;
  let peak = 0;
  let maxDd = 0;
  const cumulative: TrackingStats["cumulative"] = [];
  const drawdown: TrackingStats["drawdown"] = [];
  for (const d of days) {
    cum += d.pnl;
    peak = Math.max(peak, cum);
    maxDd = Math.max(maxDd, peak - cum);
    cumulative.push({ key: d.key, label: shortLabel(d.date), value: round2(cum) });
    drawdown.push({ key: d.key, label: shortLabel(d.date), value: round2(cum - peak) });
  }

  // Balance (trades + cash flows) per day
  const flowsByDay = new Map<string, number>();
  for (const f of data.cashFlows) {
    const k = dayKey(new Date(f.at));
    flowsByDay.set(k, (flowsByDay.get(k) ?? 0) + f.amount);
  }
  const allDays = new Set<string>([...dayMap.keys(), ...flowsByDay.keys()]);
  let bal = data.startingBalance;
  const balance = [...allDays].sort().map((k) => {
    const flow = flowsByDay.get(k) ?? 0;
    bal += flow + (dayMap.get(k)?.pnl ?? 0);
    const [y, m, dd] = k.split("-").map(Number);
    return { key: k, label: shortLabel(new Date(y, m - 1, dd)), balance: round2(bal), flow: round2(flow) };
  });

  // Scatter plots
  const timeScatter = trades.map((t, i) => {
    const d = new Date(t.openedAt ?? t.closedAt);
    return { x: d.getHours() + d.getMinutes() / 60, y: round2(nets[i]) };
  });
  const durationScatter = trades
    .map((t, i) => {
      if (!t.openedAt) return null;
      const secs = Math.max(1, (new Date(t.closedAt).getTime() - new Date(t.openedAt).getTime()) / 1000);
      return { x: Math.log10(secs), y: round2(nets[i]), secs };
    })
    .filter((v): v is { x: number; y: number; secs: number } => v !== null);

  const dayWins = days.filter((d) => d.pnl > 0).length;
  const dayLosses = days.filter((d) => d.pnl < 0).length;
  const winRate = trades.length ? (winsArr.length / trades.length) * 100 : 0;
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : null;
  const avgWinLoss = avgLoss > 0 ? avgWin / avgLoss : null;
  const recoveryFactor = maxDd > 0 ? netPnl / maxDd : null;

  // Score (0–100 per axis)
  // money in the account: in the All range startingBalance is 0 and the deposits are cash flows
  const netDeposits = data.cashFlows.reduce((s, f) => s + f.amount, 0);
  const equityBase = Math.max(1, data.startingBalance + Math.max(0, netDeposits) + peak);
  const bestDay = Math.max(0, ...days.map((d) => d.pnl));
  const posDays = days.filter((d) => d.pnl > 0).reduce((s, d) => s + d.pnl, 0);
  const has = trades.length > 0;
  const score = [
    { axis: "Win %", value: has ? clamp(winRate) : 0 },
    { axis: "Profit factor", value: has ? clamp(((profitFactor ?? (grossWin > 0 ? 3 : 0)) / 2.5) * 100) : 0 },
    { axis: "Avg win/loss", value: has ? clamp(((avgWinLoss ?? (avgWin > 0 ? 2.5 : 0)) / 2.5) * 100) : 0 },
    { axis: "Recovery factor", value: has ? clamp(((recoveryFactor ?? (netPnl > 0 ? 3 : 0)) / 3) * 100) : 0 },
    { axis: "Max drawdown", value: has ? clamp(100 - (maxDd / equityBase) * 100 * 4) : 0 },
    { axis: "Consistency", value: has && posDays > 0 ? clamp(100 - (bestDay / posDays) * 100) : 0 },
  ].map((s) => ({ ...s, value: Math.round(s.value) }));
  const overallScore = has ? score.reduce((s, a) => s + a.value, 0) / score.length : 0;

  return {
    netPnl,
    trades: trades.length,
    wins: winsArr.length,
    losses: lossArr.length,
    breakeven: trades.length - winsArr.length - lossArr.length,
    winRate,
    grossWin,
    grossLoss,
    profitFactor,
    avgWin,
    avgLoss,
    avgWinLoss,
    daysTraded: days.length,
    dayWins,
    dayLosses,
    dayBreakeven: days.length - dayWins - dayLosses,
    dayWinRate: days.length ? (dayWins / days.length) * 100 : 0,
    maxDrawdown: maxDd,
    recoveryFactor,
    days,
    dayMap,
    cumulative,
    drawdown,
    balance,
    timeScatter,
    durationScatter,
    score,
    overallScore,
  };
}

function round2(v: number) {
  return Math.round(v * 100) / 100;
}

export function fmtDuration(secs: number) {
  if (secs < 60) return `${Math.round(secs)}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m${Math.round(secs % 60)}s`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h${Math.round((secs % 3600) / 60)}m`;
  return `${Math.floor(secs / 86400)}d${Math.round((secs % 86400) / 3600)}h`;
}

export type RangeKey = "7d" | "30d" | "90d" | "ytd" | "all";
export const RANGES: { key: RangeKey; label: string }[] = [
  { key: "7d", label: "7D" },
  { key: "30d", label: "30D" },
  { key: "90d", label: "90D" },
  { key: "ytd", label: "YTD" },
  { key: "all", label: "All" },
];

export function rangeFrom(key: RangeKey): string | undefined {
  const now = new Date();
  if (key === "all") return undefined;
  if (key === "ytd") return new Date(now.getFullYear(), 0, 1).toISOString();
  const days = key === "7d" ? 7 : key === "30d" ? 30 : 90;
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1);
  return d.toISOString();
}
