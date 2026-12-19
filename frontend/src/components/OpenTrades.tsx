import { clsx } from "clsx";
import { Clock, Radio } from "lucide-react";
import { useOpenTrades } from "@/hooks/use-trading-data";
import type { OpenPosition, OpenSignal } from "@/lib/api";
import { fmtLocal } from "@/lib/tz";

// "Open Trades & Running Signals" on the My Plans page (design copied from the owner's Replit mock-up, 2026-12-14).
//   MT5 rows    = every open position the PC program reports (strategy orders, My Plans orders, manual trades).
//   Signal rows = every signal of our strategies with no result yet, at the live price, and whether it is on MT5.

const STRATEGY_LABEL: Record<string, string> = {
  "rsi-ema": "Gold RSI EMA", "vwap-st": "Gold VWAP + Supertrend", "macd-gold": "Gold MACD", "smc-gold": "Gold SMC Sweep",
  "rsi-btc": "BTC RSI EMA", "vwap-btc": "BTC VWAP Scalp", "rsi-eth": "ETH RSI EMA", "rsi-sol": "SOL RSI EMA", "nyorb-eth": "ETH NY Open Range",
  "orb-nas": "NAS Open Range", "orb-oil": "Oil Open Range",
};
const SOURCE_LABEL: Record<OpenPosition["source"], string> = { strategy: "Strategy order", plan: "My Plan", manual: "Manual" };

const GREEN = "text-[#0ECB81]";
const RED = "text-[#F6465D]";
const num = (v?: number | null, d = 2) =>
  v == null ? "—" : v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const signed = (v?: number | null, d = 2) => (v == null ? "—" : `${v > 0 ? "+" : ""}${num(v, d)}`);
const usd = (v?: number | null) => (v == null ? "—" : `${v > 0 ? "+" : v < 0 ? "-" : ""}$${num(Math.abs(v))}`);
const tone = (v?: number | null) => (v == null || v === 0 ? "text-foreground" : v > 0 ? GREEN : RED);

function SideBadge({ side }: { side: "BUY" | "SELL" }) {
  return (
    <span
      className={clsx(
        "px-2 py-0.5 rounded text-[11px] font-mono font-semibold border shrink-0",
        side === "SELL" ? "text-[#F6465D] bg-[#F6465D]/10 border-[#F6465D]/25" : "text-[#0ECB81] bg-[#0ECB81]/10 border-[#0ECB81]/25",
      )}
    >
      {side}
    </span>
  );
}

function Price({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <div>
      <div className="text-[10px] text-muted-foreground/70 uppercase">{label}</div>
      <div className={strong ? "text-foreground font-semibold" : "text-muted-foreground"}>{value}</div>
    </div>
  );
}

/** -1R (stop) on the left, the target on the right, a tick at 0R; the bar runs from 0R to the live R. */
function RBar({ r, target }: { r: number | null; target: number }) {
  const span = target + 1;
  const at = (x: number) => Math.min(100, Math.max(0, ((x + 1) / span) * 100));
  const zero = at(0);
  const cur = r == null ? zero : at(r);
  const up = (r ?? 0) >= 0;
  return (
    <div className="w-36 sm:w-44 space-y-1">
      <div className="relative h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
        {r != null && (
          <div
            className={clsx("absolute top-0 bottom-0 rounded-full", up ? "bg-[#0ECB81]" : "bg-[#F6465D]")}
            style={{ left: `${Math.min(zero, cur)}%`, width: `${Math.max(2, Math.abs(cur - zero))}%` }}
          />
        )}
        <div className="absolute top-0 bottom-0 w-px bg-white/40" style={{ left: `${zero}%` }} />
      </div>
      <div className="flex justify-between text-[10px] font-mono text-muted-foreground/70">
        <span>-1R</span>
        <span>0R</span>
        <span>+{num(target, 1)}R</span>
      </div>
    </div>
  );
}

function PositionRow({ p }: { p: OpenPosition }) {
  return (
    <div className="px-4 py-3 grid grid-cols-1 lg:grid-cols-12 gap-3 items-center">
      <div className="lg:col-span-4 flex items-center gap-3 min-w-0">
        <SideBadge side={p.side} />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-foreground truncate">{p.label || "Trade"}</span>
            <span className="text-xs font-mono text-muted-foreground">{p.symbol}</span>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.04] border border-white/[0.08] text-muted-foreground shrink-0">
              {SOURCE_LABEL[p.source]}
            </span>
          </div>
          <div className="text-[11px] font-mono text-muted-foreground/75 flex items-center gap-1.5 mt-0.5">
            <Clock className="h-3 w-3" />
            <span>Opened {fmtLocal(p.open_time_utc)}</span>
            <span>·</span>
            <span>#{p.ticket}</span>
            {p.volume != null && <><span>·</span><span>{p.volume} lot</span></>}
            {p.tp1_done && <><span>·</span><span>TP1 taken</span></>}
          </div>
        </div>
      </div>
      <div className="lg:col-span-4 grid grid-cols-4 gap-2 font-mono tabular-nums text-xs">
        <Price label="Entry" value={<span className="text-foreground font-medium">{num(p.open_price)}</span>} />
        <Price label="SL" value={p.sl ? num(p.sl) : <span className={RED}>none</span>} />
        <Price label="TP" value={p.tp ? num(p.tp) : "none"} />
        <Price label="Now" value={num(p.price)} strong />
      </div>
      <div className="lg:col-span-4 flex items-center justify-between lg:justify-end gap-4">
        <div className="text-right font-mono tabular-nums shrink-0">
          <div className={clsx("text-sm font-semibold", tone(p.profit))}>{usd(p.profit)}</div>
          <div className="text-[11px] text-muted-foreground">P/L on MT5</div>
        </div>
      </div>
    </div>
  );
}

function SignalRow({ s }: { s: OpenSignal }) {
  const name = s.name || (s.strategy ? STRATEGY_LABEL[s.strategy] : null) || s.strategy || "Strategy";
  const orders = s.on_mt5 || [];
  const pnl = orders.reduce((a, o) => a + (o.profit ?? 0), 0);
  const closes = s.pending
    ? s.order_valid_until_utc ? `Limit waits until ${fmtLocal(s.order_valid_until_utc)}` : "Limit waiting for a fill"
    : s.flat_at_utc ? `Closes ${fmtLocal(s.flat_at_utc)}` : "Runs to TP / SL";
  return (
    <div className="px-4 py-3 grid grid-cols-1 lg:grid-cols-12 gap-3 items-center">
      <div className="lg:col-span-4 flex items-center gap-3 min-w-0">
        <SideBadge side={s.direction} />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-foreground truncate">{name}</span>
            <span className="text-xs font-mono text-muted-foreground">{s.symbol}</span>
            {orders.length ? (
              <span
                className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#F7A600]/10 border border-[#F7A600]/25 text-[#F7A600] shrink-0"
                title={orders.map((o) => `#${o.ticket} ${o.volume ?? "?"} lot @ ${o.open_price ?? "?"} (${o.source})`).join("\n")}
              >
                ON MT5 · {orders.length === 1 ? `#${orders[0].ticket}` : `${orders.length} trades`} · {usd(pnl)}
              </span>
            ) : (
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.04] border border-white/[0.08] text-muted-foreground shrink-0">
                Signal Only
              </span>
            )}
          </div>
          <div className="text-[11px] font-mono text-muted-foreground/75 flex items-center gap-1.5 mt-0.5">
            <Clock className="h-3 w-3" />
            <span>Fired {fmtLocal(s.sent_at)}</span>
            <span>·</span>
            <span>{closes}</span>
          </div>
        </div>
      </div>
      <div className="lg:col-span-4 grid grid-cols-4 gap-2 font-mono tabular-nums text-xs">
        <Price label="Entry" value={<span className="text-foreground font-medium">{num(s.entry)}</span>} />
        <Price label="SL" value={num(s.stop_loss)} />
        <Price label="TP" value={num(s.take_profit)} />
        <Price label="Now" value={num(s.price)} strong />
      </div>
      <div className="lg:col-span-4 flex items-center justify-between lg:justify-end gap-4">
        <RBar r={s.r_now} target={s.rr ?? 1} />
        <div className="text-right font-mono tabular-nums shrink-0">
          <div className={clsx("text-sm font-semibold", tone(s.r_now))}>{s.r_now == null ? "—" : `${signed(s.r_now)}R`}</div>
          <div className="text-[11px] text-muted-foreground">{signed(s.points)} pts</div>
        </div>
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
  const acctName = `MT5 ${acct?.account_type || ""}`.trim();
  return (
    <section className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
          <Radio className={clsx("h-3.5 w-3.5", data?.positions_live ? GREEN : RED)} />
          Open Trades &amp; Running Signals
        </h2>
        <div className="text-xs font-mono tabular-nums text-muted-foreground">
          {!data ? (
            "Loading…"
          ) : data.positions_live ? (
            <>
              {acctName}: <span className="text-foreground">{positions.length} open</span> · P/L{" "}
              <span className={tone(total)}>{usd(total)}</span>
            </>
          ) : (
            <span className={RED}>PC program offline: MT5 positions unknown</span>
          )}
        </div>
      </div>

      <div className="rounded-lg bg-[#131722] border border-white/[0.08] divide-y divide-white/[0.07]">
        {error && (
          <div className="px-4 py-2.5 text-xs text-[#F6465D]">Could not load open trades: {String((error as Error).message)}</div>
        )}
        {isLoading && <div className="px-4 py-2.5 text-xs text-muted-foreground">Loading…</div>}
        {data && !positions.length && (
          <div className="px-4 py-2.5 flex items-center justify-between text-xs text-muted-foreground bg-black/15">
            <span>{data.positions_live ? `No open positions on ${acctName} right now.` : "MT5 positions are unknown while the PC program is offline."}</span>
            <span className="font-mono text-[11px] text-muted-foreground/70">
              {data.positions_live ? "Synced live" : data.positions_age_s != null ? `Last sync ${Math.round(data.positions_age_s / 60)} min ago` : "Not synced"}
            </span>
          </div>
        )}
        {positions.map((p) => <PositionRow key={p.ticket} p={p} />)}

        {signals.map((s) => <SignalRow key={s.id} s={s} />)}
        {data && !signals.length && (
          <div className="px-4 py-2.5 flex items-center justify-between text-xs text-muted-foreground">
            <span>No strategy signal is running right now.</span>
            <span className="font-mono text-[11px] text-muted-foreground/70">Strategy signals</span>
          </div>
        )}
      </div>
    </section>
  );
}
