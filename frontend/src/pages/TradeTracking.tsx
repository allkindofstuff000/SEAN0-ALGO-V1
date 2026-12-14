import { useMemo, useState } from "react";
// Trade Tracking (owner's Replit mock-up, 2026-12-14): every MT5 account in one journal. Two ways in: login + server +
// INVESTOR password (the VPS worker tracking_mt5_worker.py logs in read-only) or the read-only SeanAlgoTracker EA.
// Backend web/tracking.py (dashboard login only; the EA posts with its own sync key).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Api, type TrackedAccount, type TrackingDashboard } from "@/lib/api";
import { MoreHorizontal, Plus, RefreshCw, KeyRound, Trash2, Link2, Lock } from "lucide-react";
import { clsx } from "clsx";
import { PageLayout } from "@/components/layout/PageLayout";
import { UP, DOWN, fmtUsd } from "@/components/livebot/Panels";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { AddAccountDialog, PasswordDialog, SetupDialog } from "@/components/tracking/AccountDialogs";
import { PnlCalendar } from "@/components/tracking/PnlCalendar";
import {
  BalanceChart,
  Card,
  DailyBars,
  Empty,
  KpiTile,
  PfRing,
  PnlArea,
  PnlScatter,
  ProgressHeatmap,
  ScoreRadar,
  SplitGauge,
} from "@/components/tracking/Widgets";
import { RANGES, computeStats, netOf, rangeFrom, type RangeKey } from "@/lib/tracking-stats";

const STATUS_DOT: Record<TrackedAccount["status"], string> = {
  online: UP,
  offline: "#F7A600",
  never: "rgba(255,255,255,0.25)",
};

const ERR = "#F6465D";

function dotColor(a: TrackedAccount) {
  return a.syncError ? ERR : STATUS_DOT[a.status];
}

/** Short card label for a password account's last sync problem (the full text is the tooltip). */
function errorLabel(text: string) {
  if (/logged out/.test(text)) return "MT5 logged out: log in again";
  if (/MAIN/.test(text)) return "Main password deleted: add the investor one";
  if (/refused the login|could not be read/.test(text)) return "Login refused: update password";
  if (/reach the broker/.test(text)) return "Can't reach the server, retrying";
  return "Sync problem, retrying";
}

function ago(iso: string | null) {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export default function TradeTracking() {
  const [range, setRange] = useState<RangeKey>("all");
  const [accountId, setAccountId] = useState<number | undefined>(undefined);
  const [addOpen, setAddOpen] = useState(false);
  const [setup, setSetup] = useState<{ account: TrackedAccount; key: string } | null>(null);
  const [pwFor, setPwFor] = useState<TrackedAccount | null>(null);
  const [fastUntil, setFastUntil] = useState(0);   // poll every 8 s while a password sync is on its way
  const goFast = () => setFastUntil(Date.now() + 150_000);
  const [tab, setTab] = useState<"trades" | "open">("trades");
  const { toast } = useToast();
  const qc = useQueryClient();

  const params = { accountId, from: rangeFrom(range) };
  const { data, isLoading, isFetching, refetch, isError } = useQuery({
    queryKey: ["tracking-dashboard", params.accountId ?? "all", params.from ?? "all"],
    queryFn: () => Api.trackingDashboard(params),
    // live: the EA pushes open positions within ~3 s of a change, so poll every 5 s while the page is open
    refetchInterval: () => (Date.now() < fastUntil ? 4_000 : 5_000),
  });
  const syncNow = useMutation({ mutationFn: ({ accountId: id }: { accountId: number }) => Api.syncTrackedAccount(id) });
  const rotate = useMutation({ mutationFn: ({ accountId: id }: { accountId: number }) => Api.rotateTrackedKey(id) });
  const remove = useMutation({ mutationFn: ({ accountId: id }: { accountId: number }) => Api.deleteTrackedAccount(id) });

  const stats = useMemo(() => (data ? computeStats(data) : null), [data]);
  const accounts = data?.accounts ?? [];
  const selected = accounts.find((a) => a.id === accountId);
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["tracking-dashboard"] });
  };

  const issueKey = (a: TrackedAccount) => {
    if (a.status !== "never" && !window.confirm(`Issue a new sync key for ${a.name}? The EA will stop syncing until you paste the new key.`)) return;
    rotate.mutate(
      { accountId: a.id },
      {
        onSuccess: (res) => setSetup({ account: res.account, key: res.syncKey }),
        onError: () => toast({ title: "Could not issue a new key", variant: "destructive" }),
      }
    );
  };
  const sync = (a: TrackedAccount) => {
    syncNow.mutate(
      { accountId: a.id },
      {
        onSuccess: () => {
          goFast();
          toast({ title: `Syncing ${a.name}`, description: "Takes about a minute." });
        },
        onError: (e) => toast({ title: "Could not sync", description: String((e as Error)?.message || e), variant: "destructive" }),
      }
    );
  };
  const del = (a: TrackedAccount) => {
    if (!window.confirm(`Remove ${a.name}? All synced trades for this account will be deleted from Trade Tracking.`)) return;
    remove.mutate(
      { accountId: a.id },
      {
        onSuccess: () => {
          if (accountId === a.id) setAccountId(undefined);
          invalidate();
          toast({ title: `${a.name} removed` });
        },
        onError: () => toast({ title: "Could not remove account", variant: "destructive" }),
      }
    );
  };

  return (
    <PageLayout>
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-[1600px] mx-auto px-4 md:px-6 py-5 space-y-4">
          {/* Header */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <div className="text-[10px] font-mono uppercase tracking-wider text-[#F7A600]">Tracking</div>
              <h1 className="text-base font-semibold tracking-tight text-foreground">Dashboard</h1>
              <div className="mt-0.5 text-[11px] font-mono text-muted-foreground flex items-center gap-2">
                Last sync <span className="text-foreground">{ago(data?.lastSyncAt ?? null)}</span>
                <button
                  type="button"
                  onClick={() => refetch()}
                  className="inline-flex items-center gap-1 text-[#F7A600] hover:underline cursor-pointer"
                >
                  <RefreshCw className={clsx("h-3 w-3", isFetching && "animate-spin")} /> Refresh
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center rounded-md border border-white/[0.08] p-0.5">
                {RANGES.map((r) => (
                  <button
                    key={r.key}
                    type="button"
                    onClick={() => setRange(r.key)}
                    className={clsx(
                      "px-2.5 py-1 rounded text-[11px] font-mono transition-colors cursor-pointer",
                      range === r.key ? "bg-white/[0.08] text-foreground" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="h-8 px-3 rounded-md border border-white/[0.1] text-xs text-foreground hover:bg-white/[0.05] inline-flex items-center gap-2 cursor-pointer max-w-[220px]"
                  >
                    <span className="truncate">{selected ? selected.name : "All accounts"}</span>
                    <span className="text-muted-foreground">▾</span>
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="bg-[#161B26] border-white/[0.1] min-w-[200px]">
                  <DropdownMenuItem className="text-xs cursor-pointer" onClick={() => setAccountId(undefined)}>
                    All accounts
                  </DropdownMenuItem>
                  {accounts.map((a) => (
                    <DropdownMenuItem key={a.id} className="text-xs cursor-pointer" onClick={() => setAccountId(a.id)}>
                      <span className="h-1.5 w-1.5 rounded-full mr-2" style={{ background: dotColor(a) }} />
                      {a.name}
                      <span className="ml-auto pl-3 font-mono text-muted-foreground">{a.login}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              <button
                type="button"
                onClick={() => setAddOpen(true)}
                className="h-8 px-3 rounded-md bg-[#F7A600] text-black text-xs font-semibold hover:bg-[#F7A600]/90 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" /> Add account
              </button>
            </div>
          </div>

          {/* Accounts strip */}
          {accounts.length > 0 && (
            <div className="flex gap-3 overflow-x-auto pb-1">
              {accounts.map((a) => (
                <div
                  key={a.id}
                  onClick={() => setAccountId(accountId === a.id ? undefined : a.id)}
                  className={clsx(
                    "min-w-[230px] rounded-lg border px-3 py-2.5 cursor-pointer transition-colors",
                    accountId === a.id
                      ? "bg-white/[0.06] border-[#F7A600]/50"
                      : "bg-[#131722] border-white/[0.08] hover:border-white/[0.16]"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ background: dotColor(a) }} />
                      <span className="text-xs font-medium text-foreground truncate">{a.name}</span>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                        <button type="button" aria-label="Account actions" className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-white/[0.06] cursor-pointer">
                          <MoreHorizontal className="h-3.5 w-3.5" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="bg-[#161B26] border-white/[0.1]" onClick={(e) => e.stopPropagation()}>
                        {a.mode === "password" ? (
                          <>
                            <DropdownMenuItem
                              className="text-xs cursor-pointer"
                              disabled={!a.hasPassword || /refused|MAIN|could not be read/.test(a.syncError ?? "")}
                              onClick={() => sync(a)}
                            >
                              <RefreshCw className="h-3.5 w-3.5 mr-2" /> Sync now
                            </DropdownMenuItem>
                            <DropdownMenuItem className="text-xs cursor-pointer" onClick={() => setPwFor(a)}>
                              <KeyRound className="h-3.5 w-3.5 mr-2" /> Update password
                            </DropdownMenuItem>
                          </>
                        ) : (
                          <>
                            <DropdownMenuItem className="text-xs cursor-pointer" onClick={() => issueKey(a)}>
                              {a.status === "never" ? <Link2 className="h-3.5 w-3.5 mr-2" /> : <KeyRound className="h-3.5 w-3.5 mr-2" />}
                              {a.status === "never" ? "Connect with the EA" : "Issue new sync key"}
                            </DropdownMenuItem>
                            <DropdownMenuItem className="text-xs cursor-pointer" onClick={() => setPwFor(a)}>
                              <Lock className="h-3.5 w-3.5 mr-2" /> Connect with password
                            </DropdownMenuItem>
                          </>
                        )}
                        <DropdownMenuItem className="text-xs cursor-pointer text-[#F6465D] focus:text-[#F6465D]" onClick={() => del(a)}>
                          <Trash2 className="h-3.5 w-3.5 mr-2" /> Remove account
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                  <div className="text-[10px] font-mono text-muted-foreground truncate">
                    {a.login} · {a.server}
                  </div>
                  <div className="mt-1.5 flex items-end justify-between">
                    <span className="font-mono tabular-nums text-sm font-semibold text-foreground">
                      {a.balance === null ? "—" : `${fmtUsd(a.balance, false)}`}
                      <span className="ml-1 text-[10px] font-normal text-muted-foreground">{a.currency}</span>
                    </span>
                    {a.syncError ? (
                      <span className="text-[10px] font-mono pl-3 text-right" style={{ color: ERR }} title={a.syncError}>
                        {errorLabel(a.syncError)}
                      </span>
                    ) : a.mode !== "password" && a.status === "offline" ? (
                      <span className="text-[10px] font-mono pl-3 text-right" style={{ color: "#F7A600" }}
                        title="No sync from the EA for 3+ minutes. Check that MT5 is open, logged in, and the SeanAlgoTracker EA is on a chart.">
                        EA silent {ago(a.lastSyncAt)}: check MT5
                      </span>
                    ) : (
                      <span className="text-[10px] font-mono text-muted-foreground pl-3">
                        {a.status === "never"
                          ? a.mode === "password" ? "Connecting…" : "Waiting for EA"
                          : `${a.tradeCount} trades · ${ago(a.lastSyncAt)}`}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {isLoading ? (
            <div className="py-24 text-center text-xs font-mono text-muted-foreground">Loading…</div>
          ) : isError || !data || !stats ? (
            <div className="py-24 text-center text-xs font-mono text-[#F6465D]">Could not load tracking data.</div>
          ) : accounts.length === 0 ? (
            <Onboarding onAdd={() => setAddOpen(true)} />
          ) : (
            <Dashboard data={data} stats={stats} tab={tab} setTab={setTab} accounts={accounts} />
          )}
        </div>
      </div>

      <AddAccountDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        onCreated={(account, key) => {
          setAddOpen(false);
          if (key) setSetup({ account, key });
          else {
            goFast();
            toast({ title: `Connecting ${account.name}`, description: "The first sync takes about a minute." });
          }
        }}
      />
      <PasswordDialog
        account={pwFor}
        onClose={() => {
          if (pwFor) goFast();
          setPwFor(null);
        }}
      />
      <SetupDialog account={setup?.account ?? null} syncKey={setup?.key ?? null} onClose={() => setSetup(null)} />
    </PageLayout>
  );
}

function Onboarding({ onAdd }: { onAdd: () => void }) {
  const steps = [
    ["Add account", "Enter the login (account number) and server of each MT5 account you trade."],
    ["Connect it", "Use the investor (read-only) password, or attach the SeanAlgoTracker EA to one chart in MT5."],
    ["Track everything", "Your full history syncs, then every closed trade arrives within a minute."],
  ];
  return (
    <div className="rounded-lg bg-[#131722] border border-white/[0.08] px-6 py-14 flex flex-col items-center text-center">
      <h2 className="text-sm font-semibold text-foreground">Track all your MT5 accounts in one place</h2>
      <p className="mt-1 text-xs text-muted-foreground max-w-md">
        P&amp;L, win rate, profit factor, calendar, drawdown and timing analysis for every account, together or one at a time.
      </p>
      <div className="mt-8 grid sm:grid-cols-3 gap-3 max-w-3xl w-full">
        {steps.map(([t, d], i) => (
          <div key={t} className="rounded-md border border-white/[0.07] bg-white/[0.02] p-4 text-left">
            <div className="text-[10px] font-mono text-[#F7A600]">STEP {i + 1}</div>
            <div className="mt-1 text-xs font-semibold text-foreground">{t}</div>
            <div className="mt-1 text-[11px] text-muted-foreground">{d}</div>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={onAdd}
        className="mt-8 h-9 px-4 rounded-md bg-[#F7A600] text-black text-sm font-semibold hover:bg-[#F7A600]/90 inline-flex items-center gap-1.5 cursor-pointer"
      >
        <Plus className="h-4 w-4" /> Add account
      </button>
    </div>
  );
}

function Dashboard({
  data,
  stats,
  tab,
  setTab,
  accounts,
}: {
  data: TrackingDashboard;
  stats: ReturnType<typeof computeStats>;
  tab: "trades" | "open";
  setTab: (t: "trades" | "open") => void;
  accounts: TrackedAccount[];
}) {
  const nameOf = (id: number) => accounts.find((a) => a.id === id)?.name ?? "";
  const multi = new Set(data.trades.map((t) => t.accountId)).size > 1;
  const recent = [...data.trades].reverse().slice(0, 50);

  return (
    <div className="space-y-4">
      {/* KPI row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <KpiTile
          label="Net P&L"
          value={fmtUsd(stats.netPnl)}
          color={stats.netPnl >= 0 ? UP : DOWN}
          sub={`${stats.trades} trades`}
        />
        <KpiTile
          label="Trade win %"
          value={`${stats.winRate.toFixed(2)}%`}
          sub={`Avg win ${fmtUsd(stats.avgWin, false)} · loss ${fmtUsd(stats.avgLoss, false)}`}
          visual={<SplitGauge win={stats.wins} be={stats.breakeven} loss={stats.losses} />}
        />
        <KpiTile
          label="Profit factor"
          value={stats.profitFactor === null ? (stats.grossWin > 0 ? "∞" : "—") : stats.profitFactor.toFixed(2)}
          sub={`${fmtUsd(stats.grossWin, false)} / ${fmtUsd(stats.grossLoss, false)}`}
          visual={<PfRing grossWin={stats.grossWin} grossLoss={stats.grossLoss} />}
        />
        <KpiTile
          label="Day win %"
          value={`${stats.dayWinRate.toFixed(0)}%`}
          sub={`${stats.daysTraded} trading days`}
          visual={<SplitGauge win={stats.dayWins} be={stats.dayBreakeven} loss={stats.dayLosses} />}
        />
      </div>

      {/* Row 2 */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <Card title="Sean score" hint="Six performance factors scored 0–100">
          <ScoreRadar score={stats.score} overall={stats.overallScore} />
        </Card>
        <Card title="Progress tracker" hint="Trades per day, last 17 weeks">
          <ProgressHeatmap dayMap={stats.dayMap} weeks={20} />
        </Card>
        <Card title="Daily net cumulative P&L">
          <PnlArea id="cum" data={stats.cumulative} height={290} />
        </Card>
      </div>

      {/* Row 3 */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <Card title="Net daily P&L">
          <DailyBars days={stats.days} />
        </Card>
        <Card
          title={tab === "trades" ? "Recent trades" : "Open positions"}
          right={
            <div className="flex items-center rounded-md border border-white/[0.08] p-0.5">
              {(["trades", "open"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTab(t)}
                  className={clsx(
                    "px-2 py-0.5 rounded text-[10px] font-mono cursor-pointer",
                    tab === t ? "bg-white/[0.08] text-foreground" : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {t === "trades" ? "Recent" : `Open ${data.openPositions.length}`}
                </button>
              ))}
            </div>
          }
        >
          <div className="h-[240px] overflow-y-auto">
            {tab === "trades" ? (
              recent.length === 0 ? (
                <Empty />
              ) : (
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-[#131722]">
                    <tr className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground border-b border-white/[0.06]">
                      <th className="text-left font-normal px-4 py-2">Closed</th>
                      <th className="text-left font-normal px-2 py-2">Symbol</th>
                      <th className="text-right font-normal px-4 py-2">Net P&amp;L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.04] font-mono tabular-nums">
                    {recent.map((t) => {
                      const n = netOf(t);
                      return (
                        <tr key={t.id} className="hover:bg-white/[0.02]">
                          <td className="px-4 py-1.5 text-muted-foreground">
                            {new Date(t.closedAt).toLocaleString("en-US", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })}
                          </td>
                          <td className="px-2 py-1.5">
                            <span className="font-sans text-foreground">{t.symbol}</span>
                            <span className="ml-1.5 text-[9px]" style={{ color: t.side === "BUY" ? UP : DOWN }}>
                              {t.side}
                            </span>
                            {multi && <div className="text-[9px] text-muted-foreground font-sans truncate">{nameOf(t.accountId)}</div>}
                          </td>
                          <td className="px-4 py-1.5 text-right font-semibold" style={{ color: n >= 0 ? UP : DOWN }}>
                            {fmtUsd(n)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )
            ) : data.openPositions.length === 0 ? (
              <Empty label="No open positions" />
            ) : (
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-[#131722]">
                  <tr className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground border-b border-white/[0.06]">
                    <th className="text-left font-normal px-4 py-2">Symbol</th>
                    <th className="text-right font-normal px-2 py-2">Lots</th>
                    <th className="text-right font-normal px-2 py-2">Entry</th>
                    <th className="text-right font-normal px-4 py-2">P&amp;L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.04] font-mono tabular-nums">
                  {data.openPositions.map((p) => (
                    <tr key={`${p.accountId}-${p.ticket}`}>
                      <td className="px-4 py-1.5">
                        <span className="font-sans text-foreground">{p.symbol}</span>
                        <span className="ml-1.5 text-[9px]" style={{ color: p.side === "BUY" ? UP : DOWN }}>
                          {p.side}
                        </span>
                      </td>
                      <td className="px-2 py-1.5 text-right text-foreground">{p.lots.toFixed(2)}</td>
                      <td className="px-2 py-1.5 text-right text-muted-foreground">{p.openPrice}</td>
                      <td className="px-4 py-1.5 text-right font-semibold" style={{ color: p.profit >= 0 ? UP : DOWN }}>
                        {fmtUsd(p.profit)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Card>
        <Card title="Account balance">
          <BalanceChart data={stats.balance} />
        </Card>
      </div>

      {/* Row 4: calendar + drawdown/time */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 items-start">
        <Card title="Calendar" className="xl:col-span-2">
          <PnlCalendar dayMap={stats.dayMap} />
        </Card>
        <div className="space-y-4">
          <Card
            title="Drawdown"
            right={<span className="text-[11px] font-mono text-muted-foreground">Max <span className="text-[#F6465D]">{fmtUsd(-stats.maxDrawdown)}</span></span>}
          >
            <PnlArea id="dd" data={stats.drawdown} mode="drawdown" />
          </Card>
          <Card title="Trade time performance" hint="Net P&L by the time each trade was opened">
            <PnlScatter data={stats.timeScatter} kind="time" />
          </Card>
        </div>
      </div>

      <Card title="Trade duration performance" hint="Net P&L by how long each trade was held">
        <PnlScatter data={stats.durationScatter} kind="duration" />
      </Card>
    </div>
  );
}
