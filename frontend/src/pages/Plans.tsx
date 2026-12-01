import { useMemo, useState } from "react";
import { clsx } from "clsx";
import { ChevronDown, ChevronRight, Crosshair, FileText, Radio } from "lucide-react";
import { AutoTradeCard } from "@/components/AutoTradeCard";
import { OpenTrades } from "@/components/OpenTrades";
import { PageLayout } from "@/components/layout/PageLayout";
import { Badge } from "@/components/ui/badge";
import { usePlans } from "@/hooks/use-trading-data";
import { apiUrl, type PlanCondition, type TradePlan } from "@/lib/api";
import { fmtLocal, toUtcDate, TZ_LABEL } from "@/lib/tz";

// Own analysis: trade plans we made in chat and set as Telegram zone alerts. The PC program watches
// them (mt5_autotrader zone_alerts.json), records every step and pushes them to /api/plans.

const ACTIVE = new Set(["WAITING", "CONFIRMED", "SIGNAL_SENT", "ORDER_PLACED"]);

const STATUS: Record<string, { label: string; cls: string; hint: string }> = {
  WAITING: { label: "Waiting", cls: "bg-secondary text-foreground border-border", hint: "Watching price, the set-up has not started" },
  CONFIRMED: { label: "Set-up confirmed", cls: "bg-primary/15 text-primary border-primary/40", hint: "First condition met, waiting for the entry trigger" },
  SIGNAL_SENT: { label: "Signal sent", cls: "bg-primary text-primary-foreground border-primary", hint: "Order buttons are in the Telegram group" },
  ORDER_PLACED: { label: "In trade", cls: "bg-primary text-primary-foreground border-primary", hint: "An order was placed from the signal" },
  WIN: { label: "Win", cls: "bg-accent/20 text-accent border-accent/40", hint: "Closed in profit" },
  LOSS: { label: "Loss", cls: "bg-destructive/15 text-destructive border-destructive/40", hint: "Closed at a loss" },
  BREAKEVEN: { label: "Breakeven", cls: "bg-secondary text-muted-foreground border-border", hint: "Closed flat" },
  CANCELLED: { label: "Cancelled", cls: "bg-transparent text-muted-foreground border-border", hint: "The plan became invalid before entry" },
  EXPIRED: { label: "Expired", cls: "bg-transparent text-muted-foreground border-border", hint: "Never triggered before its end time" },
  MISSED: { label: "Missed", cls: "bg-transparent text-destructive border-destructive/40", hint: "Signal sent, but no order before the buttons expired" },
  REPLACED: { label: "Replaced", cls: "bg-transparent text-muted-foreground border-border", hint: "Another plan of the same group fired first" },
  NOT_TAKEN: { label: "Drawn only", cls: "bg-transparent text-muted-foreground border-border", hint: "Drawn on the chart, never set as an alert" },
};
const statusOf = (s: string) => STATUS[s] ?? { label: s, cls: "bg-secondary text-foreground border-border", hint: "" };

const num = (v?: number | null) => (v == null ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: 2 }));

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

/** The price the plan enters at: explicit entry, else the zone edge price reaches first, else the signal price. */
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

function Level({ label, value, tone }: { label: string; value: string; tone?: "sl" | "tp" | "entry" }) {
  return (
    <div className="flex flex-col gap-0.5 min-w-0">
      <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</span>
      <span
        className={clsx(
          "font-mono text-sm font-semibold tabular-nums",
          tone === "sl" && "text-destructive",
          tone === "tp" && "text-accent",
          tone === "entry" && "text-foreground",
        )}
      >
        {value}
      </span>
    </div>
  );
}

function PlanCard({ p, featured }: { p: TradePlan; featured?: boolean }) {
  const [open, setOpen] = useState(!!featured);
  const st = statusOf(p.status);
  const L = p.levels || {};
  const sell = p.direction === "SELL";
  const r = rr(p);
  const entry = entryOf(p);
  const dist = p.last_price != null && entry != null ? p.last_price - entry : null;
  const zone = L.zone_low != null && L.zone_high != null ? `${num(L.zone_low)} – ${num(L.zone_high)}` : null;

  return (
    <div
      className={clsx(
        "rounded-lg border bg-card",
        featured ? "border-primary/40 shadow-sm" : "border-border",
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full text-left px-4 py-3 flex items-center gap-3 flex-wrap"
        aria-expanded={open}
      >
        {open ? <ChevronDown className="w-4 h-4 text-muted-foreground shrink-0" /> : <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />}
        <span
          className={clsx(
            "text-[10px] font-bold px-2 py-0.5 rounded border shrink-0",
            sell ? "text-destructive border-destructive/40 bg-destructive/10" : "text-accent border-accent/40 bg-accent/10",
          )}
        >
          {p.direction}
        </span>
        <span className="font-semibold text-sm min-w-0 truncate">{p.name}</span>
        <span className="text-[11px] font-mono text-muted-foreground shrink-0">{p.symbol}</span>
        <div className="flex-1" />
        <span className="text-[11px] text-muted-foreground font-mono shrink-0">{fmtLocal(p.created_utc)}</span>
        {p.journal?.url && <FileText className="w-3.5 h-3.5 text-muted-foreground shrink-0" aria-label="journal available" />}
        {p.result?.pnl != null && !p.result.hypothetical && (
          <span className={clsx("text-[11px] font-mono font-bold shrink-0", p.result.pnl > 0 ? "text-accent" : p.result.pnl < 0 ? "text-destructive" : "text-muted-foreground")}>
            {p.result.pnl > 0 ? "+" : ""}{p.result.pnl.toFixed(2)}
          </span>
        )}
        {(p.order?.auto || p.signal?.auto) && (
          <Badge variant="outline" className="text-[10px] font-bold px-1.5 shrink-0 border-primary/40 text-primary" title="Ordered automatically (My Plans auto trade ON)">
            AUTO
          </Badge>
        )}
        <Badge variant="outline" className={clsx("text-[10px] font-bold px-2 shrink-0", st.cls)} title={st.hint}>
          {st.label}
        </Badge>
      </button>

      {open && (
        <div className="px-4 pb-4 space-y-3 border-t border-border/60 pt-3">
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
            {zone && <Level label="Zone" value={zone} tone="entry" />}
            <Level label={p.signal ? "Signal price" : "Entry ~"} value={num(entry)} tone="entry" />
            <Level label="Stop loss" value={num(L.stop_loss)} tone="sl" />
            {L.tp1 != null && <Level label="TP1 (half)" value={num(L.tp1)} tone="tp" />}
            <Level label="Take profit" value={num(L.take_profit)} tone="tp" />
            <Level label="Reward : risk" value={r ? `1 : ${r.toFixed(1)}` : "—"} />
          </div>

          <div className="text-[11px] text-muted-foreground space-y-1">
            {triggerLine(p) && (
              <p><span className="font-semibold text-foreground">Trigger:</span> {triggerLine(p)}</p>
            )}
            {cancelLine(p) && (
              <p><span className="font-semibold text-foreground">Cancelled if:</span> {cancelLine(p)}</p>
            )}
            {rulesLine(p) && (
              <p><span className="font-semibold text-foreground">Safety rules:</span> {rulesLine(p)}</p>
            )}
            <p>
              <span className="font-semibold text-foreground">Risk:</span>{" "}
              {p.risk_usd != null ? `${p.risk_usd} USD per order (Telegram button, or automatic when My Plans auto trade is ON)` : "not set as an alert"}
              {p.expires_utc ? <> · ends {fmtLocal(p.expires_utc)}</> : null}
              {ACTIVE.has(p.status) && p.last_price != null ? (
                <> · price {num(p.last_price)}{dist != null ? ` (${dist > 0 ? "+" : ""}${num(dist)} from entry)` : ""}</>
              ) : null}
            </p>
          </div>

          {(p.result || (p.status_text && p.status !== "WAITING")) && (
            <div
              className={clsx(
                "rounded-md border px-3 py-2 text-xs",
                p.status === "WIN" ? "border-accent/40 bg-accent/10" : p.status === "LOSS" ? "border-destructive/40 bg-destructive/10" : "border-border bg-secondary/40",
              )}
            >
              <span className="font-semibold">{st.label}:</span> {p.status_text}
              {p.result?.hypothetical && <span className="text-muted-foreground"> (what would have happened, no money involved)</span>}
              {p.result?.pnl != null && <span className="font-mono font-semibold"> · P/L {p.result.pnl > 0 ? "+" : ""}{p.result.pnl.toFixed(2)} USD</span>}
            </div>
          )}

          {p.journal?.url && (
            <a
              href={apiUrl(p.journal.url)}
              target="_blank"
              rel="noopener"
              className={clsx(
                "tap inline-flex items-center gap-2 rounded-md border px-3 py-2 text-xs font-bold",
                p.status === "LOSS" ? "border-destructive/40 text-destructive bg-destructive/10" : "border-primary/40 text-primary bg-primary/10",
              )}
            >
              <FileText className="w-4 h-4" />
              {p.status === "LOSS" ? "Download loss journal (PDF): why it lost + lessons" : "Download trade journal (PDF)"}
            </a>
          )}

          {p.analysis && (
            <div>
              <h4 className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Analysis</h4>
              <p className="text-xs leading-relaxed whitespace-pre-line">{p.analysis}</p>
            </div>
          )}
          {p.note && !p.analysis && <p className="text-xs leading-relaxed">{p.note}</p>}

          {!!p.events?.length && (
            <div>
              <h4 className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Timeline ({TZ_LABEL})</h4>
              <ol className="space-y-1">
                {p.events.map((e, i) => (
                  <li key={i} className="flex gap-3 text-[11px]">
                    <span className="font-mono text-muted-foreground shrink-0">{fmtLocal(e.t)}</span>
                    <span>{e.text}</span>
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

const FILTERS = [
  { id: "all", label: "All" },
  { id: "taken", label: "Traded" },
  { id: "cancelled", label: "Cancelled / expired" },
] as const;

export default function Plans() {
  const { data, isLoading, error } = usePlans();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const serverNow = toUtcDate(data?.server_time)?.getTime() ?? Date.now();
  // A plan past its end time while the PC was off is shown as expired, not active.
  const plans = (data?.plans ?? []).map((p) => {
    const end = toUtcDate(p.expires_utc)?.getTime();
    return (p.status === "WAITING" || p.status === "CONFIRMED") && end && end < serverNow
      ? { ...p, status: "EXPIRED", status_text: "Ended while the PC program was not updating it." }
      : p;
  });
  const active = plans.filter((p) => ACTIVE.has(p.status));
  const past = plans.filter((p) => !ACTIVE.has(p.status));

  const counts = useMemo(() => {
    const c = { active: active.length, signals: 0, traded: 0, win: 0, loss: 0, cancelled: 0 };
    for (const p of plans) {
      if (p.signal) c.signals++;
      if (p.order) c.traded++;
      if (p.status === "WIN") c.win++;
      if (p.status === "LOSS") c.loss++;
      if (["CANCELLED", "EXPIRED", "REPLACED", "MISSED", "NOT_TAKEN"].includes(p.status)) c.cancelled++;
    }
    return c;
  }, [plans, active.length]);

  const shownPast = past.filter((p) =>
    filter === "all" ? true : filter === "taken" ? !!p.order : ["CANCELLED", "EXPIRED", "REPLACED", "MISSED", "NOT_TAKEN"].includes(p.status),
  );
  const placer = data?.placer;

  return (
    <PageLayout>
      <div className="px-4 md:px-6 py-5 space-y-5 max-w-6xl w-full mx-auto">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <div className="flex items-center gap-2">
              <Crosshair className="w-5 h-5 text-primary" />
              <h1 className="text-xl font-bold tracking-tight">My Plans</h1>
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Our own analysis: every trade plan we made, set as a Telegram alert, and what happened to it.
            </p>
          </div>
          <div className="text-[11px] text-muted-foreground flex items-center gap-1.5">
            <Radio className={clsx("w-3.5 h-3.5", placer?.online ? "text-accent" : "text-destructive")} />
            {!data ? "Checking the PC program…" : placer?.online
              ? <>PC program watching · {placer.account_type} · balance {placer.balance?.toFixed(2)} {placer.currency}</>
              : <span className="text-destructive">PC program offline: plans are not being watched</span>}
          </div>
        </div>

        <div className="-mx-4">
          <AutoTradeCard strategy="plans" />
        </div>

        <OpenTrades />

        <div className="grid grid-cols-3 md:grid-cols-6 gap-2">
          {[
            ["Active", counts.active],
            ["Signals sent", counts.signals],
            ["Traded", counts.traded],
            ["Wins", counts.win],
            ["Losses", counts.loss],
            ["Cancelled", counts.cancelled],
          ].map(([label, v]) => (
            <div key={label as string} className="rounded-lg border border-border bg-card px-3 py-2">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
              <div className="text-xl font-bold font-mono tabular-nums">{v}</div>
            </div>
          ))}
        </div>

        <section className="space-y-2">
          <h2 className="text-xs font-bold uppercase tracking-wider text-primary">Active plans</h2>
          {isLoading && <p className="text-xs text-muted-foreground">Loading…</p>}
          {error && <p className="text-xs text-destructive">Could not load plans: {String((error as Error).message)}</p>}
          {!isLoading && !active.length && (
            <div className="rounded-lg border border-dashed border-border px-4 py-6 text-xs text-muted-foreground text-center">
              No active plan. Ask in chat for an analysis and a buy or sell plan; it appears here as soon as the alert is set.
            </div>
          )}
          {active.map((p) => <PlanCard key={p.id} p={p} featured />)}
        </section>

        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Plan history</h2>
            <div className="flex gap-1">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilter(f.id)}
                  className={clsx(
                    "text-[11px] px-2.5 py-1 rounded-md border transition-colors",
                    filter === f.id ? "border-primary text-primary bg-primary/10" : "border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          {!shownPast.length && !isLoading && <p className="text-xs text-muted-foreground">Nothing here yet.</p>}
          {shownPast.map((p) => <PlanCard key={p.id} p={p} />)}
        </section>
      </div>
    </PageLayout>
  );
}
