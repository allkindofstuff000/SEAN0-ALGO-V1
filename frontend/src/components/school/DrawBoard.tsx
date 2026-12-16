// "Do the task now" drawing board (2026-12-17): real gold candles where the student marks swing highs / lows,
// HH / HL / LH / LL, buy-side / sell-side liquidity, equal highs / lows and the Asian range with tools named like the
// owner's TradingView drawing templates. A tap snaps the mark to that candle's wick (the server scores the same way).
// Modes: edit (marks + onChange), answer (the key drawn in gold, for the worked example) and result (the scored key:
// green = right, amber = right place / wrong label, red = wrong mark, gold dashed = missed).
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  createChart, ColorType, CrosshairMode,
  type AutoscaleInfo, type IChartApi, type ISeriesApi, type Logical, type MouseEventParams, type Time, type UTCTimestamp,
} from "lightweight-charts";
import { Undo2, Trash2, Maximize2 } from "lucide-react";
import { DRAW_HIGH, DRAW_TOOL, type DrawKeyItem, type DrawMark, type DrawPrefill, type DrawType, type SchoolChart } from "@/lib/school";

const BD_SHIFT = 6 * 3600; // draw in Dhaka wall-clock time, like every school chart
const BASE = "#d4d4d8";
const SOFT = "#9ca3af";
const INK = "#e5e7eb";      // the student's own marks: monochrome, like the owner's TradingView style
const OK = "#0ECB81";
const HALF = "#F7A600";
const BAD = "#F6465D";
const GOLD = "#f5a524";
const MAX_MARKS = 80;

const HIGH = new Set<DrawType>(DRAW_HIGH);
const POINT_HIGH = new Set<DrawType>(["swing_high", "hh", "lh"]);
const POINT_LOW = new Set<DrawType>(["swing_low", "hl", "ll"]);
const groupOf = (t: DrawType) => (POINT_HIGH.has(t) ? "hp" : POINT_LOW.has(t) ? "lp" : t);
const glyph = (t: DrawType) => {
  const k = DRAW_TOOL[t].kind;
  return k === "line" ? "—" : k === "pair" ? "=" : HIGH.has(t) ? "▼" : "▲";
};

type Paint = { type: DrawType; t: number; t2?: number; color: string; label: string; dashed?: boolean; faint?: boolean; why?: string };

export type DrawBoardProps = {
  chart: SchoolChart;
  tools: DrawType[];
  marks?: DrawMark[];
  onChange?: (m: DrawMark[]) => void;
  prefill?: DrawPrefill[];
  /** worked example: the answer key drawn in gold (read only) */
  answer?: DrawKeyItem[] | null;
  /** after "Check my drawing": the scored key + the wrong marks (read only) */
  result?: { items: DrawKeyItem[]; wrong: DrawKeyItem[] } | null;
  height?: number;
};

export function DrawBoard({ chart, tools, marks = [], onChange, prefill = [], answer = null, result = null, height: wanted = 520 }: DrawBoardProps) {
  const height = typeof window !== "undefined" && window.innerWidth < 640 ? Math.max(360, Math.round(wanted * 0.75)) : wanted;
  const editing = !!onChange && !answer && !result;
  const bars = chart.bars;
  const index = useMemo(() => new Map(bars.map((b, i) => [b[0], i])), [bars]);

  const wrap = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const [ver, setVer] = useState(0); // bumped on pan / zoom / resize so the overlay re-measures
  const [size, setSize] = useState({ w: 0, h: height });
  const [tool, setTool] = useState<DrawType>(tools[0]);
  const [pending, setPending] = useState<{ type: DrawType; t: number } | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const history = useRef<DrawMark[][]>([]);

  // the click handler is subscribed once per chart: it reads the live values from refs
  const live = useRef({ tool, marks, pending, editing, onChange });
  live.current = { tool, marks, pending, editing, onChange };

  useEffect(() => {
    if (!tools.includes(tool)) setTool(tools[0]);
  }, [tools, tool]);
  useEffect(() => {
    history.current = [];
    setPending(null);
  }, [chart]);

  const emit = (next: DrawMark[]) => {
    history.current.push(live.current.marks);
    if (history.current.length > 60) history.current.shift();
    live.current.onChange?.(next);
  };

  const tap = (i: number) => {
    const { tool: tl, marks: cur, pending: pd, editing: ed } = live.current;
    if (!ed || i < 0 || i >= bars.length) return;
    const t = bars[i][0];
    const m = [...cur];
    if (DRAW_TOOL[tl].kind === "pair") {
      if (!pd || pd.type !== tl) {
        const k = m.findIndex((x) => x.type === tl && (x.t === t || x.t2 === t));
        if (k >= 0) {
          m.splice(k, 1);
          emit(m);
          return;
        }
        setPending({ type: tl, t });
        return;
      }
      setPending(null);
      if (pd.t === t || m.length >= MAX_MARKS) return;
      const [a, b] = pd.t < t ? [pd.t, t] : [t, pd.t];
      m.push({ type: tl, t: a, t2: b });
      emit(m);
      return;
    }
    const same = m.findIndex((x) => x.t === t && x.type === tl);
    if (same >= 0) {
      m.splice(same, 1);
      emit(m);
      return;
    }
    if (DRAW_TOOL[tl].kind === "point") {
      const k = m.findIndex((x) => x.t === t && groupOf(x.type) === groupOf(tl));
      if (k >= 0) {
        m[k] = { type: tl, t };
        emit(m);
        return;
      }
    }
    if (m.length >= MAX_MARKS) return;
    m.push({ type: tl, t });
    emit(m);
  };
  const tapRef = useRef(tap);
  tapRef.current = tap;

  useEffect(() => {
    const el = wrap.current;
    if (!el || !bars.length) return;
    const daily = chart.tf === "1D" || chart.tf === "D";
    const c = createChart(el, {
      height,
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: SOFT, fontSize: 11 },
      grid: { vertLines: { color: "rgba(255,255,255,0.04)" }, horzLines: { color: "rgba(255,255,255,0.05)" } },
      rightPriceScale: { borderColor: "rgba(255,255,255,0.12)", scaleMargins: { top: 0.12, bottom: 0.1 } },
      timeScale: { borderColor: "rgba(255,255,255,0.12)", timeVisible: !daily, secondsVisible: false, rightOffset: 6 },
      crosshair: { mode: CrosshairMode.Normal },
      handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: true },
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    });
    const s = c.addCandlestickSeries({
      upColor: BASE, downColor: "#5b6170", borderVisible: false, wickUpColor: BASE, wickDownColor: "#7a8090",
      priceLineVisible: false, lastValueVisible: false,
      autoscaleInfoProvider: (orig: () => AutoscaleInfo | null) => orig(),
    });
    s.setData(bars.map(([t, o, h, l, cl]) => ({ time: (t + BD_SHIFT) as UTCTimestamp, open: o, high: h, low: l, close: cl })));
    c.timeScale().fitContent();
    chartRef.current = c;
    seriesRef.current = s;

    const idxOf = (p: MouseEventParams<Time>) => {
      if (p.logical == null) return null;
      return Math.max(0, Math.min(bars.length - 1, Math.round(p.logical as number)));
    };
    // taps are read from plain pointer events: the chart's own click event drops a fast second click (it becomes a
    // double-click), and a student marking 10 swings clicks fast. A drag (pan) is not a tap.
    let down: { x: number; y: number; at: number } | null = null;
    const onDown = (e: PointerEvent) => {
      down = e.isPrimary && e.button === 0 ? { x: e.clientX, y: e.clientY, at: Date.now() } : null;
    };
    const onUp = (e: PointerEvent) => {
      const d = down;
      down = null;
      if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6 || Date.now() - d.at > 800) return;
      const r = el.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      if (x < 0 || x > c.timeScale().width() || y < 0 || y > r.height - c.timeScale().height()) return;
      const lg = c.timeScale().coordinateToLogical(x);
      if (lg == null) return;
      tapRef.current(Math.max(0, Math.min(bars.length - 1, Math.round(lg as number))));
    };
    const onMove = (p: MouseEventParams<Time>) => setHover(p.point ? idxOf(p) : null);
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointerup", onUp);
    c.subscribeCrosshairMove(onMove);
    const bump = () => requestAnimationFrame(() => {
      setSize({ w: el.clientWidth, h: el.clientHeight });
      setVer((v) => v + 1);
    });
    c.timeScale().subscribeVisibleLogicalRangeChange(bump);
    const ro = new ResizeObserver(bump);
    ro.observe(el);
    bump();
    return () => {
      ro.disconnect();
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointerup", onUp);
      c.unsubscribeCrosshairMove(onMove);
      c.timeScale().unsubscribeVisibleLogicalRangeChange(bump);
      c.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [chart, bars, height]);

  // ---- what to paint
  const paints: Paint[] = useMemo(() => {
    if (result) {
      const out: Paint[] = [];
      for (const k of result.items) {
        const st = k.status;
        const pair = DRAW_TOOL[k.type].kind === "pair";
        const lab = st === "half" && pair ? `${DRAW_TOOL[k.type].short} (1 OF 2)`
          : st === "half" && k.you ? `${DRAW_TOOL[k.you].short} → ${DRAW_TOOL[k.type].short}`
            : DRAW_TOOL[st === "hit" && k.you ? k.you : k.type].short;
        out.push({
          type: k.type, t: k.t, t2: k.t2, label: st === "missed" ? `${lab} (MISSED)` : lab, why: [k.note, k.why].filter(Boolean).join(" "),
          color: st === "hit" ? OK : st === "half" ? HALF : GOLD, dashed: st === "missed",
        });
      }
      for (const w of result.wrong) out.push({ type: w.type, t: w.t, t2: w.t2, label: `${DRAW_TOOL[w.type].short} ✕`, color: BAD, why: w.why });
      return out;
    }
    if (answer) return answer.map((k) => ({ type: k.type, t: k.t, t2: k.t2, label: DRAW_TOOL[k.type].short, color: GOLD, why: k.why }));
    return marks.map((m) => ({ type: m.type, t: m.t, t2: m.t2, label: DRAW_TOOL[m.type].short, color: INK }));
  }, [result, answer, marks]);

  // ---- geometry (re-read on every render; `ver` changes on pan / zoom / resize)
  void ver;
  const c = chartRef.current;
  const s = seriesRef.current;
  const paneW = c ? c.timeScale().width() : size.w;
  const X = (t: number) => {
    const i = index.get(t);
    if (i == null || !c) return null;
    const x = c.timeScale().logicalToCoordinate(i as Logical);
    return x == null ? null : x;
  };
  const priceAt = (t: number, type: DrawType) => {
    const b = bars[index.get(t) ?? -1];
    return b ? (HIGH.has(type) ? b[2] : b[3]) : null;
  };
  const Y = (p: number | null) => (p == null || !s ? null : s.priceToCoordinate(p));
  const digits = useMemo(() => (bars[0] && bars[0][4] > 500 ? 2 : 3), [bars]);
  const barW = c ? Math.max(3, paneW / Math.max(1, (c.timeScale().getVisibleLogicalRange()?.to ?? bars.length) - (c.timeScale().getVisibleLogicalRange()?.from ?? 0))) : 6;

  const drawOne = (p: Paint, key: string, ghost = false) => {
    const kind = DRAW_TOOL[p.type].kind;
    const up = HIGH.has(p.type);
    const x = X(p.t);
    const price = priceAt(p.t, p.type);
    const y = Y(price);
    if (x == null || y == null || price == null) return null;
    const op = ghost ? 0.38 : 1;
    const tip = p.why ? <title>{p.why}</title> : null;
    const clickable = editing && !ghost;
    const remove = clickable
      ? () => {
          const m = live.current.marks.filter((q) => !(q.type === p.type && q.t === p.t && q.t2 === p.t2));
          emit(m);
        }
      : undefined;
    const gp = { opacity: op, className: clickable ? "dr-mark is-edit" : p.why ? "dr-mark has-why" : "dr-mark", onClick: remove };
    if (kind === "line") {
      const ly = y;
      const tx = Math.min(paneW - 4, Math.max(x + 40, paneW - 4));
      return (
        <g key={key} {...gp}>
          {tip}
          <line x1={x} x2={paneW} y1={ly} y2={ly} stroke={p.color} strokeWidth={ghost ? 1 : 1.4} strokeDasharray={p.dashed ? "2 4" : "5 4"} pointerEvents="none" />
          <circle cx={x} cy={ly} r={3} fill={p.color} />
          <text x={tx} y={up ? ly - 5 : ly + 13} textAnchor="end" className="dr-label" fill={p.color}>
            {p.label} {price.toFixed(digits)}
          </text>
          <circle cx={x} cy={ly} r={9} fill="transparent" />
        </g>
      );
    }
    if (kind === "pair") {
      if (p.t2 == null) return null;
      const x2 = X(p.t2);
      const p2 = priceAt(p.t2, p.type);
      const y2 = Y(p2);
      if (x2 == null || y2 == null) return null;
      const off = up ? -7 : 7;
      return (
        <g key={key} {...gp}>
          {tip}
          <line x1={x} x2={x2} y1={y + off} y2={y2 + off} stroke={p.color} strokeWidth={1.6} strokeDasharray={p.dashed ? "4 3" : undefined} pointerEvents="none" />
          <circle cx={x} cy={y + off} r={3} fill={p.color} />
          <circle cx={x2} cy={y2 + off} r={3} fill={p.color} />
          <text x={(x + x2) / 2} y={(up ? Math.min(y, y2) - 12 : Math.max(y, y2) + 22)} textAnchor="middle" className="dr-label" fill={p.color}>
            {p.label}
          </text>
          <circle cx={x} cy={y + off} r={9} fill="transparent" />
          <circle cx={x2} cy={y2 + off} r={9} fill="transparent" />
        </g>
      );
    }
    const tri = up
      ? `${x - 5},${y - 15} ${x + 5},${y - 15} ${x},${y - 7}`
      : `${x - 5},${y + 15} ${x + 5},${y + 15} ${x},${y + 7}`;
    return (
      <g key={key} {...gp}>
        {tip}
        <polygon points={tri} fill={p.dashed ? "none" : p.color} stroke={p.color} strokeWidth={p.dashed ? 1.3 : 0} strokeDasharray={p.dashed ? "2 2" : undefined} />
        <text x={x} y={up ? y - 20 : y + 29} textAnchor="middle" className="dr-label" fill={p.color}>{p.label}</text>
        <rect x={x - Math.max(8, barW / 2)} y={up ? y - 32 : y + 4} width={Math.max(16, barW)} height={30} fill="transparent" />
      </g>
    );
  };

  // a faint copy of what a tap would draw on the candle under the pointer
  let ghost: Paint | null = null;
  if (editing && hover != null && bars[hover]) {
    const t = bars[hover][0];
    if (DRAW_TOOL[tool].kind !== "pair") ghost = { type: tool, t, label: DRAW_TOOL[tool].short, color: INK };
    else if (pending && pending.t !== t) ghost = { type: tool, t: Math.min(pending.t, t), t2: Math.max(pending.t, t), label: DRAW_TOOL[tool].short, color: INK };
  }
  const side = (t: number, type: DrawType | "session") => `${t}:${HIGH.has(type as DrawType) ? "h" : "l"}`;
  const marked = new Set(marks.map((m) => side(m.t, m.type)));
  const sessions = prefill.filter((p) => p.type === "session");
  const rings = prefill.filter((p) => p.type !== "session" && !(editing && marked.has(side(p.t, p.type))) && !result && !answer);

  const undo = () => {
    const prev = history.current.pop();
    if (prev) onChange?.(prev);
    setPending(null);
  };
  const clear = () => {
    if (!marks.length) return;
    emit([]);
    setPending(null);
  };
  const fit = () => chartRef.current?.timeScale().fitContent();
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!editing) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undo();
    } else if (e.key === "Escape") {
      setPending(null);
    } else if (/^[1-9]$/.test(e.key) && tools[Number(e.key) - 1]) {
      setTool(tools[Number(e.key) - 1]);
      setPending(null);
    }
  };

  return (
    <figure className="dr-board" tabIndex={editing ? 0 : -1} onKeyDown={onKey}>
      {editing && (
        <div className="dr-toolbar" role="toolbar" aria-label="Drawing tools">
          <div className="dr-tools">
            {tools.map((t, i) => (
              <button
                key={t}
                type="button"
                className={`dr-tool${t === tool ? " is-on" : ""}`}
                aria-pressed={t === tool}
                title={`${DRAW_TOOL[t].name} (key ${i + 1})`}
                onClick={() => { setTool(t); setPending(null); }}
              >
                <span className={`dr-glyph${HIGH.has(t) ? " is-high" : " is-low"}`}>{glyph(t)}</span>
                {DRAW_TOOL[t].name}
              </button>
            ))}
          </div>
          <div className="dr-actions">
            <span className="dr-count">{marks.length} mark{marks.length === 1 ? "" : "s"}</span>
            <button type="button" className="dr-icon" onClick={undo} disabled={!history.current.length} title="Undo (Ctrl+Z)"><Undo2 className="h-4 w-4" /></button>
            <button type="button" className="dr-icon" onClick={clear} disabled={!marks.length} title="Clear all marks"><Trash2 className="h-4 w-4" /></button>
            <button type="button" className="dr-icon" onClick={fit} title="Fit the whole chart"><Maximize2 className="h-4 w-4" /></button>
          </div>
        </div>
      )}
      <div className={`sq-chart-box dr-box${editing ? " is-edit" : ""}`} style={{ height }}>
        <div ref={wrap} className="sq-chart-canvas" />
        <svg className="dr-overlay" width={size.w} height={size.h} aria-hidden="true">
          {sessions.map((p, i) => {
            const x1 = X(p.t);
            const x2 = p.t2 != null ? X(p.t2) : null;
            if (x1 == null || x2 == null) return null;
            const half = barW / 2;
            return (
              <g key={`s${i}`} className="dr-session">
                <rect x={x1 - half} y={0} width={Math.max(4, x2 - x1 + 2 * half)} height={size.h - 26} />
                <text x={x1 - half + 6} y={16}>{p.text || "ASIA"}</text>
              </g>
            );
          })}
          {rings.map((p, i) => {
            const x = X(p.t);
            const y = Y(priceAt(p.t, p.type as DrawType));
            if (x == null || y == null) return null;
            const up = HIGH.has(p.type as DrawType);
            return (
              <g key={`r${i}`} className="dr-ring">
                <circle cx={x} cy={up ? y - 11 : y + 11} r={7} />
                <text x={x} y={up ? y - 7.5 : y + 14.5} textAnchor="middle">?</text>
              </g>
            );
          })}
          {paints.map((p, i) => drawOne(p, `p${i}`))}
          {ghost && drawOne(ghost, "ghost", true)}
          {editing && pending && (() => {
            const x = X(pending.t);
            const y = Y(priceAt(pending.t, pending.type));
            return x == null || y == null ? null : <circle className="dr-pending" cx={x} cy={HIGH.has(pending.type) ? y - 7 : y + 7} r={7} />;
          })()}
        </svg>
      </div>
      <figcaption className="sq-chart-cap">
        {chart.caption || `${chart.symbol} ${chart.tf}`}{/dhaka/i.test(chart.caption ?? "") ? "" : " · Dhaka time"}
        {editing && (
          <span className="dr-capnote">
            {" · "}
            {DRAW_TOOL[tool].kind === "pair"
              ? pending ? "now tap the second swing of the pair" : "tap the first swing of the pair"
              : "tap a candle to mark its wick, tap your mark again to remove it"}
          </span>
        )}
        {answer && <span style={{ color: GOLD }}> · SEAN's answer drawn in gold (point at a mark to see why)</span>}
        {result && (
          <span>
            {" · "}<b style={{ color: OK }}>green</b> right, <b style={{ color: HALF }}>amber</b> right place wrong label,{" "}
            <b style={{ color: BAD }}>red</b> wrong, <b style={{ color: GOLD }}>gold dashed</b> missed (point at a mark to see why)
          </span>
        )}
      </figcaption>
    </figure>
  );
}
