import { PageLayout } from "@/components/layout/PageLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useBacktestHistory, useBotControl, useBotStatus, useLiveSignals, useRunSmcBacktest } from "@/hooks/use-trading-data";
import { Fragment, useState } from "react";
import { AlertTriangle, BarChart2, Clock, Crosshair, History, Play, Power, Send } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { SignalDetail } from "@/components/SignalDetail";
import { BacktestResults } from "@/components/BacktestResults";
import { Api, type LiveSignal, type RsiBacktestResult } from "@/lib/api";
import { fmtLocal, TZ_LABEL } from "@/lib/tz";

// Gold SMC sweep alerts, tracked since 2026-12-10 (strategy tag "smc-gold"). Alerts + WIN/LOSS record only:
// the MT5 auto trader ignores this tag, so nothing on this page can place an order.
const TAG = "smc-gold";

const TABS = [
  { id: "backtest", label: "Backtest", icon: Play },
  { id: "signals", label: "Signal History", icon: History },
];

const isoDaysAgo = (n: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().split("T")[0];
};

/** The SMC-only numbers the shared results card does not show (setups, unfilled orders, grades). */
function SmcExtras({ m }: { m: Record<string, any> }) {
  if (m?.setups == null) return null;
  const g = (k: string) => `${m[`grade_${k}_trades`] ?? 0} trades · ${(m[`grade_${k}_net_r`] ?? 0) >= 0 ? "+" : ""}${Number(m[`grade_${k}_net_r`] ?? 0).toFixed(1)}R`;
  return (
    <div className="rounded-lg border border-border bg-card px-4 py-3 grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3 text-xs">
      {[
        ["Setups", m.setups],
        ["Filled", m.total_trades],
        ["Target first", m.cancelled_target_first],
        ["Not filled", m.not_filled],
        ["Grade A", g("a")],
        ["Grade B", g("b")],
        ["Grade C", g("c")],
      ].map(([k, v]) => (
        <div key={String(k)}>
          <div className="text-[9px] uppercase tracking-wider text-muted-foreground">{k}</div>
          <div className="font-mono font-bold">{v ?? "—"}</div>
        </div>
      ))}
    </div>
  );
}

function signalR(s: LiveSignal) {
  if (!s.outcome || s.exit_price == null || s.entry_price == null || s.stop_loss == null) return null;
  if ((s.outcome_note || "").startsWith("not filled")) return null;
  const isBuy = (s.direction || "").toUpperCase() === "BUY";
  const pts = isBuy ? s.exit_price - s.entry_price : s.entry_price - s.exit_price;
  const risk = Math.abs(s.entry_price - s.stop_loss);
  return risk > 0 ? pts / risk : null;
}

const notFilled = (s: LiveSignal) => s.outcome === "EXPIRED" && (s.outcome_note || "").startsWith("not filled");

function FillCell({ s }: { s: LiveSignal }) {
  if (s.entry_type !== "limit") return <span className="text-[10px] text-muted-foreground font-mono">market</span>;
  if (s.filled_at_utc) return <span className="text-[10px] font-mono">{fmtLocal(s.filled_at_utc)}</span>;
  if (notFilled(s)) return <span className="text-[10px] text-muted-foreground font-mono">not filled</span>;
  if (!s.outcome) {
    return (
      <span className="text-[10px] text-muted-foreground font-mono animate-pulse">
        waiting{s.order_valid_until_utc ? ` · until ${fmtLocal(s.order_valid_until_utc)}` : ""}
      </span>
    );
  }
  return <span className="text-[10px] text-muted-foreground font-mono">—</span>;
}

export default function SmcGold() {
  const { toast } = useToast();
  const [expandedSig, setExpandedSig] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState("backtest");
  const [rr, setRr] = useState([2]);
  const [risk, setRisk] = useState([1]);
  const [pools, setPools] = useState<"both" | "4h" | "8h">("both");
  const [trendOnly, setTrendOnly] = useState(false);
  const [startDate, setStartDate] = useState(isoDaysAgo(365));
  const [endDate, setEndDate] = useState(isoDaysAgo(0));
  const [balance, setBalance] = useState(5000);
  const [result, setResult] = useState<RsiBacktestResult | null>(null);
  const [ranBalance, setRanBalance] = useState(5000);
  const [loadingReport, setLoadingReport] = useState<string | null>(null);
  const { data: history } = useBacktestHistory();
  const runBacktest = useRunSmcBacktest();
  const reports = (history?.reports || []).filter((r) => r.params?.strategy === TAG && r.metrics?.total_trades != null);
  const { data: botStatus } = useBotStatus();
  const botControl = useBotControl();
  const { data: signalsData } = useLiveSignals();
  const running = !!botStatus?.smcAlert?.running;
  const signals = (signalsData?.signals || []).filter((s) => (s.strategy || "").toLowerCase() === TAG);
  const resolved = signals.filter((s) => s.outcome === "WIN" || s.outcome === "LOSS");
  const wins = resolved.filter((s) => s.outcome === "WIN").length;
  const losses = resolved.length - wins;
  const unfilled = signals.filter(notFilled).length;
  const open = signals.filter((s) => !s.outcome).length;
  const netR = resolved.reduce((a, s) => a + (signalR(s) ?? 0), 0);
  const fmt = (v?: number | null) => (v == null ? "—" : Number(v).toFixed(2));

  const toggleBot = () => {
    const action = running ? "STOP" : "START";
    if (action === "STOP" && !window.confirm("Stop the gold SMC alerts? No new alerts until you start them again.")) return;
    botControl.mutate({ strategy: "smc-alert", action }, {
      onSuccess: (r) => toast({ title: `Gold SMC alerts ${action === "START" ? "started" : "stopped"}`, description: (r as any).message || "" }),
      onError: (e: any) => toast({ title: "Action failed", description: String(e.message || e), variant: "destructive" }),
    });
  };

  const openReport = async (id: string) => {
    setLoadingReport(id);
    try {
      const doc = await Api.backtestReport(id);
      setResult({ metrics: doc.metrics as any, trades: doc.trades || [], equity_curve: doc.equity_curve || [] });
      setRanBalance(Number(doc.params?.starting_balance) || 5000);
    } catch (e: any) {
      toast({ title: "Could not load report", description: String(e.message || e), variant: "destructive" });
    } finally {
      setLoadingReport(null);
    }
  };

  const handleRun = () => {
    const bal = balance;
    runBacktest.mutate(
      { start_date: startDate, end_date: endDate, rr: rr[0], pools, trend_only: trendOnly, starting_balance: balance, risk_per_trade_pct: risk[0] },
      {
        onSuccess: (res) => {
          if ((res as any).error) {
            toast({ title: "Backtest error", description: (res as any).error, variant: "destructive" });
            return;
          }
          setResult(res);
          setRanBalance(bal);
          const m = res.metrics;
          toast({ title: "Gold SMC backtest complete", description: `${m.total_trades} trades · ${(m.win_rate ?? 0).toFixed(1)}% win · PF ${m.profit_factor == null ? "—" : m.profit_factor.toFixed(2)}` });
        },
        onError: (e: any) => toast({ title: "Backtest failed", description: String(e.message || e), variant: "destructive" }),
      },
    );
  };

  return (
    <PageLayout>
      <div className="flex items-center border-b border-border/60 bg-card/50 px-4 shrink-0">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button key={id} onClick={() => setActiveTab(id)} className={`flex items-center gap-1.5 px-4 py-3 text-xs font-bold uppercase tracking-wider border-b-2 transition-colors ${activeTab === id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            <Icon className="w-3.5 h-3.5" />
            {label}
          </button>
        ))}
      </div>

      <div className="px-4 py-2 border-b border-border/30 shrink-0 flex items-center gap-2 flex-wrap">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border text-xs font-bold bg-accent/10 border-accent/20 text-accent">
          <span className="w-1.5 h-1.5 rounded-full bg-accent" />
          XAUUSD · M5 · OANDA
        </div>
        <span className="text-[11px] text-muted-foreground hidden sm:inline">4h / 8h swing pool swept → displacement ≥ 1.2 ATR → FVG / OB pullback · SL beyond the sweep · TP 2R</span>
      </div>

      <div className="mx-4 mt-3 rounded-lg border border-border bg-card px-5 py-3 flex flex-wrap gap-2 items-center justify-between shrink-0">
        <div>
          <div className="flex items-center gap-2">
            <Crosshair className="w-4 h-4 text-primary" />
            <span className="font-bold text-lg tracking-tight">Gold SMC Sweep</span>
            <Badge className="bg-primary/20 text-primary border-primary/40 text-[10px] font-bold px-2">ALERTS + TRACKING</Badge>
            {running ? (
              <Badge className="bg-accent/20 text-accent border-accent/40 text-[10px] font-bold px-2 animate-pulse">LIVE</Badge>
            ) : (
              <Badge variant="outline" className="text-[10px] font-bold px-2 text-muted-foreground">BOT OFF</Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">Telegram alert for every setup · each one scored WIN / LOSS · no orders are placed</p>
        </div>
        <Button size="sm" disabled={!botStatus || botControl.isPending} onClick={toggleBot}
          className={running ? "bg-destructive hover:bg-destructive/90 text-destructive-foreground font-bold" : "bg-accent hover:bg-accent/90 text-accent-foreground font-bold"}>
          <Power className="w-3.5 h-3.5 mr-1.5" />
          {running ? "Stop alerts" : "Start alerts"}
        </Button>
      </div>

      <div className="mx-4 mt-2 rounded-lg border border-border bg-card px-4 py-2.5 flex items-start gap-2 shrink-0">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-primary mt-0.5" />
        <p className="text-[11px] text-muted-foreground leading-relaxed">
          Scored with the SMC backtest's own rules: a pullback limit is valid for 3 hours and is cancelled if the 2R target comes
          first; a filled idea is held for at most 1 day. An idea that never fills shows as <span className="font-bold">NOT FILLED</span> and
          is not in the win rate. The 10-year test of this model lost money, so this page builds its own live record first.
        </p>
      </div>

      <div className="flex-1 mx-4 mt-2 mb-4 min-h-[480px] overflow-hidden">
        {activeTab === "backtest" && (
        <div className="h-full overflow-auto pb-4 space-y-4">
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="flex items-center justify-between mb-3">
              <p className="text-xs font-bold uppercase tracking-wider">Backtest Configuration</p>
              <p className="text-[10px] font-mono text-muted-foreground">XAU_USD M5 · same setups as the live alerts · bid/ask fills · stop-first</p>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4 items-end">
              <div className="space-y-1.5">
                <label className="text-[10px] font-bold text-muted-foreground uppercase">Start Date</label>
                <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="h-8 text-xs font-mono bg-background" />
              </div>
              <div className="space-y-1.5">
                <label className="text-[10px] font-bold text-muted-foreground uppercase">End Date</label>
                <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="h-8 text-xs font-mono bg-background" />
              </div>
              <div className="space-y-1.5">
                <label className="text-[10px] font-bold text-muted-foreground uppercase">Balance (USD)</label>
                <Input type="number" value={balance} onChange={(e) => setBalance(Number(e.target.value))} className="h-8 text-xs font-mono bg-background" />
              </div>
              <div className="space-y-2">
                <div className="flex justify-between"><label className="text-[10px] font-bold text-muted-foreground uppercase">Target</label><span className="text-xs font-mono text-primary font-bold">{rr[0].toFixed(1)}R</span></div>
                <Slider value={rr} onValueChange={setRr} min={1} max={4} step={0.5} />
              </div>
              <div className="space-y-2">
                <div className="flex justify-between"><label className="text-[10px] font-bold text-muted-foreground uppercase">Risk</label><span className="text-xs font-mono text-destructive font-bold">{risk[0]}%</span></div>
                <Slider value={risk} onValueChange={setRisk} min={0.25} max={5} step={0.25} />
              </div>
              <div className="space-y-1.5">
                <label className="text-[10px] font-bold text-muted-foreground uppercase">Pools</label>
                <div className="flex gap-1">
                  {(["both", "4h", "8h"] as const).map((p) => (
                    <button key={p} onClick={() => setPools(p)} className={`flex-1 h-8 rounded text-xs font-bold border ${pools === p ? "bg-primary text-primary-foreground border-primary" : "border-border text-muted-foreground hover:text-foreground"}`}>{p === "both" ? "4h+8h" : p}</button>
                  ))}
                </div>
              </div>
            </div>
            <div className="flex flex-col sm:flex-row gap-2 mt-4 items-center">
              <Button className="flex-1 w-full font-bold uppercase tracking-wider" onClick={handleRun} disabled={runBacktest.isPending}>
                {runBacktest.isPending ? "Running backtest…" : <><Play className="w-4 h-4 mr-2" />Run Backtest</>}
              </Button>
              <label className="flex items-center gap-2 text-xs font-bold text-muted-foreground cursor-pointer px-2">
                <input type="checkbox" checked={trendOnly} onChange={(e) => setTrendOnly(e.target.checked)} className="accent-primary" />
                With H1 trend only
              </label>
            </div>
            <p className="text-[10px] text-muted-foreground mt-2">
              Every alert is its own trade, like the live record. Limit at the FVG edge (else the OB) for 3 hours, cancelled if the
              target comes first; SL beyond the sweep + 0.1 ATR + spread; held up to 1 day. Grade A = FVG + with the H1 trend.
            </p>
          </div>

          {runBacktest.isPending ? (
            <div className="rounded-lg border border-border bg-card p-12 text-center">
              <div className="inline-block w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin mb-3" />
              <p className="text-xs text-muted-foreground">Replaying the gold SMC sweeps over OANDA XAU_USD history…</p>
            </div>
          ) : result ? (
            <>
              <SmcExtras m={result.metrics as any} />
              <BacktestResults result={result} startBalance={ranBalance} />
            </>
          ) : (
            <div className="rounded-lg border border-border border-dashed bg-card/50 p-12 text-center">
              <BarChart2 className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
              <p className="font-bold text-sm uppercase tracking-wider">No backtest open</p>
              <p className="text-xs text-muted-foreground mt-1">Run one, or click a row in the history below.</p>
            </div>
          )}

          <div className="rounded-lg border border-border bg-card overflow-hidden">
            <div className="px-4 py-3 border-b border-border bg-secondary/20 flex items-center gap-2">
              <Clock className="w-3.5 h-3.5 text-muted-foreground" />
              <p className="text-xs font-bold uppercase tracking-wider">Gold SMC Backtest History</p>
              <span className="text-[10px] text-muted-foreground ml-auto">times in {TZ_LABEL}</span>
            </div>
            <div className="overflow-auto max-h-[360px]">
              <Table>
                <TableHeader className="sticky top-0 bg-card z-10">
                  <TableRow className="hover:bg-transparent border-border">
                    {["Run Date", "Window", "Target", "Risk", "Trades", "Win %", "PF", "Net R", "Final $", ""].map((h) => (
                      <TableHead key={h} className={`font-mono text-[10px] uppercase text-muted-foreground ${["Target", "Risk", "Trades", "Win %", "PF", "Net R", "Final $"].includes(h) ? "text-right" : ""}`}>{h}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {reports.length === 0 ? (
                    <TableRow><TableCell colSpan={10} className="text-center py-8 text-xs text-muted-foreground">No runs yet. Results are stored automatically.</TableCell></TableRow>
                  ) : (
                    reports.map((r) => {
                      const m = r.metrics as any;
                      const start = Number(r.params?.starting_balance) || 0;
                      const profit = (m.ending_balance ?? 0) - start;
                      return (
                        <TableRow key={r._id} className="border-border/50 hover:bg-secondary/20 cursor-pointer" onClick={() => openReport(r._id)}>
                          <TableCell className="font-mono text-xs text-muted-foreground">{fmtLocal(r.saved_at)}</TableCell>
                          <TableCell className="font-mono text-[11px] text-muted-foreground">{r.params?.start_date || "?"} → {r.params?.end_date || "?"}{r.params?.trend_only ? " · trend" : ""}</TableCell>
                          <TableCell className="font-mono text-xs text-right">{r.params?.rr ?? "?"}R</TableCell>
                          <TableCell className="font-mono text-xs text-right">{r.params?.risk_per_trade_pct ?? "?"}%</TableCell>
                          <TableCell className="font-mono text-xs text-right">{m.total_trades ?? 0}</TableCell>
                          <TableCell className="font-mono text-xs text-right font-bold text-primary">{(m.win_rate ?? 0).toFixed(1)}%</TableCell>
                          <TableCell className="font-mono text-xs text-right">{Number.isFinite(m.profit_factor) ? (m.profit_factor ?? 0).toFixed(2) : "∞"}</TableCell>
                          <TableCell className={`font-mono text-xs text-right ${(m.net_r ?? 0) >= 0 ? "text-accent" : "text-destructive"}`}>{(m.net_r ?? 0) >= 0 ? "+" : ""}{Number(m.net_r ?? 0).toFixed(1)}R</TableCell>
                          <TableCell className={`font-mono text-xs text-right font-bold ${profit >= 0 ? "text-accent" : "text-destructive"}`}>${(m.ending_balance ?? 0).toFixed(0)}</TableCell>
                          <TableCell className="text-right"><span className="text-[10px] text-primary font-bold uppercase">{loadingReport === r._id ? "Loading…" : "View →"}</span></TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </div>
          </div>
        </div>
        )}

        {activeTab === "signals" && (
        <div className="rounded-lg border border-border bg-card h-full overflow-y-auto">
          <div className="px-4 py-3 border-b border-border bg-secondary/20 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Send className="w-3.5 h-3.5 text-muted-foreground" />
              <p className="text-xs font-bold uppercase tracking-wider">Signal History</p>
              <p className="text-[10px] text-muted-foreground font-mono ml-1 hidden md:inline">every SMC alert since tracking started</p>
            </div>
            <div className="flex items-center gap-3 text-[11px] font-mono flex-wrap">
              <span className="text-accent font-bold">{wins}W</span>
              <span className="text-destructive font-bold">{losses}L</span>
              <span className="text-muted-foreground">{unfilled} not filled</span>
              <span className="text-muted-foreground">{open} open</span>
              <span className="h-3 w-px bg-border/60" />
              <span className="text-foreground font-bold">{resolved.length ? ((wins / resolved.length) * 100).toFixed(0) : 0}% win</span>
              <span className={`font-bold ${netR >= 0 ? "text-accent" : "text-destructive"}`}>{netR >= 0 ? "+" : ""}{netR.toFixed(2)}R</span>
            </div>
          </div>
          <div className="overflow-auto max-h-[560px]">
            <Table>
              <TableHeader className="sticky top-0 bg-card z-10">
                <TableRow className="border-border hover:bg-transparent bg-secondary/30">
                  {[`Time (${TZ_LABEL})`, "Dir", "Grade", "Entry", "SL", "TP", "Fill", "Outcome", "P&L"].map((h) => (
                    <TableHead key={h} className={`font-mono text-[10px] uppercase text-muted-foreground ${["Entry", "SL", "TP", "P&L"].includes(h) ? "text-right" : ""}`}>{h}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {signals.length === 0 ? (
                  <TableRow><TableCell colSpan={9} className="text-center py-10 text-xs text-muted-foreground">No tracked alerts yet. The next SMC setup alert will appear here (about 5 a week).</TableCell></TableRow>
                ) : (
                  signals.map((s) => {
                    const isBuy = (s.direction || "").toUpperCase() === "BUY";
                    const isOpen = expandedSig === s._id;
                    const r = signalR(s);
                    const nf = notFilled(s);
                    return (
                      <Fragment key={s._id}>
                        <TableRow className="border-border/50 hover:bg-secondary/20 cursor-pointer" onClick={() => setExpandedSig(isOpen ? null : s._id)}>
                          <TableCell className="font-mono text-[11px] text-muted-foreground"><span className="inline-block w-3 text-primary">{isOpen ? "▾" : "▸"}</span>{fmtLocal(s.sent_at ?? s.timestamp)}</TableCell>
                          <TableCell><Badge variant={isBuy ? "default" : "destructive"} className="text-[9px] font-bold w-12 justify-center">{s.direction}</Badge></TableCell>
                          <TableCell className="font-mono text-xs font-bold">{s.grade || "—"}</TableCell>
                          <TableCell className="font-mono text-xs text-right font-bold">
                            {fmt(s.entry_price)}
                            <span className="block text-[9px] font-normal text-muted-foreground">{s.entry_type === "limit" ? "limit" : "market"}</span>
                          </TableCell>
                          <TableCell className="font-mono text-xs text-right text-destructive/80">{fmt(s.stop_loss)}</TableCell>
                          <TableCell className="font-mono text-xs text-right text-accent/80">{fmt(s.take_profit)}</TableCell>
                          <TableCell><FillCell s={s} /></TableCell>
                          <TableCell>
                            {s.outcome ? (
                              <Badge variant="outline" title={s.outcome_note || undefined} className={`text-[9px] font-bold ${s.outcome === "WIN" ? "text-accent border-accent/30 bg-accent/10" : s.outcome === "LOSS" ? "text-destructive border-destructive/30 bg-destructive/10" : "text-muted-foreground"}`}>{nf ? "NOT FILLED" : s.outcome}</Badge>
                            ) : (
                              <span className="text-[10px] text-muted-foreground animate-pulse">● {s.entry_type === "limit" && !s.filled_at_utc ? "pending" : "open"}</span>
                            )}
                          </TableCell>
                          <TableCell className="text-right">
                            {r != null ? (
                              <span className={`font-mono text-xs font-bold ${r >= 0 ? "text-accent" : "text-destructive"}`}>{r >= 0 ? "+" : ""}{r.toFixed(2)}R</span>
                            ) : (
                              <span className="text-[10px] text-muted-foreground">—</span>
                            )}
                          </TableCell>
                        </TableRow>
                        {isOpen && (
                          <TableRow className="hover:bg-transparent">
                            <TableCell colSpan={9} className="p-0"><SignalDetail s={s} /></TableCell>
                          </TableRow>
                        )}
                      </Fragment>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
        </div>
        )}
      </div>
    </PageLayout>
  );
}
