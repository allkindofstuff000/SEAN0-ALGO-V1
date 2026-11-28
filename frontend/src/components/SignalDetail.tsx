import type { LiveSignal } from "@/lib/api";
import { useAutotrade } from "@/hooks/use-trading-data";
import { strategyTag } from "@/lib/strategy-stats";
import { fmtLocal, toUtcDate, TZ_LABEL } from "@/lib/tz";

// Small helpers ---------------------------------------------------------------
function Check({ ok, label }: { ok?: boolean | null; label: string }) {
  const known = ok === true || ok === false;
  return (
    <div className="flex items-center gap-1.5">
      <span className={ok ? "text-accent" : known ? "text-destructive" : "text-muted-foreground"}>
        {ok ? "✓" : known ? "✗" : "—"}
      </span>
      <span className="text-[11px] text-muted-foreground">{label}</span>
    </div>
  );
}

function Field({ label, value, tone }: { label: string; value: React.ReactNode; tone?: "good" | "bad" | "muted" }) {
  const c = tone === "good" ? "text-accent" : tone === "bad" ? "text-destructive" : "text-foreground";
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[9px] uppercase tracking-wider text-muted-foreground font-bold">{label}</span>
      <span className={`font-mono text-xs ${c}`}>{value}</span>
    </div>
  );
}

const num = (v: unknown, d = 2) => (typeof v === "number" && Number.isFinite(v) ? v.toFixed(d) : "—");
// distances on cheap coins (SOL ~70) need more decimals than gold or BTC
const dec = (price?: number | null) => (price != null && Math.abs(price) < 100 ? 3 : price != null && Math.abs(price) < 1000 ? 2 : 1);

// What each strategy actually checks before it fires (labels + the stored field, if any)
function reasons(tag: string, s: LiveSignal): { ok?: boolean | null; label: string }[] {
  switch (tag) {
    case "nyorb-eth":
      return [
        { ok: true, label: `Opening range ${num(s.range_low)} – ${num(s.range_high)} (13:30–14:30 UTC)` },
        { ok: true, label: `First M5 close ${(s.direction || "").toUpperCase() === "BUY" ? "above" : "below"} the range` },
        { ok: true, label: "Stop at the other side of the range" },
        { ok: true, label: `Target ${s.tp_r ?? 1.5}R · flat at 21:00 UTC` },
      ];
    case "macd-gold":
      return [
        { ok: true, label: "MACD (12,26,9) crossed its signal line on H1" },
        { ok: true, label: "Trend filter: price on the right side of EMA 200" },
        { ok: true, label: "Stop 1.5x ATR · target 3x ATR (1:2)" },
        { ok: true, label: "Closed by time after 24 market hours" },
      ];
    case "vwap-st":
      return [
        { ok: true, label: "Supertrend (10, 3) flipped direction on M5" },
        { ok: true, label: "Close on the right side of the daily VWAP" },
        { ok: true, label: "Inside the 12:00–21:00 UTC session" },
        { ok: true, label: "Stop 1.5x ATR · target 3x ATR (1:2)" },
      ];
    default:
      return [
        { ok: s.trend_alignment, label: "Trend aligned (EMA50/200)" },
        { ok: s.price_trigger, label: "Breakout of prior candle" },
        { ok: s.rsi_filter, label: "RSI filter" },
        { ok: s.atr_expansion, label: "ATR expansion (volatility)" },
      ];
  }
}

// "TP hit 2026-11-27 14:55" / "SL hit ..." -> the real exit time
function exitTime(s: LiveSignal): Date | null {
  const m = /(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2})/.exec(s.outcome_note || "");
  return m ? toUtcDate(m[1]) : toUtcDate(s.marked_at);
}

export function SignalDetail({ s }: { s: LiveSignal }) {
  const tag = strategyTag(s);
  const { data: auto } = useAutotrade(tag);
  const isBuy = (s.direction || "").toUpperCase() === "BUY";
  const entry = s.entry_price;
  const sl = s.stop_loss ?? null;
  const tp = s.take_profit ?? null;

  // distances + RR
  const slDist = sl != null && entry != null ? Math.abs(entry - sl) : null;
  const tpDist = tp != null && entry != null ? Math.abs(entry - tp) : null;
  const rr = slDist && tpDist ? tpDist / slDist : null;

  // P&L (if resolved)
  let r: number | null = null;
  let pips: number | null = null;
  if (s.outcome && s.exit_price != null && entry != null && slDist) {
    pips = isBuy ? s.exit_price - entry : entry - s.exit_price;
    r = pips / slDist;
  }

  // hold: candle time -> resolved time. Parse both through toUtcDate so a
  // tz-less candle_time_utc ("2026-09-01 16:25:00") and an ISO marked_at
  // ("...+00:00") are compared on the same UTC basis (raw new Date() would read
  // the tz-less one as browser-local and inflate the duration by the tz offset).
  let hold = "—";
  const startD = toUtcDate(s.entry_time_utc || s.sent_at || s.candle_time_utc);
  const endD = s.outcome ? exitTime(s) : null;
  if (startD && endD) {
    const ms = endD.getTime() - startD.getTime();
    if (Number.isFinite(ms) && ms >= 0) {
      const m = Math.round(ms / 60000);
      hold = m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
    }
  }

  const strat = s.strategyName || s.strategy || s.signal_kind || "—";

  return (
    <div
      className="bg-secondary/20 border-t border-border/40 px-4 py-3"
      style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "1rem" }}
    >
      {/* Why it fired */}
      <div className="space-y-2">
        <p className="text-[10px] uppercase font-bold tracking-wider text-primary">Why it fired</p>
        {reasons(tag, s).map((x) => <Check key={x.label} ok={x.ok} label={x.label} />)}
        {s.score != null && s.score_threshold != null && !["nyorb-eth", "macd-gold", "vwap-st"].includes(tag) && (
          <div className="pt-1">
            <Field label="Score" value={`${s.score} / ${s.score_threshold}`} tone={s.score >= s.score_threshold ? "good" : "muted"} />
          </div>
        )}
      </div>

      {/* Timing */}
      <div className="space-y-2">
        <p className="text-[10px] uppercase font-bold tracking-wider text-primary">Timing ({TZ_LABEL})</p>
        <Field label="Signal candle" value={fmtLocal(s.candle_time_utc)} />
        <Field label="Alert sent" value={fmtLocal(s.sent_at)} />
        <Field label="Resolved" value={s.marked_at ? fmtLocal(s.marked_at) : (s.outcome ? "—" : "open")} />
        <Field label="Hold time" value={hold} tone="muted" />
        {s.flat_at_utc && <Field label="Forced close" value={fmtLocal(s.flat_at_utc)} tone="muted" />}
      </div>

      {/* Trade math */}
      <div className="space-y-2">
        <p className="text-[10px] uppercase font-bold tracking-wider text-primary">Trade setup</p>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Entry" value={num(entry)} />
          <Field label="RR" value={rr ? `1:${rr.toFixed(1)}` : "—"} />
          <Field label="Stop" value={sl != null ? `${num(sl)}` : "—"} tone="bad" />
          <Field label="SL dist" value={slDist ? `${slDist.toFixed(dec(entry))} pts` : "—"} tone="muted" />
          <Field label="Target" value={tp != null ? `${num(tp)}` : "—"} tone="good" />
          <Field label="TP dist" value={tpDist ? `${tpDist.toFixed(dec(entry))} pts` : "—"} tone="muted" />
          <Field label="ATR" value={num(s.atr)} />
          <Field label="Auto risk" value={auto ? `${auto.risk_usd} USD${auto.enabled ? "" : " (off)"}` : "—"} tone="muted" />
        </div>
      </div>

      {/* Market + Outcome */}
      <div className="space-y-2">
        <p className="text-[10px] uppercase font-bold tracking-wider text-primary">Context &amp; result</p>
        <Field label="Strategy" value={strat} />
        <Field label="Session" value={s.session || "—"} />
        <Field label="Market regime" value={s.market_regime ? `${s.market_regime}${s.regime_confidence != null ? ` (${(s.regime_confidence * 100).toFixed(0)}%)` : ""}` : "—"} />
        {s.outcome ? (
          <>
            <Field
              label="Outcome"
              value={`${s.outcome} @ ${num(s.exit_price)}`}
              tone={s.outcome === "WIN" ? "good" : s.outcome === "LOSS" ? "bad" : "muted"}
            />
            <Field
              label="P&L"
              value={r != null ? `${r >= 0 ? "+" : ""}${r.toFixed(2)}R  ·  ${pips! >= 0 ? "+" : ""}${pips!.toFixed(dec(entry))} pts` : "—"}
              tone={(r ?? 0) >= 0 ? "good" : "bad"}
            />
            {s.outcome_note && <span className="text-[10px] text-muted-foreground">{s.outcome_note}</span>}
          </>
        ) : (
          <Field label="Outcome" value={s.flat_at_utc ? `open — TP/SL or forced close ${fmtLocal(s.flat_at_utc)}` : "open — awaiting TP/SL"} tone="muted" />
        )}
      </div>
    </div>
  );
}
