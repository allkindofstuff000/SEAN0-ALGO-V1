import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Power, Shield } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAutotrade } from "@/hooks/use-trading-data";
import { useToast } from "@/hooks/use-toast";
import { Api } from "@/lib/api";
import { fmtLocal } from "@/lib/tz";

const PRESETS = [10, 20, 30, 40];

/** MT5 auto trading switch + dollar risk per order for one strategy.
 *  The stop and target always come from the signal; only the lot size follows the risk. */
export function AutoTradeCard({ strategy, symbolNote }: { strategy: string; symbolNote?: string }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data: auto } = useAutotrade(strategy);
  const [busy, setBusy] = useState(false);
  const [custom, setCustom] = useState("");

  useEffect(() => {
    if (auto) setCustom(PRESETS.includes(auto.risk_usd) ? "" : String(auto.risk_usd));
  }, [auto?.risk_usd]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (body: { enabled?: boolean; risk_usd?: number }, needsPin: boolean, done: string) => {
    let pin: string | undefined;
    if (needsPin) {
      const p = window.prompt("Enter your auto trading PIN:");
      if (!p) return;
      pin = p;
    }
    setBusy(true);
    try {
      await Api.setAutotrade(strategy, { ...body, pin });
      toast({ title: done });
    } catch (e: any) {
      toast({ title: "Not changed", description: String(e.message || e), variant: "destructive" });
    } finally {
      setBusy(false);
      qc.invalidateQueries({ queryKey: ["autotrade", strategy] });
    }
  };

  const toggle = () => {
    if (!auto) return;
    const on = !auto.enabled;
    if (on && !window.confirm(`Turn ON auto trading for ${auto.label}?\n\nEvery new signal is ordered on your MT5 account (${auto.placer.account_type || "unknown"}) with ${auto.risk_usd} USD risk.`)) return;
    save({ enabled: on }, on, `${auto.label}: auto trading ${on ? "ON" : "OFF"}`);
  };

  const setRisk = (v: number) => {
    if (!auto) return;
    if (!Number.isFinite(v) || v < 1 || v > 500) {
      toast({ title: "Risk not changed", description: "Enter an amount between 1 and 500 USD.", variant: "destructive" });
      return;
    }
    if (v === auto.risk_usd) {
      toast({ title: `Risk is already ${v} USD` });
      return;
    }
    save({ risk_usd: v }, v > auto.risk_usd, `${auto.label}: risk set to ${v} USD per order`);
  };

  const p = auto?.placer;
  const mr = auto?.min_risk;
  const belowMin = !!(auto && mr && mr.usd > auto.risk_usd * 1.25);
  return (
    <div className="mx-4 mt-2 rounded-lg border border-border bg-card px-5 py-3 shrink-0 space-y-2.5">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Power className="w-4 h-4 text-primary" />
            <span className="font-bold text-sm tracking-tight">Auto trading · MT5</span>
            {auto?.enabled ? (
              <Badge className="bg-accent/20 text-accent border-accent/40 text-[10px] font-bold px-2">ON</Badge>
            ) : (
              <Badge variant="outline" className="text-[10px] font-bold px-2 text-muted-foreground">OFF</Badge>
            )}
            {symbolNote && <span className="text-[10px] text-destructive font-bold">{symbolNote}</span>}
          </div>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            {!auto ? "Loading…" : p?.online ? (
              <>PC program online · {p.account_type || "?"}{p.server ? ` · ${p.server}` : ""} · balance {p.balance != null ? `${p.balance.toFixed(2)} ${p.currency || ""}` : "?"}{p.algo_button === false ? " · MT5 Algo Trading button is OFF" : ""}</>
            ) : (
              <span className="text-destructive">PC program offline{p?.age_s != null ? ` (last seen ${Math.round(p.age_s / 60)} min ago)` : ""} · no orders are placed until it runs</span>
            )}
          </p>
          {auto?.last_action && <p className="text-[10px] font-mono text-muted-foreground mt-0.5 truncate">Last: {auto.last_action}</p>}
        </div>
        <Button size="sm" disabled={!auto || busy} onClick={toggle}
          className={auto?.enabled ? "bg-destructive hover:bg-destructive/90 text-destructive-foreground font-bold" : "bg-accent hover:bg-accent/90 text-accent-foreground font-bold"}>
          <Power className="w-3.5 h-3.5 mr-1.5" />
          {auto?.enabled ? "Turn auto trading OFF" : "Turn auto trading ON"}
        </Button>
      </div>

      <div className="flex items-center gap-2 flex-wrap border-t border-border/50 pt-2.5">
        <Shield className="w-3.5 h-3.5 text-muted-foreground" />
        <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mr-1">Risk per order</span>
        {PRESETS.map((v) => (
          <button key={v} disabled={busy || !auto} onClick={() => setRisk(v)}
            className={`h-7 px-3 rounded text-xs font-bold border font-mono ${auto?.risk_usd === v ? "bg-primary text-primary-foreground border-primary" : "border-border text-muted-foreground hover:text-foreground"}`}>
            ${v}
          </button>
        ))}
        <div className="flex items-center gap-1">
          <Input value={custom} onChange={(e) => setCustom(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="other"
            className={`h-7 w-20 text-xs font-mono bg-background ${auto && !PRESETS.includes(auto.risk_usd) ? "border-primary" : ""}`} />
          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={busy || !custom} onClick={() => setRisk(Number(custom))}>Set</Button>
        </div>
        <span className="text-[10px] text-muted-foreground">Stop and target stay as in the signal · lot size changes with the risk · raising risk asks for the PIN</span>
      </div>

      {mr && (
        <div className={`text-[11px] rounded px-2.5 py-1.5 border ${belowMin ? "border-destructive/50 bg-destructive/10 text-destructive" : "border-border/50 text-muted-foreground"}`}>
          {belowMin ? "⚠️ " : ""}Last signal{mr.signal_at ? ` (${fmtLocal(mr.signal_at)})` : ""} needed at least <b className="font-mono">{mr.usd.toFixed(2)} USD</b> risk (smallest lot {mr.lots} {mr.symbol}).
          {belowMin ? ` Your risk of ${auto?.risk_usd} USD is below that, so signals like it will not be ordered. Raise the risk or use the "Order smallest lot" button in Telegram.` : ""}
        </div>
      )}
    </div>
  );
}
