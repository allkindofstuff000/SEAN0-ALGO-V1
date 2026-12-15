// One spec per strategy page (Replit design, 2026-12-15). The shared page (components/strategy/StrategyPage)
// reads everything strategy-specific from here: which signals and saved backtests are its own, the live price
// source, the bot's trading window, the backtest endpoint and its settings. Defaults = the old pages' defaults
// (which match each live bot).
import type { LucideIcon } from "lucide-react";
import { Activity, Bitcoin, Coins, Crosshair, Ruler, TrendingUp, Zap } from "lucide-react";
import {
  Api,
  cryptoSpec,
  type BacktestHistoryItem,
  type BotId,
  type BotStatus,
  type CryptoKey,
  type LiveSignal,
  type OrbMarket,
  type RsiBacktestResult,
} from "@/lib/api";
import { currentSession } from "@/lib/sessions";
import { strategyTag } from "@/lib/strategy-stats";
import { isoDaysAgo, type BacktestConfig, type BtValue } from "@/lib/strategy-live";

// ── Bot trading windows (same hours as the Live Bot sessions timeline) ───────────────────────────
export type WinPart = { from: number; to: number; kind: "range" | "entry" | "hold" };
export type BotWindow = { tz: "UTC" | "America/New_York"; parts: WinPart[]; weekdaysOnly: boolean };

const KIND_TEXT: Record<WinPart["kind"], string> = { range: "Range forming", entry: "Entries open", hold: "Holding to flat" };

/** Minutes east of UTC for a timezone at a given instant. */
function tzOffsetMin(tz: string, at: Date) {
  if (tz === "UTC") return 0;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return Math.round((asUtc - Math.floor(at.getTime() / 60000) * 60000) / 60000);
}

const mod = (n: number, m: number) => ((n % m) + m) % m;
const clock = (minOfDay: number) => {
  const m = mod(Math.round(minOfDay), 1440);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

export type WindowState = { active: boolean; text: string; title: string; firstHourDhaka: number };

/** Is the bot inside its window right now, and the window in Dhaka time (daylight saving aware). */
export function windowState(spec: StrategySpec, now = new Date()): WindowState {
  const w = spec.window;
  if (!w) {
    return spec.market === "crypto"
      ? { active: true, text: "24/7 · trades around the clock", title: "Crypto trades every day, all day", firstHourDhaka: 0 }
      : { active: true, text: "All gold market hours", title: "This bot has no session filter: it runs whenever gold trades", firstHourDhaka: 4 };
  }
  const off = tzOffsetMin(w.tz, now);
  const local = new Date(now.getTime() + off * 60_000);
  const min = local.getUTCHours() * 60 + local.getUTCMinutes();
  const dow = local.getUTCDay();
  const start = w.parts[0].from;
  const end = w.parts[w.parts.length - 1].to;
  const toDhaka = (m: number) => clock(m - off + 360);
  const range = `${toDhaka(start)}–${toDhaka(end)} Dhaka`;
  const dayOk = !w.weekdaysOnly || (dow >= 1 && dow <= 5);
  const part = dayOk ? w.parts.find((p) => min >= p.from && min < p.to) : undefined;
  const name = w.parts.length > 1 ? (part ? KIND_TEXT[part.kind] : "") : w.tz === "UTC" ? currentSession(now).name : "In window";
  return {
    active: !!part,
    text: part ? `${name} · ${range}` : `Bot idle · window ${range}`,
    title: `The bot trades ${range}${w.weekdaysOnly ? ", Monday to Friday" : ", every day"}`,
    firstHourDhaka: Math.floor(mod(start - off + 360, 1440) / 60),
  };
}

// ── Backtest settings ─────────────────────────────────────────────────────────────────────────────
export type BtField =
  | {
      kind: "slider";
      key: string; // API parameter name
      label: string;
      min: number;
      max: number;
      step: number;
      fmt: (v: number) => string;
      accent?: "gold" | "red";
      title?: string;
    }
  | { kind: "choice"; key: string; label: string; options: { value: string | number; label: string }[]; title?: string }
  | { kind: "toggle"; key: string; label: string; title?: string };

export interface BacktestSpec {
  run: (params: Record<string, any>) => Promise<RsiBacktestResult>;
  defaults: () => BacktestConfig;
  fields: BtField[];
  /** Parameters the API needs that are not sliders (fixed or worked out from the sliders) */
  extraParams?: (v: Record<string, BtValue>) => Record<string, any>;
  /** Planned R/R of the settings, for the "Target R/R" chip */
  targetRr: (v: Record<string, BtValue>) => number | null;
  /** Planned R/R of a saved run, for the history table */
  historyRr: (p: Record<string, any>) => number | null;
  /** Short settings line on the report card */
  reportLabel: (v: Record<string, BtValue>) => string;
  /** Data line next to the "Backtest Configuration" title */
  dataLabel: string;
  note: string;
  runningText: string;
  /** Which saved reports belong to this page */
  ownsReport: (r: BacktestHistoryItem) => boolean;
}

export type PriceSource = { kind: "gold" } | { kind: "crypto"; key: CryptoKey } | { kind: "watch"; symbol: string };

export interface StrategySpec {
  /** Signal tag, also the localStorage key of the open tab */
  tag: string;
  /** Short name for buttons and titles ("VWAP+ST") */
  shortName: string;
  /** Long name for the auto trading dialog ("VWAP + Supertrend") */
  longName: string;
  title: string;
  badge: string;
  subtitle: string;
  icon: LucideIcon;
  /** Symbol shown in the market pill */
  symbol: string;
  market: "gold" | "crypto" | "cfd";
  price: PriceSource;
  digits: number;
  window: BotWindow | null;
  statusKey: keyof BotStatus;
  /** Start / stop button in the header (the other bots start and stop on the Live Bot page) */
  botControl?: { id: BotId; noun: string; startLabel: string; stopLabel: string };
  /** MT5 auto trade switch; null = alerts only */
  autotrade: string | null;
  symbolNote?: string;
  /** Shown in the auto trading strip when the server has no "min risk" for the last signal yet */
  minLotNote?: string;
  /** Alerts-only pages: what the strip says instead of the auto trading switch */
  alertsOnlyNote?: string;
  ownsSignal: (s: LiveSignal) => boolean;
  emptySignals: string;
  /** Live indicator chips in the header (RSI / EMA / ATR from the candles) */
  indicators?: { source: "gold" | CryptoKey; tf: string; label: string };
  chartTab?: boolean;
  /** Extra numbers under the report card (Gold SMC: setups, not filled, grades) */
  extras?: "smc";
  backtest: BacktestSpec;
}

const num = (v: BtValue | undefined, d = 0) => (typeof v === "number" ? v : Number(v ?? d));
const pct = (v: number) => `${v}%`;
const x1 = (v: number) => `${v.toFixed(1)}x`;
const r1 = (v: number) => `${v.toFixed(1)}R`;
const ratio = (a: any, b: any) => {
  const x = Number(a);
  const y = Number(b);
  return x > 0 && y > 0 ? x / y : null;
};

const RISK = (min: number, max: number, step: number): BtField => ({
  kind: "slider",
  key: "risk_per_trade_pct",
  label: "Risk %",
  min,
  max,
  step,
  fmt: pct,
  accent: "red",
});
const SL_ATR: BtField = { kind: "slider", key: "sl_atr", label: "SL ATR", min: 0.5, max: 5, step: 0.1, fmt: x1 };
const TP_ATR: BtField = { kind: "slider", key: "tp_atr", label: "TP ATR", min: 1, max: 10, step: 0.5, fmt: x1 };
const POLL_LAG: BtField = {
  kind: "slider",
  key: "detection_lag_seconds",
  label: "Poll Lag",
  min: 0,
  max: 120,
  step: 60,
  fmt: (v) => (v === 0 ? "off" : `${v}s`),
  title: "Fills at the real M1 price this many seconds after the signal bar closes (the live bot polls every 60 s). Off = exact next-bar open.",
};
const CANDLES = (v: Record<string, BtValue>) => ({
  // old servers read the candle counts (x0.3 = ATR multiple); new ones use the exact sl_atr / tp_atr
  sl_candles: Math.max(1, Math.round(num(v.sl_atr, 1.5) / 0.3)),
  tp_candles: Math.max(1, Math.round(num(v.tp_atr, 1.5) / 0.3)),
});
const WF_NOTE = "Walk-forward trains on the first 60% of the window and tests on the unseen last 40%.";

const GOLD_WINDOW: BotWindow = { tz: "UTC", weekdaysOnly: true, parts: [{ from: 720, to: 1260, kind: "entry" }] };

const tagIs = (tag: string) => (s: LiveSignal) => strategyTag(s) === tag;
const reportIs = (tag: string) => (r: BacktestHistoryItem) => r.params?.strategy === tag && r.metrics?.total_trades != null;

// ── Gold ──────────────────────────────────────────────────────────────────────────────────────────
export const VWAP_ST_SPEC: StrategySpec = {
  tag: "vwap-st",
  shortName: "VWAP+ST",
  longName: "VWAP + Supertrend",
  title: "XAU/USD",
  badge: "VWAP + SUPERTREND",
  subtitle: "Supertrend flip + daily-VWAP confirm · M5 · 12:00–21:00 UTC (18:00–03:00 Dhaka) session",
  icon: Activity,
  symbol: "XAUUSD",
  market: "gold",
  price: { kind: "gold" },
  digits: 2,
  window: GOLD_WINDOW,
  statusKey: "vwapSt",
  autotrade: "vwap-st",
  minLotNote: "Smallest lot 0.01 XAUUSDm.",
  ownsSignal: tagIs("vwap-st"),
  emptySignals:
    "No VWAP+ST signals in this period yet. When a Supertrend flip confirms with the daily VWAP in the 18:00–03:00 Dhaka window, it appears here and in Telegram.",
  backtest: {
    run: (p) => Api.runVwapStBacktest(p as any),
    defaults: () => ({
      startDate: isoDaysAgo(90),
      endDate: isoDaysAgo(1),
      balanceUsd: 5000,
      values: { risk_per_trade_pct: 2, st_period: 10, st_mult: 3.0, sl_atr: 1.5, tp_atr: 3.0, max_hold_bars: 12, detection_lag_seconds: 0 },
    }),
    fields: [
      RISK(0.5, 10, 0.5),
      { kind: "slider", key: "st_period", label: "ST Period", min: 5, max: 21, step: 1, fmt: (v) => `${v}` },
      { kind: "slider", key: "st_mult", label: "ST Mult", min: 1.5, max: 5, step: 0.1, fmt: (v) => v.toFixed(1) },
      SL_ATR,
      TP_ATR,
      { kind: "slider", key: "max_hold_bars", label: "Max Hold", min: 3, max: 48, step: 1, fmt: (v) => `${v} bars` },
      POLL_LAG,
    ],
    targetRr: (v) => ratio(v.tp_atr, v.sl_atr),
    historyRr: (p) => ratio(p.tp_atr, p.sl_atr),
    reportLabel: (v) => `ST ${num(v.st_period)}/${num(v.st_mult).toFixed(1)} · SL ${x1(num(v.sl_atr))} / TP ${x1(num(v.tp_atr))}`,
    dataLabel: "XAUUSD M5 · Supertrend + daily VWAP · OANDA",
    note: `Defaults = the live bot's config (ST 10, mult 3.0, SL 1.5x / TP 3.0x ATR = 1:2, 12–21 UTC). Poll lag fills a minute or two late at the real price. ${WF_NOTE}`,
    runningText: "Running VWAP+ST over OANDA history…",
    ownsReport: reportIs("vwap-st"),
  },
};

export const RSI_EMA_SPEC: StrategySpec = {
  tag: "rsi-ema",
  shortName: "RSI EMA",
  longName: "RSI EMA",
  title: "XAU/USD",
  badge: "RSI EMA",
  subtitle: "M15 EMA50/200 trend + RSI(14) + M5 breakout of the prior candle · 1:1 · 12:00–21:00 UTC (18:00–03:00 Dhaka) session",
  icon: TrendingUp,
  symbol: "XAUUSD",
  market: "gold",
  price: { kind: "gold" },
  digits: 2,
  window: GOLD_WINDOW,
  statusKey: "rsiEma",
  autotrade: "rsi-ema",
  minLotNote: "Smallest lot 0.01 XAUUSDm.",
  ownsSignal: tagIs("rsi-ema"),
  emptySignals:
    "No RSI EMA gold signals in this period yet. When the M5 breakout lines up with the M15 trend and RSI in the 18:00–03:00 Dhaka window, it appears here and in Telegram.",
  indicators: { source: "gold", tf: "M5", label: "M5" },
  chartTab: true,
  backtest: {
    run: (p) => Api.runRsiBacktest(p as any),
    defaults: () => ({
      startDate: isoDaysAgo(90),
      endDate: isoDaysAgo(1),
      balanceUsd: 10000,
      values: { risk_per_trade_pct: 2, sl_atr: 1.5, tp_atr: 1.5, detection_lag_seconds: 0 },
    }),
    fields: [RISK(1, 10, 0.5), SL_ATR, TP_ATR, POLL_LAG],
    extraParams: CANDLES,
    targetRr: (v) => ratio(v.tp_atr, v.sl_atr),
    historyRr: (p) => ratio(p.tp_atr ?? Number(p.tp_candles) * 0.3, p.sl_atr ?? Number(p.sl_candles) * 0.3),
    reportLabel: (v) => `SL ${x1(num(v.sl_atr))} / TP ${x1(num(v.tp_atr))} ATR`,
    dataLabel: "XAUUSD M5/M15 · EMA50/200 + RSI breakout · OANDA",
    note: `Defaults = the live bot (SL 1.5x / TP 1.5x ATR = 1:1, 12–21 UTC, at most 3 signals a day, 6-bar cooldown). Poll lag fills a minute or two late at the real M1 price. ${WF_NOTE}`,
    runningText: "Running RSI EMA over OANDA history…",
    // Untagged reports are the old RSI EMA runs
    ownsReport: (r) => {
      const s = r.params?.strategy;
      return (!s || s === "rsi-ema" || s === "RSI-EMA") && r.metrics?.total_trades != null;
    },
  },
};

export const MACD_GOLD_SPEC: StrategySpec = {
  tag: "macd-gold",
  shortName: "Gold MACD",
  longName: "Gold MACD",
  title: "XAU/USD",
  badge: "GOLD MACD",
  subtitle: "MACD(12,26,9) cross in the EMA200 trend · H1 day trade · SL 1.5x / TP 3.0x ATR (1:2)",
  icon: Zap,
  symbol: "XAUUSD",
  market: "gold",
  price: { kind: "gold" },
  digits: 2,
  window: null,
  statusKey: "macdGold",
  autotrade: "macd-gold",
  minLotNote: "Smallest lot 0.01 XAUUSDm.",
  ownsSignal: tagIs("macd-gold"),
  emptySignals: "No Gold MACD signals in this period yet. When an H1 MACD cross lines up with the EMA200 trend, it appears here and in Telegram.",
  indicators: { source: "gold", tf: "H1", label: "H1" },
  backtest: {
    run: (p) => Api.runMacdGoldBacktest(p as any),
    defaults: () => ({ startDate: isoDaysAgo(60), endDate: isoDaysAgo(0), balanceUsd: 10000, values: { risk_per_trade_pct: 3 } }),
    fields: [RISK(1, 10, 0.5)],
    // fixed, validated strategy settings (sent for payload parity; the engine ignores them)
    extraParams: () => ({ sl_candles: 5, tp_candles: 10 }),
    targetRr: () => 2,
    historyRr: () => 2,
    reportLabel: () => "MACD 12/26/9 · EMA200 · SL 1.5x / TP 3.0x ATR",
    dataLabel: "XAUUSD H1 · MACD(12,26,9) in EMA200 trend · OANDA",
    note: `The MACD strategy runs fixed, validated settings: only the window, balance and risk change. H1 is built from OANDA M5; the forming bar is dropped. ${WF_NOTE}`,
    runningText: "Running Gold MACD over OANDA history…",
    ownsReport: reportIs("macd-gold"),
  },
};

export const SMC_GOLD_SPEC: StrategySpec = {
  tag: "smc-gold",
  shortName: "Gold SMC",
  longName: "Gold SMC Sweep",
  title: "Gold SMC Sweep",
  badge: "ALERTS + TRACKING",
  subtitle: "4h / 8h swing pool swept → displacement ≥ 1.2 ATR → FVG / OB pullback · SL beyond the sweep · TP 2R",
  icon: Crosshair,
  symbol: "XAUUSD",
  market: "gold",
  price: { kind: "gold" },
  digits: 2,
  window: null,
  statusKey: "smcAlert",
  botControl: { id: "smc-alert", noun: "the gold SMC alerts", startLabel: "Start alerts", stopLabel: "Stop alerts" },
  autotrade: null,
  alertsOnlyNote:
    "Alerts only: a Telegram message for every setup, each one scored WIN / LOSS, and no order is ever placed. A pullback limit is valid for 3 hours and is cancelled if the 2R target comes first; a filled idea is held for at most 1 day. An idea that never fills shows as Not filled and is not in the win rate. The 10-year test of this model lost money, so this page builds its own live record first.",
  ownsSignal: tagIs("smc-gold"),
  emptySignals: "No Gold SMC ideas in this period yet. Every setup the alert bot sends to Telegram is tracked here.",
  extras: "smc",
  backtest: {
    run: (p) => Api.runSmcBacktest(p as any),
    defaults: () => ({
      startDate: isoDaysAgo(365),
      endDate: isoDaysAgo(0),
      balanceUsd: 5000,
      values: { rr: 2, risk_per_trade_pct: 1, pools: "both", trend_only: false },
    }),
    fields: [
      { kind: "slider", key: "rr", label: "Target", min: 1, max: 4, step: 0.5, fmt: r1 },
      RISK(0.25, 5, 0.25),
      {
        kind: "choice",
        key: "pools",
        label: "Pools",
        options: [
          { value: "both", label: "4h+8h" },
          { value: "4h", label: "4h" },
          { value: "8h", label: "8h" },
        ],
      },
      { kind: "toggle", key: "trend_only", label: "With H1 trend only" },
    ],
    targetRr: (v) => num(v.rr, 2),
    historyRr: (p) => (Number(p.rr) > 0 ? Number(p.rr) : null),
    reportLabel: (v) => `${v.pools === "both" ? "4h+8h" : v.pools} pools · ${r1(num(v.rr))} target${v.trend_only ? " · H1 trend only" : ""}`,
    dataLabel: "XAU_USD M5 · same setups as the live alerts · bid/ask fills · stop-first",
    note: `Every alert is its own trade, like the live record. Limit at the FVG edge (else the OB) for 3 hours, cancelled if the target comes first; SL beyond the sweep + 0.1 ATR + spread; held up to 1 day. Grade A = FVG + with the H1 trend. ${WF_NOTE}`,
    runningText: "Replaying the gold SMC sweeps over OANDA XAU_USD history…",
    ownsReport: reportIs("smc-gold"),
  },
};

// ── Crypto ────────────────────────────────────────────────────────────────────────────────────────
export function cryptoRsiSpec(key: CryptoKey): StrategySpec {
  const c = cryptoSpec(key);
  const btc = key === "BTC";
  return {
    tag: c.strategyTag,
    shortName: `${key} RSI EMA`,
    longName: `${key} RSI EMA`,
    title: c.pair,
    badge: "RSI EMA",
    subtitle: `M15 EMA50/200 trend + RSI + M5 breakout · 1:1 · ${btc ? "12:00–18:00 UTC (18:00–24:00 Dhaka) session" : "24/7"} · Binance data, Coinbase live price`,
    icon: btc ? Bitcoin : Coins,
    symbol: c.display,
    market: "crypto",
    price: { kind: "crypto", key },
    digits: 2,
    window: btc ? { tz: "UTC", weekdaysOnly: false, parts: [{ from: 720, to: 1080, kind: "entry" }] } : null,
    statusKey: c.botKey as keyof BotStatus,
    autotrade: c.strategyTag,
    symbolNote: key === "SOL" ? "SOL is disabled for trading on your MT5 account" : undefined,
    ownsSignal: tagIs(c.strategyTag),
    emptySignals: `No ${key} RSI EMA signals in this period yet. Every signal the ${key} bot sends to Telegram appears here.`,
    indicators: { source: key, tf: "M5", label: "M5" },
    backtest: {
      run: (p) => Api.runCryptoBacktest(key, p as any),
      defaults: () => ({
        startDate: isoDaysAgo(30),
        endDate: isoDaysAgo(0),
        balanceUsd: 10000,
        values: { risk_per_trade_pct: 2, sl_atr: 1.5, tp_atr: 1.5, detection_lag_points: 0 },
      }),
      fields: [
        RISK(1, 10, 0.5),
        SL_ATR,
        TP_ATR,
        {
          kind: "slider",
          key: "detection_lag_points",
          label: "Lag pts",
          min: 0,
          max: 5,
          step: 0.25,
          fmt: (v) => v.toFixed(2),
          title: "Worse entry by this many price points, to test the up-to-60 s polling delay",
        },
      ],
      extraParams: CANDLES,
      targetRr: (v) => ratio(v.tp_atr, v.sl_atr),
      historyRr: (p) => ratio(p.tp_atr ?? Number(p.tp_candles) * 0.3, p.sl_atr ?? Number(p.sl_candles) * 0.3),
      reportLabel: (v) => `SL ${x1(num(v.sl_atr))} / TP ${x1(num(v.tp_atr))} ATR`,
      dataLabel: `${c.binance} M5/M15 · Binance history · EMA50/200 + RSI breakout · ${btc ? "12–18 UTC" : "24/7"}`,
      note: `Defaults = the live bot (SL 1.5x / TP 1.5x ATR = 1:1${btc ? ", the live 12–18 UTC session filter" : ", 24/7"}). Lag pts = a worse entry in price points, to test the 60 s poll. ${WF_NOTE}`,
      runningText: `Running ${key} RSI EMA over Binance history…`,
      ownsReport: reportIs(c.strategyTag),
    },
  };
}

export function nyorbSpec(key: CryptoKey): StrategySpec {
  const c = cryptoSpec(key);
  const tag = `nyorb-${key.toLowerCase()}`;
  return {
    tag,
    shortName: `${key} NY Range`,
    longName: `${key} NY opening range`,
    title: c.pair,
    badge: "NY OPEN RANGE",
    subtitle: "Range 13:30–14:30 UTC · first M5 close beyond it · stop at the far side · target 1.5R · flat at 21:00 UTC",
    icon: Ruler,
    symbol: c.display,
    market: "crypto",
    price: { kind: "crypto", key },
    digits: 2,
    window: {
      tz: "UTC",
      weekdaysOnly: false,
      parts: [
        { from: 810, to: 870, kind: "range" },
        { from: 870, to: 1200, kind: "entry" },
        { from: 1200, to: 1260, kind: "hold" },
      ],
    },
    statusKey: `nyorb${key.charAt(0)}${key.slice(1).toLowerCase()}` as keyof BotStatus,
    autotrade: key === "ETH" ? tag : null,
    alertsOnlyNote: key === "ETH" ? undefined : "No MT5 auto trade switch for this pair: signals go to Telegram only.",
    ownsSignal: tagIs(tag),
    emptySignals: `No ${key} NY range signals in this period yet. When the first M5 close breaks the 13:30–14:30 UTC range (19:30–20:30 Dhaka), it appears here and in Telegram.`,
    backtest: {
      run: (p) => Api.runNyorbBacktest(key, p as any),
      defaults: () => ({
        startDate: isoDaysAgo(90),
        endDate: isoDaysAgo(0),
        balanceUsd: 10000,
        values: { tp_r: 1.5, risk_per_trade_pct: 2, range_minutes: 60, long_only: false },
      }),
      fields: [
        { kind: "slider", key: "tp_r", label: "Target", min: 1, max: 3, step: 0.5, fmt: r1 },
        RISK(1, 10, 0.5),
        { kind: "choice", key: "range_minutes", label: "Range", options: [{ value: 30, label: "30 min" }, { value: 60, label: "60 min" }] },
        { kind: "toggle", key: "long_only", label: "Long only" },
      ],
      targetRr: (v) => num(v.tp_r, 1.5),
      historyRr: (p) => (Number(p.tp_r) > 0 ? Number(p.tp_r) : null),
      reportLabel: (v) => `${num(v.range_minutes)}-min range · ${r1(num(v.tp_r))} target${v.long_only ? " · long only" : ""}`,
      dataLabel: `${c.binance} M5 · Binance history · 0.06% round-trip cost · stop-first`,
      note: `Validated 2026-10-09 on ETH: 60-min range, 1.5R target → 47% win, PF 1.23, positive in 5 of 6 windows. Thin edge, sensitive to spread. ${WF_NOTE}`,
      runningText: `Replaying the NY range breakout over ${c.binance} history…`,
      ownsReport: reportIs(tag),
    },
  };
}

// ── CFD opening ranges (OANDA) ────────────────────────────────────────────────────────────────────
export function orbSpec(market: OrbMarket): StrategySpec {
  const nas = market === "NAS";
  const tag = nas ? "orb-nas" : "orb-oil";
  const title = nas ? "NASDAQ 100" : "WTI Crude Oil";
  const instrument = nas ? "NAS100_USD" : "WTICO_USD";
  return {
    tag,
    shortName: nas ? "NASDAQ Range" : "Oil Range",
    longName: `${title} open range`,
    title,
    badge: "OPEN RANGE",
    subtitle: nas
      ? "Range 09:30–10:30 NY · first M5 close beyond it (until 13:30 NY) · stop at the far side · target 1R · flat 15:30 NY · one trade a day"
      : "Range 03:00–04:00 NY · first M5 close beyond it (until 07:00 NY) · stop at the middle of the range · target 2R · flat 09:00 NY · one trade a day",
    icon: Ruler,
    symbol: nas ? "NAS100" : "USOIL",
    market: "cfd",
    price: { kind: "watch", symbol: nas ? "NAS100" : "USOIL" },
    digits: nas ? 1 : 3,
    window: nas
      ? {
          tz: "America/New_York",
          weekdaysOnly: true,
          parts: [
            { from: 570, to: 630, kind: "range" },
            { from: 630, to: 810, kind: "entry" },
            { from: 810, to: 930, kind: "hold" },
          ],
        }
      : {
          tz: "America/New_York",
          weekdaysOnly: true,
          parts: [
            { from: 180, to: 240, kind: "range" },
            { from: 240, to: 420, kind: "entry" },
            { from: 420, to: 540, kind: "hold" },
          ],
        },
    statusKey: nas ? "orbNas" : "orbOil",
    botControl: { id: tag as BotId, noun: `the ${title} range bot`, startLabel: "Start bot", stopLabel: "Stop bot" },
    autotrade: tag,
    ownsSignal: tagIs(tag),
    emptySignals: `No ${title} range signals in this period yet. The bot takes at most one trade a New York day.`,
    backtest: {
      run: (p) => Api.runOrbBacktest(market, p as any),
      defaults: () => ({
        startDate: isoDaysAgo(365),
        endDate: isoDaysAgo(0),
        balanceUsd: 5000,
        values: { tp_r: nas ? 1 : 2, risk_per_trade_pct: 5, range_minutes: 60, stop: nas ? "far" : "mid", long_only: false },
      }),
      fields: [
        { kind: "slider", key: "tp_r", label: "Target", min: 0.5, max: 3, step: 0.5, fmt: r1 },
        RISK(0.5, 10, 0.5),
        { kind: "choice", key: "range_minutes", label: "Range", options: [{ value: 30, label: "30 min" }, { value: 60, label: "60 min" }] },
        { kind: "choice", key: "stop", label: "Stop", options: [{ value: "far", label: "Far side" }, { value: "mid", label: "Middle" }] },
        { kind: "toggle", key: "long_only", label: "Long only" },
      ],
      targetRr: (v) => num(v.tp_r, 1),
      historyRr: (p) => (Number(p.tp_r) > 0 ? Number(p.tp_r) : null),
      reportLabel: (v) =>
        `${num(v.range_minutes)}-min range · stop ${v.stop === "mid" ? "middle" : "far side"} · ${r1(num(v.tp_r))} target${v.long_only ? " · long only" : ""}`,
      dataLabel: `${instrument} M5 · buys at ask, sells at bid · stop-first · compounding`,
      note: nas
        ? `Research 2026-12-01 (1 year M5): picked on Dec–Jul, positive on unseen Aug–Nov. Thin edge (~+0.05R per trade); nearby settings also positive. ${WF_NOTE}`
        : `Research 2026-12-01: fragile. Nearby settings lose and a slightly higher spread wipes the edge. Oil rose ~40% this year, so the long-only numbers are flattered. ${WF_NOTE}`,
      runningText: `Replaying the ${title} range breakout over OANDA history…`,
      ownsReport: reportIs(tag),
    },
  };
}
