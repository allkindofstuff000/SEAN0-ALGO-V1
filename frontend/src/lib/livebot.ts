// Live Bot page (2026-12-14, Replit layout): the bot list and every number computed from the resolver's scored
// signals (GET /signals). All results are in R (exit vs entry, scaled by the stop distance), never in dollars.
import type { BotId, BotStatus, LiveSignal } from "@/lib/api";
import { signalR, strategyTag } from "@/lib/strategy-stats";
import { toUtcDate } from "@/lib/tz";

export type BotDef = {
  tag: string;               // strategy tag on the signals
  id: BotId;                 // POST /api/bot/{id}/start|stop
  statusKey: keyof BotStatus; // /api/bot/status key
  beat: string;              // heartbeat name in /api/health
  auto: string | null;       // auto trade switch, null = alerts only
  name: string;
  symbol: string;
  tf: string;
  model: string;
  page: string;
  group: "gold" | "crypto" | "cfd";
};

export const BOTS: BotDef[] = [
  { tag: "rsi-ema", id: "rsi-ema", statusKey: "rsiEma", beat: "rsi-ema", auto: "rsi-ema", name: "Gold RSI EMA", symbol: "XAUUSD", tf: "M5 / M15", model: "Trend + RSI breakout · 1:1", page: "/rsi-ema", group: "gold" },
  { tag: "vwap-st", id: "vwap-st", statusKey: "vwapSt", beat: "vwap-st", auto: "vwap-st", name: "Gold VWAP + ST", symbol: "XAUUSD", tf: "M5", model: "Supertrend flip + VWAP · 1:2", page: "/vwap-st", group: "gold" },
  { tag: "macd-gold", id: "macd-gold", statusKey: "macdGold", beat: "macd-gold", auto: "macd-gold", name: "Gold MACD", symbol: "XAUUSD", tf: "H1", model: "Day trade · 1:2", page: "/macd-gold", group: "gold" },
  { tag: "smc-gold", id: "smc-alert", statusKey: "smcAlert", beat: "smc-alert", auto: null, name: "Gold SMC", symbol: "XAUUSD", tf: "M5", model: "Sweep → FVG / OB · alerts only", page: "/smc-gold", group: "gold" },
  { tag: "rsi-btc", id: "btc-rsi-ema", statusKey: "btcRsiEma", beat: "rsi-btc", auto: "rsi-btc", name: "BTC RSI EMA", symbol: "BTCUSD", tf: "M5 / M15", model: "18:00–24:00 Dhaka · 1:1", page: "/btc-rsi-ema", group: "crypto" },
  { tag: "rsi-eth", id: "eth-rsi-ema", statusKey: "ethRsiEma", beat: "rsi-eth", auto: "rsi-eth", name: "ETH RSI EMA", symbol: "ETHUSD", tf: "M5 / M15", model: "24/7 · 1:1", page: "/eth-rsi-ema", group: "crypto" },
  { tag: "rsi-sol", id: "sol-rsi-ema", statusKey: "solRsiEma", beat: "rsi-sol", auto: "rsi-sol", name: "SOL RSI EMA", symbol: "SOLUSD", tf: "M5 / M15", model: "24/7 · 1:1", page: "/sol-rsi-ema", group: "crypto" },
  { tag: "nyorb-eth", id: "nyorb-eth", statusKey: "nyorbEth", beat: "nyorb-eth", auto: "nyorb-eth", name: "ETH NY Range", symbol: "ETHUSD", tf: "M5", model: "NY open range break · 1.5R", page: "/nyorb-eth", group: "crypto" },
  { tag: "orb-nas", id: "orb-nas", statusKey: "orbNas", beat: "orb-nas", auto: "orb-nas", name: "NASDAQ Range", symbol: "NAS100", tf: "M5", model: "NY open range break · 1R", page: "/orb-nas", group: "cfd" },
  { tag: "orb-oil", id: "orb-oil", statusKey: "orbOil", beat: "orb-oil", auto: "orb-oil", name: "Oil Range", symbol: "USOIL", tf: "M5", model: "03:00 NY range break · 2R", page: "/orb-oil", group: "cfd" },
];

export const botByTag = (tag: string) => BOTS.find((b) => b.tag === tag);

const DAY = 86_400_000;
const DHAKA = 6 * 3_600_000; // UTC+6, no daylight saving

/** Start of today's Dhaka day, in epoch ms. */
export function dhakaDayStart(now = Date.now()) {
  return Math.floor((now + DHAKA) / DAY) * DAY - DHAKA;
}

export const ms = (v: string | null | undefined) => toUtcDate(v ?? null)?.getTime() ?? null;

/** A WIN / LOSS with its R, timed when the resolver closed it. */
export type Closed = { tag: string; t: number; r: number; win: boolean; s: LiveSignal };

export function closedTrades(signals: LiveSignal[]): Closed[] {
  const out: Closed[] = [];
  for (const s of signals) {
    const o = (s.outcome || "").toUpperCase();
    if (o !== "WIN" && o !== "LOSS") continue;
    const r = signalR(s);
    const t = ms(s.marked_at) ?? ms(s.sent_at);
    if (r == null || t == null) continue;
    out.push({ tag: strategyTag(s), t, r, win: o === "WIN", s });
  }
  return out.sort((a, b) => a.t - b.t);
}

export type RStats = {
  trades: number; wins: number; losses: number; winRate: number | null; pf: number | null;
  netR: number; maxDd: number; curve: number[]; todayR: number; todayClosed: number;
};

/** Win rate, profit factor, net R, worst peak-to-trough drop and the R curve, for trades closed since `from`. */
export function rStats(trades: Closed[], from: number, todayFrom: number): RStats {
  let wins = 0, losses = 0, gain = 0, loss = 0, cum = 0, peak = 0, maxDd = 0, todayR = 0, todayClosed = 0;
  const curve = [0];
  for (const c of trades) {
    if (c.t < from) continue;
    if (c.win) wins += 1; else losses += 1;
    if (c.r >= 0) gain += c.r; else loss -= c.r;
    cum += c.r;
    curve.push(cum);
    peak = Math.max(peak, cum);
    maxDd = Math.max(maxDd, peak - cum);
    if (c.t >= todayFrom) { todayR += c.r; todayClosed += 1; }
  }
  const n = wins + losses;
  return {
    trades: n, wins, losses, winRate: n ? (wins / n) * 100 : null,
    pf: loss > 0 ? gain / loss : gain > 0 ? Infinity : null,
    netR: cum, maxDd, curve, todayR, todayClosed,
  };
}

/** Step points (time, cumulative R) for the equity panel, from `from` to now. */
export function rCurve(trades: Closed[], from: number, now = Date.now()) {
  const pts: { t: number; v: number }[] = [{ t: from, v: 0 }];
  let cum = 0;
  for (const c of trades) {
    if (c.t < from) continue;
    cum += c.r;
    pts.push({ t: c.t, v: cum });
  }
  pts.push({ t: now, v: cum });
  return pts;
}

export type LogEvent = {
  key: string; t: number; tag: string; kind: "SIGNAL" | "WIN" | "LOSS" | "EXPIRED"; side: string;
  price: number | null; r: number | null; text: string;
};

const fmtP = (v: number | null | undefined) =>
  v == null ? "—" : Math.abs(v) >= 1000 ? v.toFixed(1) : Math.abs(v) >= 10 ? v.toFixed(2) : v.toFixed(4);

/** Signals sent and their results, newest first (the log the bots already write today). */
export function signalLog(signals: LiveSignal[], from: number): LogEvent[] {
  const out: LogEvent[] = [];
  for (const s of signals) {
    const tag = strategyTag(s);
    const side = (s.direction || "").toUpperCase();
    const sent = ms(s.sent_at);
    if (sent != null && sent >= from) {
      const limit = s.entry_type === "limit";
      out.push({
        key: `${s._id}-s`, t: sent, tag, kind: "SIGNAL", side, price: s.entry_price ?? null, r: null,
        text: `${side} ${limit ? "limit " : ""}at ${fmtP(s.entry_price)} · SL ${fmtP(s.stop_loss)} · TP ${fmtP(s.take_profit)}`,
      });
    }
    const o = (s.outcome || "").toUpperCase();
    const done = ms(s.marked_at);
    if ((o === "WIN" || o === "LOSS" || o === "EXPIRED") && done != null && done >= from) {
      const r = o === "EXPIRED" ? null : signalR(s);
      out.push({
        key: `${s._id}-o`, t: done, tag, kind: o as LogEvent["kind"], side, price: s.exit_price ?? null, r,
        text: o === "EXPIRED"
          ? (s.outcome_note || "expired, not counted")
          : `${side} from ${fmtP(s.entry_price)} closed at ${fmtP(s.exit_price)}${s.outcome_note ? ` · ${s.outcome_note}` : ""}`,
      });
    }
  }
  return out.sort((a, b) => b.t - a.t);
}

export function fmtR(v: number | null | undefined, digits = 1) {
  if (v == null || !Number.isFinite(v)) return "—";
  const x = Math.abs(v) < 0.05 && digits === 1 ? 0 : v;
  return `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(digits)}R`;
}

export function fmtAgo(sec: number | null | undefined) {
  if (sec == null || !Number.isFinite(sec)) return "—";
  if (sec < 60) return `${Math.round(sec)}s ago`;
  if (sec < 3600) return `${Math.round(sec / 60)}m ago`;
  return `${Math.floor(sec / 3600)}h ${Math.round((sec % 3600) / 60)}m ago`;
}

export function uptimeFrom(startedAt: string | null | undefined, now = Date.now()) {
  const t = ms(startedAt);
  if (t == null) return null;
  const m = Math.max(0, Math.floor((now - t) / 60_000));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m % 60}m` : `${m}m`;
}
