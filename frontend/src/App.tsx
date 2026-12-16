import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import NotFound from "@/pages/not-found";

import { lazy, Suspense } from "react";
import { ErrorBoundary } from "@/components/ErrorBoundary";

// Pages: each one loads on first visit (smaller first download on a phone).
const pages = {
  LiveBot: () => import("./pages/LiveBot"),
  RsiEma: () => import("./pages/RsiEma"),
  VwapSt: () => import("./pages/VwapSt"),
  BtcRsiEma: () => import("./pages/BtcRsiEma"),
  MacdGold: () => import("./pages/MacdGold"),
  SmcGold: () => import("./pages/SmcGold"),
  Charts: () => import("./pages/Charts"),
  NyOrb: () => import("./pages/NyOrb"),
  OrbCfd: () => import("./pages/OrbCfd"),
  Plans: () => import("./pages/Plans"),
  School: () => import("./pages/School"),
  SchoolLesson: () => import("./pages/SchoolLesson"),
  SchoolHomework: () => import("./pages/SchoolHomework"),
  SchoolDraw: () => import("./pages/SchoolDraw"),
  News: () => import("./pages/News"),
  TradeTracking: () => import("./pages/TradeTracking"),
};
const LiveBot = lazy(pages.LiveBot);
const RsiEma = lazy(pages.RsiEma);
const VwapSt = lazy(pages.VwapSt);
const BtcRsiEma = lazy(pages.BtcRsiEma);
const MacdGold = lazy(pages.MacdGold);
const SmcGold = lazy(pages.SmcGold);
const Charts = lazy(pages.Charts);
const NyOrb = lazy(pages.NyOrb);
const OrbCfd = lazy(pages.OrbCfd);
const Plans = lazy(pages.Plans);
const School = lazy(pages.School);
const SchoolLesson = lazy(pages.SchoolLesson);
const SchoolHomework = lazy(pages.SchoolHomework);
const SchoolDraw = lazy(pages.SchoolDraw);
const News = lazy(pages.News);
const TradeTracking = lazy(pages.TradeTracking);

// Once the first page is up, fetch the other pages' code in the background, so a navbar click shows the
// page at once instead of a blank screen while its chunk downloads. Skipped when the phone asks to save data.
if (typeof window !== "undefined") {
  const preload = () => {
    if ((navigator as any).connection?.saveData) return;
    setTimeout(() => Object.values(pages).forEach((load) => load().catch(() => {})), 3000);
  };
  if (document.readyState === "complete") preload();
  else window.addEventListener("load", preload, { once: true });
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      staleTime: 60 * 1000,
    },
  },
});

function Router() {
  return (
    <Switch>
      <Route path="/" component={LiveBot} />
      <Route path="/live-bot" component={LiveBot} />
      <Route path="/rsi-ema" component={RsiEma} />
      <Route path="/vwap-st" component={VwapSt} />
      <Route path="/charts" component={Charts} />
      <Route path="/btc-rsi-ema">{() => <BtcRsiEma symbolKey="BTC" />}</Route>
      <Route path="/eth-rsi-ema">{() => <BtcRsiEma symbolKey="ETH" />}</Route>
      <Route path="/sol-rsi-ema">{() => <BtcRsiEma symbolKey="SOL" />}</Route>
      <Route path="/nyorb-eth">{() => <NyOrb symbolKey="ETH" />}</Route>
      <Route path="/orb-nas">{() => <OrbCfd market="NAS" />}</Route>
      <Route path="/orb-oil">{() => <OrbCfd market="OIL" />}</Route>
      <Route path="/macd-gold" component={MacdGold} />
      <Route path="/smc-gold" component={SmcGold} />
      <Route path="/plans" component={Plans} />
      <Route path="/news" component={News} />
      <Route path="/trade-tracking" component={TradeTracking} />
      <Route path="/school" component={School} />
      <Route path="/school/lesson/:n" component={SchoolLesson} />
      <Route path="/school/homework/:n" component={SchoolHomework} />
      <Route path="/school/draw/:n" component={SchoolDraw} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
        <ErrorBoundary>
          <Suspense fallback={<div className="h-screen h-svh bg-background" />}>
            <Router />
          </Suspense>
        </ErrorBoundary>
      </WouterRouter>
      <Toaster />
    </QueryClientProvider>
  );
}

export default App;
