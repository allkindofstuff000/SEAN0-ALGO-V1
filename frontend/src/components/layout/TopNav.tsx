import { Link, useLocation } from "wouter";
import { Activity, Crosshair, LogOut } from "lucide-react";
import { useEffect, useState } from "react";
import { clsx } from "clsx";
import { usePlans } from "@/hooks/use-trading-data";
import { toUtcDate } from "@/lib/tz";
import { SeanBot } from "@/components/school/SeanBot";
import { NewsNavButton } from "@/components/news/NewsNavButton";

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
      className="shrink-0 flex items-center justify-center h-8 w-8 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-secondary/50 transition-colors"
    >
      <LogOut className="h-4 w-4" />
    </a>
  );
}

const ACTIVE_PLAN = new Set(["WAITING", "CONFIRMED", "SIGNAL_SENT", "ORDER_PLACED"]);

// Strategies grouped by traded pair so the navbar reads as separate sections:
// XAU / gold strategies on the left, the BTC / crypto strategy in its own
// section on the right next to the Live Bot overview.
// All live charts in one workspace (gold + every crypto pair).
const CHART_ITEMS = [{ href: "/charts", label: "Charts" }];
const GOLD_ITEMS = [
  { href: "/rsi-ema", label: "RSI EMA" },
  { href: "/vwap-st", label: "VWAP+ST" },
  { href: "/macd-gold", label: "GOLD MACD" },
  { href: "/smc-gold", label: "GOLD SMC" },
];
const CRYPTO_ITEMS = [
  { href: "/btc-rsi-ema", label: "BTC" },
  { href: "/eth-rsi-ema", label: "ETH" },
  { href: "/sol-rsi-ema", label: "SOL" },
  { href: "/nyorb-eth", label: "ETH NY RANGE" },
  { href: "/orb-nas", label: "NAS RANGE" },
  { href: "/orb-oil", label: "OIL RANGE" },
];

export function TopNav() {
  const [location] = useLocation();
  const { data: planData } = usePlans(60_000);
  const activeCount = (planData?.plans ?? []).filter(
    (p) => ACTIVE_PLAN.has(p.status) && !((p.status === "WAITING" || p.status === "CONFIRMED") && p.expires_utc && (toUtcDate(p.expires_utc)?.getTime() ?? Infinity) < Date.now()),
  ).length;

  const linkClass = (href: string) =>
    clsx(
      "tap px-3 py-2 text-xs font-semibold uppercase tracking-wider transition-colors whitespace-nowrap",
      location === href
        ? "text-primary border-b-2 border-primary"
        : "text-muted-foreground hover:text-foreground hover:bg-secondary/50 rounded-t-md",
    );

  return (
    <header className="sticky top-0 z-50 w-full border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="flex h-14 items-center gap-2 px-4 md:px-6 w-full overflow-x-auto no-scrollbar">
        <div className="flex items-center gap-2 mr-2 md:mr-4 shrink-0">
          <Activity className="h-5 w-5 text-primary" />
          <span className="font-bold tracking-tight text-lg uppercase hidden md:inline-block">
            Sean Algo
          </span>
        </div>

        {/* Own analysis: our hand-made plans and their alerts */}
        <div className="shrink-0">
          <Link
            href="/plans"
            className={clsx(
              "flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs font-bold uppercase transition-all duration-200",
              location === "/plans"
                ? "bg-primary text-primary-foreground border-primary shadow-sm"
                : "border-primary/40 text-primary bg-primary/10 hover:bg-primary/15",
            )}
          >
            <Crosshair className="h-3.5 w-3.5" />
            MY PLANS
            {activeCount > 0 && (
              <span
                className={clsx(
                  "min-w-[18px] h-[18px] px-1 rounded-full text-[10px] leading-[18px] text-center font-bold",
                  location === "/plans" ? "bg-primary-foreground text-primary" : "bg-primary text-primary-foreground",
                )}
              >
                {activeCount}
              </span>
            )}
          </Link>
        </div>

        {/* SEAN SCHOOL quiz bot */}
        <div className="shrink-0">
          <Link
            href="/school"
            className={clsx(
              "flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-bold uppercase transition-all duration-200",
              location === "/school"
                ? "bg-primary text-primary-foreground border-primary shadow-sm"
                : "border-border text-muted-foreground hover:text-foreground hover:bg-secondary/50",
            )}
          >
            <SeanBot mood={location === "/school" ? "happy" : "idle"} size={22} title="SEAN SCHOOL" />
            SCHOOL
          </Link>
        </div>

        {/* NEWS: gold-market news countdown */}
        <div className="shrink-0">
          <NewsNavButton />
        </div>

        <span className="h-6 w-px bg-border shrink-0" aria-hidden="true" />

        {/* Charts workspace */}
        <div className="flex items-center gap-1 shrink-0">
          {CHART_ITEMS.map((item) => (
            <Link key={item.href} href={item.href} className={linkClass(item.href)}>
              {item.label}
            </Link>
          ))}
        </div>
        <span className="h-6 w-px bg-border shrink-0" aria-hidden="true" />

        {/* XAU / gold strategies */}
        <nav className="flex items-center gap-1 shrink-0">
          {GOLD_ITEMS.map((item) => (
            <Link key={item.href} href={item.href} className={linkClass(item.href)}>
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="flex-1" aria-hidden="true" />

        {/* BTC / crypto strategies — separate pair section on the right */}
        <span className="h-6 w-px bg-border shrink-0" aria-hidden="true" />
        <div className="flex items-center gap-1 shrink-0">
          {CRYPTO_ITEMS.map((item) => (
            <Link key={item.href} href={item.href} className={linkClass(item.href)}>
              {item.label}
            </Link>
          ))}
        </div>

        {/* Live bot overview */}
        <span className="h-6 w-px bg-border shrink-0" aria-hidden="true" />
        <div className="shrink-0">
          <Link
            href="/live-bot"
            className={clsx(
              "flex items-center gap-2 px-3 py-1.5 rounded-md border border-border text-xs font-bold uppercase transition-all duration-200",
              location === "/live-bot"
                ? "bg-secondary text-foreground shadow-sm"
                : "bg-background text-muted-foreground hover:bg-secondary/50 hover:text-foreground hover-elevate",
            )}
          >
            LIVE BOT
            <div className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-primary opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2 w-2 bg-primary"></span>
            </div>
          </Link>
        </div>
        <LogoutButton />
      </div>
    </header>
  );
}
