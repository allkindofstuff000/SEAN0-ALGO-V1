// Real backend API client for the SEAN-ALGO FastAPI server.
// The dashboard is served by the same FastAPI app, so all paths are same-origin.
// For local dev against the VPS, set VITE_API_BASE=http://72.62.200.207:8000

export const API_BASE: string =
  (import.meta as any).env?.VITE_API_BASE?.replace(/\/$/, "") || "";

export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

async function http<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(path), {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!res.ok) {
    let detail = "";
    try {
      const j = await res.json();
      detail = j?.detail || JSON.stringify(j);
    } catch {
      detail = await res.text().catch(() => "");
    }
    // The domain's login gate (nginx + web/auth.py) answers 401 "login required" once the session ends.
    if (res.status === 401 && detail === "login required") {
      const here = window.location.pathname + window.location.search;
      window.location.assign(`/login?next=${encodeURIComponent(here)}`);
    }
    throw new Error(`${res.status} ${res.statusText}${detail ? ` — ${detail}` : ""}`);
  }
  return res.json() as Promise<T>;
}

export const apiGet = <T>(path: string) => http<T>(path);
export const apiDelete = <T>(path: string) => http<T>(path, { method: "DELETE" });
export const apiPost = <T>(path: string, body?: unknown) =>
  http<T>(path, { method: "POST", body: body ? JSON.stringify(body) : undefined });

// ── Types ──────────────────────────────────────────────────────────────────
export type Candle = {
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  complete?: boolean;
};

export type LivePrice = {
  price: number;
  time: number;
  initialized: boolean;
};

export type MarketStatus = {
  open: boolean;
  closed: boolean;
  reason: string | null;
  nextOpen: string | null;
};

export type BotStatus = {
  rsiEma: { running: boolean; pid: number | null; startedAt: string | null };
  vwapSt: { running: boolean; pid: number | null; startedAt: string | null };
  btcRsiEma: { running: boolean; pid: number | null; startedAt: string | null };
  ethRsiEma: { running: boolean; pid: number | null; startedAt: string | null };
  solRsiEma: { running: boolean; pid: number | null; startedAt: string | null };
  nyorbEth: { running: boolean; pid: number | null; startedAt: string | null };
  macdGold: { running: boolean; pid: number | null; startedAt: string | null };
  orbNas?: { running: boolean; pid: number | null; startedAt: string | null };
  orbOil?: { running: boolean; pid: number | null; startedAt: string | null };
  smcAlert?: { running: boolean; pid: number | null; startedAt: string | null };
  vwapScalp?: { running: boolean; pid: number | null; startedAt: string | null };
  rsiEth: Record<string, any>;
  anyRunning: boolean;
  market: MarketStatus;
};

// ── RSI EMA forex backtest (POST /backtest) ──────────────────────────────────
export type RsiBacktestParams = {
  start_date?: string | null;
  end_date?: string | null;
  sl_candles: number; // ×0.3 → ATR mult (5 → 1.5×ATR); old servers only
  tp_candles: number; // ×0.3 → ATR mult (10 → 3.0×ATR); old servers only
  sl_atr?: number; // exact SL ATR multiple (wins over sl_candles)
  tp_atr?: number; // exact TP ATR multiple (wins over tp_candles)
  starting_balance: number;
  risk_per_trade_pct: number; // 1–10
  detection_lag_seconds?: number; // honest M1-drift fill N sec after the signal bar (models the 60s poll)
};

export type RsiMetrics = {
  total_trades: number;
  wins: number;
  losses: number;
  win_rate: number;
  profit_factor: number;
  average_r: number;
  max_drawdown_r: number;
  ending_balance: number;
  detection_lag_seconds?: number;
  data_completeness_pct?: number;
  data_missing_bars?: number;
  data_gap_days?: { date: string; actual: number; missing: number }[];
};

export type RsiTrade = {
  timestamp: string;
  entry_timestamp: string;
  exit_timestamp: string;
  direction: "BUY" | "SELL";
  entry_price: number;
  exit_price: number;
  sl: number;
  tp: number;
  result: "WIN" | "LOSS";
  R_multiple: number;
  position_size: number;
  pnl: number;
  equity_before: number;
  equity_after: number;
  rsi: number;
  atr: number;
  reason: string;
  exit_reason: string;
  bars_held: number;
};

export type RsiBacktestResult = {
  metrics: RsiMetrics;
  trades: RsiTrade[];
  equity_curve: { trade: number; equity: number; ts: string }[];
  mongo_id?: string;
  error?: string;
};

// ── VWAP + Supertrend backtest (POST /api/vwap-st/backtest) ─────────────────
export type VwapStBacktestParams = {
  start_date?: string | null;
  end_date?: string | null;
  starting_balance: number;
  risk_per_trade_pct: number;
  st_period: number;
  st_mult: number;
  sl_atr: number;
  tp_atr: number;
  max_hold_bars: number;
  detection_lag_seconds?: number; // honest M1-drift fill N sec after the signal bar (models the 60s poll)
};

// VWAP+ST backtest returns the same shape as the RSI EMA one (metrics + trades + equity_curve)
export type VwapStBacktestResult = RsiBacktestResult;

export type BacktestHistoryItem = {
  _id: string;
  saved_at: string;
  trade_count: number;
  params: {
    start_date?: string;
    end_date?: string;
    sl_candles?: number;
    tp_candles?: number;
    starting_balance?: number;
    risk_per_trade_pct?: number;
    strategy?: string;
    [k: string]: any;
  };
  metrics: Record<string, any>;
};

export type LiveSignal = {
  _id: string;
  sent_at?: string;
  timestamp?: number;
  candle_time_utc?: string | null;
  symbol: string;
  direction: string;
  entry_price: number;
  stop_loss?: number | null;
  take_profit?: number | null;
  atr?: number;
  score?: number;
  strength?: string;
  session?: string;
  market_regime?: string;
  reason?: string;
  signal_kind?: string;
  strategy?: string;
  strategyName?: string;
  telegram_sent?: boolean;
  outcome?: string | null;
  exit_price?: number | null;
  outcome_note?: string | null;
  // Extra context for the click-to-expand detail view
  score_threshold?: number;
  regime_confidence?: number;
  trend_alignment?: boolean;
  price_trigger?: boolean;
  rsi_filter?: boolean;
  atr_expansion?: boolean;
  marked_at?: string | null;
  entry_time_utc?: string | null;
  flat_at_utc?: string | null;
  range_high?: number | null;
  range_low?: number | null;
  tp_r?: number | null;
  // Gold SMC tracking (limit-entry ideas)
  entry_type?: "limit" | "market" | null;
  order_valid_until_utc?: string | null;
  filled_at_utc?: string | null;
  fill_price?: number | null;
  hold_h?: number | null;
  grade?: string | null;
  pool_label?: string | null;
  pool?: number | null;
  sweep_ext?: number | null;
  fvg?: number[] | null;
  ob?: number[] | null;
  h1_trend?: string | null;
  planned_entry?: number | null;
};

// ── Crypto pairs (BTC / ETH / SOL) — one registry for charts, bots and pages ─
export type CryptoKey = "BTC" | "ETH" | "SOL";
export type BotId = "rsi-ema" | "vwap-st" | "btc-rsi-ema" | "eth-rsi-ema" | "sol-rsi-ema" | "nyorb-eth" | "macd-gold" | "orb-nas" | "orb-oil" | "smc-alert" | "vwap-scalp";

// NY opening-range breakout backtest (POST /api/nyorb/{symbol}/backtest)
export type NyorbBacktestParams = {
  start_date?: string | null;
  end_date?: string | null;
  tp_r: number;
  range_minutes: number;
  long_only: boolean;
  starting_balance: number;
  risk_per_trade_pct: number;
};
// CFD opening-range breakout backtest (POST /api/orb/{market}/backtest) — NASDAQ / WTI on OANDA
export type OrbMarket = "NAS" | "OIL";
export type OrbBacktestParams = {
  start_date?: string | null;
  end_date?: string | null;
  tp_r: number;
  range_minutes: number;
  stop: "far" | "mid";
  long_only: boolean;
  starting_balance: number;
  risk_per_trade_pct: number;
};
export type SmcBacktestParams = {
  start_date?: string | null;
  end_date?: string | null;
  rr: number;
  pools: "both" | "4h" | "8h";
  trend_only: boolean;
  starting_balance: number;
  risk_per_trade_pct: number;
};
export type CryptoSpec = {
  key: CryptoKey;
  display: string; // BTCUSD
  pair: string; // BTC/USD
  name: string;
  binance: string; // BTCUSDT
  strategyTag: string; // Mongo tag on signals + backtests
  botId: BotId; // /api/bot/<botId>/start|stop
  botKey: "btcRsiEma" | "ethRsiEma" | "solRsiEma"; // key inside /api/bot/status
};
export const CRYPTO_SYMBOLS: CryptoSpec[] = [
  { key: "BTC", display: "BTCUSD", pair: "BTC/USD", name: "Bitcoin", binance: "BTCUSDT", strategyTag: "rsi-btc", botId: "btc-rsi-ema", botKey: "btcRsiEma" },
  { key: "ETH", display: "ETHUSD", pair: "ETH/USD", name: "Ethereum", binance: "ETHUSDT", strategyTag: "rsi-eth", botId: "eth-rsi-ema", botKey: "ethRsiEma" },
  { key: "SOL", display: "SOLUSD", pair: "SOL/USD", name: "Solana", binance: "SOLUSDT", strategyTag: "rsi-sol", botId: "sol-rsi-ema", botKey: "solRsiEma" },
];
export const cryptoSpec = (key: CryptoKey): CryptoSpec => CRYPTO_SYMBOLS.find((s) => s.key === key) ?? CRYPTO_SYMBOLS[0];

// ── Endpoints ────────────────────────────────────────────────────────────────
export type AutotradeState = {
  strategy: string;
  label: string;
  enabled: boolean;
  risk_usd: number;
  last_action?: string | null;
  min_risk?: { usd: number; lots: number; symbol: string; signal_at?: string } | null;
  updated_at?: string | null;
  pin_configured: boolean;
  placer: {
    online: boolean;
    age_s: number | null;
    account_type?: string;
    server?: string;
    currency?: string;
    balance?: number;
    equity?: number;
    algo_button?: boolean;
    open_position?: string;
    last_action?: string;
  };
};

// Own analysis: hand-made trade plans watched by the PC program (zone alerts).
export type PlanCondition = Record<string, number>;
export type PlanEvent = { t: string; kind: string; text: string };
export type TradePlan = {
  id: string;
  name: string;
  symbol: string;
  strategy?: string;
  direction: "BUY" | "SELL" | string;
  status: string;
  status_text?: string;
  created_utc: string;
  updated_utc?: string;
  expires_utc?: string | null;
  group?: string | null;
  risk_usd?: number | null;
  levels: { zone_low?: number; zone_high?: number; entry?: number; stop_loss?: number; take_profit?: number; tp1?: number };
  conditions?: { arm?: PlanCondition; fire?: PlanCondition; void?: PlanCondition[]; cancel_price?: number };
  analysis?: string;
  note?: string;
  source?: string;
  events?: PlanEvent[];
  signal?: { price: number; at: string; risk_usd?: number; auto?: boolean };
  order?: { ticket?: string | null; text?: string; risk_usd?: number; at?: string; auto?: boolean };
  result?: { outcome: string; pnl?: number | null; exit_price?: number; how?: string; closed_at?: string; hypothetical?: boolean };
  last_price?: number | null;
  last_price_at?: string | null;
  journal?: { url: string; at?: string; bytes?: number } | null;
  journal_notes?: string;
  settings?: { min_rr_live?: number; max_entry_slip?: number; fire_max_age_min?: number; max_spread?: number;
    tp1_close_pct?: number; be_at_tp1?: boolean; paused?: boolean; valid_from_utc?: string };
};
export type PlansResponse = { plans: TradePlan[]; placer: AutotradeState["placer"]; server_time: string };

/** One open MT5 position, as reported by the PC program (strategy order, My Plans order or manual trade). */
export type OpenPosition = {
  ticket: string; symbol: string; side: "BUY" | "SELL"; volume: number | null; open_price: number | null;
  sl: number | null; tp: number | null; price: number | null; profit: number | null; open_time_utc: string;
  source: "strategy" | "plan" | "manual"; strategy: string | null; label: string; tp1_done?: boolean;
};
/** A strategy signal with no outcome yet, at the live price. */
export type OpenSignal = {
  id: string; strategy: string | null; name: string | null; symbol: string; direction: "BUY" | "SELL";
  entry: number; stop_loss: number; take_profit: number; sent_at: string; flat_at_utc?: string | null;
  entry_type?: string; pending?: boolean; filled_at_utc?: string | null; order_valid_until_utc?: string | null;
  price: number | null; points: number | null; r_now: number | null; rr: number | null; to_tp: number | null;
  on_mt5: { ticket: string; volume: number | null; open_price: number | null; profit: number | null; source: string }[] | null;
};
export type OpenTradesResponse = {
  signals: OpenSignal[]; positions: OpenPosition[]; positions_age_s: number | null; positions_live: boolean;
  placer_online: boolean;
  account: { account_type?: string; server?: string; balance?: number; equity?: number; currency?: string };
};

/** One market in the Charts watchlist (GET /api/chart/quotes). change_pct: vs the last daily close, crypto vs 24 h ago. */
export type ChartQuote = { symbol: string; price: number | null; prev: number | null; basis: string; change_pct: number | null };

/** One row of the Live Bot market watch (GET /api/market-watch). */
export type MarketWatchItem = {
  symbol: string; name: string; price: number; digits: number; prev: number | null; change_pct: number | null;
  spark: number[]; source: string; time: string | null; change_basis?: string;
};
/** GET /api/health (only the fields the Live Bot page reads). */
export type HealthStatus = {
  status: string; bot_heartbeats: Record<string, number>; bot_stalled: string[]; stopped_units: string[];
  market_open: boolean; mongo_available: boolean; latency_ms?: number;
};
// Trade Tracking: MT5 account journal synced by the SeanAlgoTracker EA (/api/tracking/*, login only)
export type TrackedAccount = {
  id: number; name: string; broker: string; login: string; server: string; currency: string;
  balance: number | null; equity: number | null; status: "online" | "offline" | "never";
  tradeCount: number; lastSyncAt: string | null; createdAt: string;
  // "ea" = the SeanAlgoTracker EA posts; "password" = the server logs in with the investor password
  mode: "ea" | "password"; syncError: string | null; lastTryAt: string | null; hasPassword: boolean;
};
export type TrackedTrade = {
  id: string; accountId: number; ticket: string; symbol: string; side: "BUY" | "SELL"; lots: number | null;
  openPrice: number | null; closePrice: number | null; openedAt: string | null; closedAt: string;
  profit: number; commission: number; swap: number; magic?: number | null; comment?: string | null;
};
export type TrackedCashFlow = { accountId: number; kind: string; amount: number; at: string };
export type TrackedPosition = {
  accountId: number; ticket: string; symbol: string; side: "BUY" | "SELL"; lots: number; openPrice: number;
  currentPrice: number | null; profit: number; openedAt: string | null; sl?: number | null; tp?: number | null;
  magic?: number | null;
};
export type TrackingDashboard = {
  accounts: TrackedAccount[]; trades: TrackedTrade[]; cashFlows: TrackedCashFlow[];
  openPositions: TrackedPosition[]; startingBalance: number; lastSyncAt: string | null;
};
export type NewTrackedAccount = {
  name: string; broker: string; login: string; server: string; currency: string;
  mode?: "ea" | "password"; password?: string;
};

export type AutotradeAll = { strategies: AutotradeState[]; placer: AutotradeState["placer"] & { version?: string } };

export const Api = {
  /** Charts page: live price + day change of its six markets, and the OANDA candles the gold stream does not hold. */
  chartQuotes: () => apiGet<{ quotes: ChartQuote[]; time: string }>("/api/chart/quotes"),
  chartCandles: (symbol: string, tf: string, count = 800) =>
    apiGet<{ candles: Candle[]; granularity: string; source: string }>(`/api/chart/${symbol}/candles/${tf}?count=${count}`),
  marketWatch: () => apiGet<{ items: MarketWatchItem[]; time: string }>("/api/market-watch"),
  health: async () => {
    const t0 = performance.now();
    const h = await apiGet<HealthStatus>("/api/health");
    return { ...h, latency_ms: Math.round(performance.now() - t0) };
  },
  autotradeAll: () => apiGet<AutotradeAll>("/api/autotrade"),
  trackingDashboard: (p: { accountId?: number; from?: string }) => {
    const q = new URLSearchParams();
    if (p.accountId != null) q.set("accountId", String(p.accountId));
    if (p.from) q.set("from", p.from);
    const qs = q.toString();
    return apiGet<TrackingDashboard>(qs ? `/api/tracking/dashboard?${qs}` : "/api/tracking/dashboard");
  },
  createTrackedAccount: (body: NewTrackedAccount) =>
    apiPost<{ account: TrackedAccount; syncKey: string | null }>("/api/tracking/accounts", body),
  setTrackedPassword: (id: number, password: string) =>
    apiPost<{ account: TrackedAccount }>(`/api/tracking/accounts/${id}/password`, { password }),
  syncTrackedAccount: (id: number) => apiPost<{ ok: boolean }>(`/api/tracking/accounts/${id}/sync`),
  rotateTrackedKey: (id: number) =>
    apiPost<{ account: TrackedAccount; syncKey: string }>(`/api/tracking/accounts/${id}/key`),
  deleteTrackedAccount: (id: number) => apiDelete<{ ok: boolean }>(`/api/tracking/accounts/${id}`),
  plans: (limit = 200) => apiGet<PlansResponse>(`/api/plans?limit=${limit}`),
  openTrades: () => apiGet<OpenTradesResponse>("/api/open-trades"),
  autotrade: (strategy: string) => apiGet<AutotradeState>(`/api/autotrade/${strategy}`),
  setAutotrade: (strategy: string, body: { enabled?: boolean; risk_usd?: number; pin?: string }) =>
    apiPost<AutotradeState>(`/api/autotrade/${strategy}`, body),
  candles: (tf: string, count = 240) =>
    apiGet<{ candles: Candle[]; granularity: string; source: string }>(
      `/api/candles/${tf}?count=${count}`,
    ),
  livePrice: () => apiGet<LivePrice>("/api/live/price"),
  marketStatus: () => apiGet<MarketStatus>("/api/market/status"),
  botStatus: () => apiGet<BotStatus>("/api/bot/status"),
  backtestHistory: (limit = 50) =>
    apiGet<{ reports: BacktestHistoryItem[]; count: number; mongo_available: boolean }>(`/backtest/history?limit=${limit}`),
  backtestReport: (id: string) => apiGet<RsiBacktestResult & { params?: any; saved_at?: string }>(`/backtest/history/${id}`),
  runRsiBacktest: (p: RsiBacktestParams) => apiPost<RsiBacktestResult>("/backtest", p),
  runVwapStBacktest: (p: VwapStBacktestParams) => apiPost<VwapStBacktestResult>("/api/vwap-st/backtest", p),
  // 500 = the server cap. At 100 the per-page histories were truncated (162 docs
  // across 7 strategies -> the VWAP page saw 25 of 40, BTC 48 of 78).
  liveSignals: (limit = 500) => apiGet<{ signals: LiveSignal[]; count: number }>(`/signals?limit=${limit}`),
  startBot: (strategy: BotId) =>
    apiPost<{ status: string; message: string }>(`/api/bot/${strategy}/start`),
  stopBot: (strategy: BotId) =>
    apiPost<{ status: string; message: string }>(`/api/bot/${strategy}/stop`),

  // ── BTC RSI EMA (Binance data mirror) ──────────────────────────────────────
  btcCandles: (tf: string, count = 240) =>
    apiGet<{ candles: Candle[]; granularity: string; source: string }>(
      `/api/btc/candles/${tf}?count=${count}`,
    ),
  btcLivePrice: () => apiGet<LivePrice>("/api/btc/price"),
  runBtcBacktest: (p: RsiBacktestParams) => apiPost<RsiBacktestResult>("/api/btc/backtest", p),

  // ── Any crypto pair (BTC / ETH / SOL): Coinbase live display, Binance history ──
  cryptoCandles: (symbol: CryptoKey, tf: string, count = 240) =>
    apiGet<{ candles: Candle[]; granularity: string; source: string }>(
      `/api/crypto/${symbol}/candles/${tf}?count=${count}`,
    ),
  cryptoLivePrice: (symbol: CryptoKey) => apiGet<LivePrice>(`/api/crypto/${symbol}/price`),
  runCryptoBacktest: (symbol: CryptoKey, p: RsiBacktestParams) =>
    apiPost<RsiBacktestResult>(`/api/crypto/${symbol}/backtest`, p),
  runNyorbBacktest: (symbol: CryptoKey, p: NyorbBacktestParams) =>
    apiPost<RsiBacktestResult>(`/api/nyorb/${symbol}/backtest`, p),

  runOrbBacktest: (market: OrbMarket, p: OrbBacktestParams) =>
    apiPost<RsiBacktestResult>(`/api/orb/${market}/backtest`, p),
  runSmcBacktest: (p: SmcBacktestParams) => apiPost<RsiBacktestResult>("/api/smc-gold/backtest", p),

  // ── Gold MACD day-trade (OANDA H1) ─────────────────────────────────────────
  runMacdGoldBacktest: (p: RsiBacktestParams) =>
    apiPost<RsiBacktestResult>("/api/macd-gold/backtest", p),
};

// ── SSE helper for live candle stream ────────────────────────────────────────
export type StreamEvent =
  | { type: "init"; candles: Record<string, Candle[]> }
  | { type: "tick"; timeframe: string; candles: Record<string, Candle> }
  | { type: "candle"; timeframe: string; candle: Candle }
  | { type: "status"; status: any }
  | { type: "heartbeat"; time: number };

export function openCandleStream(
  tf: string,
  onEvent: (e: StreamEvent) => void,
  onError?: (e: Event) => void,
): EventSource {
  const es = new EventSource(apiUrl(`/api/stream/${tf}`));
  es.onmessage = (m) => {
    try {
      onEvent(JSON.parse(m.data));
    } catch {
      /* ignore malformed */
    }
  };
  if (onError) es.onerror = onError;
  return es;
}

// Any crypto pair's live candle stream (polling SSE — /api/crypto/{symbol}/stream)
export function openCryptoCandleStream(
  symbol: CryptoKey,
  tf: string,
  onEvent: (e: StreamEvent) => void,
  onError?: (e: Event) => void,
): EventSource {
  const es = new EventSource(apiUrl(`/api/crypto/${symbol}/stream/${tf}`));
  es.onmessage = (m) => {
    try {
      onEvent(JSON.parse(m.data));
    } catch {
      /* ignore malformed */
    }
  };
  if (onError) es.onerror = onError;
  return es;
}

// NASDAQ / oil candles, gold 4H + 1D (OANDA every 2 s, /api/chart/{symbol}/stream)
export function openChartStream(
  symbol: string,
  tf: string,
  onEvent: (e: StreamEvent) => void,
  onError?: (e: Event) => void,
): EventSource {
  const es = new EventSource(apiUrl(`/api/chart/${symbol}/stream/${tf}`));
  es.onmessage = (m) => {
    try {
      onEvent(JSON.parse(m.data));
    } catch {
      /* ignore malformed */
    }
  };
  if (onError) es.onerror = onError;
  return es;
}

// BTC live candle stream (Binance data mirror, polling SSE — /api/btc/stream)
export function openBtcCandleStream(
  tf: string,
  onEvent: (e: StreamEvent) => void,
  onError?: (e: Event) => void,
): EventSource {
  const es = new EventSource(apiUrl(`/api/btc/stream/${tf}`));
  es.onmessage = (m) => {
    try {
      onEvent(JSON.parse(m.data));
    } catch {
      /* ignore malformed */
    }
  };
  if (onError) es.onerror = onError;
  return es;
}
