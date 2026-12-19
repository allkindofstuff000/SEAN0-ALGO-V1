import { Link, useLocation } from "wouter";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, ChevronDown, GraduationCap, LogOut } from "lucide-react";
import { clsx } from "clsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { usePlans } from "@/hooks/use-trading-data";
import { toUtcDate } from "@/lib/tz";
import { SchoolApi } from "@/lib/school";
import { fmtLeft, newsWindow, useNewsCalendar, useNow } from "@/lib/news";

// Top bar (design copied from the owner's Replit mock-up, 2026-12-14): My Plans, News (live countdown),
// Strategies dropdown, School pill and Live Bot. Every link goes to a real page; counts are live.

// Log out of the domain's login (web/auth.py). Shown only while logged in, so the
// ungated :8080 / localhost views never show it.
function LogoutButton() {
  const [user, setUser] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/auth/me", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (alive && j?.logged_in) setUser(j.user ?? "owner"); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  if (!user) return null;
  return (
    <a
      href="/logout"
      title={`Log out (${user})`}
      aria-label="Log out"
      className="shrink-0 flex items-center justify-center h-7 w-7 rounded-md bg-white/[0.02] border border-white/[0.08] text-muted-foreground hover:text-foreground hover:bg-white/[0.06] transition-colors"
    >
      <LogOut className="h-3.5 w-3.5" />
    </a>
  );
}

const ACTIVE_PLAN = new Set(["WAITING", "CONFIRMED", "SIGNAL_SENT", "ORDER_PLACED"]);

/** Every strategy page, grouped: gold, crypto / index range bots. */
const STRATEGY_GROUPS = [
  [
    { href: "/rsi-ema", label: "RSI EMA" },
    { href: "/vwap-st", label: "VWAP + ST" },
    { href: "/macd-gold", label: "Gold MACD" },
    { href: "/smc-gold", label: "Gold SMC" },
  ],
  [
    { href: "/btc-rsi-ema", label: "BTC" },
    { href: "/eth-rsi-ema", label: "ETH" },
    { href: "/sol-rsi-ema", label: "SOL" },
    { href: "/nyorb-eth", label: "ETH NY Range" },
    { href: "/orb-nas", label: "NAS Range" },
    { href: "/orb-oil", label: "OIL Range" },
  ],
];
const STRATEGY_ITEMS = STRATEGY_GROUPS.flat();

function NewsLink({ active }: { active: boolean }) {
  const { data } = useNewsCalendar(true);
  const now = useNow(1000);
  const win = newsWindow(data?.events ?? [], now);
  const left = win.at == null ? null : win.state === "window" ? (win.at > now ? fmtLeft(win.at - now) : "NOW") : fmtLeft(win.at - now);
  return (
    <Link
      href="/news"
      title={
        win.state === "window"
          ? "News window: no new gold entries from 30 min before to 15 min after big US news"
          : "Next gold-moving news (no new entries from 30 min before to 15 min after)"
      }
      className={clsx(
        "flex items-center gap-2 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap",
        active ? "bg-white/[0.1] text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-white/[0.04]",
      )}
    >
      <span>News</span>
      {left && (
        <span
          className={clsx(
            "font-mono text-[10px] px-1.5 py-0.5 rounded",
            win.state === "window"
              ? "bg-[#F6465D]/15 text-[#F6465D]"
              : win.state === "soon"
                ? "bg-[#F7A600]/10 text-[#F7A600]"
                : "bg-white/[0.06] text-muted-foreground",
          )}
        >
          {left}
        </span>
      )}
    </Link>
  );
}

function SchoolPill({ active }: { active: boolean }) {
  const { data } = useQuery({ queryKey: ["school-state"], queryFn: () => SchoolApi.state(), refetchInterval: 60_000, retry: 1 });
  const level = data?.player.game?.level ?? null;
  const ready = (data?.counts.new ?? 0) + (data?.counts.review ?? 0);
  return (
    <Link
      href="/school"
      title={`SEAN SCHOOL${level ? `: Level ${level}` : ""}${data ? ` · ${ready} questions ready` : ""}`}
      className={clsx(
        "hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap",
        active
          ? "bg-white/[0.1] border-white/[0.15] text-foreground"
          : "bg-white/[0.03] border-white/[0.07] text-muted-foreground hover:text-foreground hover:bg-white/[0.06]",
      )}
    >
      <GraduationCap className="h-3.5 w-3.5" />
      <span>School{level ? ` · Lvl ${level}` : ""}</span>
    </Link>
  );
}

export function TopNav() {
  const [location, setLocation] = useLocation();
  const { data: planData } = usePlans(60_000);
  const activeCount = (planData?.plans ?? []).filter(
    (p) => ACTIVE_PLAN.has(p.status) && !((p.status === "WAITING" || p.status === "CONFIRMED") && p.expires_utc && (toUtcDate(p.expires_utc)?.getTime() ?? Infinity) < Date.now()),
  ).length;

  const isPlansActive = location === "/plans";
  const isNewsActive = location === "/news";
  const activeStrategy = STRATEGY_ITEMS.find((s) => s.href === location);

  return (
    <header className="sticky top-0 z-50 w-full border-b border-white/[0.08] bg-[#0D1017]/95 backdrop-blur supports-[backdrop-filter]:bg-[#0D1017]/80">
      <div className="max-w-[1440px] mx-auto flex h-13 items-center px-4 md:px-6 w-full gap-4">
        {/* Brand */}
        <Link href="/plans" className="flex items-center gap-2 shrink-0 mr-2" title="SEAN ALGO">
          <Activity className="h-4 w-4 text-[#F7A600]" />
          <span className="hidden sm:inline font-semibold tracking-tight text-sm uppercase text-foreground">Sean Algo</span>
        </Link>

        {/* Primary navigation */}
        <nav className="flex items-center gap-1 flex-1 min-w-0 overflow-x-auto no-scrollbar">
          <Link
            href="/plans"
            className={clsx(
              "flex items-center gap-2 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap",
              isPlansActive ? "bg-white/[0.1] text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-white/[0.04]",
            )}
          >
            <span>My Plans</span>
            {activeCount > 0 && (
              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#F7A600]/10 text-[#F7A600]" title="Active plans">
                {activeCount}
              </span>
            )}
          </Link>

          <NewsLink active={isNewsActive} />

          <Link
            href="/trade-tracking"
            className={clsx(
              "px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap",
              location === "/trade-tracking"
                ? "bg-white/[0.1] text-foreground"
                : "text-muted-foreground hover:text-foreground hover:bg-white/[0.04]",
            )}
          >
            Trade Tracking
          </Link>

          <Link
            href="/charts"
            className={clsx(
              "px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap",
              location === "/charts"
                ? "bg-white/[0.1] text-foreground"
                : "text-muted-foreground hover:text-foreground hover:bg-white/[0.04]",
            )}
          >
            Charts
          </Link>

          {/* Strategies dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className={clsx(
                  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap",
                  activeStrategy ? "bg-white/[0.1] text-foreground" : "text-muted-foreground hover:text-foreground hover:bg-white/[0.04]",
                )}
              >
                <span>{activeStrategy ? activeStrategy.label : "Strategies"}</span>
                <ChevronDown className="h-3.5 w-3.5 opacity-70" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="bg-[#161B26] border-white/[0.1] min-w-[150px]">
              {STRATEGY_GROUPS.map((group, gi) => (
                <div key={gi}>
                  {gi > 0 && <DropdownMenuSeparator className="bg-white/[0.07]" />}
                  {group.map((item) => (
                    <DropdownMenuItem
                      key={item.href}
                      onClick={() => setLocation(item.href)}
                      className={clsx("text-xs cursor-pointer", location === item.href && "text-[#F7A600] font-medium")}
                    >
                      {item.label}
                    </DropdownMenuItem>
                  ))}
                </div>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </nav>

        {/* Right: quiet School pill + Live Bot */}
        <div className="flex items-center gap-2.5 shrink-0">
          <SchoolPill active={location.startsWith("/school")} />

          <Link
            href="/live-bot"
            title="Live Bot"
            className={clsx(
              "flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap",
              location === "/live-bot" || location === "/"
                ? "bg-white/[0.1] border-white/[0.15] text-foreground"
                : "bg-white/[0.02] border-white/[0.08] text-muted-foreground hover:text-foreground hover:bg-white/[0.06]",
            )}
          >
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#0ECB81] opacity-60" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-[#0ECB81]" />
            </span>
            <span className="hidden sm:inline">Live Bot</span>
          </Link>
          <LogoutButton />
        </div>
      </div>
    </header>
  );
}
