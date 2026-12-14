// Live Bot overview in the owner's Replit mock-up design (2026-12-14), all real data:
// bot status + heartbeats (/api/bot/status, /api/health), results in R from the resolver's scored signals (/signals),
// open trades (/api/open-trades), auto trade switches + MT5 bridge (/api/autotrade), prices (/api/market-watch).
// "Pause all" = every auto trade switch OFF (no PIN needed to switch off); the signal bots keep running.
import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { clsx } from "clsx";
import { Play, Square, Loader2, Power } from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import {
  useAutotradeAll, useBotControl, useBotStatus, useHealth, useLiveSignals, useMarketWatch, useOpenTrades,
} from "@/hooks/use-trading-data";
import { useToast } from "@/hooks/use-toast";
import { Api } from "@/lib/api";
import { TradingSessions } from "@/components/livebot/TradingSessions";
import { Sparkline } from "@/components/livebot/Sparkline";
import {
  AutoTraderPanel, EquityCurve, MarketWatch, OpenPositions, Panel, UP, DOWN, openRows, type CurveWindow,
} from "@/components/livebot/Panels";
import {
  BOTS, botByTag, closedTrades, dhakaDayStart, fmtAgo, fmtR, rCurve, rStats, signalLog, uptimeFrom, type BotDef,
} from "@/lib/livebot";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const DAY = 86_400_000;
const LOG_FILTERS = [
  { key: "all", label: "ALL" },
  { key: "gold", label: "GOLD" },
  { key: "crypto", label: "CRYPTO" },
  { key: "cfd", label: "NAS · OIL" },
] as const;
type LogFilter = (typeof LOG_FILTERS)[number]["key"];

type Ask = { kind: "pause" } | { kind: "stop"; bot: BotDef };

const fmtPf = (v: number | null) => (v == null ? "—" : Number.isFinite(v) ? v.toFixed(2) : "∞");
const logTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dhaka", hour12: false, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

export default function LiveBot() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data: status } = useBotStatus();
  const { data: health, isError: healthErr } = useHealth();
  const { data: sigData } = useLiveSignals();
  const { data: open } = useOpenTrades();
  const { data: auto } = useAutotradeAll();
  const { data: mw, isLoading: mwLoading } = useMarketWatch();
  const botControl = useBotControl();
  const [pending, setPending] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [pausing, setPausing] = useState(false);
  const [win, setWin] = useState<CurveWindow>("today");
  const [filter, setFilter] = useState<LogFilter>("all");

  const signals = sigData?.signals ?? [];
  const now = Date.now();
  const today = dhakaDayStart(now);
  const from30 = now - 30 * DAY;
  const closed = useMemo(() => closedTrades(signals), [signals]);

  const perBot = useMemo(
    () => new Map(BOTS.map((b) => [b.tag, rStats(closed.filter((c) => c.tag === b.tag), from30, today)])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [closed, Math.floor(now / 60_000)]
  );
  const all = useMemo(() => rStats(closed, from30, today), [closed, from30, today]);

  const curveFrom = win === "today" ? today : now - (win === "7d" ? 7 : 30) * DAY;
  const curve = useMemo(() => rCurve(closed, curveFrom, now), [closed, curveFrom, now]);
  const curveClosed = curve.length - 2;

  const rows = useMemo(() => openRows(open), [open]);
  const floatR = rows.reduce((a, r) => a + (r.r ?? 0), 0);
  const onMt5 = rows.filter((r) => r.mt5).length;
  const sentToday = signals.filter((s) => (s.sent_at ? Date.parse(s.sent_at) : 0) >= today).length;

  const autoOn = (auto?.strategies ?? []).filter((s) => s.enabled);
  const autoByKey = new Map((auto?.strategies ?? []).map((s) => [s.strategy, s]));
  const running = BOTS.filter((b) => (status?.[b.statusKey] as { running?: boolean } | undefined)?.running).length;
  const placer = auto?.placer;

  const log = useMemo(() => {
    const ev = signalLog(signals, now - 7 * DAY);
    return filter === "all" ? ev : ev.filter((e) => botByTag(e.tag)?.group === filter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signals, filter]);

  const control = (bot: BotDef, action: "START" | "STOP") => {
    setPending(bot.tag);
    botControl.mutate(
      { strategy: bot.id, action },
      {
        onSuccess: (r) =>
          toast({ title: `${bot.name} ${action === "START" ? "started" : "stopped"}`, description: (r as { message?: string }).message || "" }),
        onError: (e) => toast({ title: `Could not ${action === "START" ? "start" : "stop"} ${bot.name}`, description: String((e as Error).message || e), variant: "destructive" }),
        onSettled: () => setPending(null),
      }
    );
  };

  const pauseAll = async () => {
    setPausing(true);
    const res = await Promise.allSettled(autoOn.map((s) => Api.setAutotrade(s.strategy, { enabled: false })));
    const failed = res.filter((r) => r.status === "rejected").length;
    setPausing(false);
    qc.invalidateQueries({ queryKey: ["autotrade-all"] });
    qc.invalidateQueries({ queryKey: ["autotrade"] });
    toast(
      failed
        ? { title: `${autoOn.length - failed} of ${autoOn.length} switches turned OFF`, description: "Try again for the rest.", variant: "destructive" }
        : { title: "Auto trade paused", description: `${autoOn.length} switch${autoOn.length === 1 ? "" : "es"} OFF. The bots keep sending signals to Telegram.` }
    );
  };

  // Until the first answers arrive, show "—" / grey dots instead of a false "0 bots" or "server down".
  const wait = (v: string) => (sigData ? v : "—");
  const kpis: { label: string; value: string; color?: string; sub?: string }[] = [
    { label: "Net today", value: wait(fmtR(all.todayR)), color: all.todayClosed ? (all.todayR >= 0 ? UP : DOWN) : undefined, sub: `${all.todayClosed} closed · ${sentToday} sent` },
    { label: "Open trades", value: open ? String(rows.length) : "—", sub: `float ${fmtR(floatR)} · ${onMt5} on MT5` },
    { label: "Win rate · 30d", value: all.winRate == null ? "—" : wait(`${all.winRate.toFixed(1)}%`), sub: `${all.wins}W · ${all.losses}L` },
    { label: "Profit factor · 30d", value: wait(fmtPf(all.pf)), sub: `net ${fmtR(all.netR)}` },
    { label: "Max drawdown · 30d", value: wait(fmtR(-all.maxDd)), color: all.maxDd > 0 ? DOWN : undefined, sub: "peak to low, all bots" },
    { label: "Bots live", value: status ? `${running} / ${BOTS.length}` : "—", sub: auto ? `auto trade on ${autoOn.length}` : "checking…" },
  ];

  return (
    <PageLayout>
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-[1600px] mx-auto px-4 md:px-6 py-5 space-y-4">
          {/* Header */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <h1 className="text-base font-semibold tracking-tight text-foreground">Live Bot</h1>
              <span
                className={clsx(
                  "inline-flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded",
                  autoOn.length ? "bg-[#0ECB81]/10 text-[#0ECB81]" : "bg-white/[0.05] text-muted-foreground"
                )}
                title={!auto ? "checking…" : autoOn.map((s) => s.label).join(", ") || "every auto trade switch is OFF"}
              >
                <span className={clsx("h-1.5 w-1.5 rounded-full bg-current", autoOn.length > 0 && "animate-pulse")} />
                {!auto ? "Auto trade …" : autoOn.length ? `Auto trade on · ${autoOn.length}` : "Auto trade off"}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px] font-mono text-muted-foreground">
              <span className="inline-flex items-center gap-1.5" title={!auto ? "checking…" : placer?.online ? "PC program online" : "PC program offline"}>
                <span className={clsx("h-1.5 w-1.5 rounded-full", !auto ? "bg-white/25" : placer?.online ? "bg-[#0ECB81]" : "bg-[#F6465D]")} /> MT5 bridge
              </span>
              <span className="inline-flex items-center gap-1.5" title={health && !healthErr ? `server ${health.status}` : healthErr ? "server not answering" : "checking…"}>
                <span className={clsx("h-1.5 w-1.5 rounded-full", health && !healthErr ? "bg-[#0ECB81]" : healthErr ? "bg-[#F6465D]" : "bg-white/25")} /> API
              </span>
              <span>
                Latency <span className="text-foreground">{health?.latency_ms != null ? `${health.latency_ms} ms` : "—"}</span>
              </span>
              <span>
                Heartbeat <span className="text-foreground">{fmtAgo(placer?.age_s)}</span>
              </span>
              <button
                type="button"
                disabled={!autoOn.length || pausing}
                onClick={() => setAsk({ kind: "pause" })}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#F6465D]/35 text-[#F6465D] hover:bg-[#F6465D]/10 font-sans font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                title={autoOn.length ? "Turn every auto trade switch OFF" : "Every auto trade switch is already OFF"}
              >
                {pausing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Power className="h-3 w-3" />}
                Pause all
              </button>
            </div>
          </div>

          {/* KPI strip */}
          <section className="rounded-lg bg-[#131722] border border-white/[0.08] grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 divide-x divide-white/[0.06]">
            {kpis.map((k) => (
              <div key={k.label} className="px-4 py-3">
                <div className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">{k.label}</div>
                <div className="mt-1 font-mono tabular-nums text-lg font-semibold text-foreground" style={k.color ? { color: k.color } : undefined}>
                  {k.value}
                </div>
                {k.sub && <div className="text-[10px] font-mono text-muted-foreground mt-0.5">{k.sub}</div>}
              </div>
            ))}
          </section>

          <TradingSessions />

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
            {/* Main column */}
            <div className="xl:col-span-8 space-y-4 min-w-0">
              <Panel
                title="Strategies"
                right={<span className="text-[11px] font-mono text-muted-foreground">{running} running · results in R, last 30 days</span>}
              >
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground border-b border-white/[0.06]">
                        <th className="text-left font-normal px-4 py-2">Strategy</th>
                        <th className="text-left font-normal px-3 py-2">Status</th>
                        <th className="text-left font-normal px-3 py-2">Auto</th>
                        <th className="text-center font-normal px-3 py-2">30 days</th>
                        <th className="text-right font-normal px-3 py-2">Today</th>
                        <th className="text-right font-normal px-3 py-2">Win</th>
                        <th className="text-right font-normal px-3 py-2">PF</th>
                        <th className="text-right font-normal px-3 py-2">Max DD</th>
                        <th className="text-right font-normal px-4 py-2">Control</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05]">
                      {BOTS.map((bot) => {
                        const st = status?.[bot.statusKey] as { running?: boolean; startedAt?: string | null } | undefined;
                        const isOn = !!st?.running;
                        const beat = health?.bot_heartbeats?.[bot.beat];
                        const stalled = isOn && (health?.bot_stalled ?? []).some((x) => x.includes(bot.beat));
                        const s = perBot.get(bot.tag)!;
                        const sw = bot.auto ? autoByKey.get(bot.auto) : undefined;
                        const busy = pending === bot.tag;
                        const up = uptimeFrom(st?.startedAt);
                        const dot = !isOn ? "rgba(255,255,255,0.25)" : stalled ? "#F7A600" : UP;
                        return (
                          <tr key={bot.tag} className="hover:bg-white/[0.02]">
                            <td className="px-4 py-2.5">
                              <Link href={bot.page} className="font-medium text-foreground hover:underline">
                                {bot.name}
                              </Link>
                              <div className="text-[10px] font-mono text-muted-foreground mt-0.5 whitespace-nowrap">
                                {bot.symbol} · {bot.tf} · {bot.model}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                                <span className="relative flex h-1.5 w-1.5">
                                  {isOn && !stalled && (
                                    <span className="absolute inline-flex h-full w-full rounded-full opacity-60 animate-ping" style={{ background: dot }} />
                                  )}
                                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full" style={{ background: dot }} />
                                </span>
                                <span className={isOn ? "text-foreground" : "text-muted-foreground"}>
                                  {!status ? "checking…" : !isOn ? "Stopped" : stalled ? "No check-in" : "Running"}
                                </span>
                              </div>
                              <div className="text-[10px] font-mono text-muted-foreground mt-0.5">
                                {isOn ? [up, beat != null ? `checked ${fmtAgo(beat)}` : null].filter(Boolean).join(" · ") || "—" : "—"}
                              </div>
                            </td>
                            <td className="px-3 py-2.5">
                              {bot.auto ? (
                                <span
                                  className={clsx(
                                    "text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded",
                                    sw?.enabled ? "bg-[#0ECB81]/10 text-[#0ECB81]" : "bg-white/[0.05] text-muted-foreground"
                                  )}
                                >
                                  {!auto ? "…" : sw?.enabled ? "ON" : "OFF"}
                                </span>
                              ) : (
                                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#F7A600]/10 text-[#F7A600]">ALERTS</span>
                              )}
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="flex flex-col items-center">
                                {s.trades ? (
                                  <>
                                    <Sparkline data={s.curve} width={88} height={24} baseline={0} />
                                    <span className="text-[10px] font-mono tabular-nums mt-0.5" style={{ color: s.netR >= 0 ? UP : DOWN }}>
                                      {fmtR(s.netR)}
                                    </span>
                                  </>
                                ) : (
                                  <span className="text-muted-foreground">—</span>
                                )}
                              </div>
                            </td>
                            <td
                              className="px-3 py-2.5 text-right font-mono tabular-nums font-medium"
                              style={{ color: s.todayClosed ? (s.todayR >= 0 ? UP : DOWN) : undefined }}
                            >
                              {s.todayClosed ? fmtR(s.todayR) : <span className="text-muted-foreground">—</span>}
                              <div className="text-[10px] text-muted-foreground font-normal">{s.todayClosed} closed</div>
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums text-foreground">
                              {s.winRate == null ? "—" : `${s.winRate.toFixed(1)}%`}
                              <div className="text-[10px] text-muted-foreground">{s.trades ? `${s.wins}W ${s.losses}L` : ""}</div>
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums text-foreground">{fmtPf(s.pf)}</td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums text-muted-foreground">
                              {s.trades ? fmtR(-s.maxDd) : "—"}
                            </td>
                            <td className="px-4 py-2.5">
                              <div className="flex items-center justify-end gap-1">
                                {busy || !status ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground mx-3" />
                                ) : isOn ? (
                                  <button
                                    type="button"
                                    title={`Stop ${bot.name}`}
                                    aria-label={`Stop ${bot.name}`}
                                    onClick={() => setAsk({ kind: "stop", bot })}
                                    className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-[#F6465D]/30 text-[#F6465D] hover:bg-[#F6465D]/10 transition-colors cursor-pointer"
                                  >
                                    <Square className="h-2.5 w-2.5 fill-current" />
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => control(bot, "START")}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-foreground text-background text-[11px] font-semibold hover:bg-foreground/90 cursor-pointer"
                                  >
                                    <Play className="h-2.5 w-2.5 fill-current" />
                                    Start
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Panel>

              <EquityCurve points={curve} window={win} onWindow={setWin} closed={curveClosed} />

              <OpenPositions rows={rows} mt5Live={!!open?.positions_live} />

              {/* Signal log: what the bots sent and how each one ended (last 7 days) */}
              <Panel
                title="Signal Log"
                right={
                  <div className="flex items-center rounded-md border border-white/[0.08] p-0.5">
                    {LOG_FILTERS.map((f) => (
                      <button
                        key={f.key}
                        type="button"
                        onClick={() => setFilter(f.key)}
                        className={clsx(
                          "px-2.5 py-0.5 rounded text-[11px] font-mono transition-colors cursor-pointer",
                          filter === f.key ? "bg-white/[0.08] text-foreground" : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                }
              >
                <div className="divide-y divide-white/[0.04] font-mono text-xs max-h-[320px] overflow-y-auto">
                  {!sigData ? (
                    <div className="px-4 py-6 text-center text-muted-foreground">Loading…</div>
                  ) : !log.length ? (
                    <div className="px-4 py-6 text-center text-muted-foreground">Nothing in the last 7 days for this filter.</div>
                  ) : (
                    log.slice(0, 120).map((e) => {
                      const c = e.kind === "WIN" ? UP : e.kind === "LOSS" ? DOWN : e.kind === "SIGNAL" ? (e.side === "BUY" ? UP : DOWN) : undefined;
                      return (
                        <div key={e.key} className="px-4 py-2 flex items-center gap-3 hover:bg-white/[0.02]">
                          <span className="w-0.5 self-stretch rounded-full" style={{ background: c ?? "rgba(255,255,255,0.1)" }} />
                          <span className="w-[92px] shrink-0 tabular-nums text-muted-foreground">{logTime.format(new Date(e.t))}</span>
                          <span className="w-[104px] shrink-0 text-[11px] text-foreground/80 truncate">{botByTag(e.tag)?.name ?? e.tag}</span>
                          <span className="w-[64px] shrink-0 text-right tabular-nums font-medium" style={{ color: c }}>
                            {e.r != null ? fmtR(e.r, 2) : e.kind === "SIGNAL" ? e.side : "—"}
                          </span>
                          <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-white/[0.05] text-foreground/80">{e.kind}</span>
                          <span className="font-sans text-muted-foreground truncate" title={e.text}>
                            {e.text}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
                <div className="px-4 py-2 border-t border-white/[0.05] text-[10px] text-muted-foreground">
                  Signals sent and how each one ended. Bar-by-bar bot decisions come in step 2.
                </div>
              </Panel>
            </div>

            {/* Right rail */}
            <aside className="xl:col-span-4 space-y-4 min-w-0">
              <AutoTraderPanel auto={auto} />
              <MarketWatch items={mw?.items ?? []} loading={mwLoading} />
            </aside>
          </div>
        </div>
      </div>

      <AlertDialog open={!!ask} onOpenChange={(o) => { if (!o) setAsk(null); }}>
        <AlertDialogContent className="bg-[#161B26] border-white/[0.1]">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-base">
              {ask?.kind === "pause" ? "Pause all auto trading?" : `Stop ${ask?.kind === "stop" ? ask.bot.name : ""}?`}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-xs text-muted-foreground leading-relaxed">
              {ask?.kind === "pause" ? (
                <>
                  These switches go OFF: <span className="text-foreground">{autoOn.map((s) => s.label).join(", ")}</span>.
                  No new orders are placed by the PC program. Open trades stay as they are, and the bots keep sending
                  signals to Telegram. Turning a switch back ON needs your PIN.
                </>
              ) : (
                <>
                  The bot stops checking the market: no new signals and no auto trade from it until you press Start.
                  Open trades are not touched.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="bg-transparent border-white/[0.1] text-xs">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const a = ask;
                setAsk(null);
                if (a?.kind === "pause") void pauseAll();
                else if (a?.kind === "stop") control(a.bot, "STOP");
              }}
              className="text-xs font-semibold bg-[#F6465D] hover:bg-[#F6465D]/90 text-white"
            >
              {ask?.kind === "pause" ? "Turn all switches OFF" : "Stop bot"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageLayout>
  );
}
