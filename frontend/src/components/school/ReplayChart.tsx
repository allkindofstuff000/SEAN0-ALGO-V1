// The chart of a "Buy or Sell?" drill (shorts style): the candles build up, the answer is drawn one story step at a
// time, then the candles that came next play out one by one under a red / green trade box (entry -> stop / target).
// One chart instance per drill; every change of `view` only swaps data, markers and the HTML overlay.
import { useEffect, useRef, useState } from "react";
import {
  createChart, ColorType, CrosshairMode,
  type AutoscaleInfo, type IChartApi, type ISeriesApi, type SeriesMarker, type Time, type UTCTimestamp,
} from "lightweight-charts";
import type { ChartDrawings, ChartTrade, SchoolChart } from "@/lib/school";

export type Bar = [number, number, number, number, number];
export type ReplayView = {
  /** how many of the chart's own candles are drawn (the build-up at the start) */
  intro: number;
  /** the candles that came next (known only after answering) */
  next: Bar[] | null;
  /** how many of them are drawn */
  shown: number;
  /** answer drawings revealed so far (one per story step) */
  layers: ChartDrawings[];
  trade: ChartTrade | null;
  /** pulse a "?" on the last candle (waiting for the answer) */
  ask: boolean;
};

const BD_SHIFT = 6 * 3600; // draw in Dhaka wall-clock time
const UP = "#d4d4d8";
const DOWN = "#5b6170";
const NEXT_UP = "#f5be5a";
const NEXT_DOWN = "#a06e1e";
const GOLD = "#f5a524";

type Zone = { left: number; top: number; width: number; height: number; text: string; reveal: boolean; edge?: boolean };
type Line = { left: number; width: number; top: number; text: string; reveal: boolean };
type TradeBox = {
  left: number; width: number; entry: number; stop: number; target: number; pending: boolean;
  side: "buy" | "sell"; entryTxt: string; stopTxt: string; targetTxt: string;
  /** box near the right edge: its TP / SL tags grow to the left so they stay on the chart */
  edge: boolean;
};
type Overlay = { zones: Zone[]; lines: Line[]; ask: { x: number; y: number } | null; now: number | null; trade: TradeBox | null };
const EMPTY: Overlay = { zones: [], lines: [], ask: null, now: null, trade: null };

const ts = (t: number) => (t + BD_SHIFT) as UTCTimestamp;
const px = (p: number) => p.toFixed(2);

export function ReplayChart({ chart, view, height = 340 }: { chart: SchoolChart; view: ReplayView; height?: number }) {
  const wrap = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const rangeRef = useRef<{ minValue: number; maxValue: number } | null>(null);
  const fitRef = useRef("");
  const viewRef = useRef(view);
  const measureRef = useRef<() => void>(() => {});
  const [ov, setOv] = useState<Overlay>(EMPTY);
  viewRef.current = view;

  // the chart itself: once per drill
  useEffect(() => {
    const el = wrap.current;
    if (!el || !chart?.bars?.length) return;
    const c = createChart(el, {
      height,
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#9ca3af", fontSize: 11 },
      grid: { vertLines: { color: "rgba(255,255,255,0.03)" }, horzLines: { color: "rgba(255,255,255,0.05)" } },
      rightPriceScale: { borderColor: "rgba(255,255,255,0.12)", scaleMargins: { top: 0.12, bottom: 0.1 } },
      timeScale: { borderColor: "rgba(255,255,255,0.12)", timeVisible: chart.tf !== "1D" && chart.tf !== "D", secondsVisible: false, rightOffset: 8 },
      crosshair: { mode: CrosshairMode.Normal },
      handleScale: false,
      handleScroll: false,
    });
    const s = c.addCandlestickSeries({
      upColor: UP, downColor: DOWN, borderVisible: false, wickUpColor: UP, wickDownColor: "#7a8090",
      priceLineVisible: false, lastValueVisible: false,
      // after the answer the scale is fixed to every candle + the trade, so it does not jump while the candles play
      autoscaleInfoProvider: (orig: () => AutoscaleInfo | null) => {
        if (rangeRef.current) return { priceRange: rangeRef.current, margins: { above: 12, below: 12 } };
        const r = orig();
        if (!r) return r;
        return { priceRange: r.priceRange, margins: { above: Math.min(r.margins?.above ?? 0, 30), below: Math.min(r.margins?.below ?? 0, 30) } };
      },
    });
    chartRef.current = c;
    seriesRef.current = s;
    rangeRef.current = null;
    fitRef.current = "";

    const measure = () => {
      const v = viewRef.current;
      const scale = c.timeScale();
      const x = (t: number) => scale.timeToCoordinate(ts(t));
      const past = chart.bars;
      const next = v.next ?? [];
      const drawn = [...past.slice(0, v.intro), ...(v.intro >= past.length ? next.slice(0, v.shown) : [])];
      if (!drawn.length) return setOv(EMPTY);
      const times = [...past, ...next].map((b) => b[0]);
      const lastDrawn = drawn[drawn.length - 1][0];
      const snap = (t: number | null | undefined, edge: "start" | "end") => {
        if (t == null) return edge === "start" ? times[0] : lastDrawn;
        let best = times[0];
        for (const tt of times) if (tt <= t) best = tt;
        return best;
      };
      const width = scale.width();
      const half = Math.max(2, (width / Math.max(1, times.length + 8)) * 0.5);
      const out: Overlay = { zones: [], lines: [], ask: null, now: null, trade: null };
      const groups: [ChartDrawings, boolean][] = [[chart, false], ...v.layers.map((d) => [d, true] as [ChartDrawings, boolean])];
      for (const [d, rv] of groups) {
        for (const z of d.zones ?? []) {
          const a = snap(z.t1, "start");
          if (a > lastDrawn) continue;
          const x1 = x(a);
          const x2 = z.t2 == null ? width : x(Math.min(snap(z.t2, "end"), lastDrawn));
          const y1 = s.priceToCoordinate(z.top);
          const y2 = s.priceToCoordinate(z.bottom);
          if (x1 == null || x2 == null || y1 == null || y2 == null) continue;
          out.zones.push({ left: x1 - half, top: Math.min(y1, y2), width: Math.max(4, x2 - x1 + (z.t2 == null ? half : 2 * half)), height: Math.max(2, Math.abs(y2 - y1)), text: z.text, reveal: rv, edge: x1 - half + 7 * z.text.length + 12 > width });
        }
        for (const lv of d.levels ?? []) {
          const a = lv.t1 == null ? times[0] : snap(lv.t1, "start");
          if (a > lastDrawn) continue;
          const x1 = lv.t1 == null ? 0 : x(a);
          const x2 = lv.t2 == null ? width : x(Math.min(snap(lv.t2, "end"), lastDrawn));
          const y = s.priceToCoordinate(lv.price);
          if (x1 == null || x2 == null || y == null) continue;
          out.lines.push({ left: x1, width: Math.max(6, x2 - x1), top: y, text: lv.text, reveal: rv });
        }
      }
      const lastPast = past[Math.min(v.intro, past.length) - 1];
      if (v.ask && lastPast) {
        const ax = x(lastPast[0]);
        const ay = s.priceToCoordinate(lastPast[4]);
        if (ax != null && ay != null) out.ask = { x: ax, y: ay };
      }
      if (next.length && v.intro >= past.length) {
        const a = x(past[past.length - 1][0]);
        const b = x(next[0][0]);
        if (a != null && b != null) out.now = (a + b) / 2;
      }
      const tr = v.trade;
      if (tr && next.length && v.shown > 0 && out.now != null) {
        const fillT = tr.fill_t ?? null;
        const filled = fillT != null && fillT <= lastDrawn && tr.result !== "missed" && tr.result !== "cancelled";
        const startX = filled && fillT! > past[past.length - 1][0] ? (x(fillT!) ?? out.now) - half : out.now;
        const endT = tr.exit_t != null ? Math.min(tr.exit_t, lastDrawn) : lastDrawn;
        const endX = (x(endT) ?? out.now) + half;
        const [ey, sy, ty] = [s.priceToCoordinate(tr.entry), s.priceToCoordinate(tr.stop), s.priceToCoordinate(tr.target)];
        if (ey != null && sy != null && ty != null) {
          const side = tr.side.toUpperCase();
          out.trade = {
            left: startX, width: Math.max(6, endX - startX), entry: ey, stop: sy, target: ty, pending: !filled, side: tr.side, edge: startX + 115 > width,
            entryTxt: `${tr.label || (tr.order === "limit" ? `${side} LIMIT` : side)} ${px(tr.entry)}`,
            stopTxt: `SL ${px(tr.stop)}`, targetTxt: `TP ${px(tr.target)} · ${tr.rr}R`,
          };
        }
      }
      setOv(out);
    };
    measureRef.current = () => requestAnimationFrame(measure);
    const raf = () => measureRef.current();
    c.timeScale().subscribeVisibleLogicalRangeChange(raf);
    const ro = new ResizeObserver(raf);
    ro.observe(el);
    return () => {
      ro.disconnect();
      c.timeScale().unsubscribeVisibleLogicalRangeChange(raf);
      c.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [chart, height]);

  // candles + markers: every change of the view
  useEffect(() => {
    const c = chartRef.current;
    const s = seriesRef.current;
    if (!c || !s) return;
    const past = chart.bars;
    const next = view.next ?? [];
    const allIn = view.intro >= past.length;
    const data = [
      ...past.map(([t, o, h, l, cl], i) => (i < view.intro ? { time: ts(t), open: o, high: h, low: l, close: cl } : { time: ts(t) })),
      ...next.map(([t, o, h, l, cl], j) => {
        if (!allIn || j >= view.shown) return { time: ts(t) };
        const col = cl >= o ? NEXT_UP : NEXT_DOWN;
        return { time: ts(t), open: o, high: h, low: l, close: cl, color: col, wickColor: col, borderColor: col };
      }),
    ];
    s.setData(data);
    if (next.length && !rangeRef.current) {
      const ps = [...past, ...next].flatMap((b) => [b[2], b[3]]);
      if (view.trade) ps.push(view.trade.entry, view.trade.stop, view.trade.target);
      rangeRef.current = { minValue: Math.min(...ps), maxValue: Math.max(...ps) };
    }
    const fitKey = next.length ? "next" : "past";
    if (fitRef.current !== fitKey) {
      fitRef.current = fitKey;
      c.timeScale().applyOptions({ rightOffset: next.length ? 2 : 8 });
      c.timeScale().fitContent();
    }
    const lastDrawn = allIn && view.shown > 0 ? next[Math.min(view.shown, next.length) - 1][0] : past[Math.max(1, Math.min(view.intro, past.length)) - 1][0];
    const times = [...past, ...next].map((b) => b[0]);
    const snap = (t: number) => {
      let best = times[0];
      for (const tt of times) if (tt <= t) best = tt;
      return best;
    };
    const markers: SeriesMarker<Time>[] = [];
    const groups: [ChartDrawings, boolean][] = [[chart, false], ...view.layers.map((d) => [d, true] as [ChartDrawings, boolean])];
    for (const [d, rv] of groups) {
      for (const m of d.marks ?? []) {
        const t = snap(m.t);
        if (t > lastDrawn) continue;
        markers.push({
          time: ts(t), position: m.pos === "below" ? "belowBar" : "aboveBar", shape: m.pos === "below" ? "arrowUp" : "arrowDown",
          color: rv ? GOLD : "#e5e7eb", text: m.text, size: rv ? 1.3 : 1,
        });
      }
    }
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    s.setMarkers(markers);
    measureRef.current();
  }, [chart, view]);

  const t = ov.trade;
  return (
    <div className="bs-chart" style={{ height }}>
      <div ref={wrap} className="bs-chart-canvas" />
      <div className="bs-chart-overlay" aria-hidden="true">
        {ov.zones.map((z, i) => (
          <div key={`z${i}`} className={`bs-zone${z.reveal ? " is-reveal" : ""}`} style={{ left: z.left, top: z.top, width: z.width, height: z.height }}>
            <span className={`${z.top < 18 ? "is-below" : ""}${z.edge ? " is-edge" : ""}`.trim() || undefined}>{z.text}</span>
          </div>
        ))}
        {ov.lines.map((l, i) => (
          <div key={`l${i}`} className={`bs-line${l.reveal ? " is-reveal" : ""}`} style={{ left: l.left, width: l.width, top: l.top }}>
            {/* a level tag sitting on the trade box's TP / SL tag hides (the dashed line stays) */}
            {l.text && !(t && [t.target, t.stop].some((y) => Math.abs(y - l.top) < 20)) && <span>{l.text}</span>}
          </div>
        ))}
        {t && (
          <div className={`bs-trade${t.pending ? " is-pending" : ""}`}>
            <div className="bs-trade-tp" style={{ left: t.left, width: t.width, top: Math.min(t.entry, t.target), height: Math.max(2, Math.abs(t.target - t.entry)) }}>
              <span className={t.edge ? "is-edge" : undefined} style={t.target < t.entry ? { top: -15 } : { bottom: -15 }}>{t.targetTxt}</span>
            </div>
            <div className="bs-trade-sl" style={{ left: t.left, width: t.width, top: Math.min(t.entry, t.stop), height: Math.max(2, Math.abs(t.stop - t.entry)) }}>
              <span className={t.edge ? "is-edge" : undefined} style={t.stop < t.entry ? { top: -15 } : { bottom: -15 }}>{t.stopTxt}</span>
            </div>
            <div className="bs-trade-entry" style={{ left: t.left, width: t.width, top: t.entry }}>
              <span>{t.entryTxt}</span>
            </div>
          </div>
        )}
        {ov.now != null && (
          <div className="bs-now" style={{ left: ov.now }}>
            <span>NOW</span>
          </div>
        )}
        {ov.ask && (
          <div className="bs-ask" style={{ left: ov.ask.x, top: ov.ask.y }}>
            <i />
            <span>HERE?</span>
          </div>
        )}
      </div>
    </div>
  );
}
