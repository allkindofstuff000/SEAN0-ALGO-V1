import { PageLayout } from "@/components/layout/PageLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useBacktestHistory, useRunOrbBacktest } from "@/hooks/use-trading-data";
import { useState } from "react";
import { Play, Clock, BarChart2, Ruler, AlertTriangle } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { BacktestResults } from "@/components/BacktestResults";
import { Api, type OrbMarket, type RsiBacktestResult } from "@/lib/api";
import { fmtLocal, TZ_LABEL } from "@/lib/tz";

// Opening-range breakout on CFDs (OANDA M5 bid/ask). Backtest only for now - no live bot yet.
const SPECS: Record<OrbMarket, {
  title: string; pair: string; instrument: string; tag: string; session: string; rules: string;
  tpR: number; stop: "far" | "mid"; note: string;
}> = {
  NAS: {
    title: "NASDAQ 100", pair: "NAS100 / USD", instrument: "NAS100_USD", tag: "orb-nas",
    session: "NY open 09:30 → 15:30 New York",
    rules: "Range 09:30-10:30 NY · first M5 close beyond it (until 13:30 NY) · stop at the far side · target 1R · flat 15:30 NY",
    tpR: 1, stop: "far",
    note: "Research 2026-12-01 (1 year M5): picked on Dec-Jul, positive on unseen Aug-Nov. Thin edge (~+0.05R per trade); nearby settings also positive.",
  },
  OIL: {
    title: "WTI Crude Oil", pair: "USOIL / USD", instrument: "WTICO_USD", tag: "orb-oil",
    session: "London open 03:00 → 09:00 New York",
    rules: "Range 03:00-04:00 NY · first M5 close beyond it (until 07:00 NY) · stop at the middle of the range · target 2R · flat 09:00 NY",
    tpR: 2, stop: "mid",
    note: "Research 2026-12-01: fragile. Nearby settings lose and a slightly higher spread wipes the edge. Oil rose ~40% this year, so the long-only numbers are flattered.",
  },
};

const isoDaysAgo = (n: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().split("T")[0];
};

export default function OrbCfd({ market }: { market: OrbMarket }) {
  const spec = SPECS[market];
  const { toast } = useToast();
  const [tpR, setTpR] = useState([spec.tpR]);
  const [stop, setStop] = useState<"far" | "mid">(spec.stop);
  const [rangeMin, setRangeMin] = useState(60);
  const [longOnly, setLongOnly] = useState(false);
  const [risk, setRisk] = useState([5]);
  const [startDate, setStartDate] = useState(isoDaysAgo(365));
  const [endDate, setEndDate] = useState(isoDaysAgo(0));
  const [balance, setBalance] = useState(5000);
  const [result, setResult] = useState<RsiBacktestResult | null>(null);
  const [ranBalance, setRanBalance] = useState(5000);
  const [loadingReport, setLoadingReport] = useState<string | null>(null);

  const { data: history } = useBacktestHistory();
  const runBacktest = useRunOrbBacktest(market);
  const reports = (history?.reports || []).filter((r) => r.params?.strategy === spec.tag && r.metrics?.total_trades != null);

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
      { start_date: startDate, end_date: endDate, tp_r: tpR[0], range_minutes: rangeMin, stop, long_only: longOnly, starting_balance: balance, risk_per_trade_pct: risk[0] },
      {
        onSuccess: (res) => {
          if ((res as any).error) {
            toast({ title: "Backtest error", description: (res as any).error, variant: "destructive" });
            return;
          }
          setResult(res);
          setRanBalance(bal);
          const m = res.metrics;
          toast({ title: `${spec.title} range backtest complete`, description: `${m.total_trades} trades · ${(m.win_rate ?? 0).toFixed(1)}% win · PF ${m.profit_factor == null ? "—" : m.profit_factor.toFixed(2)}` });
        },
        onError: (e: any) => toast({ title: "Backtest failed", description: String(e.message || e), variant: "destructive" }),
      },
    );
  };

  return (
    <PageLayout>
      <div className="px-4 py-2 border-b border-border/30 shrink-0 flex items-center gap-2 flex-wrap">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border text-xs font-bold bg-accent/10 border-accent/20 text-accent">
          <span className="w-1.5 h-1.5 rounded-full bg-accent" />
          {spec.pair} · {spec.session}
        </div>
        <span className="text-[11px] text-muted-foreground hidden sm:inline">{spec.rules}</span>
      </div>

      <div className="mx-4 mt-3 rounded-lg border border-border bg-card px-5 py-3 flex flex-wrap gap-2 items-center justify-between shrink-0">
        <div>
          <div className="flex items-center gap-2">
            <Ruler className="w-4 h-4 text-primary" />
            <span className="font-bold text-lg tracking-tight">{spec.title}</span>
            <Badge className="bg-primary/20 text-primary border-primary/40 text-[10px] font-bold px-2">OPEN RANGE</Badge>
            <Badge variant="outline" className="text-[10px] font-bold px-2 text-muted-foreground">BACKTEST ONLY · BOT OFF</Badge>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">Opening-range breakout · one trade per day · OANDA {spec.instrument} M5 bid/ask</p>
        </div>
      </div>

      <div className="flex-1 mx-4 mt-2 mb-4 min-h-[480px] overflow-hidden">
        <div className="h-full overflow-auto pb-4 space-y-4">
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="flex items-center justify-between mb-3">
              <p className="text-xs font-bold uppercase tracking-wider">Backtest Configuration</p>
              <p className="text-[10px] font-mono text-muted-foreground">{spec.instrument} M5 · buys at ask, sells at bid · stop-first · compounding</p>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-7 gap-4 items-end">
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
                <div className="flex justify-between"><label className="text-[10px] font-bold text-muted-foreground uppercase">Target</label><span className="text-xs font-mono text-primary font-bold">{tpR[0].toFixed(1)}R</span></div>
                <Slider value={tpR} onValueChange={setTpR} min={0.5} max={3} step={0.5} />
              </div>
              <div className="space-y-2">
                <div className="flex justify-between"><label className="text-[10px] font-bold text-muted-foreground uppercase">Risk</label><span className="text-xs font-mono text-destructive font-bold">{risk[0]}%</span></div>
                <Slider value={risk} onValueChange={setRisk} min={0.5} max={10} step={0.5} />
              </div>
              <div className="space-y-1.5">
                <label className="text-[10px] font-bold text-muted-foreground uppercase">Range</label>
                <div className="flex gap-1">
                  {[30, 60].map((m) => (
                    <button key={m} onClick={() => setRangeMin(m)} className={`flex-1 h-8 rounded text-xs font-bold border ${rangeMin === m ? "bg-primary text-primary-foreground border-primary" : "border-border text-muted-foreground hover:text-foreground"}`}>{m} min</button>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-[10px] font-bold text-muted-foreground uppercase">Stop</label>
                <div className="flex gap-1">
                  {(["far", "mid"] as const).map((s) => (
                    <button key={s} onClick={() => setStop(s)} className={`flex-1 h-8 rounded text-xs font-bold border ${stop === s ? "bg-primary text-primary-foreground border-primary" : "border-border text-muted-foreground hover:text-foreground"}`}>{s === "far" ? "Far side" : "Middle"}</button>
                  ))}
                </div>
              </div>
            </div>
            <div className="flex flex-col sm:flex-row gap-2 mt-4 items-center">
              <Button className="flex-1 w-full font-bold uppercase tracking-wider" onClick={handleRun} disabled={runBacktest.isPending}>
                {runBacktest.isPending ? "Running backtest…" : <><Play className="w-4 h-4 mr-2" />Run Backtest</>}
              </Button>
              <label className="flex items-center gap-2 text-xs font-bold text-muted-foreground cursor-pointer px-2">
                <input type="checkbox" checked={longOnly} onChange={(e) => setLongOnly(e.target.checked)} className="accent-primary" />
                Long only
              </label>
            </div>
            <p className="text-[10px] text-muted-foreground mt-2">{spec.note}</p>
            {risk[0] > 2 && (
              <p className="text-[11px] text-destructive mt-2 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                {risk[0]}% risk per trade compounds fast both ways: a 10R losing run costs about {Math.round((1 - Math.pow(1 - risk[0] / 100, 10)) * 100)}% of the account.
              </p>
            )}
          </div>

          {runBacktest.isPending ? (
            <div className="rounded-lg border border-border bg-card p-12 text-center">
              <div className="inline-block w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin mb-3" />
              <p className="text-xs text-muted-foreground">Replaying the opening-range breakout over OANDA {spec.instrument} history…</p>
            </div>
          ) : result ? (
            <BacktestResults result={result} startBalance={ranBalance} />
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
              <p className="text-xs font-bold uppercase tracking-wider">{spec.title} Range Backtest History</p>
              <span className="text-[10px] text-muted-foreground ml-auto">times in {TZ_LABEL}</span>
            </div>
            <div className="overflow-auto max-h-[360px]">
              <Table>
                <TableHeader className="sticky top-0 bg-card z-10">
                  <TableRow className="hover:bg-transparent border-border">
                    {["Run Date", "Window", "Risk", "Trades", "Win %", "PF", "Max DD", "Final $", ""].map((h) => (
                      <TableHead key={h} className={`font-mono text-[10px] uppercase text-muted-foreground ${["Risk", "Trades", "Win %", "PF", "Max DD", "Final $"].includes(h) ? "text-right" : ""}`}>{h}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {reports.length === 0 ? (
                    <TableRow><TableCell colSpan={9} className="text-center py-8 text-xs text-muted-foreground">No runs yet. Results are stored automatically.</TableCell></TableRow>
                  ) : (
                    reports.map((r) => {
                      const m = r.metrics as any;
                      const start = Number(r.params?.starting_balance) || 0;
                      const profit = (m.ending_balance ?? 0) - start;
                      return (
                        <TableRow key={r._id} className="border-border/50 hover:bg-secondary/20 cursor-pointer" onClick={() => openReport(r._id)}>
                          <TableCell className="font-mono text-xs text-muted-foreground">{fmtLocal(r.saved_at)}</TableCell>
                          <TableCell className="font-mono text-[11px] text-muted-foreground">{r.params?.start_date || "?"} → {r.params?.end_date || "?"}</TableCell>
                          <TableCell className="font-mono text-xs text-right">{r.params?.risk_per_trade_pct ?? "?"}%</TableCell>
                          <TableCell className="font-mono text-xs text-right">{m.total_trades ?? 0}</TableCell>
                          <TableCell className="font-mono text-xs text-right font-bold text-primary">{(m.win_rate ?? 0).toFixed(1)}%</TableCell>
                          <TableCell className="font-mono text-xs text-right">{Number.isFinite(m.profit_factor) ? (m.profit_factor ?? 0).toFixed(2) : "∞"}</TableCell>
                          <TableCell className="font-mono text-xs text-right text-destructive">{m.max_drawdown_pct != null ? `${Number(m.max_drawdown_pct).toFixed(1)}%` : `${(m.max_drawdown_r ?? 0).toFixed(1)}R`}</TableCell>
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
      </div>
    </PageLayout>
  );
}
