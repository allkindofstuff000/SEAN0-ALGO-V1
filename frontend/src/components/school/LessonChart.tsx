// Real gold candles for SEAN SCHOOL lessons and chart questions, with short uppercase labels,
// dashed levels and zone boxes. `reveal` (the answer) is drawn in gold after the question is answered.
// Levels 101+ can also hold back the next candles (`reveal.bars`): they appear in gold after a NEXT line.
import { useEffect, useRef, useState } from "react";
import {
  createChart, ColorType, CrosshairMode, LineStyle,
  type AutoscaleInfo, type IChartApi, type ISeriesApi, type SeriesMarker, type Time, type UTCTimestamp,
} from "lightweight-charts";
import type { ChartDrawings, SchoolChart } from "@/lib/school";

const BD_SHIFT = 6 * 3600; // draw in Dhaka wall-clock time
const BASE = "#d4d4d8";
const SOFT = "#9ca3af";
const GOLD = "hsl(39 95% 55%)";
const GOLD_HEX = "#f5a524";
const NEXT_UP = "#f5be5a"; // the candles after "now", shown with the answer
const NEXT_DOWN = "#a06e1e";

type Box = { left: number; top: number; width: number; height: number; text: string; reveal: boolean };
type Tag = { left: number; top: number; text: string; reveal: boolean };

export function LessonChart({
  chart, reveal, height: wanted = 300,
}: { chart: SchoolChart; reveal?: ChartDrawings | null; height?: number }) {
  // big question charts (owner 2026-12-15: 2x taller = 2x longer candles); phones get a shorter one
  const height = typeof window !== "undefined" && window.innerWidth < 640 && wanted > 340
    ? Math.max(340, Math.round(wanted * 0.68)) : wanted;
  const wrap = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [nextX, setNextX] = useState<number | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el || !chart?.bars?.length) return;
    const daily = chart.tf === "1D" || chart.tf === "D";
    const c = createChart(el, {
      height,
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: SOFT, fontSize: 11 },
      grid: { vertLines: { color: "rgba(255,255,255,0.04)" }, horzLines: { color: "rgba(255,255,255,0.05)" } },
      rightPriceScale: { borderColor: "rgba(255,255,255,0.12)", scaleMargins: { top: 0.1, bottom: 0.08 } },
      timeScale: { borderColor: "rgba(255,255,255,0.12)", timeVisible: !daily, secondsVisible: false, rightOffset: 2 },
      crosshair: { mode: CrosshairMode.Normal },
      handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: true },
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    });
    const s = c.addCandlestickSeries({
      upColor: BASE, downColor: "#5b6170", borderVisible: false, wickUpColor: BASE, wickDownColor: "#7a8090",
      priceLineVisible: false, lastValueVisible: false,
      // v4 pads the scale for every marker in pixels that grow with bar width, which squashes a 30-bar chart.
      // Keep the room a marker + its label needs, no more.
      autoscaleInfoProvider: (orig: () => AutoscaleInfo | null) => {
        const r = orig();
        if (!r) return r;
        return { priceRange: r.priceRange, margins: { above: Math.min(r.margins?.above ?? 0, 30), below: Math.min(r.margins?.below ?? 0, 30) } };
      },
    });
    const lastT = chart.bars[chart.bars.length - 1][0];
    const next = (reveal?.bars ?? []).filter((b) => b[0] > lastT);
    const times = [...chart.bars, ...next].map((b) => b[0]);
    s.setData([
      ...chart.bars.map(([t, o, h, l, cl]) => ({ time: (t + BD_SHIFT) as UTCTimestamp, open: o, high: h, low: l, close: cl })),
      ...next.map(([t, o, h, l, cl]) => {
        const up = cl >= o;
        return {
          time: (t + BD_SHIFT) as UTCTimestamp, open: o, high: h, low: l, close: cl,
          color: up ? NEXT_UP : NEXT_DOWN, wickColor: up ? NEXT_UP : NEXT_DOWN, borderColor: up ? NEXT_UP : NEXT_DOWN,
        };
      }),
    ]);
    chartRef.current = c;
    seriesRef.current = s;

    const snap = (t: number | null | undefined, edge: "start" | "end") => {
      if (t == null) return edge === "start" ? times[0] : times[times.length - 1];
      let best = times[0];
      for (const x of times) if (x <= t) best = x;
      return best;
    };
    const layers: [ChartDrawings, boolean][] = [[chart, false]];
    if (reveal) layers.push([reveal, true]);

    // markers (labels on candles)
    const markers: SeriesMarker<Time>[] = [];
    for (const [d, rv] of layers) {
      for (const m of d.marks ?? []) {
        markers.push({
          time: (snap(m.t, "start") + BD_SHIFT) as UTCTimestamp,
          position: m.pos === "below" ? "belowBar" : "aboveBar",
          shape: m.pos === "below" ? "arrowUp" : "arrowDown",
          color: rv ? GOLD_HEX : "#e5e7eb",
          text: m.text,
          size: rv ? 1.4 : 1,
        });
      }
    }
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    s.setMarkers(markers);

    // levels as dashed segments
    for (const [d, rv] of layers) {
      for (const lv of d.levels ?? []) {
        const a = snap(lv.t1, "start");
        const b = snap(lv.t2, "end");
        const [t1, t2] = a <= b ? [a, b] : [b, a];
        const line = c.addLineSeries({
          color: rv ? GOLD_HEX : "rgba(229,231,235,0.75)", lineWidth: rv ? 2 : 1, lineStyle: LineStyle.Dashed,
          priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
        });
        const pts = t1 === t2
          ? [{ time: (t1 + BD_SHIFT) as UTCTimestamp, value: lv.price }]
          : [{ time: (t1 + BD_SHIFT) as UTCTimestamp, value: lv.price }, { time: (t2 + BD_SHIFT) as UTCTimestamp, value: lv.price }];
        line.setData(pts);
      }
    }
    c.timeScale().fitContent();

    // zones + level labels live in an HTML overlay, re-measured on every pan / zoom / resize
    const measure = () => {
      const ts = c.timeScale();
      const x = (t: number) => ts.timeToCoordinate((t + BD_SHIFT) as UTCTimestamp);
      const half = Math.max(2, (ts.width() / Math.max(1, times.length)) * 0.5);
      const nb: Box[] = [];
      const nt: Tag[] = [];
      for (const [d, rv] of layers) {
        for (const z of d.zones ?? []) {
          const x1 = x(snap(z.t1, "start"));
          const x2 = z.t2 == null ? ts.width() : x(snap(z.t2, "end"));
          const y1 = s.priceToCoordinate(z.top);
          const y2 = s.priceToCoordinate(z.bottom);
          if (x1 == null || x2 == null || y1 == null || y2 == null) continue;
          nb.push({ left: x1 - half, top: Math.min(y1, y2), width: Math.max(4, x2 - x1 + 2 * half), height: Math.max(2, Math.abs(y2 - y1)), text: z.text, reveal: rv });
        }
        for (const lv of d.levels ?? []) {
          const x2 = lv.t2 == null ? ts.width() - 4 : x(snap(lv.t2, "end"));
          const y = s.priceToCoordinate(lv.price);
          if (x2 == null || y == null || !lv.text) continue;
          nt.push({ left: x2, top: y, text: lv.text, reveal: rv });
        }
      }
      setBoxes(nb);
      setTags(nt);
      if (next.length) {
        const a = x(lastT);
        const b = x(next[0][0]);
        setNextX(a != null && b != null ? (a + b) / 2 : null);
      } else {
        setNextX(null);
      }
    };
    const raf = () => requestAnimationFrame(measure);
    c.timeScale().subscribeVisibleLogicalRangeChange(raf);
    const ro = new ResizeObserver(raf);
    ro.observe(el);
    raf();
    return () => {
      ro.disconnect();
      c.timeScale().unsubscribeVisibleLogicalRangeChange(raf);
      c.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [chart, reveal, height]);

  return (
    <figure className="sq-chart">
      <div className="sq-chart-box" style={{ height }}>
        <div ref={wrap} className="sq-chart-canvas" />
        <div className="sq-chart-overlay" aria-hidden="true">
          {boxes.map((b, i) => (
            <div
              key={`b${i}`}
              className={`sq-zone${b.reveal ? " is-reveal" : ""}`}
              style={{ left: b.left, top: b.top, width: b.width, height: b.height }}
            >
              <span className={b.top < 18 ? "is-below" : undefined}>{b.text}</span>
            </div>
          ))}
          {nextX != null && (
            <div className="sq-nextline" style={{ left: nextX }}>
              <span>NEXT</span>
            </div>
          )}
          {tags.map((t, i) => (
            <span key={`t${i}`} className={`sq-leveltag${t.reveal ? " is-reveal" : ""}`} style={{ left: t.left, top: t.top }}>
              {t.text}
            </span>
          ))}
        </div>
      </div>
      <figcaption className="sq-chart-cap">
        {chart.caption || `${chart.symbol} ${chart.tf}`} · Dhaka time
        {reveal ? (
          <span style={{ color: GOLD }}>
            {reveal.bars?.length ? " · gold candles = what happened next, answer drawn in gold" : " · answer drawn in gold"}
          </span>
        ) : null}
      </figcaption>
    </figure>
  );
}
