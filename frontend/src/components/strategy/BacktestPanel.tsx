// Backtest card of the strategy pages. Layout copied from the owner's Replit mock-up (VWAP + ST page,
// 2026-12-15); every run is a real backtest on the strategy's own endpoint, and the history table lists
// the reports saved in Mongo for that strategy. The settings come from the page's spec (lib/strategy-specs).
import { useState } from "react";
import { clsx } from "clsx";
import { BarChart3, ChevronDown, ChevronRight, History, Play, ShieldAlert, ShieldCheck } from "lucide-react";
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, ReferenceLine } from "recharts";
import type { BacktestHistoryItem } from "@/lib/api";
import { BacktestResults } from "@/components/BacktestResults";
import { WalkForwardResults } from "@/components/WalkForwardResults";
import { walkForwardVerdict } from "@/lib/walkforward";
import { fmtLocal } from "@/lib/tz";
import { fmtPf, fmtR, fmtShortDate, type BacktestConfig, type BacktestRun, type BtValue } from "@/lib/strategy-live";
import type { BtField, StrategySpec } from "@/lib/strategy-specs";

function ParamSlider({
  label,
  valueDisplay,
  value,
  min,
  max,
  step,
  accent = "gold",
  title,
  onChange,
}: {
  label: string;
  valueDisplay: string;
  value: number;
  min: number;
  max: number;
  step: number;
  accent?: "gold" | "red";
  title?: string;
  onChange: (val: number) => void;
}) {
  return (
    <div className="space-y-1.5" title={title}>
      <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider">
        <span className="text-muted-foreground">{label}</span>
        <span className={clsx("font-semibold tabular-nums", accent === "red" ? "text-[#F6465D]" : "text-[#F7A600]")}>{valueDisplay}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full h-1.5 rounded-full appearance-none bg-white/[0.08] accent-[#F7A600] cursor-pointer"
      />
    </div>
  );
}

function ChoiceField({
  label,
  options,
  value,
  title,
  onChange,
}: {
  label: string;
  options: { value: BtValue; label: string }[];
  value: BtValue;
  title?: string;
  onChange: (v: BtValue) => void;
}) {
  return (
    <div className="space-y-1.5" title={title}>
      <div className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="flex gap-1">
        {options.map((o) => (
          <button
            key={String(o.value)}
            type="button"
            onClick={() => onChange(o.value)}
            className={clsx(
              "flex-1 h-7 rounded-md border font-mono text-[11px] whitespace-nowrap transition-colors cursor-pointer",
              value === o.value
                ? "bg-[#F7A600]/15 border-[#F7A600]/40 text-[#F7A600] font-semibold"
                : "border-white/[0.08] text-muted-foreground hover:text-foreground",
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function FieldControl({ field, value, onChange }: { field: BtField; value: BtValue | undefined; onChange: (v: BtValue) => void }) {
  if (field.kind === "slider") {
    const v = typeof value === "number" ? value : Number(value ?? field.min);
    return (
      <ParamSlider
        label={field.label}
        valueDisplay={field.fmt(v)}
        value={v}
        min={field.min}
        max={field.max}
        step={field.step}
        accent={field.accent}
        title={field.title}
        onChange={(n) => onChange(field.step < 1 ? Math.round(n * 100) / 100 : n)}
      />
    );
  }
  if (field.kind === "choice") {
    return <ChoiceField label={field.label} options={field.options} value={value ?? field.options[0].value} title={field.title} onChange={onChange} />;
  }
  return (
    <ChoiceField
      label={field.label}
      options={[
        { value: false, label: "Off" },
        { value: true, label: "On" },
      ]}
      value={!!value}
      title={field.title}
      onChange={onChange}
    />
  );
}

/** Gold SMC only: setups, fills and grades from the run's metrics. */
function SmcExtras({ m }: { m: Record<string, any> }) {
  if (m?.setups == null) return null;
  const g = (k: string) => {
    const n = Number(m[`grade_${k}_net_r`] ?? 0);
    return `${m[`grade_${k}_trades`] ?? 0} · ${n >= 0 ? "+" : ""}${n.toFixed(1)}R`;
  };
  const items: [string, string | number][] = [
    ["Setups", m.setups],
    ["Filled", m.total_trades ?? 0],
    ["Target first", m.cancelled_target_first ?? 0],
    ["Not filled", m.not_filled ?? 0],
    ["Grade A", g("a")],
    ["Grade B", g("b")],
    ["Grade C", g("c")],
  ];
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
      {items.map(([k, v]) => (
        <div key={k} className="rounded-lg border border-white/[0.06] bg-black/25 px-3 py-2">
          <div className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">{k}</div>
          <div className="mt-0.5 font-mono text-xs font-semibold text-foreground tabular-nums">{v}</div>
        </div>
      ))}
    </div>
  );
}

const TICK = { fill: "#64748b", fontSize: 10, fontFamily: "JetBrains Mono" };

const runDateLabel = (iso?: string) => {
  const s = fmtLocal(iso); // "2026-12-14 21:40" Dhaka
  if (s === "—") return s;
  const [d, t] = s.split(" ");
  const [, m, day] = d.split("-");
  const mon = new Date(Date.UTC(2000, Number(m) - 1, 1)).toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  return `${mon} ${day}, ${t}`;
};

export function BacktestPanel({
  spec,
  config,
  onChangeConfig,
  reports,
  activeRun,
  loadingReportId,
  running,
  onSelectReport,
  onRunBacktest,
  onRunWalkForward,
  compact = false,
}: {
  spec: StrategySpec;
  config: BacktestConfig;
  /** Takes a value or an updater (like a React state setter), so quick clicks never undo each other */
  onChangeConfig: (next: BacktestConfig | ((prev: BacktestConfig) => BacktestConfig)) => void;
  reports: BacktestHistoryItem[];
  activeRun: BacktestRun | null;
  loadingReportId: string | null;
  running: "backtest" | "walk-forward" | null;
  onSelectReport: (id: string) => void;
  onRunBacktest: () => void;
  onRunWalkForward: () => void;
  compact?: boolean;
}) {
  const [showFull, setShowFull] = useState(false);
  const bt = spec.backtest;
  const impliedRr = bt.targetRr(config.values);
  const setValue = (key: string, v: BtValue) => onChangeConfig((c) => ({ ...c, values: { ...c.values, [key]: v } }));
  const n = bt.fields.length;
  const fieldGrid = compact
    ? "grid-cols-2 sm:grid-cols-3"
    : clsx("grid-cols-2 sm:grid-cols-4", n >= 7 ? "lg:grid-cols-7" : n === 5 ? "lg:grid-cols-5" : null);
  const s = activeRun?.summary;
  const wfVerdict = activeRun?.walkForward
    ? walkForwardVerdict(activeRun.walkForward.train.metrics, activeRun.walkForward.test.metrics, activeRun.startBalance)
    : null;
  const wfGood = wfVerdict?.tone === "good";

  return (
    <div className="space-y-4">
      {/* Backtest Configuration */}
      <section className="rounded-xl border border-white/[0.08] bg-[#131722] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-foreground">Backtest Configuration</h2>
            <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-[#F7A600]/10 border border-[#F7A600]/25 text-[#F7A600] tabular-nums">
              Target R/R {impliedRr != null ? `1 : ${impliedRr.toFixed(2)}` : "—"}
            </span>
          </div>
          <span className="text-[10px] font-mono text-muted-foreground">{bt.dataLabel}</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className="space-y-1 block">
            <span className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">Start Date</span>
            <input
              type="date"
              value={config.startDate}
              onChange={(e) => {
                const v = e.target.value;
                onChangeConfig((c) => ({ ...c, startDate: v }));
              }}
              className="w-full h-9 rounded-lg border border-white/[0.08] bg-[#0B0E11] px-3 font-mono text-xs text-foreground focus:outline-none focus:border-[#F7A600]/50"
            />
          </label>
          <label className="space-y-1 block">
            <span className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">End Date</span>
            <input
              type="date"
              value={config.endDate}
              onChange={(e) => {
                const v = e.target.value;
                onChangeConfig((c) => ({ ...c, endDate: v }));
              }}
              className="w-full h-9 rounded-lg border border-white/[0.08] bg-[#0B0E11] px-3 font-mono text-xs text-foreground focus:outline-none focus:border-[#F7A600]/50"
            />
          </label>
          <label className="space-y-1 block">
            <span className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">Balance (USD)</span>
            <input
              type="number"
              min={100}
              step={100}
              value={config.balanceUsd}
              onChange={(e) => {
                const v = Math.max(100, Number(e.target.value) || 1000);
                onChangeConfig((c) => ({ ...c, balanceUsd: v }));
              }}
              className="w-full h-9 rounded-lg border border-white/[0.08] bg-[#0B0E11] px-3 font-mono text-xs text-foreground tabular-nums focus:outline-none focus:border-[#F7A600]/50"
            />
          </label>
        </div>

        <div className={clsx("grid gap-x-4 gap-y-3", fieldGrid)}>
          {bt.fields.map((f) => (
            <FieldControl key={f.key} field={f} value={config.values[f.key]} onChange={(v) => setValue(f.key, v)} />
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
          <button
            type="button"
            disabled={running !== null}
            onClick={onRunBacktest}
            className="h-10 rounded-lg bg-[#F7A600] hover:bg-[#e59a00] text-[#0B0E11] text-xs font-bold uppercase tracking-wider inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            {running === "backtest" ? "Running Backtest..." : "Run Backtest"}
          </button>
          <button
            type="button"
            disabled={running !== null}
            onClick={onRunWalkForward}
            title="Splits the window: first 60% = training, last 40% = unseen test"
            className="h-10 rounded-lg border border-white/[0.1] bg-white/[0.03] hover:bg-white/[0.07] text-foreground text-xs font-semibold uppercase tracking-wider inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
          >
            <BarChart3 className="h-3.5 w-3.5 text-muted-foreground" />
            {running === "walk-forward" ? "Validating..." : "Walk-Forward"}
          </button>
        </div>

        <p className="text-[11px] text-muted-foreground">{bt.note}</p>
      </section>

      {/* Active report */}
      {running !== null && !activeRun ? (
        <section className="rounded-xl border border-white/[0.08] bg-[#131722] py-10 px-4 text-center">
          <div className="inline-block w-7 h-7 border-2 border-[#F7A600] border-t-transparent rounded-full animate-spin mb-2" />
          <p className="text-xs text-muted-foreground">{bt.runningText}</p>
        </section>
      ) : activeRun && s ? (
        <section className={clsx("rounded-xl border border-white/[0.08] bg-[#131722] p-4 space-y-4", running !== null && "opacity-60")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">
                {activeRun.mode === "walk-forward" ? "Walk-Forward Report" : "Backtest Report"}
              </h3>
              <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-white/[0.05] text-muted-foreground">{activeRun.windowLabel}</span>
              {activeRun.result.metrics.data_completeness_pct != null && (
                <span
                  className={clsx(
                    "font-mono text-[10px] px-1.5 py-0.5 rounded border",
                    activeRun.result.metrics.data_completeness_pct >= 98
                      ? "text-muted-foreground border-white/[0.08]"
                      : "text-[#F7A600] border-[#F7A600]/30 bg-[#F7A600]/10",
                  )}
                  title="Share of the expected bars the data feed had for this window"
                >
                  data {activeRun.result.metrics.data_completeness_pct.toFixed(1)}%
                </span>
              )}
            </div>
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{bt.reportLabel(activeRun.config.values)}</span>
          </div>

          <div className={clsx("grid gap-2.5", compact ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-2 sm:grid-cols-5")}>
            <MiniStat label="Win Rate" value={`${s.winRatePct.toFixed(1)}%`} sub={`${s.wins}W / ${s.losses}L`} tone={s.winRatePct >= 50 ? "up" : "neutral"} />
            <MiniStat
              label="Avg R/R"
              value={s.avgRrRatio != null ? `1 : ${s.avgRrRatio.toFixed(2)}` : "—"}
              sub={`Exp ${fmtR(s.expectancyR)}`}
              tone="gold"
            />
            <MiniStat label="Profit Factor" value={fmtPf(s.profitFactor ?? (s.losses ? null : Infinity))} sub={`${s.trades} trades`}
              tone={(s.profitFactor ?? 0) >= 1.5 ? "up" : (s.profitFactor ?? 0) < 1 ? "down" : "neutral"} />
            <MiniStat label="Max DD" value={`-${s.maxDdR.toFixed(1)}R`} sub="Max drawdown" tone="down" />
            <MiniStat
              label="Net Return"
              value={`${s.netReturnPct >= 0 ? "+" : ""}${s.netReturnPct.toFixed(1)}%`}
              sub={`$${Math.round(s.finalBalanceUsd).toLocaleString()}`}
              tone={s.netReturnPct >= 0 ? "up" : "down"}
            />
          </div>

          {spec.extras === "smc" && <SmcExtras m={activeRun.result.metrics as any} />}

          <div className="h-[170px] w-full">
            {s.equityCurve.length < 2 ? (
              <div className="h-full flex items-center justify-center text-xs text-muted-foreground">No trades in this window.</div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={s.equityCurve} margin={{ top: 6, right: 8, left: -12, bottom: 0 }}>
                  <defs>
                    <linearGradient id="btEquity" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#F7A600" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#F7A600" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <XAxis dataKey="trade" tick={TICK} axisLine={false} tickLine={false} tickFormatter={(v) => `#${v}`} minTickGap={20} />
                  <YAxis tick={TICK} axisLine={false} tickLine={false} domain={["auto", "auto"]} tickFormatter={(v) => `$${Math.round(v)}`} />
                  <ReferenceLine y={activeRun.startBalance} stroke="rgba(255,255,255,0.08)" strokeDasharray="3 3" />
                  <Tooltip
                    contentStyle={{
                      background: "#0D1017",
                      border: "1px solid rgba(255,255,255,0.1)",
                      borderRadius: 8,
                      fontSize: 11,
                      fontFamily: "JetBrains Mono",
                    }}
                    formatter={(val: number, _n, props: any) => [
                      `$${val.toLocaleString()} (${props.payload.cumR >= 0 ? "+" : ""}${props.payload.cumR}R)`,
                      "Equity",
                    ]}
                    labelFormatter={(l) => (Number(l) === 0 ? "Start" : `Trade #${l}`)}
                  />
                  <Area type="monotone" dataKey="balance" stroke="#F7A600" strokeWidth={2} fill="url(#btEquity)" />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>

          {activeRun.walkForward && wfVerdict && (
            <div
              className={clsx(
                "rounded-lg border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs",
                wfGood ? "border-[#0ECB81]/20 bg-[#0ECB81]/[0.05]" : "border-[#F6465D]/20 bg-[#F6465D]/[0.05]",
              )}
              title={wfVerdict.detail}
            >
              <div className={clsx("flex items-center gap-2 font-medium", wfGood ? "text-[#0ECB81]" : "text-[#F6465D]")}>
                {wfGood ? <ShieldCheck className="h-4 w-4 shrink-0" /> : <ShieldAlert className="h-4 w-4 shrink-0" />}
                Walk-Forward: {wfVerdict.label}
              </div>
              <div className="flex flex-wrap items-center gap-4 font-mono text-[11px] tabular-nums text-muted-foreground">
                <span>
                  In-sample{" "}
                  <span className="text-foreground">
                    {(activeRun.walkForward.train.metrics.win_rate ?? 0).toFixed(1)}% · PF {fmtPf(activeRun.walkForward.train.metrics.profit_factor)}
                  </span>
                </span>
                <span>
                  Out-of-sample{" "}
                  <span className={wfGood ? "text-[#0ECB81]" : "text-[#F6465D]"}>
                    {(activeRun.walkForward.test.metrics.win_rate ?? 0).toFixed(1)}% · PF {fmtPf(activeRun.walkForward.test.metrics.profit_factor)}
                  </span>
                </span>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowFull((v) => !v)}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.02] hover:bg-white/[0.05] py-2 text-[11px] font-mono uppercase tracking-wider text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
          >
            {showFull ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            {showFull ? "Hide trades & charts" : `All ${s.trades} trades, drawdown & per-trade P&L`}
          </button>
          {showFull && (
            <div className="space-y-4">
              {activeRun.walkForward && (
                <WalkForwardResults
                  train={activeRun.walkForward.train}
                  test={activeRun.walkForward.test}
                  startBalance={activeRun.startBalance}
                  splitDate={activeRun.walkForward.split}
                />
              )}
              <BacktestResults result={activeRun.result} startBalance={activeRun.startBalance} />
            </div>
          )}
        </section>
      ) : (
        <section className="rounded-xl border border-dashed border-white/[0.08] bg-[#131722]/60 py-10 px-4 text-center">
          <BarChart3 className="h-6 w-6 text-muted-foreground/60 mx-auto mb-2" />
          <p className="text-xs font-semibold uppercase tracking-wider text-foreground">No Backtest Selected</p>
          <p className="text-xs text-muted-foreground mt-1">Adjust the settings above and click Run Backtest, or click a saved run below.</p>
        </section>
      )}

      {/* Saved runs */}
      <section className="rounded-xl border border-white/[0.08] bg-[#131722] overflow-hidden">
        <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="h-3.5 w-3.5 text-muted-foreground" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">{spec.shortName} Backtest History</h3>
          </div>
          <span className="text-[11px] text-muted-foreground">Click a run to reopen its report</span>
        </div>
        <div className="overflow-x-auto max-h-[360px] overflow-y-auto">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 z-10 border-b border-white/[0.06] bg-[#11151E]">
              <tr className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
                <th className="py-2.5 pl-4 pr-2">Run Date</th>
                <th className="py-2.5 px-2">Window</th>
                <th className="py-2.5 px-2 text-right">Trades</th>
                <th className="py-2.5 px-2 text-right">Win %</th>
                <th className="py-2.5 px-2 text-right" title="Planned R/R of the run's settings">R/R</th>
                <th className="py-2.5 px-2 text-right">PF</th>
                <th className="py-2.5 pl-2 pr-4 text-right">Max DD (R)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05] text-xs font-mono tabular-nums">
              {reports.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-muted-foreground font-sans">
                    No {spec.shortName} backtests saved yet. Run one above; every run is saved automatically.
                  </td>
                </tr>
              ) : (
                reports.map((r) => {
                  const m = r.metrics || {};
                  const p = r.params || {};
                  const selected = activeRun?.id === r._id;
                  const rr = bt.historyRr(p);
                  const wr = Number(m.win_rate ?? 0);
                  return (
                    <tr
                      key={r._id}
                      onClick={() => onSelectReport(r._id)}
                      className={clsx("cursor-pointer transition-colors", selected ? "bg-[#F7A600]/[0.08]" : "hover:bg-white/[0.025]")}
                    >
                      <td className="py-2.5 pl-4 pr-2 whitespace-nowrap">
                        <span className="text-foreground">{runDateLabel(r.saved_at)}</span>
                        {loadingReportId === r._id && <span className="ml-1.5 text-[10px] text-[#F7A600]">loading…</span>}
                      </td>
                      <td className="py-2.5 px-2 text-muted-foreground whitespace-nowrap">
                        {fmtShortDate(p.start_date)} – {fmtShortDate(p.end_date)}
                      </td>
                      <td className="py-2.5 px-2 text-right text-foreground">{m.total_trades ?? r.trade_count ?? 0}</td>
                      <td className={clsx("py-2.5 px-2 text-right font-semibold", wr >= 50 ? "text-[#0ECB81]" : "text-foreground")}>{wr.toFixed(1)}%</td>
                      <td className="py-2.5 px-2 text-right text-[#F7A600]">{rr != null && Number.isFinite(rr) ? `1:${rr.toFixed(2)}` : "—"}</td>
                      <td className={clsx("py-2.5 px-2 text-right", m.profit_factor != null && m.profit_factor < 1 ? "text-[#F6465D]" : "text-foreground")}>
                        {fmtPf(m.profit_factor ?? (m.losses ? null : Infinity))}
                      </td>
                      <td className="py-2.5 pl-2 pr-4 text-right text-[#F6465D]">-{Math.abs(Number(m.max_drawdown_r ?? 0)).toFixed(1)}R</td>
                    </tr>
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

function MiniStat({ label, value, sub, tone }: { label: string; value: string; sub: string; tone: "up" | "down" | "gold" | "neutral" }) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-black/25 px-3 py-2">
      <div className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">{label}</div>
      <div
        className={clsx(
          "mt-1 font-mono text-sm font-bold tabular-nums",
          tone === "up" && "text-[#0ECB81]",
          tone === "down" && "text-[#F6465D]",
          tone === "gold" && "text-[#F7A600]",
          tone === "neutral" && "text-foreground",
        )}
      >
        {value}
      </div>
      <div className="text-[10px] font-mono text-muted-foreground mt-0.5 truncate">{sub}</div>
    </div>
  );
}
