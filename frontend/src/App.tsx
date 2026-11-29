import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";

// Pages
import LiveBot from "./pages/LiveBot";
import RsiEma from "./pages/RsiEma";
import VwapSt from "./pages/VwapSt";
import BtcRsiEma from "./pages/BtcRsiEma";
import MacdGold from "./pages/MacdGold";
import Charts from "./pages/Charts";
import NyOrb from "./pages/NyOrb";
import Plans from "./pages/Plans";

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
      <Route path="/macd-gold" component={MacdGold} />
      <Route path="/plans" component={Plans} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
