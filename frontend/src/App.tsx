import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";

import { lazy, Suspense } from "react";
import { ErrorBoundary } from "@/components/ErrorBoundary";

// Pages: each one loads on first visit (smaller first download on a phone).
const LiveBot = lazy(() => import("./pages/LiveBot"));
const RsiEma = lazy(() => import("./pages/RsiEma"));
const VwapSt = lazy(() => import("./pages/VwapSt"));
const BtcRsiEma = lazy(() => import("./pages/BtcRsiEma"));
const MacdGold = lazy(() => import("./pages/MacdGold"));
const SmcGold = lazy(() => import("./pages/SmcGold"));
const Charts = lazy(() => import("./pages/Charts"));
const NyOrb = lazy(() => import("./pages/NyOrb"));
const OrbCfd = lazy(() => import("./pages/OrbCfd"));
const Plans = lazy(() => import("./pages/Plans"));
const School = lazy(() => import("./pages/School"));
const SchoolLesson = lazy(() => import("./pages/SchoolLesson"));
const SchoolHomework = lazy(() => import("./pages/SchoolHomework"));
const News = lazy(() => import("./pages/News"));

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
      <Route path="/school" component={School} />
      <Route path="/school/lesson/:n" component={SchoolLesson} />
      <Route path="/school/homework/:n" component={SchoolHomework} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <ErrorBoundary>
            <Suspense fallback={<div className="h-screen h-svh bg-background" />}>
              <Router />
            </Suspense>
          </ErrorBoundary>
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
