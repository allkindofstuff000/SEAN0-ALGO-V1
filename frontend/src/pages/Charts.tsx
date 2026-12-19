import { useCallback, useEffect, useMemo, useState } from "react";
import { clsx } from "clsx";
import { ChevronDown, Columns2, Crosshair, LayoutGrid, Minus, PanelRight, RotateCcw, Square, Target, Trash2 } from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { TradingChartCanvas, type DrawingTool } from "@/components/charts/TradingChartCanvas";
import { WinRateRings } from "@/components/WinRateRings";
import { useLiveSignals, useMarketStatus } from "@/hooks/use-trading-data";
import type { ChartQuote } from "@/lib/api";
import {
  CHART_SYMBOLS,
  TIMEFRAMES,
  fmtChange,
  fmtNum,
  readLevels,
  readPref,
  useChartQuotes,
  writeLevels,
  writePref,
  type ChartSymbolId,
  type ChartTimeframe,
  type Levels,
  type SymbolMeta,
} from "@/lib/charts";

// Charts workspace: layout copied from the owner's Replit design (2026-12-19), running on the live feeds.
// Kept from the old page, off until switched on: EMA 9 / 21, the win-rate rings and every market at once.

type Layout = "single" | "split" | "all";
const IDS = CHART_SYMBOLS.map((s) => s.id);
const TF_IDS = TIMEFRAMES.map((t) => t.id);
const NO_LEVELS: number[] = [];

const SECONDARY_TF: Record<ChartTimeframe, ChartTimeframe> = { "1m": "5m", "5m": "15m", "15m": "1H", "1H": "4H", "4H": "1D", "1D": "1D" };

const fmtPrice = (s: SymbolMeta, q?: ChartQuote) => (q?.price == null ? "—" : fmtNum(q.price, s.precision));
const fmtPct = (q?: ChartQuote) => (q?.change_pct == null ? "—" : fmtChange(q.change_pct));
const pctTone = (q?: ChartQuote) =>
  q?.change_pct == null ? "text-muted-foreground" : q.change_pct >= 0 ? "text-[#0ECB81]" : "text-[#F6465D]";
const pctTitle = (q?: ChartQuote) => (q?.basis === "24h" ? "Change over 24 hours" : "Change since the last daily close");

function ToolbarIcon({ title, active, onClick, children }: { title: string; active?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={onClick}
      className={clsx(
        "h-7 w-7 rounded inline-flex items-center justify-center transition-colors cursor-pointer",
        active ? "bg-white/[0.1] text-[#F5F7FA]" : "text-muted-foreground hover:text-foreground hover:bg-white/[0.05]",
      )}
    >
      {children}
    </button>
  );
}

function RailButton({ title, active, onClick, children }: { title: string; active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={onClick}
      className={clsx(
        "h-8 w-8 rounded-md flex items-center justify-center transition-colors cursor-pointer",
        active ? "bg-white/[0.12] text-[#F5F7FA]" : "text-muted-foreground hover:text-foreground hover:bg-white/[0.05]",
      )}
    >
      {children}
    </button>
  );
}

const Sep = ({ className }: { className?: string }) => <div className={clsx("h-4 w-px bg-white/[0.08]", className)} />;

export default function Charts() {
  const [symbolId, setSymbolId] = useState<ChartSymbolId>(() => readPref("charts2.symbol", "XAUUSD", IDS));
  const [timeframe, setTimeframe] = useState<ChartTimeframe>(() => readPref("charts2.tf", "5m", TF_IDS));
  const [layout, setLayout] = useState<Layout>(() => readPref("charts2.layout", "single", ["single", "split", "all"]));
  const [showWatchlist, setShowWatchlist] = useState(() => readPref<"0" | "1">("charts2.watchlist", "1", ["0", "1"]) === "1");
  const [showEma, setShowEma] = useState(() => readPref<"0" | "1">("charts2.ema", "0", ["0", "1"]) === "1");
  const [showRings, setShowRings] = useState(() => readPref<"0" | "1">("charts2.rings", "0", ["0", "1"]) === "1");
  const [tool, setTool] = useState<DrawingTool>("crosshair");
  const [fitTrigger, setFitTrigger] = useState(0);
  const [levels, setLevels] = useState<Levels>(readLevels);

  useEffect(() => writePref("charts2.symbol", symbolId), [symbolId]);
  useEffect(() => writePref("charts2.tf", timeframe), [timeframe]);
  useEffect(() => writePref("charts2.layout", layout), [layout]);
  useEffect(() => writePref("charts2.watchlist", showWatchlist ? "1" : "0"), [showWatchlist]);
  useEffect(() => writePref("charts2.ema", showEma ? "1" : "0"), [showEma]);
  useEffect(() => writePref("charts2.rings", showRings ? "1" : "0"), [showRings]);
  useEffect(() => writeLevels(levels), [levels]);

  const { data: quoteData } = useChartQuotes();
  const quotes = useMemo(() => new Map((quoteData?.quotes ?? []).map((q) => [q.symbol, q])), [quoteData]);
  const { data: market } = useMarketStatus();
  const { data: signalsData } = useLiveSignals();

  const symbol = CHART_SYMBOLS.find((s) => s.id === symbolId) ?? CHART_SYMBOLS[0];
  // Gold, NASDAQ and oil share the same weekend and daily break; crypto never closes.
  const closed = market?.closed ? (market.reason?.toLowerCase().includes("settlement") ? "daily break" : "market closed") : null;

  const pick = (id: ChartSymbolId) => {
    setSymbolId(id);
    if (layout === "all") setLayout("single");
  };
  const addLevel = useCallback((id: ChartSymbolId, price: number) => {
    setLevels((l) => ({ ...l, [id]: [...(l[id] ?? []).filter((p) => p !== price), price] }));
    setTool("crosshair");
  }, []);
  const shown = layout === "all" ? CHART_SYMBOLS : [symbol];
  const levelCount = shown.reduce((n, s) => n + (levels[s.id]?.length ?? 0), 0);
  const clearLevels = () =>
    setLevels((l) => {
      const next = { ...l };
      shown.forEach((s) => delete next[s.id]);
      return next;
    });

  const chart = (s: SymbolMeta, tf: ChartTimeframe, compact: boolean) => (
    <TradingChartCanvas
      key={`${s.id}-${tf}${layout === "all" ? "-small" : ""}`}
      symbol={s}
      timeframe={tf}
      tool={tool}
      levels={levels[s.id] ?? NO_LEVELS}
      onAddLevel={(price) => addLevel(s.id, price)}
      fitTrigger={fitTrigger}
      showEma={showEma}
      closedNote={s.crypto ? null : closed}
      compactHeader={compact}
      small={layout === "all"}
    />
  );

  return (
    <PageLayout>
      {/* Top toolbar */}
      <div className="h-11 border-b border-white/[0.07] bg-[#141519] px-3 flex items-center justify-between gap-2 shrink-0 overflow-x-auto no-scrollbar">
        <div className="flex items-center gap-2 shrink-0">
          {/* Symbol switcher */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="inline-flex items-center gap-2 h-7 px-2.5 rounded-md bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-xs font-semibold text-[#F5F7FA] transition-colors cursor-pointer"
              >
                <span>{symbol.display}</span>
                <span className="font-mono text-[11px] tabular-nums text-[#9BA3B4]">{fmtPrice(symbol, quotes.get(symbol.id))}</span>
                <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="bg-[#16181D] border-white/[0.1] min-w-[210px]">
              {CHART_SYMBOLS.map((s) => {
                const q = quotes.get(s.id);
                return (
                  <DropdownMenuItem
                    key={s.id}
                    onClick={() => pick(s.id)}
                    className="flex items-center justify-between text-xs cursor-pointer py-2"
                  >
                    <div>
                      <span className={clsx("font-semibold", s.id === symbolId ? "text-[#F5F7FA]" : "text-muted-foreground")}>
                        {s.display}
                      </span>
                      <span className="ml-2 text-[10px] text-muted-foreground/70">{s.name}</span>
                    </div>
                    <span className={clsx("font-mono text-[11px] tabular-nums", pctTone(q))}>{fmtPct(q)}</span>
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>

          <Sep />

          {/* Timeframe selector */}
          <div className="flex items-center gap-0.5">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf.id}
                type="button"
                aria-pressed={timeframe === tf.id}
                onClick={() => setTimeframe(tf.id)}
                className={clsx(
                  "h-7 px-2 rounded text-[11px] font-mono font-medium transition-colors cursor-pointer",
                  timeframe === tf.id
                    ? "bg-white/[0.12] text-[#F5F7FA]"
                    : "text-muted-foreground hover:text-foreground hover:bg-white/[0.04]",
                )}
              >
                {tf.id}
              </button>
            ))}
          </div>
        </div>

        {/* Right controls */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            title="EMA 9 (gold) and EMA 21 (blue)"
            aria-pressed={showEma}
            onClick={() => setShowEma((v) => !v)}
            className={clsx(
              "h-7 px-2 rounded text-[11px] font-mono font-medium transition-colors cursor-pointer",
              showEma ? "bg-white/[0.1] text-[#F5F7FA]" : "text-muted-foreground hover:text-foreground hover:bg-white/[0.05]",
            )}
          >
            EMA
          </button>
          <ToolbarIcon title="Strategy win rates" active={showRings} onClick={() => setShowRings((v) => !v)}>
            <Target className="h-3.5 w-3.5" />
          </ToolbarIcon>
          <button
            type="button"
            title="Reset chart zoom"
            aria-label="Reset chart zoom"
            onClick={() => setFitTrigger((n) => n + 1)}
            className="h-7 w-7 rounded inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>

          <Sep className="mx-0.5" />

          <ToolbarIcon title="Single chart" active={layout === "single"} onClick={() => setLayout("single")}>
            <Square className="h-3.5 w-3.5" />
          </ToolbarIcon>
          <ToolbarIcon title="Dual timeframe split" active={layout === "split"} onClick={() => setLayout("split")}>
            <Columns2 className="h-3.5 w-3.5" />
          </ToolbarIcon>
          <ToolbarIcon title="All markets at once" active={layout === "all"} onClick={() => setLayout("all")}>
            <LayoutGrid className="h-3.5 w-3.5" />
          </ToolbarIcon>

          <Sep className="mx-0.5 hidden md:block" />

          <button
            type="button"
            title={showWatchlist ? "Hide watchlist" : "Show watchlist"}
            aria-pressed={showWatchlist}
            onClick={() => setShowWatchlist((v) => !v)}
            className={clsx(
              "h-7 px-2 rounded hidden md:inline-flex items-center gap-1.5 text-[11px] font-medium transition-colors cursor-pointer",
              showWatchlist ? "bg-white/[0.08] text-[#F5F7FA]" : "text-muted-foreground hover:text-foreground hover:bg-white/[0.05]",
            )}
          >
            <PanelRight className="h-3.5 w-3.5" />
            <span>Watchlist</span>
          </button>
        </div>
      </div>

      {showRings && (
        <div className="shrink-0 border-b border-white/[0.07] bg-[#141519]">
          <WinRateRings signals={signalsData?.signals ?? []} variant="strip" />
        </div>
      )}

      {/* Chart workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden bg-[#121316]">
        {/* Left drawing rail */}
        <aside className="w-10 border-r border-white/[0.07] bg-[#141519] flex flex-col items-center py-2 gap-1 shrink-0">
          <RailButton title="Crosshair" active={tool === "crosshair"} onClick={() => setTool("crosshair")}>
            <Crosshair className="h-4 w-4" />
          </RailButton>
          <RailButton
            title="Horizontal price level (click chart to place)"
            active={tool === "hline"}
            onClick={() => setTool((t) => (t === "hline" ? "crosshair" : "hline"))}
          >
            <Minus className="h-4 w-4" />
          </RailButton>
          {levelCount > 0 && (
            <>
              <div className="w-5 h-px bg-white/[0.08] my-1" />
              <button
                type="button"
                title={`Clear ${levelCount} drawn level${levelCount === 1 ? "" : "s"}`}
                aria-label={`Clear ${levelCount} drawn level${levelCount === 1 ? "" : "s"}`}
                onClick={clearLevels}
                className="h-8 w-8 rounded-md flex items-center justify-center text-muted-foreground hover:text-[#F6465D] hover:bg-[#F6465D]/10 transition-colors cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </aside>

        {/* Charts */}
        {layout === "all" ? (
          <div className="flex-1 min-w-0 min-h-0 overflow-y-auto grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 auto-rows-[minmax(260px,1fr)] gap-px bg-white/[0.08]">
            {CHART_SYMBOLS.map((s) => (
              <div key={s.id} className="min-w-0 min-h-0">
                {chart(s, timeframe, true)}
              </div>
            ))}
          </div>
        ) : (
          <div
            className={clsx(
              "flex-1 min-w-0 min-h-0 grid",
              layout === "split"
                ? "grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-white/[0.08]"
                : "grid-cols-1",
            )}
          >
            <div className="min-w-0 min-h-0">{chart(symbol, timeframe, layout === "split")}</div>
            {layout === "split" && <div className="min-w-0 min-h-0">{chart(symbol, SECONDARY_TF[timeframe], true)}</div>}
          </div>
        )}

        {/* Watchlist */}
        {showWatchlist && (
          <aside className="hidden md:flex w-[224px] border-l border-white/[0.07] bg-[#141519] flex-col shrink-0">
            <div className="px-3.5 py-2.5 border-b border-white/[0.06] flex items-center justify-between">
              <span className="text-[10px] font-mono font-semibold uppercase tracking-wider text-muted-foreground">Watchlist</span>
              <span className="text-[10px] font-mono text-muted-foreground/70">UTC+6</span>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04]">
              {CHART_SYMBOLS.map((s) => {
                const active = layout !== "all" && s.id === symbolId;
                const q = quotes.get(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => pick(s.id)}
                    className={clsx(
                      "w-full px-3.5 py-2.5 flex items-center justify-between text-left transition-colors cursor-pointer",
                      active ? "bg-white/[0.07]" : "hover:bg-white/[0.025]",
                    )}
                  >
                    <div className="min-w-0">
                      <div className={clsx("text-xs font-semibold truncate", active ? "text-[#F5F7FA]" : "text-foreground/85")}>
                        {s.display}
                      </div>
                      <div className="text-[10px] text-muted-foreground truncate">{s.name}</div>
                    </div>
                    <div className="text-right font-mono tabular-nums shrink-0">
                      <div className="text-xs font-medium text-[#F5F7FA]">{fmtPrice(s, q)}</div>
                      <div className={clsx("text-[10px]", pctTone(q))} title={pctTitle(q)}>
                        {fmtPct(q)}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>
        )}
      </div>
    </PageLayout>
  );
}
