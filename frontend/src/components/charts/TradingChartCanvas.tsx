import { useEffect, useMemo, useRef, useState } from "react";
import {
  ColorType,
  CrosshairMode,
  LineStyle,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type Time,
} from "lightweight-charts";
import { clsx } from "clsx";
import { emaLine, isValidCandle, toBars } from "@/components/LiveChart";
import type { Candle } from "@/lib/api";
import { chartFeed, fmtChange, fmtNum, tfSpec, type ChartTimeframe, type SymbolMeta } from "@/lib/charts";

// Monochrome TradingView-style chart (owner's Replit design, 2026-12-19) on the live feeds of lib/charts.ts.
// Mount it with key={symbol + timeframe}: one instance = one market on one timeframe.

export type DrawingTool = "crosshair" | "hline";

const DHAKA = 6 * 3600; // candle times are shifted so the axis, its day changes and the crosshair all read UTC+6
const shift = (c: Candle): Candle => ({ ...c, time: c.time + DHAKA });
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n: number) => String(n).padStart(2, "0");

type Readout = { open: number; high: number; low: number; close: number; changePct: number };

export function TradingChartCanvas({
  symbol,
  timeframe,
  tool,
  levels,
  onAddLevel,
  fitTrigger,
  showEma = false,
  closedNote = null,
  compactHeader = false,
  small = false,
}: {
  symbol: SymbolMeta;
  timeframe: ChartTimeframe;
  tool: DrawingTool;
  levels: number[];
  onAddLevel: (price: number) => void;
  fitTrigger: number;
  showEma?: boolean;
  closedNote?: string | null;
  compactHeader?: boolean;
  small?: boolean; // one of six charts: keep the candles clear of the two-line legend
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const linesRef = useRef<IPriceLine[]>([]);
  const barsRef = useRef<Candle[]>([]); // shifted to UTC+6, oldest first
  const indexRef = useRef<Map<number, number>>(new Map());
  const hoverRef = useRef<number | null>(null); // bar time under the crosshair
  const emaRef = useRef<{ p: number; s: ISeriesApi<"Line"> }[]>([]);
  const fittedRef = useRef(false);
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const addRef = useRef(onAddLevel);
  addRef.current = onAddLevel;

  const [readout, setReadout] = useState<Readout | null>(null);
  const [status, setStatus] = useState<"loading" | "live" | "offline">("loading");
  const feed = useMemo(() => chartFeed(symbol, timeframe), [symbol, timeframe]);
  const seconds = tfSpec(timeframe).seconds;
  const emaGap = seconds >= 14_400 ? Infinity : seconds; // 1m-1H: break the EMA at a closed market; 4H / 1D: draw through weekends

  // A phone kills the stream while the tab is in the background: load again on return.
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    let hiddenAt = 0;
    const onVis = () => {
      if (document.visibilityState === "hidden") hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > 5000) setEpoch((n) => n + 1);
    };
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) setEpoch((n) => n + 1); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pageshow", onShow);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pageshow", onShow);
    };
  }, []);

  const showBar = () => {
    const bars = barsRef.current;
    const i = (hoverRef.current != null ? indexRef.current.get(hoverRef.current) : undefined) ?? bars.length - 1;
    const b = bars[i];
    if (!b) return;
    const prev = bars[i - 1]?.close ?? b.open;
    setReadout({ open: b.open, high: b.high, low: b.low, close: b.close, changePct: prev ? ((b.close - prev) / prev) * 100 : 0 });
  };

  const fit = () => {
    const n = barsRef.current.length;
    const width = containerRef.current?.clientWidth ?? 800;
    const show = Math.max(40, Math.min(110, Math.round(width / 6))); // fewer candles on a narrow chart, so they stay readable
    if (n) chartRef.current?.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - show), to: n + (show < 80 ? 4 : 8) });
  };

  const drawEma = () => emaRef.current.forEach(({ p, s }) => s.setData(emaLine(barsRef.current, p, emaGap)));

  // Chart
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const dashed = { color: "rgba(255, 255, 255, 0.28)", width: 1 as const, style: LineStyle.Dashed, labelBackgroundColor: "#2C303A" };
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "#121316" },
        textColor: "#8E939E",
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: { vertLines: { color: "rgba(255, 255, 255, 0.032)" }, horzLines: { color: "rgba(255, 255, 255, 0.032)" } },
      crosshair: { mode: CrosshairMode.Normal, vertLine: dashed, horzLine: dashed },
      rightPriceScale: { borderColor: "rgba(255, 255, 255, 0.07)", scaleMargins: { top: small ? 0.17 : el.clientWidth < 500 ? 0.12 : 0.08, bottom: 0.08 } },
      timeScale: {
        borderColor: "rgba(255, 255, 255, 0.07)",
        timeVisible: timeframe !== "1D",
        secondsVisible: false,
        rightOffset: 10,
        barSpacing: 7,
      },
      handleScroll: { vertTouchDrag: false },
      localization: {
        timeFormatter: (time: Time) => {
          if (typeof time !== "number") return String(time);
          const d = new Date(time * 1000); // already UTC+6
          const day = `${MONTHS[d.getUTCMonth()]} ${two(d.getUTCDate())}`;
          return timeframe === "1D" ? day : `${day} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
        },
      },
    });
    const candles = chart.addCandlestickSeries({
      upColor: "#F5F7FA",
      downColor: "#464C59",
      borderUpColor: "#F5F7FA",
      borderDownColor: "#9BA3B4",
      wickUpColor: "#B0B7C6",
      wickDownColor: "#7F8798",
      priceLineColor: "rgba(255, 255, 255, 0.25)",
      priceLineStyle: LineStyle.Dotted,
      priceFormat: { type: "price", precision: symbol.precision, minMove: symbol.minMove },
    });
    chartRef.current = chart;
    seriesRef.current = candles;
    chart.subscribeCrosshairMove((p) => {
      hoverRef.current = typeof p.time === "number" ? p.time : null;
      showBar();
    });
    chart.subscribeClick((p) => {
      if (toolRef.current !== "hline" || !p.point) return;
      const price = candles.coordinateToPrice(p.point.y);
      if (price != null && Number.isFinite(price)) addRef.current(Number(price.toFixed(symbol.precision)));
    });
    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      linesRef.current = [];
      emaRef.current = [];
    };
  }, [symbol, timeframe]);

  // Candles + live updates
  useEffect(() => {
    let es: EventSource | null = null;
    let cancelled = false;
    setStatus("loading");

    const setAll = (raw: Candle[]) => {
      const bars = toBars((raw || []).filter(isValidCandle).map(shift)) as unknown as Candle[];
      if (!bars.length) return false;
      barsRef.current = bars;
      indexRef.current = new Map(bars.map((b, i) => [b.time, i]));
      seriesRef.current?.setData(bars as any);
      drawEma();
      showBar();
      return true;
    };
    const update = (raw: Candle) => {
      const bars = barsRef.current;
      const c = shift(raw);
      const last = bars[bars.length - 1];
      if (!last || c.time < last.time) return; // an older bar is already drawn (and the chart would throw)
      const { time, open, high, low, close } = c;
      seriesRef.current?.update({ time, open, high, low, close } as any);
      if (c.time === last.time) bars[bars.length - 1] = c;
      else {
        bars.push(c);
        indexRef.current.set(c.time, bars.length - 1);
      }
      emaRef.current.forEach(({ p, s }) => s.update(emaLine(bars, p, emaGap)[bars.length - 1] as any)); // last point only
      showBar();
    };

    feed
      .load()
      .then((res) => {
        if (cancelled || !seriesRef.current) return;
        if (!setAll(res.candles)) return setStatus("offline");
        if (!fittedRef.current) fit(); // a reload after a break keeps the zoom the user chose
        fittedRef.current = true;
        setStatus("live");
        es = feed.open(
          (e: any) => {
            if (cancelled || !seriesRef.current) return;
            if (e.type === "error") return setStatus("offline");
            setStatus("live");
            try {
              const pick = () => e.candles?.[tfSpec(timeframe).api] ?? Object.values(e.candles ?? {})[0];
              if (e.type === "init") {
                const arr = pick();
                if (Array.isArray(arr)) setAll(arr);
                return;
              }
              const c = e.type === "tick" ? pick() : e.type === "candle" ? e.candle : null;
              if (isValidCandle(c)) update(c);
            } catch {
              /* ignore one bad frame */
            }
          },
          () => !cancelled && setStatus("offline"),
        );
      })
      .catch(() => !cancelled && setStatus("offline"));
    return () => {
      cancelled = true;
      es?.close();
    };
  }, [feed, epoch]);

  // Feed down before it ever opened (server restart): try again every 10 s.
  useEffect(() => {
    if (status !== "offline") return;
    const t = setTimeout(() => setEpoch((n) => n + 1), 10_000);
    return () => clearTimeout(t);
  }, [status, epoch]);

  // Drawn levels
  useEffect(() => {
    const s = seriesRef.current;
    if (!s) return;
    linesRef.current.forEach((l) => s.removePriceLine(l));
    linesRef.current = levels.map((price) =>
      s.createPriceLine({ price, color: "#E2E8F0", lineWidth: 1, lineStyle: LineStyle.Solid, axisLabelVisible: true, title: "" }),
    );
  }, [levels, symbol, timeframe]);

  // EMA 9 / 21
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !showEma) return;
    const base = { lineWidth: 1 as const, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
    const list = [
      { p: 9, s: chart.addLineSeries({ ...base, color: "#F7A600" }) },
      { p: 21, s: chart.addLineSeries({ ...base, color: "#3B82F6" }) },
    ];
    emaRef.current = list;
    drawEma();
    return () => {
      if (chartRef.current === chart) list.forEach(({ s }) => chart.removeSeries(s));
      emaRef.current = [];
    };
  }, [showEma, symbol, timeframe]);

  useEffect(() => {
    if (fitTrigger > 0) {
      chartRef.current?.priceScale("right").applyOptions({ autoScale: true });
      fit();
    }
  }, [fitTrigger]);

  const isUp = !readout || readout.close >= readout.open;
  const fmt = (v?: number) => (v == null ? "—" : fmtNum(v, symbol.precision));
  const valTone = isUp ? "text-[#F5F7FA]" : "text-[#9BA3B4]";
  const note = status === "loading" ? "loading…" : status === "offline" ? "feed offline, trying again" : closedNote;

  return (
    <div className={clsx("relative w-full h-full bg-[#121316] select-none", tool === "hline" && "cursor-crosshair")}>
      {/* Minimal monochrome OHLC legend */}
      <div className="pointer-events-none absolute top-2.5 left-3 z-10 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono tabular-nums max-w-[calc(100%-84px)]">
        <span className="font-sans font-semibold text-[#F5F7FA] text-xs tracking-tight">{symbol.display}</span>
        <span className="text-[#8E939E]">{timeframe}</span>
        {!compactHeader && <span className="text-[#6B7280] hidden sm:inline">{symbol.name}</span>}
        {(["O", "H", "L", "C"] as const).map((k) => (
          <span key={k} className="text-[#6B7280]">
            {k} <span className={valTone}>{fmt(readout?.[({ O: "open", H: "high", L: "low", C: "close" } as const)[k]])}</span>
          </span>
        ))}
        {readout && (
          <span className={clsx("font-medium", valTone)}>
            {fmtChange(readout.changePct)}
          </span>
        )}
        {note && (
          <span className="px-2 rounded bg-white/[0.08] border border-white/[0.15] text-[10px] text-[#9BA3B4]">{note}</span>
        )}
      </div>

      {tool === "hline" && (
        <div className="pointer-events-none absolute top-2.5 right-20 z-10 px-2.5 py-1 rounded bg-white/[0.08] border border-white/[0.15] text-[10px] font-mono text-[#F5F7FA]">
          Click chart to place horizontal level
        </div>
      )}

      <div ref={containerRef} className="w-full h-full" />
    </div>
  );
}
