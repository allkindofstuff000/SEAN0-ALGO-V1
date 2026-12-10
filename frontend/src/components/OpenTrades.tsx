import { clsx } from "clsx";
import { Activity, Radio } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useOpenTrades } from "@/hooks/use-trading-data";
import type { OpenPosition, OpenSignal } from "@/lib/api";
import { fmtLocal } from "@/lib/tz";

// "Open trades" on the My Plans page: what is running right now.
//   On MT5 now        = every open position the PC program reports (strategy orders, My Plans orders, manual trades).
//   Strategy signals  = every signal of our strategies with no result yet, at the live price, and whether it is on MT5.

const STRATEGY_LABEL: Record<string, string> = {
  "rsi-ema": "Gold RSI EMA", "vwap-st": "Gold VWAP + Supertrend", "macd-gold": "Gold MACD",
  "rsi-btc": "BTC RSI EMA", "rsi-eth": "ETH RSI EMA", "rsi-sol": "SOL RSI EMA", "nyorb-eth": "ETH NY Open Range",
};
const SOURCE_LABEL: Record<OpenPosition["source"], string> = { strategy: "strategy order", plan: "My Plan", manual: "manual" };

const num = (v?: number | null, d = 2) =>
  v == null ? "—" : v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const signed = (v?: number | null, d = 2) => (v == null ? "—" : `${v > 0 ? "+" : ""}${num(v, d)}`);
const tone = (v?: number | null) => (v == null || v === 0 ? "text-muted-foreground" : v > 0 ? "text-accent" : "text-destructive");

function SideBadge({ side }: { side: "BUY" | "SELL" }) {
  return (
    <Badge variant="outline" className={clsx("text-[10px] font-bold px-2 shrink-0",
      side === "SELL" ? "bg-destructive/15 text-destructive border-destructive/40" : "bg-accent/15 text-accent border-accent/40")}>
      {side}
    </Badge>
  );
}

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={clsx("shrink-0", className)}>
      <div className="text-[9px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="font-mono tabular-nums">{children}</div>
    </div>
  );
}

/** SL on the left, TP on the right, a tick at the entry and a dot at the live price. */
function RBar({ s }: { s: OpenSignal }) {
  const rr = s.rr ?? 1;
  const span = 1 + rr;
  const at = (r: number) => `${Math.min(100, Math.max(0, ((r + 1) / span) * 100))}%`;
  const r = s.r_now;
  const up = (r ?? 0) >= 0;
  return (
    <div className="shrink-0 w-40">
      <div className="relative h-1.5 w-full rounded-full bg-border">
        {r != null && (
          <div className={clsx("absolute top-0 h-full rounded-full", up ? "bg-accent" : "bg-destructive")}
            style={{ left: up ? at(0) : at(r), width: `calc(${up ? at(r) : at(0)} - ${up ? at(0) : at(r)})` }} />
        )}
        <div className="absolute w-px h-3 bg-foreground top-1/2 -translate-y-1/2" style={{ left: at(0) }} />
        {r != null && (
          <div className={clsx("absolute w-2 h-2 rounded-full top-1/2 -translate-y-1/2 -translate-x-1/2", up ? "bg-accent" : "bg-destructive")}
            style={{ left: at(r) }} />
        )}
      </div>
      <div className="flex justify-between text-[9px] text-muted-foreground font-mono mt-1">
        <span>SL −1R</span>
        <span>TP +{num(rr, 1)}R</span>
      </div>
    </div>
  );
}

function PositionRow({ p }: { p: OpenPosition }) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2 flex items-center gap-3 flex-wrap text-xs">
      <SideBadge side={p.side} />
      <div className="min-w-0">
        <div className="font-semibold truncate">{p.label || "Trade"}</div>
        <div className="text-[10px] text-muted-foreground font-mono">
          {p.symbol} · #{p.ticket} · {SOURCE_LABEL[p.source]}{p.tp1_done ? " · TP1 taken" : ""}
        </div>
      </div>
      <Field label="Lot">{p.volume ?? "—"}</Field>
      <Field label="Entry">{num(p.open_price)}</Field>
      <Field label="Now">{num(p.price)}</Field>
      <Field label="SL">{p.sl ? num(p.sl) : <span className="text-destructive">none</span>}</Field>
      <Field label="TP">{p.tp ? num(p.tp) : "none"}</Field>
      <Field label="Opened">{fmtLocal(p.open_time_utc)}</Field>
      <div className="ml-auto text-right shrink-0">
        <div className="text-[9px] uppercase tracking-wider text-muted-foreground">P/L</div>
        <div className={clsx("font-mono font-bold tabular-nums text-sm", tone(p.profit))}>{signed(p.profit)} $</div>
      </div>
    </div>
  );
}

function SignalRow({ s }: { s: OpenSignal }) {
  const name = s.name || (s.strategy ? STRATEGY_LABEL[s.strategy] : null) || s.strategy || "Strategy";
  const orders = s.on_mt5 || [];
  const pnl = orders.reduce((a, o) => a + (o.profit ?? 0), 0);
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2 flex items-center gap-3 flex-wrap text-xs">
      <SideBadge side={s.direction} />
      <div className="min-w-0">
        <div className="font-semibold truncate">{name}</div>
        <div className="text-[10px] text-muted-foreground font-mono">
          {s.symbol} · fired {fmtLocal(s.sent_at)}{s.flat_at_utc ? ` · closes by ${fmtLocal(s.flat_at_utc)}` : ""}
          {s.pending ? ` · limit waiting for a fill${s.order_valid_until_utc ? ` until ${fmtLocal(s.order_valid_until_utc)}` : ""}` : ""}
        </div>
      </div>
      <Field label="Entry">{num(s.entry)}</Field>
      <Field label="SL">{num(s.stop_loss)}</Field>
      <Field label="TP">{num(s.take_profit)}</Field>
      <Field label="Now">{num(s.price)}</Field>
      <RBar s={s} />
      <Field label="Now in R">
        <span className={clsx("font-bold", tone(s.r_now))}>{s.r_now == null ? "—" : `${signed(s.r_now)}R`}</span>
        <span className="text-muted-foreground"> · {signed(s.points)} pts</span>
      </Field>
      <div className="ml-auto shrink-0">
        {orders.length ? (
          <Badge variant="outline" className="text-[10px] font-bold px-2 border-primary/40 text-primary"
            title={orders.map((o) => `#${o.ticket} ${o.volume} lot @ ${o.open_price} (${o.source})`).join("\n")}>
            ON MT5 · {orders.length === 1 ? `#${orders[0].ticket}` : `${orders.length} trades`} · <span className={tone(pnl)}>{signed(pnl)} $</span>
          </Badge>
        ) : (
          <Badge variant="outline" className="text-[10px] font-bold px-2 text-muted-foreground">Not on MT5</Badge>
        )}
      </div>
    </div>
  );
}

export function OpenTrades() {
  const { data, isLoading, error } = useOpenTrades();
  const positions = data?.positions ?? [];
  const signals = data?.signals ?? [];
  const total = positions.reduce((a, p) => a + (p.profit ?? 0), 0);
  const acct = data?.account;
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h2 className="text-xs font-bold uppercase tracking-wider text-primary flex items-center gap-1.5">
          <Activity className="w-3.5 h-3.5" /> Open trades
        </h2>
        <div className="text-[11px] text-muted-foreground flex items-center gap-1.5">
          <Radio className={clsx("w-3.5 h-3.5", data?.positions_live ? "text-accent" : "text-destructive")} />
          {!data ? "Loading…" : data.positions_live ? (
            <>MT5 {acct?.account_type || ""} · {positions.length} open · P/L <b className={clsx("font-mono", tone(total))}>{signed(total)} {acct?.currency || "$"}</b></>
          ) : (
            <span className="text-destructive">PC program offline: MT5 positions unknown</span>
          )}
        </div>
      </div>
      {error && <p className="text-xs text-destructive">Could not load open trades: {String((error as Error).message)}</p>}

      <div className="space-y-1.5">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">On MT5 now</div>
        {isLoading && <p className="text-xs text-muted-foreground">Loading…</p>}
        {data && data.positions_live && !positions.length && (
          <div className="rounded-lg border border-dashed border-border px-4 py-3 text-xs text-muted-foreground text-center">
            No open position on MT5.
          </div>
        )}
        {positions.map((p) => <PositionRow key={p.ticket} p={p} />)}
      </div>

      <div className="space-y-1.5">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
          Strategy signals still running (no TP / SL hit yet)
        </div>
        {data && !signals.length && (
          <div className="rounded-lg border border-dashed border-border px-4 py-3 text-xs text-muted-foreground text-center">
            No strategy signal is running right now.
          </div>
        )}
        {signals.map((s) => <SignalRow key={s.id} s={s} />)}
      </div>
    </section>
  );
}
