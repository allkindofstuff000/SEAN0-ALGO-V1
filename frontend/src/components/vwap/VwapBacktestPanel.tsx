// Backtest card for the VWAP + Supertrend page. Layout copied from the owner's Replit mock-up
// (2026-12-15); every run is a real POST /api/vwap-st/backtest on OANDA history, and the history
// table lists the reports saved in Mongo (strategy "vwap-st").
import { useState } from "react";
import { clsx } from "clsx";
import { BarChart3, ChevronDown, ChevronRight, History, Play, ShieldAlert, ShieldCheck } from "lucide-react";
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, ReferenceLine } from "recharts";
import type { BacktestHistoryItem } from "@/lib/api";
import { BacktestResults } from "@/components/BacktestResults";
import { WalkForwardResults } from "@/components/WalkForwardResults";
import { walkForwardVerdict } from "@/lib/walkforward";
import { fmtLocal } from "@/lib/tz";
import { fmtPf, fmtR, fmtShortDate, type BacktestConfig, type BacktestRun } from "@/lib/vwap-st-live";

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

const TICK = { fill: "#64748b", fontSize: 10, fontFamily: "JetBrains Mono" };

const runDateLabel = (iso?: string) => {
  const s = fmtLocal(iso); // "2026-12-14 21:40" Dhaka
  if (s === "—") return s;
  const [d, t] = s.split(" ");
  const [, m, day] = d.split("-");
  const mon = new Date(Date.UTC(2000, Number(m) - 1, 1)).toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  return `${mon} ${day}, ${t}`;
};

export function VwapBacktestPanel({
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
  config: BacktestConfig;
  onChangeConfig: (next: BacktestConfig) => void;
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
  const impliedRr = config.tpAtr / Math.max(0.25, config.slAtr);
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
              Target R/R 1 : {impliedRr.toFixed(2)}
            </span>
          </div>
          <span className="text-[10px] font-mono text-muted-foreground">XAUUSD M5 · Supertrend + daily VWAP · OANDA</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className="space-y-1 block">
            <span className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">Start Date</span>
            <input
              type="date"
              value={config.startDate}
              onChange={(e) => onChangeConfig({ ...config, startDate: e.target.value })}
              className="w-full h-9 rounded-lg border border-white/[0.08] bg-[#0B0E11] px-3 font-mono text-xs text-foreground focus:outline-none focus:border-[#F7A600]/50"
            />
          </label>
          <label className="space-y-1 block">
            <span className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">End Date</span>
            <input
              type="date"
              value={config.endDate}
              onChange={(e) => onChangeConfig({ ...config, endDate: e.target.value })}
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
              onChange={(e) => onChangeConfig({ ...config, balanceUsd: Math.max(100, Number(e.target.value) || 1000) })}
              className="w-full h-9 rounded-lg border border-white/[0.08] bg-[#0B0E11] px-3 font-mono text-xs text-foreground tabular-nums focus:outline-none focus:border-[#F7A600]/50"
            />
          </label>
        </div>

        <div className={clsx("grid gap-x-4 gap-y-3", compact ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-2 sm:grid-cols-4 lg:grid-cols-7")}>
          <ParamSlider label="Risk %" valueDisplay={`${config.riskPct}%`} value={config.riskPct} min={0.5} max={10} step={0.5} accent="red"
            onChange={(v) => onChangeConfig({ ...config, riskPct: v })} />
          <ParamSlider label="ST Period" valueDisplay={`${config.stPeriod}`} value={config.stPeriod} min={5} max={21} step={1}
            onChange={(v) => onChangeConfig({ ...config, stPeriod: v })} />
          <ParamSlider label="ST Mult" valueDisplay={config.stMult.toFixed(1)} value={config.stMult} min={1.5} max={5.0} step={0.1}
            onChange={(v) => onChangeConfig({ ...config, stMult: Math.round(v * 10) / 10 })} />
          <ParamSlider label="SL ATR" valueDisplay={`${config.slAtr.toFixed(1)}x`} value={config.slAtr} min={0.5} max={5.0} step={0.1}
            onChange={(v) => onChangeConfig({ ...config, slAtr: Math.round(v * 10) / 10 })} />
          <ParamSlider label="TP ATR" valueDisplay={`${config.tpAtr.toFixed(1)}x`} value={config.tpAtr} min={1.0} max={10.0} step={0.5}
            onChange={(v) => onChangeConfig({ ...config, tpAtr: v })} />
          <ParamSlider label="Max Hold" valueDisplay={`${config.maxHoldBars} bars`} value={config.maxHoldBars} min={3} max={48} step={1}
            onChange={(v) => onChangeConfig({ ...config, maxHoldBars: v })} />
          <ParamSlider
            label="Poll Lag"
            valueDisplay={config.lagSec === 0 ? "off" : `${config.lagSec}s`}
            value={config.lagSec}
            min={0}
            max={120}
            step={60}
            title="Fills at the real M1 price this many seconds after the signal bar closes (the live bot polls every 60 s). Off = exact next-bar open."
            onChange={(v) => onChangeConfig({ ...config, lagSec: v })}
          />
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

        <p className="text-[11px] text-muted-foreground">
          Defaults = the live bot's config (ST 10, mult 3.0, SL 1.5x / TP 3.0x ATR = 1:2, 12–21 UTC). Poll lag fills a minute or two
          late at the real price. Walk-forward trains on the first 60% and tests on the unseen last 40%.
        </p>
      </section>

      {/* Active report */}
      {running !== null && !activeRun ? (
        <section className="rounded-xl border border-white/[0.08] bg-[#131722] py-10 px-4 text-center">
          <div className="inline-block w-7 h-7 border-2 border-[#F7A600] border-t-transparent rounded-full animate-spin mb-2" />
          <p className="text-xs text-muted-foreground">Running VWAP+ST over OANDA history…</p>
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
                  title="Share of in-session M5 bars the OANDA feed had for this window"
                >
                  data {activeRun.result.metrics.data_completeness_pct.toFixed(1)}%
                </span>
              )}
            </div>
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              ST {activeRun.config.stPeriod}/{activeRun.config.stMult.toFixed(1)} · SL {activeRun.config.slAtr.toFixed(1)}x / TP{" "}
              {activeRun.config.tpAtr.toFixed(1)}x
            </span>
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
            <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">VWAP+ST Backtest History</h3>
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
                <th className="py-2.5 px-2 text-right" title="Target R/R = TP ATR / SL ATR">R/R</th>
                <th className="py-2.5 px-2 text-right">PF</th>
                <th className="py-2.5 pl-2 pr-4 text-right">Max DD (R)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05] text-xs font-mono tabular-nums">
              {reports.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-muted-foreground font-sans">
                    No VWAP+ST backtests saved yet. Run one above; every run is saved automatically.
                  </td>
                </tr>
              ) : (
                reports.map((r) => {
                  const m = r.metrics || {};
                  const p = r.params || {};
                  const selected = activeRun?.id === r._id;
                  const sl = Number(p.sl_atr);
                  const tp = Number(p.tp_atr);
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
                      <td className="py-2.5 px-2 text-right text-[#F7A600]">{sl > 0 && tp > 0 ? `1:${(tp / sl).toFixed(2)}` : "—"}</td>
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
