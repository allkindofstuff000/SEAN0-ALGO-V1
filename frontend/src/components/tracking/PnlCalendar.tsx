import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { clsx } from "clsx";
import { UP, DOWN } from "@/components/livebot/Panels";
import { dayKey, type DayStat } from "@/lib/tracking-stats";

const short = (v: number) => {
  const a = Math.abs(v);
  const s = a >= 1000 ? `${(a / 1000).toFixed(1)}k` : a >= 100 ? a.toFixed(0) : a.toFixed(2);
  return `${v < 0 ? "−" : v > 0 ? "+" : ""}$${s}`;
};

export function PnlCalendar({ dayMap }: { dayMap: Map<string, DayStat> }) {
  const [cursor, setCursor] = useState(() => {
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), 1);
  });
  const y = cursor.getFullYear();
  const m = cursor.getMonth();
  const first = new Date(y, m, 1);
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const lead = first.getDay();
  const weeks = Math.ceil((lead + daysInMonth) / 7);
  const todayKey = dayKey(new Date());

  const cells: (Date | null)[] = Array.from({ length: weeks * 7 }, (_, i) => {
    const d = i - lead + 1;
    return d >= 1 && d <= daysInMonth ? new Date(y, m, d) : null;
  });

  const monthDays = cells.filter((c): c is Date => !!c).map((d) => dayMap.get(dayKey(d))).filter(Boolean) as DayStat[];
  const monthPnl = monthDays.reduce((s, d) => s + d.pnl, 0);

  const shift = (n: number) => setCursor(new Date(y, m + n, 1));

  return (
    <div className="p-3">
      <div className="flex items-center justify-between mb-3 px-1">
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => shift(-1)} className="h-7 w-7 inline-flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-white/[0.05] cursor-pointer" aria-label="Previous month">
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="text-sm font-semibold text-foreground w-[120px] text-center">
            {first.toLocaleString("en-US", { month: "long", year: "numeric" })}
          </span>
          <button type="button" onClick={() => shift(1)} className="h-7 w-7 inline-flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-white/[0.05] cursor-pointer" aria-label="Next month">
            <ChevronRight className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              const n = new Date();
              setCursor(new Date(n.getFullYear(), n.getMonth(), 1));
            }}
            className="ml-2 px-2.5 py-1 rounded-md border border-white/[0.1] text-[11px] text-muted-foreground hover:text-foreground hover:bg-white/[0.05] cursor-pointer"
          >
            This month
          </button>
        </div>
        <div className="flex items-center gap-2 text-[11px] font-mono">
          <span className="text-muted-foreground">Monthly</span>
          <span
            className="px-1.5 py-0.5 rounded tabular-nums"
            style={{ color: monthPnl >= 0 ? UP : DOWN, background: monthPnl >= 0 ? "rgba(14,203,129,0.1)" : "rgba(246,70,93,0.1)" }}
          >
            {short(monthPnl)}
          </span>
          <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-foreground/80">{monthDays.length} days</span>
        </div>
      </div>

      <div className="grid grid-cols-[repeat(7,minmax(0,1fr))_minmax(84px,0.9fr)] gap-1.5">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
          <div key={d} className="text-center text-[10px] font-mono uppercase tracking-wider text-muted-foreground py-1">
            {d}
          </div>
        ))}
        <div className="text-center text-[10px] font-mono uppercase tracking-wider text-muted-foreground py-1">Week</div>

        {Array.from({ length: weeks }).map((_, w) => {
          const row = cells.slice(w * 7, w * 7 + 7);
          const stats = row.map((d) => (d ? dayMap.get(dayKey(d)) : undefined)).filter(Boolean) as DayStat[];
          const wPnl = stats.reduce((s, d) => s + d.pnl, 0);
          return [
            ...row.map((d, i) => {
              if (!d) return <div key={`${w}-${i}`} className="aspect-[1.25] rounded-md" />;
              const k = dayKey(d);
              const s = dayMap.get(k);
              const tone = !s ? "none" : s.pnl > 0 ? "win" : s.pnl < 0 ? "loss" : "be";
              return (
                <div
                  key={k}
                  className={clsx(
                    "aspect-[1.25] rounded-md border p-1.5 flex flex-col text-right overflow-hidden",
                    tone === "win" && "bg-[#0ECB81]/[0.09] border-[#0ECB81]/40",
                    tone === "loss" && "bg-[#F6465D]/[0.09] border-[#F6465D]/40",
                    tone === "be" && "bg-[#5B8DEF]/[0.09] border-[#5B8DEF]/40",
                    tone === "none" && "bg-white/[0.02] border-white/[0.05]",
                    k === todayKey && "ring-1 ring-white/30"
                  )}
                >
                  <span className="text-[10px] font-mono text-muted-foreground">{d.getDate()}</span>
                  {s && (
                    <div className="mt-auto font-mono tabular-nums leading-tight">
                      <div className="text-xs font-semibold" style={{ color: s.pnl > 0 ? UP : s.pnl < 0 ? DOWN : "#5B8DEF" }}>
                        {short(s.pnl)}
                      </div>
                      <div className="text-[9px] text-muted-foreground">
                        {s.trades} {s.trades === 1 ? "trade" : "trades"}
                      </div>
                      <div className="text-[9px] text-muted-foreground hidden md:block">
                        {((s.wins / s.trades) * 100).toFixed(0)}%
                      </div>
                    </div>
                  )}
                </div>
              );
            }),
            <div key={`wk-${w}`} className="rounded-md border border-white/[0.06] bg-white/[0.02] p-2 flex flex-col justify-center">
              <div className="text-[10px] font-mono text-muted-foreground">Week {w + 1}</div>
              <div
                className="font-mono tabular-nums text-sm font-semibold"
                style={{ color: wPnl > 0 ? UP : wPnl < 0 ? DOWN : undefined }}
              >
                {short(wPnl)}
              </div>
              <div className="text-[9px] font-mono text-muted-foreground">
                {stats.length} {stats.length === 1 ? "day" : "days"}
              </div>
            </div>,
          ];
        })}
      </div>
    </div>
  );
}
