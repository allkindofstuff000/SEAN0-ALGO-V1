import { clsx } from "clsx";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  PolarAngleAxis,
  PolarGrid,
  Radar,
  RadarChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import { UP, DOWN, fmtUsd } from "@/components/livebot/Panels";
import { dayKey, fmtDuration, type DayStat } from "@/lib/tracking-stats";

export const AXIS = { fontSize: 10, fill: "rgba(255,255,255,0.45)", fontFamily: "ui-monospace, monospace" };
const GRID = "rgba(255,255,255,0.05)";
const TT = {
  contentStyle: {
    background: "#0D1017",
    border: "1px solid rgba(255,255,255,0.1)",
    borderRadius: 6,
    fontSize: 11,
    fontFamily: "ui-monospace, monospace",
  },
  labelStyle: { color: "rgba(255,255,255,0.6)" },
  itemStyle: { color: "#fff" },
  cursor: { stroke: "rgba(255,255,255,0.15)" },
};

const compactUsd = (v: number) => {
  const a = Math.abs(v);
  const s = a >= 1000 ? `${(a / 1000).toFixed(a >= 10000 ? 0 : 1)}k` : `${Math.round(a)}`;
  return `${v < 0 ? "-" : ""}$${s}`;
};

export function Card({
  title,
  hint,
  right,
  children,
  className,
}: {
  title: string;
  hint?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={clsx("rounded-lg bg-[#131722] border border-white/[0.08] flex flex-col", className)}>
      <div className="px-4 py-2.5 border-b border-white/[0.07] flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-foreground" title={hint}>
          {title}
        </span>
        {right}
      </div>
      <div className="flex-1 min-h-0">{children}</div>
    </section>
  );
}

export function Empty({ label = "No trades in this range" }: { label?: string }) {
  return (
    <div className="h-full min-h-[160px] flex items-center justify-center text-[11px] font-mono text-muted-foreground/70">
      {label}
    </div>
  );
}

/* ------------ KPI tiles ------------ */
export function KpiTile({
  label,
  value,
  color,
  sub,
  visual,
}: {
  label: string;
  value: string;
  color?: string;
  sub?: React.ReactNode;
  visual?: React.ReactNode;
}) {
  return (
    <div className="rounded-lg bg-[#131722] border border-white/[0.08] px-4 py-3 flex items-center justify-between gap-3 min-h-[92px]">
      <div className="min-w-0">
        <div className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">{label}</div>
        <div
          className="mt-1.5 font-mono tabular-nums text-xl font-semibold text-foreground"
          style={color ? { color } : undefined}
        >
          {value}
        </div>
        {sub && <div className="mt-1 text-[10px] font-mono text-muted-foreground">{sub}</div>}
      </div>
      {visual}
    </div>
  );
}

/** Semi-circle gauge split into win / breakeven / loss. */
export function SplitGauge({ win, be, loss }: { win: number; be: number; loss: number }) {
  const total = win + be + loss;
  const r = 30;
  const C = Math.PI * r;
  const seg = (n: number) => (total ? (n / total) * C : 0);
  const w = seg(win);
  const b = seg(be);
  const l = seg(loss);
  return (
    <div className="shrink-0 flex flex-col items-center">
      <svg width={76} height={42} viewBox="0 0 76 42">
        <path d="M8 38 A30 30 0 0 1 68 38" fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth={6} strokeLinecap="round" />
        {total > 0 && (
          <>
            <path d="M8 38 A30 30 0 0 1 68 38" fill="none" stroke={UP} strokeWidth={6} strokeDasharray={`${w} ${C}`} />
            <path d="M8 38 A30 30 0 0 1 68 38" fill="none" stroke="#5B8DEF" strokeWidth={6} strokeDasharray={`0 ${w} ${b} ${C}`} />
            <path d="M8 38 A30 30 0 0 1 68 38" fill="none" stroke={DOWN} strokeWidth={6} strokeDasharray={`0 ${w + b} ${l} ${C}`} />
          </>
        )}
      </svg>
      <div className="flex gap-1.5 text-[9px] font-mono tabular-nums -mt-0.5">
        <span className="px-1 rounded bg-[#0ECB81]/10 text-[#0ECB81]">{win}</span>
        <span className="px-1 rounded bg-[#5B8DEF]/10 text-[#5B8DEF]">{be}</span>
        <span className="px-1 rounded bg-[#F6465D]/10 text-[#F6465D]">{loss}</span>
      </div>
    </div>
  );
}

/** Ring showing gross win vs gross loss share. */
export function PfRing({ grossWin, grossLoss }: { grossWin: number; grossLoss: number }) {
  const total = grossWin + grossLoss;
  const r = 20;
  const C = 2 * Math.PI * r;
  const w = total ? (grossWin / total) * C : 0;
  return (
    <svg width={52} height={52} viewBox="0 0 52 52" className="shrink-0 -rotate-90">
      <circle cx={26} cy={26} r={r} fill="none" stroke={total ? DOWN : "rgba(255,255,255,0.07)"} strokeWidth={6} />
      {total > 0 && (
        <circle cx={26} cy={26} r={r} fill="none" stroke={UP} strokeWidth={6} strokeDasharray={`${w} ${C}`} />
      )}
    </svg>
  );
}

/* ------------ Score radar ------------ */
export function ScoreRadar({ score, overall }: { score: { axis: string; value: number }[]; overall: number }) {
  return (
    <div className="flex flex-col h-full">
      <div className="h-[220px] px-2">
        <ResponsiveContainer width="100%" height="100%">
          <RadarChart data={score} outerRadius="70%">
            <PolarGrid stroke="rgba(255,255,255,0.08)" />
            <PolarAngleAxis dataKey="axis" tick={{ ...AXIS, fontFamily: "inherit" }} />
            <Radar dataKey="value" stroke="#F7A600" fill="#F7A600" fillOpacity={0.18} strokeWidth={1.5} />
            <Tooltip {...TT} formatter={(v: number) => [v, "Score"]} />
          </RadarChart>
        </ResponsiveContainer>
      </div>
      <div className="px-4 pb-3 pt-1 flex items-end gap-4 border-t border-white/[0.06]">
        <div className="pt-2">
          <div className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">Sean score</div>
          <div className="font-mono tabular-nums text-xl font-semibold text-foreground">{overall.toFixed(2)}</div>
        </div>
        <div className="flex-1 pb-1">
          <div className="relative h-1.5 rounded-full bg-gradient-to-r from-[#F6465D] via-[#F7A600] to-[#0ECB81] opacity-80">
            <span
              className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 h-3 w-3 rounded-full bg-white border-2 border-[#131722]"
              style={{ left: `${Math.min(100, overall)}%` }}
            />
          </div>
          <div className="flex justify-between text-[9px] font-mono text-muted-foreground/70 mt-1">
            {[0, 20, 40, 60, 80, 100].map((n) => (
              <span key={n}>{n}</span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------ Progress tracker heatmap ------------ */
export function ProgressHeatmap({ dayMap, weeks = 17 }: { dayMap: Map<string, DayStat>; weeks?: number }) {
  const today = new Date();
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const start = new Date(end);
  start.setDate(end.getDate() - end.getDay() - (weeks - 1) * 7);
  const cols: Date[][] = [];
  for (let w = 0; w < weeks; w++) {
    const col: Date[] = [];
    for (let d = 0; d < 7; d++) {
      const x = new Date(start);
      x.setDate(start.getDate() + w * 7 + d);
      col.push(x);
    }
    cols.push(col);
  }
  const level = (n: number) => (n === 0 ? 0 : n <= 1 ? 1 : n <= 3 ? 2 : n <= 6 ? 3 : 4);
  const shades = ["rgba(255,255,255,0.04)", "rgba(247,166,0,0.25)", "rgba(247,166,0,0.45)", "rgba(247,166,0,0.7)", "#F7A600"];
  const todayKey = dayKey(end);
  const todayTrades = dayMap.get(todayKey)?.trades ?? 0;

  return (
    <div className="px-4 py-3 flex flex-col h-full">
      <div className="flex gap-1.5">
        <div className="flex flex-col gap-[3px] pt-4 text-[9px] font-mono text-muted-foreground/70">
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
            <span key={d} className="h-[14px] leading-[14px]">
              {d}
            </span>
          ))}
        </div>
        <div className="flex-1 overflow-hidden">
          <div className="flex gap-[3px] h-4 text-[9px] font-mono text-muted-foreground/70">
            {cols.map((c, i) => (
              <span key={i} className="w-[14px] shrink-0 overflow-visible whitespace-nowrap">
                {c[0].getDate() <= 7 ? c[0].toLocaleString("en-US", { month: "short" }) : ""}
              </span>
            ))}
          </div>
          <div className="flex gap-[3px]">
            {cols.map((c, i) => (
              <div key={i} className="flex flex-col gap-[3px]">
                {c.map((d) => {
                  const k = dayKey(d);
                  const s = dayMap.get(k);
                  const future = d > end;
                  return (
                    <span
                      key={k}
                      title={s ? `${k} · ${s.trades} trades · ${fmtUsd(s.pnl)}` : k}
                      className={clsx("h-[14px] w-[14px] rounded-[3px]", k === todayKey && "ring-1 ring-white/40")}
                      style={{ background: future ? "transparent" : shades[level(s?.trades ?? 0)] }}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="flex items-center justify-end gap-1 mt-2 text-[9px] font-mono text-muted-foreground/70">
        Less
        {shades.map((c) => (
          <span key={c} className="h-2.5 w-2.5 rounded-[2px]" style={{ background: c }} />
        ))}
        More
      </div>
      <div className="mt-auto pt-3 border-t border-white/[0.06] flex items-center justify-between">
        <div>
          <div className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">Today</div>
          <div className="font-mono tabular-nums text-base font-semibold text-foreground">
            {todayTrades} {todayTrades === 1 ? "trade" : "trades"}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">Today P&amp;L</div>
          <div
            className="font-mono tabular-nums text-base font-semibold"
            style={{ color: (dayMap.get(todayKey)?.pnl ?? 0) >= 0 ? UP : DOWN }}
          >
            {fmtUsd(dayMap.get(todayKey)?.pnl ?? 0)}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------ Area series (cumulative / drawdown) ------------ */
export function PnlArea({
  data,
  id,
  mode = "auto",
  height = 240,
}: {
  data: { label: string; value: number }[];
  id: string;
  mode?: "auto" | "drawdown";
  height?: number;
}) {
  if (!data.length) return <Empty />;
  const last = data[data.length - 1].value;
  const color = mode === "drawdown" ? DOWN : last >= 0 ? UP : DOWN;
  const series = data.length === 1 ? [{ label: "", value: 0 }, ...data] : data;
  return (
    <div className="px-2 pt-3 pb-1" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={series} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={mode === "drawdown" ? 0.05 : 0.28} />
              <stop offset="100%" stopColor={color} stopOpacity={mode === "drawdown" ? 0.35 : 0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} minTickGap={40} />
          <YAxis tick={AXIS} tickLine={false} axisLine={false} width={48} tickFormatter={compactUsd} />
          <ReferenceLine y={0} stroke="rgba(255,255,255,0.18)" strokeDasharray="3 4" />
          <Tooltip {...TT} formatter={(v: number) => [fmtUsd(v), mode === "drawdown" ? "Drawdown" : "Cum. P&L"]} />
          <Area type="linear" dataKey="value" stroke={color} strokeWidth={1.6} fill={`url(#${id})`} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/* ------------ Net daily P&L bars ------------ */
export function DailyBars({ days }: { days: DayStat[] }) {
  if (!days.length) return <Empty />;
  const data = days.map((d) => ({
    label: `${String(d.date.getMonth() + 1).padStart(2, "0")}/${String(d.date.getDate()).padStart(2, "0")}`,
    value: Math.round(d.pnl * 100) / 100,
  }));
  return (
    <div className="px-2 pt-3 pb-1 h-[240px]">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} minTickGap={24} />
          <YAxis tick={AXIS} tickLine={false} axisLine={false} width={48} tickFormatter={compactUsd} />
          <ReferenceLine y={0} stroke="rgba(255,255,255,0.18)" />
          <Tooltip {...TT} cursor={{ fill: "rgba(255,255,255,0.04)" }} formatter={(v: number) => [fmtUsd(v), "Net P&L"]} />
          <Bar dataKey="value" maxBarSize={14} radius={[2, 2, 0, 0]}>
            {data.map((d, i) => (
              <Cell key={i} fill={d.value >= 0 ? UP : DOWN} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/* ------------ Account balance ------------ */
export function BalanceChart({ data }: { data: { label: string; balance: number; flow: number }[] }) {
  if (!data.length) return <Empty label="No balance history yet" />;
  return (
    <div className="px-2 pt-3 pb-1 h-[240px] flex flex-col">
      <div className="flex gap-4 px-2 pb-1 text-[10px] font-mono text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-[#F7A600]" /> Balance
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-[#5B8DEF]" /> Deposits / withdrawals
        </span>
      </div>
      <div className="flex-1 min-h-0">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} minTickGap={40} />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} width={48} tickFormatter={compactUsd} />
            <Tooltip
              {...TT}
              formatter={(v: number, n: string) => [fmtUsd(v, n === "balance" ? false : true), n === "balance" ? "Balance" : "Cash flow"]}
            />
            <Bar dataKey="flow" maxBarSize={10} fill="#5B8DEF" opacity={0.7} />
            <Line type="linear" dataKey="balance" stroke="#F7A600" strokeWidth={1.6} dot={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/* ------------ Scatter plots ------------ */
const hhmm = (v: number) => {
  const m = Math.round(v * 60);
  return `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

export function PnlScatter({
  data,
  kind,
}: {
  data: { x: number; y: number; secs?: number }[];
  kind: "time" | "duration";
}) {
  if (!data.length) return <Empty />;
  const wins = data.filter((d) => d.y >= 0);
  const losses = data.filter((d) => d.y < 0);
  const maxX = kind === "duration" ? Math.max(2, Math.ceil(Math.max(...data.map((d) => d.x)))) : 24;
  const ticks =
    kind === "time"
      ? [0, 4, 8, 12, 16, 20, 24]
      : Array.from({ length: maxX + 1 }, (_, i) => i);
  const fmtX = (v: number) =>
    kind === "time" ? `${String(Math.floor(v) % 24).padStart(2, "0")}:00` : fmtDuration(Math.pow(10, v));
  return (
    <div className="px-2 pt-3 pb-1 h-[240px]">
      <ResponsiveContainer width="100%" height="100%">
        <ScatterChart margin={{ top: 4, right: 12, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={GRID} />
          <XAxis
            type="number"
            dataKey="x"
            domain={[0, maxX]}
            ticks={ticks}
            tick={AXIS}
            tickLine={false}
            axisLine={false}
            tickFormatter={fmtX}
          />
          <YAxis type="number" dataKey="y" tick={AXIS} tickLine={false} axisLine={false} width={48} tickFormatter={compactUsd} />
          <ZAxis range={[22, 22]} />
          <ReferenceLine y={0} stroke="rgba(255,255,255,0.18)" />
          <Tooltip
            {...TT}
            cursor={{ strokeDasharray: "3 3", stroke: "rgba(255,255,255,0.15)" }}
            formatter={(v: number, n: string) =>
              n === "x" ? [kind === "time" ? hhmm(v) : fmtDuration(Math.pow(10, v)), kind === "time" ? "Opened" : "Held"] : [fmtUsd(v), "P&L"]
            }
          />
          <Scatter data={wins} fill={UP} fillOpacity={0.85} />
          <Scatter data={losses} fill={DOWN} fillOpacity={0.85} />
        </ScatterChart>
      </ResponsiveContainer>
    </div>
  );
}
