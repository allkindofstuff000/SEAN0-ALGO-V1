import { PageLayout } from "@/components/layout/PageLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useBotControl, useBotStatus, useLiveSignals } from "@/hooks/use-trading-data";
import { Fragment, useState } from "react";
import { AlertTriangle, Crosshair, Power, Send } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { SignalDetail } from "@/components/SignalDetail";
import type { LiveSignal } from "@/lib/api";
import { fmtLocal, TZ_LABEL } from "@/lib/tz";

// Gold SMC sweep alerts, tracked since 2026-12-10 (strategy tag "smc-gold"). Alerts + WIN/LOSS record only:
// the MT5 auto trader ignores this tag, so nothing on this page can place an order.
const TAG = "smc-gold";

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

  return (
    <PageLayout>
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
      </div>
    </PageLayout>
  );
}
