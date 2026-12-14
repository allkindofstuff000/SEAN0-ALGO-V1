import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Api, type BotId, type CryptoKey, type NyorbBacktestParams, type OrbBacktestParams, type OrbMarket, type RsiBacktestParams, type SmcBacktestParams, type VwapStBacktestParams } from "@/lib/api";

// ── Live data queries ────────────────────────────────────────────────────────
export function useCandles(tf: string, count = 240) {
  return useQuery({
    queryKey: ["candles", tf, count],
    queryFn: () => Api.candles(tf, count),
    refetchInterval: 60_000,
  });
}

export function useLivePrice() {
  return useQuery({
    queryKey: ["live-price"],
    queryFn: Api.livePrice,
    refetchInterval: 3_000,
  });
}

// ── BTC (Binance data mirror) ────────────────────────────────────────────────
export function useBtcCandles(tf: string, count = 240) {
  return useQuery({
    queryKey: ["btc-candles", tf, count],
    queryFn: () => Api.btcCandles(tf, count),
    refetchInterval: 60_000,
  });
}

export function useBtcLivePrice() {
  return useQuery({
    queryKey: ["btc-live-price"],
    queryFn: Api.btcLivePrice,
    refetchInterval: 3_000,
  });
}

// ── Any crypto pair (BTC / ETH / SOL) ─────────────────────────────────────
export function useCryptoCandles(symbol: CryptoKey, tf: string, count = 240) {
  return useQuery({
    queryKey: ["crypto-candles", symbol, tf, count],
    queryFn: () => Api.cryptoCandles(symbol, tf, count),
    refetchInterval: 60_000,
  });
}

export function useCryptoLivePrice(symbol: CryptoKey) {
  return useQuery({
    queryKey: ["crypto-live-price", symbol],
    queryFn: () => Api.cryptoLivePrice(symbol),
    refetchInterval: 3_000,
  });
}

export function useRunCryptoBacktest(symbol: CryptoKey) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: RsiBacktestParams) => Api.runCryptoBacktest(symbol, p),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["backtest-history"] });
    },
  });
}

export function useRunSmcBacktest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: SmcBacktestParams) => Api.runSmcBacktest(p),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["backtest-history"] });
    },
  });
}

export function useRunOrbBacktest(market: OrbMarket) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: OrbBacktestParams) => Api.runOrbBacktest(market, p),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["backtest-history"] });
    },
  });
}

export function useRunNyorbBacktest(symbol: CryptoKey) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: NyorbBacktestParams) => Api.runNyorbBacktest(symbol, p),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["backtest-history"] });
    },
  });
}

export function useMarketStatus() {
  return useQuery({
    queryKey: ["market-status"],
    queryFn: Api.marketStatus,
    refetchInterval: 30_000,
  });
}

export function useBotStatus() {
  return useQuery({
    queryKey: ["bot-status"],
    queryFn: Api.botStatus,
    refetchInterval: 5_000,
  });
}

// The navbar only needs the active-plan count badge: it polls every 60 s (88 KB a call). The Plans page
// itself keeps 10 s. Both share the "plans" query, so the fastest mounted interval wins.
export function usePlans(intervalMs = 10_000) {
  return useQuery({
    queryKey: ["plans"],
    queryFn: () => Api.plans(),
    refetchInterval: intervalMs,
  });
}

export function useOpenTrades() {
  return useQuery({
    queryKey: ["open-trades"],
    queryFn: () => Api.openTrades(),
    refetchInterval: 5_000,
  });
}

export function useAutotrade(strategy: string) {
  return useQuery({
    queryKey: ["autotrade", strategy],
    queryFn: () => Api.autotrade(strategy),
    refetchInterval: 5_000,
  });
}

// Live Bot page: prices of every traded symbol + the dollar index (server caches 15 s).
export function useMarketWatch() {
  return useQuery({ queryKey: ["market-watch"], queryFn: Api.marketWatch, refetchInterval: 10_000 });
}

// Server health: bot heartbeats, stalled bots, and the round trip time (latency_ms).
export function useHealth() {
  return useQuery({ queryKey: ["health"], queryFn: Api.health, refetchInterval: 10_000 });
}

// Every auto trade switch + the PC program (MT5 bridge) status in one call.
export function useAutotradeAll() {
  return useQuery({ queryKey: ["autotrade-all"], queryFn: Api.autotradeAll, refetchInterval: 5_000 });
}

export function useBacktestHistory() {
  return useQuery({
    queryKey: ["backtest-history"],
    queryFn: () => Api.backtestHistory(150), // all that Mongo keeps, so every page finds its own runs
    retry: false,
    refetchInterval: 30_000,
  });
}

export function useLiveSignals(limit = 500) {
  return useQuery({
    queryKey: ["live-signals", limit],
    queryFn: () => Api.liveSignals(limit),
    refetchInterval: 30_000, // 262 KB raw a call on 9 pages; outcomes resolve within minutes anyway
  });
}

// ── Mutations ────────────────────────────────────────────────────────────────

// RSI EMA forex engine backtest (POST /backtest)
export function useRunRsiBacktest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: RsiBacktestParams) => Api.runRsiBacktest(params),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["backtest-history"] }),
  });
}

// VWAP + Supertrend backtest (POST /api/vwap-st/backtest)
export function useRunVwapStBacktest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: VwapStBacktestParams) => Api.runVwapStBacktest(params),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["backtest-history"] }),
  });
}

// BTC RSI EMA backtest (POST /api/btc/backtest) — same param shape as RSI EMA
export function useRunBtcBacktest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: RsiBacktestParams) => Api.runBtcBacktest(params),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["backtest-history"] }),
  });
}

// Gold MACD day-trade backtest (POST /api/macd-gold/backtest) — RSI param shape
export function useRunMacdGoldBacktest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: RsiBacktestParams) => Api.runMacdGoldBacktest(params),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["backtest-history"] }),
  });
}

export function useBotControl() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      action,
      strategy,
    }: {
      action: "START" | "STOP";
      strategy: BotId;
    }) => (action === "START" ? Api.startBot(strategy) : Api.stopBot(strategy)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bot-status"] });
    },
  });
}
