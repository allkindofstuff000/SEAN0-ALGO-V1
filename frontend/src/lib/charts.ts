// Charts page (owner's Replit design, 2026-12-19): the six markets, the timeframes and the live feeds behind them.
// Gold 1m-1H = the OANDA tick stream; crypto = Coinbase; NASDAQ / oil and gold 4H / 1D = OANDA every 2 s.
import { useQuery } from "@tanstack/react-query";
import { Api, openCandleStream, openChartStream, openCryptoCandleStream, type Candle, type CryptoKey, type StreamEvent } from "@/lib/api";

export type ChartSymbolId = "XAUUSD" | "BTCUSD" | "ETHUSD" | "SOLUSD" | "NAS100" | "USOIL";
export type ChartTimeframe = "1m" | "5m" | "15m" | "1H" | "4H" | "1D";

export type SymbolMeta = {
  id: ChartSymbolId;
  display: string;
  name: string;
  precision: number;
  minMove: number;
  crypto?: CryptoKey; // set = trades 24/7 on the Coinbase feed
};

export const CHART_SYMBOLS: SymbolMeta[] = [
  { id: "XAUUSD", display: "XAU/USD", name: "Gold Spot", precision: 2, minMove: 0.01 },
  { id: "BTCUSD", display: "BTC/USD", name: "Bitcoin", precision: 1, minMove: 0.1, crypto: "BTC" },
  { id: "ETHUSD", display: "ETH/USD", name: "Ethereum", precision: 2, minMove: 0.01, crypto: "ETH" },
  { id: "SOLUSD", display: "SOL/USD", name: "Solana", precision: 2, minMove: 0.01, crypto: "SOL" },
  { id: "NAS100", display: "NAS100", name: "US Tech 100", precision: 1, minMove: 0.1 },
  { id: "USOIL", display: "USOIL", name: "WTI Crude", precision: 2, minMove: 0.01 },
];

export const TIMEFRAMES: { id: ChartTimeframe; api: string; seconds: number }[] = [
  { id: "1m", api: "M1", seconds: 60 },
  { id: "5m", api: "M5", seconds: 300 },
  { id: "15m", api: "M15", seconds: 900 },
  { id: "1H", api: "H1", seconds: 3600 },
  { id: "4H", api: "H4", seconds: 14400 },
  { id: "1D", api: "D", seconds: 86400 },
];
export const tfSpec = (id: ChartTimeframe) => TIMEFRAMES.find((t) => t.id === id) ?? TIMEFRAMES[1];

/** Round half up on the decimal value, like the chart's own price labels (toFixed turns 3657.895 into 3657.89). */
export function fmtNum(v: number, digits: number): string {
  const k = 10 ** digits;
  return (Math.round(v * k + 1e-6) / k).toFixed(digits);
}
/** "+1.25%", "-0.40%", and never "-0.00%". */
export function fmtChange(pct: number): string {
  const s = fmtNum(pct, 2);
  return Number(s) === 0 ? "0.00%" : `${pct > 0 ? "+" : ""}${s}%`;
}

export type ChartFeed = {
  load: () => Promise<{ candles: Candle[] }>;
  open: (onEvent: (e: StreamEvent) => void, onError: () => void) => EventSource;
};

const BARS = 800;

export function chartFeed(s: SymbolMeta, timeframe: ChartTimeframe): ChartFeed {
  const tf = tfSpec(timeframe).api;
  const crypto = s.crypto;
  if (crypto)
    return { load: () => Api.cryptoCandles(crypto, tf, BARS), open: (ev, err) => openCryptoCandleStream(crypto, tf, ev, err) };
  if (s.id === "XAUUSD" && tf !== "H4" && tf !== "D")
    return { load: () => Api.candles(tf, BARS), open: (ev, err) => openCandleStream(tf, ev, err) };
  return { load: () => Api.chartCandles(s.id, tf, BARS), open: (ev, err) => openChartStream(s.id, tf, ev, err) };
}

/** Live price + day change (24 h for crypto) of all six markets: one request every 2.5 s. */
export function useChartQuotes() {
  return useQuery({ queryKey: ["chart-quotes"], queryFn: Api.chartQuotes, refetchInterval: 2_500, retry: 1 });
}

// ── Small per-browser preferences (last symbol, timeframe, layout, drawn levels) ─────────────────────────────────
export function readPref<T extends string>(key: string, fallback: T, allowed: readonly string[]): T {
  try {
    const v = localStorage.getItem(key);
    if (v && allowed.includes(v)) return v as T;
  } catch {
    /* storage unavailable */
  }
  return fallback;
}
export function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

/** Horizontal levels the user drew, per market. Kept across timeframes and reloads. */
export type Levels = Partial<Record<ChartSymbolId, number[]>>;
const LEVELS_KEY = "charts2.levels";
export function readLevels(): Levels {
  try {
    const raw = JSON.parse(localStorage.getItem(LEVELS_KEY) || "{}");
    const out: Levels = {};
    for (const s of CHART_SYMBOLS) {
      const v = Array.isArray(raw?.[s.id]) ? raw[s.id].filter((n: unknown) => typeof n === "number" && Number.isFinite(n)) : [];
      if (v.length) out[s.id] = v;
    }
    return out;
  } catch {
    return {};
  }
}
export const writeLevels = (l: Levels) => writePref(LEVELS_KEY, JSON.stringify(l));
