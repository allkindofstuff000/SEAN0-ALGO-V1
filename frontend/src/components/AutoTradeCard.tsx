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
const PLAN_PRESETS = [5, 10, 15, 20];

/** MT5 auto trading switch + dollar risk per order for one strategy (or for My Plans: strategy="plans").
 *  The stop and target always come from the signal / plan; only the lot size follows the risk. */
export function AutoTradeCard({ strategy, symbolNote }: { strategy: string; symbolNote?: string }) {
  const isPlans = strategy === "plans";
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
    const acct = auto.placer.account_type || "unknown";
    const msg = isPlans
      ? `Turn ON auto trade for My Plans?\n\nWhen a plan triggers, the PC program places the order on your MT5 account (${acct}) right away, without the Telegram tap, with up to ${auto.risk_usd} USD risk. It then runs to its TP or SL (TP1 half-close + stop to entry as set in the plan).\n\nSafety: no orders in the gold daily break, at most 2 automatic trades open, and it rests for the day after 2 automatic losses. The PC program and MT5 must stay running.`
      : `Turn ON auto trading for ${auto.label}?\n\nEvery new signal is ordered on your MT5 account (${acct}) with ${auto.risk_usd} USD risk.`;
    if (on && !window.confirm(msg)) return;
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
            <span className="font-bold text-sm tracking-tight">{isPlans ? "Auto trade · My Plans · MT5" : "Auto trading · MT5"}</span>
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
          {auto?.enabled ? (isPlans ? "Turn auto trade OFF" : "Turn auto trading OFF") : (isPlans ? "Turn auto trade ON" : "Turn auto trading ON")}
        </Button>
      </div>

      <div className="flex items-center gap-2 flex-wrap border-t border-border/50 pt-2.5 text-[11px] text-muted-foreground">
        <Shield className="w-3.5 h-3.5" />
        {isPlans ? (
          <span className="flex-1 min-w-0 flex items-center gap-2 flex-wrap">
            <span>
              {auto?.enabled
                ? <>ON: a plan that triggers is <b>ordered automatically</b> with <b className="font-mono">{auto.risk_usd} USD</b> risk (or the plan's own risk if smaller), then runs to TP / SL. Telegram only reports it.</>
                : <>OFF: a plan that triggers sends the ✅ buttons to Telegram and waits for your tap.</>}
              {" "}Guards: no orders in the gold daily break · max 2 auto trades open · rests after 2 auto losses a day. Emergency stop: <span className="font-mono">/autotrade_off</span> in Telegram.
            </span>
            <span className="flex items-center gap-1">
              Risk:
              {PLAN_PRESETS.map((v) => (
                <Button key={v} size="sm" variant={auto?.risk_usd === v ? "default" : "outline"} disabled={!auto || busy}
                  className="h-6 px-2 text-[11px] font-mono" onClick={() => setRisk(v)}>${v}</Button>
              ))}
            </span>
          </span>
        ) : (
        <span>
          Risk is chosen in the Telegram group: tap <b className="font-mono">$5 / $10 / $20 / $40</b> or <b>Other amount</b> under each signal.
          {auto?.enabled ? <> When ON, signals are ordered at <b className="font-mono">{auto.risk_usd} USD</b> (change it with <span className="font-mono">/risk</span> in Telegram).</> : null}
          {mr ? <> Last signal{mr.signal_at ? ` (${fmtLocal(mr.signal_at)})` : ""} needed at least <b className="font-mono">{mr.usd.toFixed(2)} USD</b> (smallest lot {mr.lots} {mr.symbol}).</> : null}
        </span>
        )}
      </div>
    </div>
  );
}
