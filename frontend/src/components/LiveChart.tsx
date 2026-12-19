import { useEffect, useRef, useState } from "react";
import {
  createChart,
  ColorType,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { Api, openCandleStream, type Candle, type StreamEvent } from "@/lib/api";
import { ema } from "@/lib/indicators";

type Props = {
  tf: string; // M1 | M5 | M15 | H1
  showEMA?: boolean;
  className?: string;
  // Data source (defaults to XAU / OANDA). Pass BTC variants for the BTC page.
  candlesFn?: (tf: string, count: number) => Promise<{ candles: Candle[] }>;
  streamFn?: (tf: string, onEvent: (e: StreamEvent) => void, onError?: (e: Event) => void) => EventSource;
};

export const isValidCandle = (c: any): c is Candle =>
  !!c &&
  Number.isFinite(c.time) &&
  Number.isFinite(c.open) &&
  Number.isFinite(c.high) &&
  Number.isFinite(c.low) &&
  Number.isFinite(c.close);

const toBar = (c: Candle) => ({
  time: c.time as UTCTimestamp,
  open: c.open,
  high: c.high,
  low: c.low,
  close: c.close,
});

// Sanitise + sort ascending + dedupe by time (lightweight-charts requirements)
export const toBars = (arr: any[]) => {
  const valid = (arr || []).filter(isValidCandle).sort((a, b) => a.time - b.time);
  const out: ReturnType<typeof toBar>[] = [];
  let lastT = -1;
  for (const c of valid) {
    if (c.time === lastT) out[out.length - 1] = toBar(c);
    else out.push(toBar(c));
    lastT = c.time;
  }
  return out;
};

const TF_SECONDS: Record<string, number> = { M1: 60, M5: 300, M15: 900, H1: 3600 };

// EMA line that BREAKS across market-closure gaps (weekend / daily settlement)
// instead of drawing a misleading diagonal. A whitespace point ({time} only,
// no value) at the first bar after a gap breaks the line without adding a new
// time slot, so candlesticks stay adjacent.
export const emaLine = (candles: Candle[], period: number, intervalSec: number) => {
  const clean = (candles || []).filter(isValidCandle).sort((a, b) => a.time - b.time);
  const vals = ema(clean.map((c) => c.close), period);
  return clean.map((c, i) => {
    if (i > 0 && c.time - clean[i - 1].time > intervalSec * 1.5) {
      return { time: c.time as UTCTimestamp }; // gap → break the line here
    }
    return { time: c.time as UTCTimestamp, value: vals[i] };
  });
};

export function LiveChart({ tf, showEMA = true, className, candlesFn, streamFn }: Props) {
  const loadCandles = candlesFn ?? ((t: string, c: number) => Api.candles(t, c));
  const openStream = streamFn ?? openCandleStream;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const ema9Ref = useRef<ISeriesApi<"Line"> | null>(null);
  const ema21Ref = useRef<ISeriesApi<"Line"> | null>(null);
  const candlesRef = useRef<Candle[]>([]);
  const [ohlc, setOhlc] = useState<string>("");
  const [status, setStatus] = useState<"loading" | "live" | "error">("loading");
  // iOS kills the stream when the tab goes to the background: reload candles + reopen it on return.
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

  // Build chart once
  useEffect(() => {
    if (!containerRef.current) return;
    const chart = createChart(containerRef.current, {
      layout: {
        background: { type: ColorType.Solid, color: "#131722" },
        textColor: "#9ca3af",
        fontFamily: "'JetBrains Mono', monospace",
      },
      grid: {
        vertLines: { color: "#1E222D" },
        horzLines: { color: "#1E222D" },
      },
      rightPriceScale: { borderColor: "#2A2E39" },
      timeScale: { borderColor: "#2A2E39", timeVisible: true, secondsVisible: false },
      crosshair: { mode: 1 },
      handleScroll: { vertTouchDrag: false }, // a vertical swipe scrolls the page on phones
      autoSize: true,
    });
    // Black & white candles: solid-white up, white-outlined (hollow) down —
    // legible on the dark chart background. EMA lines below stay colored.
    const candleSeries = chart.addCandlestickSeries({
      upColor: "#ffffff",
      downColor: "#000000",
      borderUpColor: "#ffffff",
      borderDownColor: "#ffffff",
      wickUpColor: "#ffffff",
      wickDownColor: "#ffffff",
    });
    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    if (showEMA) {
      ema9Ref.current = chart.addLineSeries({ color: "#F7A600", lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      ema21Ref.current = chart.addLineSeries({ color: "#3B82F6", lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
    }
    chart.subscribeCrosshairMove((p) => {
      if (!p.seriesData || !candleSeriesRef.current) return;
      const d: any = p.seriesData.get(candleSeriesRef.current);
      if (d && d.open != null)
        setOhlc(`O ${d.open.toFixed(2)}  H ${d.high.toFixed(2)}  L ${d.low.toFixed(2)}  C ${d.close.toFixed(2)}`);
    });
    return () => {
      chart.remove();
      chartRef.current = null;
    };
  }, [showEMA]);

  // Load data + live stream when tf changes
  useEffect(() => {
    let es: EventSource | null = null;
    let cancelled = false;
    setStatus("loading");

    const intervalSec = TF_SECONDS[tf] || 300;
    // EMA values at the bar BEFORE the newest one: a tick on the forming bar then needs one multiply per
    // line, not a re-sort + two EMAs over 800+ bars + a full setData (that ran on every gold tick, up to
    // ~4 a second, on each of the 4 charts in the /charts grid).
    const tail = { prev9: NaN, prev21: NaN, lastT: -1, gap: false };
    const applyEma = () => {
      if (!showEMA) return;
      const clean = (candlesRef.current || []).filter(isValidCandle).sort((a, b) => a.time - b.time);
      ema9Ref.current?.setData(emaLine(clean, 9, intervalSec));
      ema21Ref.current?.setData(emaLine(clean, 21, intervalSec));
      const n = clean.length;
      if (n >= 2) {
        const closes = clean.map((c) => c.close);
        tail.prev9 = ema(closes.slice(0, n - 1), 9)[n - 2];
        tail.prev21 = ema(closes.slice(0, n - 1), 21)[n - 2];
        tail.lastT = clean[n - 1].time;
        tail.gap = clean[n - 1].time - clean[n - 2].time > intervalSec * 1.5;
      } else {
        tail.lastT = -1;
      }
    };
    const tickEma = (c: Candle) => {
      if (!showEMA) return;
      if (c.time !== tail.lastT || !Number.isFinite(tail.prev9)) {
        applyEma(); // a new bar (once per bar) or no state yet: full recompute
        return;
      }
      if (tail.gap) return; // first bar after a closure gap: the line stays broken there
      const k9 = 2 / 10, k21 = 2 / 22;
      const t = c.time as UTCTimestamp;
      ema9Ref.current?.update({ time: t, value: c.close * k9 + tail.prev9 * (1 - k9) });
      ema21Ref.current?.update({ time: t, value: c.close * k21 + tail.prev21 * (1 - k21) });
    };

    // ~2.8 days of M5 — plenty for a live chart, and a fraction of the payload
    // (12000 candles was ~187KB and made the first paint crawl).
    loadCandles(tf, 800)
      .then((res) => {
        if (cancelled || !candleSeriesRef.current) return;
        const candles = (res.candles || []).filter(isValidCandle);
        candlesRef.current = candles;
        candleSeriesRef.current.setData(toBars(candles));
        applyEma();
        chartRef.current?.timeScale().fitContent();
        setStatus("live");

        // live updates
        es = openStream(
          tf,
          (e) => {
            if (!candleSeriesRef.current) return;
            setStatus("live");
            try {
              if (e.type === "init" && e.candles) {
                const arr = e.candles[tf] || Object.values(e.candles)[0];
                if (Array.isArray(arr) && arr.length) {
                  const clean = arr.filter(isValidCandle);
                  if (clean.length) {
                    candlesRef.current = clean;
                    candleSeriesRef.current.setData(toBars(clean));
                    applyEma();
                  }
                }
                return;
              }
              let c: any;
              if (e.type === "tick" && e.candles) c = e.candles[tf] ?? Object.values(e.candles)[0];
              else if (e.type === "candle") c = (e as any).candle;
              if (!isValidCandle(c)) return;
              const arr = candlesRef.current;
              // The crypto stream re-sends the previous candle too: an older bar cannot be updated
              // (the chart throws), and it is already drawn.
              if (arr.length && c.time < arr[arr.length - 1].time) return;
              candleSeriesRef.current.update(toBar(c));
              if (arr.length && arr[arr.length - 1].time === c.time) arr[arr.length - 1] = c;
              else arr.push(c);
              tickEma(c);
            } catch {
              /* ignore bad frame */
            }
          },
          () => setStatus("error"),
        );
      })
      .catch(() => !cancelled && setStatus("error"));

    return () => {
      cancelled = true;
      es?.close();
    };
  }, [tf, showEMA, epoch]);

  return (
    <div className={`relative h-full w-full ${className || ""}`}>
      <div ref={containerRef} className="absolute inset-0" />
      <div className="absolute left-2 top-2 z-10 font-mono text-[11px] text-gray-400 pointer-events-none">{ohlc}</div>
      {status !== "live" && (
        <div className="absolute right-2 top-2 z-10 font-mono text-[10px] px-2 py-0.5 rounded bg-black/40">
          {status === "loading" ? "loading…" : "stream offline"}
        </div>
      )}
    </div>
  );
}
