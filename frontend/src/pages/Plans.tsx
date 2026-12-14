import { useMemo, useState } from "react";
import { clsx } from "clsx";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownRight, ArrowUpRight, BookOpen, ChevronDown, ChevronRight, FileText, Search, ShieldCheck, Terminal,
} from "lucide-react";
import { OpenTrades } from "@/components/OpenTrades";
import { PageLayout } from "@/components/layout/PageLayout";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAutotrade, usePlans } from "@/hooks/use-trading-data";
import { useToast } from "@/hooks/use-toast";
import { Api, apiUrl, type PlanCondition, type PlansResponse, type TradePlan } from "@/lib/api";
import { fmtLocal, toUtcDate, TZ_LABEL } from "@/lib/tz";

// My Plans (design copied from the owner's Replit mock-up, 2026-12-14). Own analysis: trade plans we made in chat
// and set as Telegram zone alerts. The PC program watches them (mt5_autotrader zone_alerts.json), records every step
// and pushes them to /api/plans. Auto trade = the real "plans" switch (PIN needed to turn it ON or raise the risk).

const GREEN = "#0ECB81";
const RED = "#F6465D";
const ACTIVE = new Set(["WAITING", "CONFIRMED", "SIGNAL_SENT", "ORDER_PLACED"]);
const CANCELLED = new Set(["CANCELLED", "EXPIRED", "REPLACED", "MISSED", "NOT_TAKEN"]);
const RISK_OPTIONS = [5, 10, 15, 20] as const;

const STATUS: Record<string, { label: string; hint: string }> = {
  WAITING: { label: "Waiting", hint: "Watching price, the set-up has not started" },
  CONFIRMED: { label: "Set-up confirmed", hint: "First condition met, waiting for the entry trigger" },
  SIGNAL_SENT: { label: "Signal sent", hint: "Order buttons are in the Telegram group" },
  ORDER_PLACED: { label: "In trade", hint: "An order was placed from the signal" },
  WIN: { label: "Win", hint: "Closed in profit" },
  LOSS: { label: "Loss", hint: "Closed at a loss" },
  BREAKEVEN: { label: "Breakeven", hint: "Closed flat" },
  CANCELLED: { label: "Cancelled", hint: "The plan became invalid before entry" },
  EXPIRED: { label: "Expired", hint: "Never triggered before its end time" },
  MISSED: { label: "Missed", hint: "Signal sent, but no order before the buttons expired" },
  REPLACED: { label: "Replaced", hint: "Another plan of the same group fired first" },
  NOT_TAKEN: { label: "Drawn only", hint: "Drawn on the chart, never set as an alert" },
};
const statusOf = (s: string) => STATUS[s] ?? { label: s, hint: "" };

function statusStyles(status: string) {
  switch (status) {
    case "WIN":
      return "text-[#0ECB81] bg-[#0ECB81]/10 border-[#0ECB81]/25";
    case "LOSS":
      return "text-[#F6465D] bg-[#F6465D]/10 border-[#F6465D]/25";
    case "BREAKEVEN":
      return "text-slate-300 bg-slate-500/10 border-slate-500/25";
    case "MISSED":
    case "CONFIRMED":
    case "SIGNAL_SENT":
    case "ORDER_PLACED":
      return "text-[#F7A600] bg-[#F7A600]/10 border-[#F7A600]/25";
    default:
      return "text-muted-foreground bg-white/[0.03] border-white/[0.08]";
  }
}

const num = (v?: number | null) => (v == null ? "—" : v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const money = (v: number) => (v > 0 ? `+$${v.toFixed(2)}` : v < 0 ? `-$${Math.abs(v).toFixed(2)}` : "$0.00");
const pnlTone = (v: number) => (v > 0 ? "text-[#0ECB81]" : v < 0 ? "text-[#F6465D]" : "text-slate-300");

function condText(c?: PlanCondition) {
  if (!c) return "";
  const [k, v] = Object.entries(c)[0] ?? [];
  const words: Record<string, string> = {
    close_above: "5M candle closes above",
    close_below: "5M candle closes below",
    touch_above: "price reaches",
    touch_below: "price drops to",
    h1_close_above: "1H candle closes above",
    h1_close_below: "1H candle closes below",
  };
  return `${words[k] ?? k} ${num(v)}`;
}

/** The price the plan enters at: the signal price, else the explicit entry, else the fire level, else the zone edge. */
function entryOf(p: TradePlan) {
  const L = p.levels || {};
  if (p.signal?.price) return p.signal.price;
  if (L.entry != null) return L.entry;
  const fire = p.conditions?.fire ? Object.values(p.conditions.fire)[0] : undefined;
  if (fire != null) return fire;
  if (p.direction === "SELL") return L.zone_low ?? L.zone_high;
  return L.zone_high ?? L.zone_low;
}

function rr(p: TradePlan) {
  const e = entryOf(p);
  const { stop_loss: sl, take_profit: tp } = p.levels || {};
  if (e == null || sl == null || tp == null) return null;
  const risk = Math.abs(e - sl);
  return risk > 0 ? Math.abs(tp - e) / risk : null;
}

function triggerLine(p: TradePlan) {
  const c = p.conditions || {};
  const parts: string[] = [];
  if (c.arm) parts.push(`1) ${condText(c.arm)}`);
  if (c.fire) parts.push(`${c.arm ? "2) " : ""}${condText(c.fire)} → signal`);
  if (!c.fire && p.levels?.zone_low != null) {
    parts.push(`price ${p.direction === "SELL" ? "rises to" : "falls to"} ${num(p.direction === "SELL" ? p.levels.zone_low : p.levels.zone_high)} → signal`);
  }
  return parts.join("   ");
}

function cancelLine(p: TradePlan) {
  const c = p.conditions || {};
  const voids: any = c.void;
  const parts = (Array.isArray(voids) ? voids : voids ? [voids] : []).map(condText);
  if (c.cancel_price != null) parts.push(`price reaches ${num(c.cancel_price)} first`);
  return parts.join(" · ");
}

function rulesLine(p: TradePlan) {
  const s = p.settings || {};
  const parts: string[] = [];
  if (s.min_rr_live != null && s.min_rr_live < 0.5) parts.push("no reward:risk check (sells on touch)");
  else parts.push(`min reward:risk 1:${s.min_rr_live ?? 1.2} at the live price`);
  if (s.max_entry_slip) parts.push(`max ${num(s.max_entry_slip)} points from the planned entry`);
  else parts.push("no chasing far from the planned entry");
  if (s.max_spread) parts.push(`spread under ${num(s.max_spread)}`);
  if (s.tp1_close_pct || s.be_at_tp1)
    parts.push(`at TP1: ${[s.tp1_close_pct ? `close ${s.tp1_close_pct}%` : "", s.be_at_tp1 ? "stop to entry" : ""].filter(Boolean).join(" + ")} (automatic)`);
  if (s.valid_from_utc) parts.push(`starts ${fmtLocal(s.valid_from_utc)}`);
  if (s.paused) parts.push("PAUSED");
  return parts.join(" · ");
}

/** "PLACED: SELL 0.02 XAUUSDm @ 3627.68 · SL 3638.0 · TP 3539.24 · risk 21.15 USD · ticket 993995902" → parts. */
function parseExec(t?: string | null) {
  if (!t) return null;
  const m = t.match(/\b(BUY|SELL)\s+([\d.]+)\s+(\S+)\s+@\s+([\d.]+)/);
  const g = (re: RegExp) => t.match(re)?.[1];
  const failed = /\b(FAIL|FAILED|ERROR|REJECT|REJECTED|SKIP|SKIPPED)\b/i.test(t);
  if (!m) return { raw: t, failed };
  return {
    raw: t, failed, side: m[1], lots: m[2], symbol: m[3], price: Number(m[4]),
    sl: g(/\bSL\s+([\d.]+)/), tp: g(/\bTP\s+([\d.]+)/), risk: g(/\brisk\s+([\d.]+)/i), ticket: g(/ticket\s+#?(\d+)/i),
  };
}

const L1 = "text-[10px] uppercase tracking-wider text-muted-foreground";

function Note({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <p className="text-muted-foreground leading-relaxed">
      <span className="text-foreground/90 font-medium">{label}:</span> {children}
    </p>
  );
}

function PlanRow({ p, defaultOpen }: { p: TradePlan; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(!!defaultOpen);
  const st = statusOf(p.status);
  const L = p.levels || {};
  const entry = entryOf(p);
  const r = rr(p);
  const zone = L.zone_low != null && L.zone_high != null ? `${num(L.zone_low)} – ${num(L.zone_high)}` : null;
  const real = p.result?.pnl != null && !p.result.hypothetical ? p.result.pnl : null;
  const rMult = real != null && p.order?.risk_usd ? real / p.order.risk_usd : null;
  const dist = ACTIVE.has(p.status) && p.last_price != null && entry != null ? p.last_price - entry : null;
  const auto = !!(p.order?.auto || p.signal?.auto);

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full text-left px-4 py-2.5 hover:bg-white/[0.025] transition-colors grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-3 items-center"
      >
        <div className="md:col-span-5 flex items-center gap-2.5 min-w-0">
          {open ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />}
          <span
            className={clsx(
              "inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border shrink-0",
              p.direction === "SELL" ? "text-[#F6465D] bg-[#F6465D]/10 border-[#F6465D]/25" : "text-[#0ECB81] bg-[#0ECB81]/10 border-[#0ECB81]/25",
            )}
          >
            {p.direction === "SELL" ? <ArrowDownRight className="h-3 w-3" /> : <ArrowUpRight className="h-3 w-3" />}
            {p.direction}
          </span>
          <span className="text-xs font-medium text-foreground truncate" title={p.name}>{p.name}</span>
          {auto && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.05] text-muted-foreground shrink-0" title="Ordered automatically (My Plans auto trade ON)">
              AUTO
            </span>
          )}
        </div>
        <div className="md:col-span-2 text-xs font-mono tabular-nums text-muted-foreground pl-6 md:pl-0">{fmtLocal(p.created_utc)}</div>
        <div className="md:col-span-2 text-left md:text-right text-[11px] font-mono tabular-nums text-muted-foreground pl-6 md:pl-0">
          <span className="text-foreground">{num(entry)}</span>
          <span className="text-white/20 mx-1">/</span>
          <span>{num(L.stop_loss)}</span>
        </div>
        <div className="md:col-span-1 text-left md:text-right font-mono tabular-nums text-xs pl-6 md:pl-0">
          {real != null ? <span className={clsx("font-semibold", pnlTone(real))}>{money(real)}</span> : <span className="text-muted-foreground/50">—</span>}
        </div>
        <div className="md:col-span-2 flex items-center justify-start md:justify-end gap-2 pl-6 md:pl-0">
          {p.journal?.url && (
            <span title="Trade journal (PDF) available" className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
              <BookOpen className="h-3 w-3" />
            </span>
          )}
          <span className={clsx("px-2 py-0.5 rounded text-[10px] font-mono font-medium border", statusStyles(p.status))} title={st.hint}>
            {st.label}
          </span>
        </div>
      </button>

      {open && (
        <div className="px-4 md:px-10 py-3 bg-black/25 border-t border-white/[0.05] grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div className="space-y-1.5">
            <div className={L1}>Plan Levels ({p.symbol})</div>
            <div className="font-mono tabular-nums text-foreground flex flex-wrap gap-x-3 gap-y-1">
              {zone && <span>Zone {zone}</span>}
              <span>{p.signal ? "Signal" : "Entry"} {num(entry)}</span>
              <span className="text-[#F6465D]">SL {num(L.stop_loss)}</span>
              {L.tp1 != null && <span className="text-[#0ECB81]">TP1 {num(L.tp1)}</span>}
              <span className="text-[#0ECB81]">TP {num(L.take_profit)}</span>
              {r != null && <span className="text-muted-foreground">RR 1:{r.toFixed(1)}</span>}
              {rMult != null && <span className="text-muted-foreground">({rMult > 0 ? "+" : ""}{rMult.toFixed(2)}R)</span>}
            </div>
            <p className="text-muted-foreground leading-relaxed">
              Risk {p.risk_usd != null ? `$${p.risk_usd} per order` : "not set as an alert"}
              {p.expires_utc ? <> · ends {fmtLocal(p.expires_utc)}</> : null}
              {dist != null && p.last_price != null ? <> · price {num(p.last_price)} ({dist > 0 ? "+" : ""}{num(dist)} from entry)</> : null}
            </p>
          </div>

          <div className="space-y-1.5">
            <div className={L1}>Execution Notes</div>
            {(p.status_text || p.result) && (
              <p className={clsx("leading-relaxed", p.status === "WIN" ? "text-[#0ECB81]" : p.status === "LOSS" ? "text-[#F6465D]" : "text-foreground/90")}>
                <span className="font-medium">{st.label}:</span> {p.status_text || p.result?.how || "—"}
                {p.result?.hypothetical && <span className="text-muted-foreground"> (what would have happened, no money involved)</span>}
              </p>
            )}
            {p.order?.text && <p className="font-mono text-[11px] text-muted-foreground leading-relaxed break-words">{p.order.text}</p>}
            {triggerLine(p) && <Note label="Trigger">{triggerLine(p)}</Note>}
            {cancelLine(p) && <Note label="Cancelled if">{cancelLine(p)}</Note>}
            {rulesLine(p) && <Note label="Safety rules">{rulesLine(p)}</Note>}
          </div>

          <div className="space-y-1.5">
            <div className={clsx(L1, "flex items-center gap-1.5")}>
              <BookOpen className="h-3 w-3" />
              Trade Journal
            </div>
            {p.journal?.url ? (
              <a
                href={apiUrl(p.journal.url)}
                target="_blank"
                rel="noopener"
                className={clsx(
                  "inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-[11px] font-medium transition-colors",
                  p.status === "LOSS"
                    ? "text-[#F6465D] bg-[#F6465D]/10 border-[#F6465D]/25 hover:bg-[#F6465D]/15"
                    : "text-[#F7A600] bg-[#F7A600]/10 border-[#F7A600]/25 hover:bg-[#F7A600]/15",
                )}
              >
                <FileText className="h-3.5 w-3.5" />
                {p.status === "LOSS" ? "Loss journal (PDF): why it lost + lessons" : "Trade journal (PDF)"}
              </a>
            ) : (
              <p className="text-foreground/90 leading-relaxed">No post-trade journal recorded for this plan.</p>
            )}
            {p.journal_notes && <p className="text-muted-foreground leading-relaxed whitespace-pre-line">{p.journal_notes}</p>}
          </div>

          {(p.analysis || p.note) && (
            <div className="md:col-span-3 space-y-1 border-t border-white/[0.05] pt-3">
              <div className={L1}>Analysis</div>
              <p className="text-foreground/90 leading-relaxed whitespace-pre-line">{p.analysis || p.note}</p>
            </div>
          )}

          {!!p.events?.length && (
            <div className="md:col-span-3 space-y-1 border-t border-white/[0.05] pt-3">
              <div className={L1}>Timeline ({TZ_LABEL})</div>
              <ol className="space-y-1">
                {p.events.map((e, i) => (
                  <li key={i} className="flex gap-3 text-[11px]">
                    <span className="font-mono tabular-nums text-muted-foreground shrink-0">{fmtLocal(e.t)}</span>
                    <span className="text-foreground/90">{e.text}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type Ask = { kind: "on" | "off" | "risk"; risk?: number };

/** The real My Plans auto trade switch (/api/autotrade/plans): ON and a higher risk need the owner's PIN. */
function AutoTradeStrip() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data: auto } = useAutotrade("plans");
  const [ask, setAsk] = useState<Ask | null>(null);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const p = auto?.placer;
  const exec = parseExec(auto?.last_action);
  const needsPin = !!ask && ask.kind !== "off";
  const acct = [p?.account_type, p?.server].filter(Boolean).join(" · ") || "your MT5 account";

  const save = async (body: { enabled?: boolean; risk_usd?: number }, pinVal: string | undefined, done: string) => {
    setBusy(true);
    try {
      await Api.setAutotrade("plans", { ...body, pin: pinVal });
      toast({ title: done });
    } catch (e: any) {
      toast({ title: "Not changed", description: String(e.message || e), variant: "destructive" });
    } finally {
      setBusy(false);
      setPin("");
      qc.invalidateQueries({ queryKey: ["autotrade", "plans"] });
    }
  };

  const open = (a: Ask) => {
    setPin("");
    setAsk(a);
  };
  const onRisk = (v: number) => {
    if (!auto || busy || v === auto.risk_usd) return;
    if (v > auto.risk_usd) open({ kind: "risk", risk: v });
    else save({ risk_usd: v }, undefined, `My Plans: risk set to $${v} per order`);
  };
  const confirm = () => {
    if (!ask || (needsPin && !pin.trim())) return;
    const a = ask;
    setAsk(null);
    if (a.kind === "risk" && a.risk != null) save({ risk_usd: a.risk }, pin.trim(), `My Plans: risk set to $${a.risk} per order`);
    else save({ enabled: a.kind === "on" }, a.kind === "on" ? pin.trim() : undefined, `My Plans: auto trade ${a.kind === "on" ? "ON" : "OFF"}`);
  };

  return (
    <section className="rounded-lg bg-[#131722] border border-white/[0.08] overflow-hidden">
      <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <Switch
            checked={!!auto?.enabled}
            disabled={!auto || busy}
            onCheckedChange={() => auto && open({ kind: auto.enabled ? "off" : "on" })}
            aria-label="Turn My Plans auto trade on or off"
            className="data-[state=checked]:bg-[#0ECB81] data-[state=unchecked]:bg-white/15"
          />
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-foreground">MT5 Auto Trade</span>
            <span
              className={clsx(
                "text-[10px] font-mono font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded border",
                auto?.enabled ? "text-[#0ECB81] bg-[#0ECB81]/10 border-[#0ECB81]/25" : "text-muted-foreground bg-white/[0.04] border-white/[0.08]",
              )}
            >
              {!auto ? "…" : auto.enabled ? "ACTIVE" : "PAUSED"}
            </span>
            {p?.algo_button === false && (
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border text-[#F6465D] bg-[#F6465D]/10 border-[#F6465D]/25" title="Turn on the Algo Trading button in MT5, or no order can be placed">
                MT5 ALGO BUTTON OFF
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Risk / Trade</span>
          <div className="inline-flex items-center p-0.5 rounded-md bg-background border border-white/[0.08]">
            {RISK_OPTIONS.map((amount) => {
              const selected = auto?.risk_usd === amount;
              return (
                <button
                  key={amount}
                  type="button"
                  disabled={!auto || busy}
                  onClick={() => onRisk(amount)}
                  title={auto && amount > auto.risk_usd ? "Higher risk needs your PIN" : undefined}
                  className={clsx(
                    "px-2.5 py-1 text-xs font-mono tabular-nums rounded transition-colors",
                    selected ? "bg-white/[0.12] text-foreground font-semibold" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  ${amount}
                </button>
              );
            })}
          </div>
          {auto && !RISK_OPTIONS.includes(auto.risk_usd as (typeof RISK_OPTIONS)[number]) && (
            <span className="text-[11px] font-mono text-foreground" title="Risk set outside the buttons">${auto.risk_usd}</span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs text-muted-foreground hover:text-foreground bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.08] transition-colors"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-[#0ECB81]" />
                <span>Guards: 2 max · 2 loss stop</span>
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 bg-[#161B26] border-white/[0.1] text-xs space-y-2.5 p-3.5">
              <div className="font-semibold text-foreground flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-[#0ECB81]" />
                Active Execution Guards
              </div>
              <p className="text-muted-foreground leading-relaxed">
                {auto?.enabled
                  ? <>ON: a plan that triggers is ordered automatically with ${auto.risk_usd} USD risk (or the plan's own risk if smaller), then runs to TP / SL. Telegram only reports it.</>
                  : <>OFF: a plan that triggers sends the ✅ buttons to Telegram and waits for your tap.</>}
              </p>
              <ul className="space-y-1.5 text-muted-foreground border-t border-white/[0.07] pt-2">
                <li>• No orders during the gold daily break</li>
                <li>• Max 2 auto trades open at the same time</li>
                <li>• Rests for the day after 2 auto losses</li>
                <li>• A plan with "auto": false keeps the Telegram buttons</li>
                <li>
                  • Emergency stop: <span className="font-mono text-foreground">/autotrade_off</span> in Telegram
                </li>
              </ul>
            </PopoverContent>
          </Popover>
        </div>
      </div>

      <div className="px-4 py-2 bg-black/25 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-muted-foreground">
        <div className="flex items-center gap-2 min-w-0">
          <Terminal className="h-3.5 w-3.5 text-muted-foreground/70 shrink-0" />
          <span className="uppercase text-[10px] tracking-wider text-muted-foreground/70 shrink-0">Last Execution</span>
          {!exec ? (
            <span>{auto ? "No automatic order yet." : "Loading…"}</span>
          ) : exec.side ? (
            <span className="flex items-center gap-2 min-w-0" title={exec.raw}>
              <span className={clsx("font-semibold", exec.failed ? "text-[#F6465D]" : exec.side === "SELL" ? "text-[#F6465D]" : "text-[#0ECB81]")}>
                {exec.failed ? "FAILED " : ""}{exec.side} {exec.lots} {exec.symbol}
              </span>
              <span className="text-foreground">@ {num(exec.price)}</span>
              {exec.sl && <><span className="hidden sm:inline text-white/20">·</span><span className="hidden sm:inline">SL {num(Number(exec.sl))}</span></>}
              {exec.tp && <><span className="hidden sm:inline text-white/20">·</span><span className="hidden sm:inline">TP {num(Number(exec.tp))}</span></>}
              {exec.risk && <><span className="hidden md:inline text-white/20">·</span><span className="hidden md:inline">Risk ${Number(exec.risk).toFixed(2)}</span></>}
            </span>
          ) : (
            <span className={clsx("truncate", exec.failed && "text-[#F6465D]")} title={exec.raw}>{exec.raw}</span>
          )}
        </div>
        {exec?.ticket && <span className="text-muted-foreground/60">Ticket #{exec.ticket}</span>}
      </div>

      <AlertDialog open={!!ask} onOpenChange={(o) => { if (!o) setAsk(null); }}>
        <AlertDialogContent className="bg-[#161B26] border-white/[0.1]">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-base">
              {ask?.kind === "off" ? "Pause MT5 Auto Trade?" : ask?.kind === "on" ? "Enable MT5 Auto Trade?" : `Raise the risk to $${ask?.risk} per trade?`}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-xs text-muted-foreground leading-relaxed">
              {ask?.kind === "off"
                ? "New triggered plans will send the ✅ buttons to Telegram and wait for your tap. No automatic orders."
                : ask?.kind === "on"
                  ? `Triggered plans will place real orders on ${acct} right away, without the Telegram tap, with up to $${auto?.risk_usd} risk per trade (or the plan's own risk if smaller). They then run to TP or SL (TP1 half-close + stop to entry as set in the plan). Safety: no orders in the gold daily break, at most 2 automatic trades open, rests for the day after 2 automatic losses. The PC program and MT5 must stay running.`
                  : `Automatic plan orders will risk up to $${ask?.risk} instead of $${auto?.risk_usd} (or the plan's own risk if smaller).`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {needsPin && (
            <label className="block space-y-1.5">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Your auto trading PIN</span>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="off"
                autoFocus
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); confirm(); } }}
                className="w-full h-9 px-3 rounded-md bg-[#131722] border border-white/[0.08] text-sm font-mono text-foreground focus:outline-none focus:border-white/25"
              />
            </label>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel className="bg-transparent border-white/[0.1] text-xs">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirm}
              disabled={needsPin && !pin.trim()}
              className={clsx(
                "text-xs font-semibold",
                ask?.kind === "off" ? "bg-[#F6465D] hover:bg-[#F6465D]/90 text-white" : "bg-[#0ECB81] hover:bg-[#0ECB81]/90 text-black",
              )}
            >
              {ask?.kind === "off" ? "Turn Auto Trade OFF" : ask?.kind === "on" ? "Turn Auto Trade ON" : `Set risk to $${ask?.risk}`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function StatusPill({ placer, loading }: { placer?: PlansResponse["placer"]; loading: boolean }) {
  if (loading || !placer) {
    return (
      <div className="flex items-center gap-2 px-3 py-1.5 rounded-md bg-white/[0.03] border border-white/[0.08] text-xs font-mono text-muted-foreground">
        Checking the PC program…
      </div>
    );
  }
  const cur = placer.currency === "USD" || !placer.currency ? "$" : "";
  return (
    <div className="flex items-center gap-2 px-3 py-1.5 rounded-md bg-white/[0.03] border border-white/[0.08] text-xs font-mono tabular-nums">
      <span className={clsx("h-2 w-2 rounded-full", placer.online ? "bg-[#0ECB81]" : "bg-[#F6465D]")} />
      <span className={clsx("font-medium", placer.online ? "text-[#0ECB81]" : "text-[#F6465D]")}>{placer.online ? "MT5 ONLINE" : "MT5 OFFLINE"}</span>
      {placer.online ? (
        <>
          {placer.server && <><span className="text-white/20">·</span><span className="text-muted-foreground">{placer.server}</span></>}
          {placer.balance != null && (
            <>
              <span className="text-white/20">·</span>
              <span className="text-foreground font-semibold">{cur}{placer.balance.toFixed(2)}{cur ? "" : ` ${placer.currency}`}</span>
            </>
          )}
        </>
      ) : (
        <>
          <span className="text-white/20">·</span>
          <span className="text-muted-foreground">
            plans not watched{placer.age_s != null ? ` · last seen ${Math.round(placer.age_s / 60)} min ago` : ""}
          </span>
        </>
      )}
    </div>
  );
}

type HistoryTab = "all" | "traded" | "cancelled";

export default function Plans() {
  const { data, isLoading, error } = usePlans();
  const [historyTab, setHistoryTab] = useState<HistoryTab>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const serverNow = toUtcDate(data?.server_time)?.getTime() ?? Date.now();

  // A plan past its end time while the PC was off is shown as expired, not active.
  const plans = useMemo(
    () =>
      (data?.plans ?? []).map((p) => {
        const end = toUtcDate(p.expires_utc)?.getTime();
        return (p.status === "WAITING" || p.status === "CONFIRMED") && end && end < serverNow
          ? { ...p, status: "EXPIRED", status_text: "Ended while the PC program was not updating it." }
          : p;
      }),
    [data, serverNow],
  );
  const active = plans.filter((p) => ACTIVE.has(p.status));
  const past = plans.filter((p) => !ACTIVE.has(p.status));

  const k = useMemo(() => {
    const c = { signals: 0, traded: 0, win: 0, loss: 0, be: 0, cancelled: 0, net: 0 };
    for (const p of plans) {
      if (p.signal) c.signals++;
      if (p.order) c.traded++;
      if (p.status === "WIN") c.win++;
      if (p.status === "LOSS") c.loss++;
      if (p.status === "BREAKEVEN") c.be++;
      if (CANCELLED.has(p.status)) c.cancelled++;
      if (p.order && p.result?.pnl != null && !p.result.hypothetical) c.net += p.result.pnl;
    }
    return c;
  }, [plans]);
  const winRate = k.win + k.loss ? (k.win / (k.win + k.loss)) * 100 : null;

  const tabs = [
    { id: "all" as const, label: "All", count: past.length },
    { id: "traded" as const, label: "Traded", count: past.filter((p) => !!p.order).length },
    { id: "cancelled" as const, label: "Cancelled / Expired", count: past.filter((p) => CANCELLED.has(p.status)).length },
  ];
  const q = searchQuery.trim().toLowerCase();
  const filteredHistory = past.filter((p) => {
    if (historyTab === "traded" && !p.order) return false;
    if (historyTab === "cancelled" && !CANCELLED.has(p.status)) return false;
    if (!q) return true;
    return [p.name, p.symbol, p.strategy ?? "", p.direction, statusOf(p.status).label].some((s) => s.toLowerCase().includes(q));
  });

  const KPI = "px-4 py-3";
  const KL = "text-[10px] uppercase tracking-wider text-muted-foreground font-medium";
  const KV = "mt-1 text-lg font-mono font-semibold tabular-nums";

  return (
    <PageLayout>
      <div className="max-w-[1440px] w-full mx-auto px-4 md:px-6 py-5 space-y-5">
        {/* Page header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-foreground">My Plans</h1>
            <p className="text-xs text-muted-foreground mt-0.5">Trade plans, Telegram alerts, and MT5 execution outcomes.</p>
          </div>
          <div className="flex items-center gap-2.5 self-start sm:self-auto">
            <StatusPill placer={data?.placer} loading={isLoading} />
          </div>
        </div>

        {/* 1. Auto trade strip */}
        <AutoTradeStrip />

        {/* 2. KPI strip */}
        <section className="rounded-lg bg-[#131722] border border-white/[0.08] grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-white/[0.07]">
          <div className={KPI}>
            <div className={KL}>Active Plans</div>
            <div className={clsx(KV, "text-foreground")}>{active.length}</div>
          </div>
          <div className={KPI}>
            <div className={KL}>Signals Sent</div>
            <div className={clsx(KV, "text-foreground")}>{k.signals}</div>
          </div>
          <div className={KPI}>
            <div className={KL}>Traded</div>
            <div className={clsx(KV, "text-foreground")}>{k.traded}</div>
          </div>
          <div className={KPI}>
            <div className={KL}>Win Rate</div>
            <div className="mt-1 flex items-baseline gap-2" title={k.be ? `${k.be} breakeven not counted` : undefined}>
              <span className={clsx("text-lg font-mono font-semibold tabular-nums", winRate == null ? "text-muted-foreground" : winRate >= 50 ? "text-[#0ECB81]" : "text-[#F6465D]")}>
                {winRate == null ? "—" : `${winRate.toFixed(1)}%`}
              </span>
              <span className="text-[11px] font-mono text-muted-foreground">{k.win}W / {k.loss}L</span>
            </div>
          </div>
          <div className={KPI}>
            <div className={KL}>Net Realized</div>
            <div className={clsx(KV, pnlTone(k.net))}>{money(k.net)}</div>
          </div>
          <div className={KPI}>
            <div className={KL}>Cancelled / Exp</div>
            <div className={clsx(KV, "text-muted-foreground")}>{k.cancelled}</div>
          </div>
        </section>

        {/* 3. Open trades + running strategy signals */}
        <OpenTrades />

        {/* 4. Active plans */}
        {error && (
          <div className="rounded-lg bg-[#F6465D]/10 border border-[#F6465D]/25 px-4 py-2.5 text-xs text-[#F6465D]">
            Could not load plans: {String((error as Error).message)}
          </div>
        )}
        {active.length === 0 ? (
          <section className="rounded-lg bg-[#131722]/60 border border-dashed border-white/[0.09] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-semibold uppercase tracking-wider text-[11px] text-muted-foreground">Active Plans ({isLoading ? "…" : 0})</span>
              <span className="text-white/20">·</span>
              <span className="text-muted-foreground">
                {isLoading ? "Loading…" : "No active trade plan queued. New Telegram alert plans appear here automatically."}
              </span>
            </div>
          </section>
        ) : (
          <section className="space-y-2.5">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Active Plans ({active.length})</h2>
            <div className="rounded-lg bg-[#131722] border border-[#F7A600]/25 overflow-hidden divide-y divide-white/[0.06]">
              {active.map((p) => <PlanRow key={p.id} p={p} defaultOpen />)}
            </div>
          </section>
        )}

        {/* 5. Plan history */}
        <section className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/[0.08] pb-2">
            <div className="flex items-center gap-5">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Plan History</h2>
              <div className="flex items-center gap-1">
                {tabs.map((tab) => {
                  const on = historyTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setHistoryTab(tab.id)}
                      className={clsx("px-2.5 py-1 text-xs font-medium transition-colors relative", on ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
                    >
                      <span>{tab.label}</span>
                      <span className="ml-1.5 font-mono text-[10px] text-muted-foreground/80">{tab.count}</span>
                      {on && <span className="absolute left-2 right-2 -bottom-[9px] h-[2px] bg-[#F7A600] rounded-full" />}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="relative w-full sm:w-60">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter symbol, setup, status..."
                className="w-full h-8 pl-8 pr-3 rounded-md bg-[#131722] border border-white/[0.08] text-xs text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:border-white/25"
              />
            </div>
          </div>

          <div className="rounded-lg bg-[#131722] border border-white/[0.08] overflow-hidden">
            <div className="hidden md:grid grid-cols-12 gap-3 px-4 py-2 text-[10px] font-medium uppercase tracking-wider text-muted-foreground border-b border-white/[0.07] bg-black/20">
              <div className="col-span-5">Setup &amp; Instrument</div>
              <div className="col-span-2">Date</div>
              <div className="col-span-2 text-right">Entry / SL</div>
              <div className="col-span-1 text-right">Result</div>
              <div className="col-span-2 text-right">Status</div>
            </div>
            <div className="divide-y divide-white/[0.06]">
              {filteredHistory.map((p) => <PlanRow key={p.id} p={p} />)}
              {!isLoading && filteredHistory.length === 0 && (
                <div className="px-4 py-8 text-center text-xs text-muted-foreground">
                  {past.length ? "No plan history matches your current filter." : "No plan history yet."}
                </div>
              )}
              {isLoading && <div className="px-4 py-8 text-center text-xs text-muted-foreground">Loading…</div>}
            </div>
          </div>
        </section>
      </div>
    </PageLayout>
  );
}
