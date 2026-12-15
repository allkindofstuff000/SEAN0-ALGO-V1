// Shared strategy page in the owner's Replit design (copied from the VWAP + ST mock-up, 2026-12-15; every
// strategy page uses it since the same day): sub-tabs Overview / Backtest / Signal History, one header card
// with the live price and the MT5 auto trading strip, a 5-card live performance strip, then the tab body.
// Real data only; everything strategy-specific comes from the page's spec (lib/strategy-specs).
import { useEffect, useMemo, useRef, useState } from "react";
import { clsx } from "clsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart2, Bell, CandlestickChart, Info, LayoutGrid, Power, Send, TrendingUp } from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { LiveChart } from "@/components/LiveChart";
import { SignalHistoryCard } from "@/components/strategy/SignalHistoryCard";
import { BacktestPanel } from "@/components/strategy/BacktestPanel";
import { useBacktestHistory, useBotControl, useBotStatus, useLiveSignals, useMarketStatus } from "@/hooks/use-trading-data";
import { useToast } from "@/hooks/use-toast";
import { Api, type RsiBacktestResult } from "@/lib/api";
import { computeIndicators } from "@/lib/indicators";
import { fmtLocal } from "@/lib/tz";
import { dayBefore, splitWindow } from "@/lib/walkforward";
import {
  computeSignalStats,
  filterSignalsByTimeframe,
  fmtPf,
  fmtR,
  fmtShortDate,
  RISK_USD,
  summarize,
  toStratSignal,
  type BacktestConfig,
  type BacktestRun,
  type BtValue,
  type TimeframeFilter,
} from "@/lib/strategy-live";
import { windowState, type StrategySpec } from "@/lib/strategy-specs";

type PageTab = "overview" | "chart" | "backtest" | "signals";

/** Live clock in Dhaka time, plus a tick that re-reads the bot window every second. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function dhakaClock(now: Date) {
  const d = new Date(now.getTime() + 6 * 3_600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} UTC+6`;
}

/** Live price of the page's symbol: OANDA gold stream, Coinbase spot for crypto, the market watch for CFDs. */
function useSpecPrice(spec: StrategySpec) {
  const src = spec.price;
  return useQuery({
    queryKey: src.kind === "gold" ? ["live-price"] : src.kind === "crypto" ? ["crypto-live-price", src.key] : ["market-watch"],
    queryFn: async (): Promise<any> =>
      src.kind === "gold" ? Api.livePrice() : src.kind === "crypto" ? Api.cryptoLivePrice(src.key) : Api.marketWatch(),
    refetchInterval: src.kind === "watch" ? 10_000 : 3_000,
    select: (d: any): number | null =>
      src.kind === "watch" ? d?.items?.find((i: any) => i.symbol === src.symbol)?.price ?? null : d?.price ?? null,
  });
}

/** RSI / EMA / ATR chips from the strategy's candles (pages that showed them before). */
function useSpecIndicators(spec: StrategySpec) {
  const ind = spec.indicators;
  return useQuery({
    queryKey: ind ? (ind.source === "gold" ? ["candles", ind.tf, 240] : ["crypto-candles", ind.source, ind.tf, 240]) : ["no-indicators"],
    queryFn: () => (ind!.source === "gold" ? Api.candles(ind!.tf, 240) : Api.cryptoCandles(ind!.source as any, ind!.tf, 240)),
    enabled: !!ind,
    refetchInterval: 60_000,
    select: (d) => computeIndicators(d?.candles ?? []),
  });
}

const nowLabel = () => fmtLocal(new Date());

function configFromParams(spec: StrategySpec, p: Record<string, any> | undefined, fallback: BacktestConfig): BacktestConfig {
  if (!p) return fallback;
  const values: Record<string, BtValue> = { ...fallback.values };
  for (const f of spec.backtest.fields) {
    const v = p[f.key];
    if (v === undefined || v === null || v === "") continue;
    if (f.kind === "slider") {
      if (Number.isFinite(Number(v))) values[f.key] = Number(v);
    } else if (f.kind === "toggle") {
      values[f.key] = v === true || v === "true" || v === 1;
    } else {
      const opt = f.options.find((o) => String(o.value) === String(v));
      if (opt) values[f.key] = opt.value;
    }
  }
  return {
    startDate: p.start_date || fallback.startDate,
    endDate: p.end_date || fallback.endDate,
    balanceUsd: Number(p.starting_balance) || fallback.balanceUsd,
    values,
  };
}

export function StrategyPage({ spec }: { spec: StrategySpec }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const now = useNow();
  const bt = spec.backtest;
  const tabKey = `${spec.tag}-tab`;

  const tabs = useMemo(
    () =>
      [
        ["overview", "Overview", LayoutGrid],
        ...(spec.chartTab ? ([["chart", "Chart", CandlestickChart]] as const) : []),
        ["backtest", "Backtest", BarChart2],
        ["signals", "Signal History", Send],
      ] as const,
    [spec.chartTab],
  );

  const [tab, setTabState] = useState<PageTab>(() => {
    const v = typeof localStorage !== "undefined" ? localStorage.getItem(tabKey) : null;
    return v === "backtest" || v === "signals" || (v === "chart" && spec.chartTab) ? v : "overview";
  });
  const setTab = (t: PageTab) => {
    setTabState(t);
    try {
      localStorage.setItem(tabKey, t);
    } catch {
      /* private mode */
    }
  };
  const [timeframe, setTimeframe] = useState<TimeframeFilter>("ALL");
  const [chartTf, setChartTf] = useState("M5");
  const [showEma, setShowEma] = useState(true);

  // ── live data ──
  const { data: price } = useSpecPrice(spec);
  const { data: ind } = useSpecIndicators(spec);
  const { data: market } = useMarketStatus();
  const { data: botStatus } = useBotStatus();
  const { data: signalsData, isLoading: signalsLoading } = useLiveSignals();
  const { data: history } = useBacktestHistory();
  // alerts-only pages have no switch: never ask the server for one
  const { data: auto } = useQuery({
    queryKey: ["autotrade", spec.autotrade ?? ""],
    queryFn: () => Api.autotrade(spec.autotrade!),
    enabled: !!spec.autotrade,
    refetchInterval: 5_000,
  });
  const hasAuto = !!spec.autotrade;
  const win = windowState(spec, now);

  const allSignals = useMemo(() => (signalsData?.signals || []).filter(spec.ownsSignal).map(toStratSignal), [signalsData, spec]);
  const scopedSignals = useMemo(() => filterSignalsByTimeframe(allSignals, timeframe), [allSignals, timeframe]);
  const stats = useMemo(() => computeSignalStats(scopedSignals, win.firstHourDhaka), [scopedSignals, win.firstHourDhaka]);

  const reports = useMemo(() => (history?.reports || []).filter(bt.ownsReport), [history, bt]);

  // ── backtests ──
  const [config, setConfig] = useState<BacktestConfig>(bt.defaults);
  const [activeRun, setActiveRun] = useState<BacktestRun | null>(null);
  const [running, setRunning] = useState<"backtest" | "walk-forward" | null>(null);
  const [loadingReportId, setLoadingReportId] = useState<string | null>(null);

  const apiParams = (c: BacktestConfig, start = c.startDate, end = c.endDate) => ({
    start_date: start || null,
    end_date: end || null,
    starting_balance: c.balanceUsd,
    ...c.values,
    ...(bt.extraParams ? bt.extraParams(c.values) : {}),
  });

  const openReport = async (id: string, applyConfig = true) => {
    setLoadingReportId(id);
    try {
      const doc = await Api.backtestReport(id);
      const start = Number(doc.params?.starting_balance) || config.balanceUsd;
      const cfg = configFromParams(spec, doc.params, config);
      const result: RsiBacktestResult = { metrics: doc.metrics as any, trades: doc.trades || [], equity_curve: doc.equity_curve || [] };
      setActiveRun({
        id,
        runDate: fmtLocal(doc.saved_at),
        mode: "backtest",
        windowLabel: `${fmtShortDate(doc.params?.start_date)} – ${fmtShortDate(doc.params?.end_date)}`,
        config: cfg,
        result,
        startBalance: start,
        summary: summarize(result, start),
      });
      if (applyConfig) setConfig(cfg);
    } catch (e: any) {
      toast({ title: "Could not load report", description: String(e.message || e), variant: "destructive" });
    } finally {
      setLoadingReportId(null);
    }
  };

  // Show the newest saved run once, like the mock-up (the settings keep their defaults).
  const autoOpened = useRef(false);
  useEffect(() => {
    if (autoOpened.current || activeRun || !reports.length) return;
    autoOpened.current = true;
    openReport(reports[0]._id, false);
  }, [reports]); // eslint-disable-line react-hooks/exhaustive-deps

  const runBacktest = async () => {
    const cfg = { ...config, values: { ...config.values } };
    if (!cfg.startDate || !cfg.endDate || cfg.endDate < cfg.startDate) {
      toast({ title: "Check the dates", description: "The end date must be on or after the start date.", variant: "destructive" });
      return;
    }
    setRunning("backtest");
    try {
      const res = await bt.run(apiParams(cfg));
      if (res.error) throw new Error(res.error);
      const summary = summarize(res, cfg.balanceUsd);
      setActiveRun({
        id: res.mongo_id || `local-${Date.now()}`,
        runDate: nowLabel(),
        mode: "backtest",
        windowLabel: `${fmtShortDate(cfg.startDate)} – ${fmtShortDate(cfg.endDate)}`,
        config: cfg,
        result: res,
        startBalance: cfg.balanceUsd,
        summary,
      });
      qc.invalidateQueries({ queryKey: ["backtest-history"] });
      toast({
        title: `${spec.shortName} backtest complete`,
        description: `${summary.trades} trades · ${summary.winRatePct.toFixed(1)}% win · PF ${fmtPf(summary.profitFactor ?? (summary.losses ? null : Infinity))} · final $${summary.finalBalanceUsd.toFixed(2)}`,
      });
    } catch (e: any) {
      toast({ title: "Backtest failed", description: String(e.message || e), variant: "destructive" });
    } finally {
      setRunning(null);
    }
  };

  const runWalkForward = async () => {
    const cfg = { ...config, values: { ...config.values } };
    const split = splitWindow(cfg.startDate, cfg.endDate, 0.6);
    if (split === cfg.startDate) {
      toast({ title: "Window too short", description: "Pick a wider date range to split into train / test.", variant: "destructive" });
      return;
    }
    setRunning("walk-forward");
    try {
      const train = await bt.run(apiParams(cfg, cfg.startDate, dayBefore(split)));
      if (train.error) throw new Error(train.error);
      const test = await bt.run(apiParams(cfg, split, cfg.endDate));
      if (test.error) throw new Error(test.error);
      setActiveRun({
        id: test.mongo_id || `wf-${Date.now()}`,
        runDate: nowLabel(),
        mode: "walk-forward",
        windowLabel: `test ${fmtShortDate(split)} – ${fmtShortDate(cfg.endDate)}`,
        config: cfg,
        result: test,
        startBalance: cfg.balanceUsd,
        summary: summarize(test, cfg.balanceUsd),
        walkForward: { split, train, test },
      });
      qc.invalidateQueries({ queryKey: ["backtest-history"] });
      toast({ title: "Walk-forward complete", description: `Train ${cfg.startDate} → ${dayBefore(split)} · Test ${split} → ${cfg.endDate}` });
    } catch (e: any) {
      toast({ title: "Walk-forward failed", description: String(e.message || e), variant: "destructive" });
    } finally {
      setRunning(null);
    }
  };

  // ── auto trading ──
  const [confirmOnOpen, setConfirmOnOpen] = useState(false);
  const [pin, setPin] = useState("");
  const [autoBusy, setAutoBusy] = useState(false);
  const autoTradeOn = !!auto?.enabled;
  const p = auto?.placer;
  const mr = auto?.min_risk;

  const setAutoTrade = async (enabled: boolean, pinVal?: string) => {
    if (!spec.autotrade) return;
    setAutoBusy(true);
    try {
      await Api.setAutotrade(spec.autotrade, { enabled, pin: pinVal });
      toast({
        title: enabled ? "Auto trading turned ON" : "Auto trading turned OFF",
        description: enabled
          ? `The PC program orders every new ${spec.longName} signal at ${auto?.risk_usd ?? "?"} USD risk.`
          : "Signals still post to Telegram with the risk buttons.",
      });
    } catch (e: any) {
      toast({ title: "Could not update auto trading", description: String(e.message || e), variant: "destructive" });
    } finally {
      setAutoBusy(false);
      setPin("");
      qc.invalidateQueries({ queryKey: ["autotrade", spec.autotrade] });
    }
  };

  // ── start / stop (pages that had the button) ──
  const botControl = useBotControl();
  const [confirmStop, setConfirmStop] = useState(false);
  const botRunning = !!(botStatus as any)?.[spec.statusKey]?.running;
  const doBot = (action: "START" | "STOP") => {
    if (!spec.botControl) return;
    botControl.mutate(
      { strategy: spec.botControl.id, action },
      {
        onSuccess: (r) =>
          toast({ title: `${spec.shortName}: ${action === "START" ? "started" : "stopped"}`, description: (r as any)?.message || "" }),
        onError: (e: any) => toast({ title: "Action failed", description: String(e.message || e), variant: "destructive" }),
      },
    );
  };

  // ── header facts ──
  const marketClosed =
    spec.market === "crypto" ? false : spec.market === "cfd" ? !!market?.closed && /weekend/i.test(market?.reason || "") : !!market?.closed;
  const winBarPct = stats.winRatePct ?? 0;
  const accountLine = !auto
    ? "Loading…"
    : p?.online
      ? `PC program online · ${p.account_type || "?"}${p.server ? ` · ${p.server}` : ""}${p.balance != null ? ` · balance ${p.balance.toFixed(2)} ${p.currency || ""}` : ""}${p.algo_button === false ? " · MT5 Algo Trading button is OFF" : ""}`
      : `PC program offline${p?.age_s != null ? ` (last seen ${Math.round(p.age_s / 60)} min ago)` : ""} · no orders are placed until it runs`;
  const Icon = spec.icon;

  return (
    <PageLayout>
      {/* Sub-navigation + market context */}
      <div className="sticky top-0 z-20 border-b border-white/[0.07] bg-[#0F131C] shrink-0">
        <div className="max-w-[1440px] mx-auto px-4 md:px-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 max-w-full overflow-x-auto">
            {tabs.map(([id, label, TabIcon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={clsx(
                  "inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-2.5 text-[11px] font-semibold uppercase tracking-wider whitespace-nowrap border-b-2 transition-colors cursor-pointer",
                  tab === id ? "border-[#F7A600] text-[#F7A600]" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                <TabIcon className="hidden sm:inline h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 py-1.5">
            <span
              className={clsx(
                "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-medium",
                marketClosed ? "bg-white/[0.04] border-white/[0.08] text-muted-foreground" : "bg-[#0ECB81]/10 border-[#0ECB81]/25 text-[#0ECB81]",
              )}
              title={spec.market === "crypto" ? "Crypto trades 24/7" : marketClosed ? market?.reason || "Market closed" : "Market open"}
            >
              <span className={clsx("h-1.5 w-1.5 rounded-full", marketClosed ? "bg-[#F7A600]" : "bg-[#0ECB81]")} />
              {spec.symbol} · {spec.market === "crypto" ? "24/7 Open" : marketClosed ? market?.reason || "Closed" : "Open"}
            </span>
            <span
              className={clsx(
                "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-medium",
                win.active ? "bg-[#0ECB81]/10 border-[#0ECB81]/20 text-[#0ECB81]" : "bg-white/[0.04] border-white/[0.08] text-muted-foreground",
              )}
              title={win.title}
            >
              <span className={clsx("h-1.5 w-1.5 rounded-full", win.active ? "bg-[#0ECB81]" : "bg-slate-400/60")} />
              {win.text}
            </span>
            <span className="px-2.5 py-1 rounded-full bg-white/[0.04] border border-white/[0.08] font-mono text-[11px] text-muted-foreground tabular-nums">
              {dhakaClock(now)}
            </span>
          </div>
        </div>
      </div>

      <div className="max-w-[1440px] w-full mx-auto px-4 md:px-6 py-4 space-y-4">
        {/* Header + auto trading */}
        <section className="rounded-xl border border-white/[0.08] bg-[#131722] overflow-hidden">
          <div className="px-4 md:px-5 py-3.5 flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.06]">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Icon className="h-4 w-4 text-[#F7A600]" />
                <h1 className="text-base font-bold tracking-tight text-foreground">{spec.title}</h1>
                {!botStatus ? null : botRunning ? (
                  <span className="px-1.5 py-0.5 rounded bg-[#0ECB81]/15 border border-[#0ECB81]/30 font-mono text-[10px] font-semibold text-[#0ECB81]">LIVE</span>
                ) : (
                  <span
                    className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/[0.08] font-mono text-[10px] font-semibold text-muted-foreground"
                    title={spec.botControl ? "The bot is stopped" : "The bot is stopped (start it on the Live Bot page)"}
                  >
                    STOPPED
                  </span>
                )}
                <span className="px-2 py-0.5 rounded bg-[#F7A600]/15 border border-[#F7A600]/30 font-mono text-[10px] font-semibold text-[#F7A600]">
                  {spec.badge}
                </span>
              </div>
              <p className="text-xs text-muted-foreground mt-1">{spec.subtitle}</p>
              {ind && spec.indicators && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-[10px] tabular-nums">
                  {(
                    [
                      ["RSI(14)", ind.rsi.toFixed(1)],
                      ["EMA 9", ind.ema9.toFixed(spec.digits)],
                      ["EMA 21", ind.ema21.toFixed(spec.digits)],
                      ["ATR", ind.atr.toFixed(spec.digits)],
                    ] as const
                  ).map(([k, v]) => (
                    <span key={k} className="px-2 py-0.5 rounded bg-white/[0.04] border border-white/[0.07] text-muted-foreground">
                      {k} <span className="text-foreground">{v}</span>
                    </span>
                  ))}
                  <span className="text-muted-foreground/70">{spec.indicators.label}</span>
                </div>
              )}
            </div>
            <div className="flex items-center gap-4">
              {spec.botControl && (
                <button
                  type="button"
                  disabled={!botStatus || botControl.isPending}
                  onClick={() => (botRunning ? setConfirmStop(true) : doBot("START"))}
                  className={clsx(
                    "h-9 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 disabled:opacity-60",
                    botRunning
                      ? "bg-[#F6465D]/15 text-[#F6465D] border border-[#F6465D]/35 hover:bg-[#F6465D]/25"
                      : "bg-[#0ECB81] hover:bg-[#0cb573] text-[#0B0E11]",
                  )}
                >
                  <Power className="h-3.5 w-3.5" />
                  {botRunning ? spec.botControl.stopLabel : spec.botControl.startLabel}
                </button>
              )}
              <div className="text-right">
                <div className="font-mono text-2xl font-bold tracking-tight text-foreground tabular-nums">
                  {price != null && price ? price.toFixed(spec.digits) : "—"}
                </div>
                <div className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">live price</div>
              </div>
            </div>
          </div>

          {hasAuto ? (
            <>
              <div className="px-4 md:px-5 py-3 flex flex-wrap items-center justify-between gap-3 bg-black/15">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Power className={clsx("h-3.5 w-3.5", autoTradeOn ? "text-[#0ECB81]" : "text-[#F7A600]")} />
                    <span className="text-xs font-semibold text-foreground">Auto trading · MT5</span>
                    <span
                      className={clsx(
                        "px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold uppercase",
                        autoTradeOn ? "bg-[#0ECB81]/15 text-[#0ECB81] border border-[#0ECB81]/30" : "bg-white/[0.06] text-muted-foreground border border-white/[0.08]",
                      )}
                    >
                      {!auto ? "…" : autoTradeOn ? "ON" : "OFF"}
                    </span>
                    <span className={clsx("text-[11px] font-mono hidden sm:inline", p && !p.online ? "text-[#F6465D]" : "text-muted-foreground")}>· {accountLine}</span>
                    {spec.symbolNote && <span className="text-[11px] font-semibold text-[#F6465D]">{spec.symbolNote}</span>}
                  </div>
                  <p className="text-[11px] text-muted-foreground truncate">Last: {auto?.last_action || "no order yet"}</p>
                </div>

                <button
                  type="button"
                  disabled={!auto || autoBusy}
                  onClick={() => {
                    if (autoTradeOn) setAutoTrade(false);
                    else {
                      setPin("");
                      setConfirmOnOpen(true);
                    }
                  }}
                  className={clsx(
                    "h-9 px-4 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 disabled:opacity-60",
                    autoTradeOn
                      ? "bg-[#F6465D]/15 text-[#F6465D] border border-[#F6465D]/35 hover:bg-[#F6465D]/25"
                      : "bg-[#0ECB81] hover:bg-[#0cb573] text-[#0B0E11]",
                  )}
                >
                  <Power className="h-3.5 w-3.5" />
                  {autoTradeOn ? "Turn auto trading OFF" : "Turn auto trading ON"}
                </button>
              </div>

              <div className="px-4 md:px-5 py-2 border-t border-white/[0.05] bg-black/25 flex items-center gap-2 text-[11px] text-muted-foreground">
                <Info className="h-3.5 w-3.5 text-muted-foreground/70 shrink-0" />
                <span>
                  Risk is chosen in the Telegram group: tap <strong className="text-foreground font-mono font-medium">$5 / $10 / $20 / $40</strong> or{" "}
                  <strong className="text-foreground font-medium">Other amount</strong> under each signal.
                  {autoTradeOn && auto ? (
                    <>
                      {" "}When ON, signals are ordered at <strong className="text-foreground font-mono font-medium">{auto.risk_usd} USD</strong> (change it with{" "}
                      <span className="font-mono">/risk</span> in Telegram).
                    </>
                  ) : null}
                  {mr ? (
                    <>
                      {" "}Last signal{mr.signal_at ? ` (${fmtLocal(mr.signal_at)})` : ""} needed at least{" "}
                      <strong className="text-foreground font-mono font-medium">{mr.usd.toFixed(2)} USD</strong> (smallest lot {mr.lots} {mr.symbol}).
                    </>
                  ) : spec.minLotNote ? (
                    ` ${spec.minLotNote}`
                  ) : null}
                </span>
              </div>
            </>
          ) : (
            <div className="px-4 md:px-5 py-3 bg-black/15 flex items-start gap-2 text-[11px] text-muted-foreground">
              <Bell className="h-3.5 w-3.5 text-[#F7A600] shrink-0 mt-0.5" />
              <span className="leading-relaxed">{spec.alertsOnlyNote || "Alerts only: no MT5 orders are placed for this strategy."}</span>
            </div>
          )}
        </section>

        {/* Live performance strip */}
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <TrendingUp className="h-3.5 w-3.5 text-[#F7A600]" />
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Live Signal Performance</span>
              <span
                title={`Every ${spec.shortName} signal the live bot sent, scored WIN / LOSS by the resolver`}
                className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.04] border border-white/[0.07] text-muted-foreground"
              >
                Live log
              </span>
            </div>
            <div className="inline-flex rounded-lg bg-[#131722] border border-white/[0.08] p-0.5 text-[11px] font-mono">
              {(["7D", "30D", "90D", "ALL"] as const).map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={clsx(
                    "px-2.5 py-1 rounded-md transition-colors cursor-pointer",
                    timeframe === tf ? "bg-[#F7A600]/15 text-[#F7A600] font-semibold" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {tf}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
            <div className="rounded-xl border border-white/[0.08] bg-[#131722] p-3.5 flex flex-col justify-between">
              <div className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">Avg Win Rate</div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className={clsx("font-mono text-2xl font-bold tabular-nums", (stats.winRatePct ?? 0) >= 50 ? "text-[#0ECB81]" : "text-foreground")}>
                  {stats.winRatePct !== null ? `${stats.winRatePct.toFixed(1)}%` : "—"}
                </span>
              </div>
              <div className="mt-2 space-y-1.5">
                <div className="h-1.5 w-full rounded-full bg-[#F6465D]/35 overflow-hidden">
                  <div className="h-full rounded-full bg-[#0ECB81] transition-all duration-300" style={{ width: `${winBarPct}%` }} />
                </div>
                <div className="text-[10px] font-mono text-muted-foreground tabular-nums">
                  {stats.wins}W · {stats.losses}L{stats.expired > 0 ? ` · ${stats.expired} ${spec.extras === "smc" ? "not filled / expired" : "expired"}` : ""}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[#F7A600]/25 bg-[#131722] p-3.5 flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">Average R/R</span>
                <span className="text-[10px] font-mono text-muted-foreground tabular-nums">
                  Target 1:{stats.avgTargetRr !== null ? stats.avgTargetRr.toFixed(1) : "—"}
                </span>
              </div>
              <div className="mt-1.5 font-mono text-2xl font-bold text-[#F7A600] tabular-nums">
                {stats.avgRrRatio !== null ? `1 : ${stats.avgRrRatio.toFixed(2)}` : "—"}
              </div>
              <div className="mt-2 text-[10px] font-mono text-muted-foreground tabular-nums">
                Win <span className="text-[#0ECB81]">{stats.avgWinR !== null ? `+${stats.avgWinR.toFixed(2)}R` : "—"}</span> · Loss{" "}
                <span className="text-[#F6465D]">{stats.avgLossR !== null ? `-${stats.avgLossR.toFixed(2)}R` : "—"}</span>
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#131722] p-3.5 flex flex-col justify-between">
              <div className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">Expectancy / Trade</div>
              <div
                className={clsx(
                  "mt-1.5 font-mono text-2xl font-bold tabular-nums",
                  stats.expectancyR == null || Math.abs(stats.expectancyR) < 0.005 ? "text-foreground" : stats.expectancyR > 0 ? "text-[#0ECB81]" : "text-[#F6465D]",
                )}
              >
                {fmtR(stats.expectancyR)}
              </div>
              <div className="mt-2 text-[10px] font-mono text-muted-foreground tabular-nums">
                Net <span className={stats.netR >= 0 ? "text-foreground" : "text-[#F6465D]"}>{fmtR(stats.netR)}</span> across {stats.closedCount} closed
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#131722] p-3.5 flex flex-col justify-between">
              <div className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">Profit Factor</div>
              <div className={clsx("mt-1.5 font-mono text-2xl font-bold tabular-nums", stats.profitFactor != null && stats.profitFactor < 1 ? "text-[#F6465D]" : "text-foreground")}>
                {fmtPf(stats.profitFactor)}
              </div>
              <div className="mt-2 text-[10px] font-mono text-muted-foreground tabular-nums">
                Net P&amp;L{" "}
                <span className={stats.netPnlUsd >= 0 ? "text-[#0ECB81]" : "text-[#F6465D]"}>
                  {stats.netPnlUsd >= 0 ? "+" : "-"}${Math.abs(stats.netPnlUsd).toFixed(0)}
                </span>{" "}
                (@ ${RISK_USD} risk)
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#131722] p-3.5 flex flex-col justify-between col-span-2 md:col-span-1">
              <div className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">Signals Tracked</div>
              <div className="mt-1.5 font-mono text-2xl font-bold text-foreground tabular-nums">{stats.total}</div>
              <div className="mt-2 text-[10px] font-mono text-muted-foreground tabular-nums">
                {stats.openCount > 0 ? <span className="text-[#F7A600]">{stats.openCount} open</span> : "0 open"} · {stats.closedCount} closed
              </div>
            </div>
          </div>
        </section>

        {tab === "overview" && (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
            <div className="xl:col-span-7 min-w-0">
              <SignalHistoryCard
                signals={scopedSignals}
                stats={stats}
                digits={spec.digits}
                name={spec.shortName}
                emptyText={spec.emptySignals}
                loading={signalsLoading}
                onOpenFullTab={() => setTab("signals")}
              />
            </div>
            <div className="xl:col-span-5 min-w-0">
              <BacktestPanel
                spec={spec}
                config={config}
                onChangeConfig={setConfig}
                reports={reports}
                activeRun={activeRun}
                loadingReportId={loadingReportId}
                running={running}
                onSelectReport={(id) => openReport(id)}
                onRunBacktest={runBacktest}
                onRunWalkForward={runWalkForward}
                compact
              />
            </div>
          </div>
        )}

        {tab === "chart" && spec.chartTab && (
          <section className="rounded-xl border border-white/[0.08] bg-[#131722] overflow-hidden">
            <div className="flex items-center gap-3 px-3 py-2 border-b border-white/[0.07] bg-black/15 overflow-x-auto">
              <span className="font-bold text-foreground text-sm">{spec.symbol}</span>
              <div className="h-3 w-px bg-white/[0.1]" />
              <div className="inline-flex rounded-lg bg-black/30 border border-white/[0.06] p-0.5 text-[11px] font-mono">
                {(
                  [
                    ["M1", "1M"],
                    ["M5", "5M"],
                    ["M15", "15M"],
                    ["H1", "1H"],
                  ] as const
                ).map(([tf, label]) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => setChartTf(tf)}
                    className={clsx(
                      "px-2.5 py-1 rounded-md transition-colors cursor-pointer",
                      chartTf === tf ? "bg-[#F7A600]/15 text-[#F7A600] font-semibold" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setShowEma((v) => !v)}
                className={clsx(
                  "px-2.5 py-1 rounded-md border font-mono text-[11px] transition-colors cursor-pointer",
                  showEma ? "border-[#F7A600]/40 text-[#F7A600]" : "border-white/[0.08] text-muted-foreground hover:text-foreground",
                )}
              >
                EMA 9 / 21
              </button>
            </div>
            <div className="h-[520px]">
              <LiveChart tf={chartTf} showEMA={showEma} />
            </div>
          </section>
        )}

        {tab === "backtest" && (
          <BacktestPanel
            spec={spec}
            config={config}
            onChangeConfig={setConfig}
            reports={reports}
            activeRun={activeRun}
            loadingReportId={loadingReportId}
            running={running}
            onSelectReport={(id) => openReport(id)}
            onRunBacktest={runBacktest}
            onRunWalkForward={runWalkForward}
          />
        )}

        {tab === "signals" && (
          <SignalHistoryCard
            signals={scopedSignals}
            stats={stats}
            digits={spec.digits}
            name={spec.shortName}
            emptyText={spec.emptySignals}
            loading={signalsLoading}
            expanded
          />
        )}
      </div>

      {/* Ask before real-money auto trading goes ON (the server needs the PIN) */}
      {hasAuto && (
        <AlertDialog open={confirmOnOpen} onOpenChange={setConfirmOnOpen}>
          <AlertDialogContent className="bg-[#131722] border-white/[0.1]">
            <AlertDialogHeader>
              <AlertDialogTitle>Turn MT5 auto trading ON?</AlertDialogTitle>
              <AlertDialogDescription>
                Every new {spec.title} {spec.longName} signal will be ordered on your MT5 account ({p?.account_type || "unknown"}
                {p?.server ? ` · ${p.server}` : ""}) with {auto?.risk_usd ?? "?"} USD risk. The PC program and MT5 must stay running.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <label className="block space-y-1">
              <span className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">Auto trading PIN</span>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="off"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && pin.trim()) {
                    setConfirmOnOpen(false);
                    setAutoTrade(true, pin.trim());
                  }
                }}
                className="w-full h-9 rounded-lg border border-white/[0.08] bg-[#0B0E11] px-3 font-mono text-sm text-foreground focus:outline-none focus:border-[#F7A600]/50"
              />
            </label>
            <AlertDialogFooter>
              <AlertDialogCancel className="bg-white/[0.04] border-white/[0.08] hover:bg-white/[0.08]">Cancel</AlertDialogCancel>
              <AlertDialogAction
                disabled={!pin.trim()}
                onClick={() => setAutoTrade(true, pin.trim())}
                className="bg-[#0ECB81] text-[#0B0E11] hover:bg-[#0cb573] font-semibold"
              >
                Enable Auto Trading
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {/* Ask before stopping a live bot */}
      {spec.botControl && (
        <AlertDialog open={confirmStop} onOpenChange={setConfirmStop}>
          <AlertDialogContent className="bg-[#131722] border-white/[0.1]">
            <AlertDialogHeader>
              <AlertDialogTitle>Stop {spec.botControl.noun}?</AlertDialogTitle>
              <AlertDialogDescription>No new signals are sent until you start it again. Open trades are not touched.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel className="bg-white/[0.04] border-white/[0.08] hover:bg-white/[0.08]">Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={() => doBot("STOP")} className="bg-[#F6465D] text-white hover:bg-[#F6465D]/90 font-semibold">
                {spec.botControl.stopLabel}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </PageLayout>
  );
}
