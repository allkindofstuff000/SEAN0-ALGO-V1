// Crypto RSI EMA pages (BTC / ETH / SOL share the engine): the shared strategy page (owner's Replit design).
// Live charts stay on the Charts workspace (/charts).
import { useMemo } from "react";
import { StrategyPage } from "@/components/strategy/StrategyPage";
import type { CryptoKey } from "@/lib/api";
import { cryptoRsiSpec } from "@/lib/strategy-specs";

export default function BtcRsiEma({ symbolKey = "BTC" }: { symbolKey?: CryptoKey }) {
  const spec = useMemo(() => cryptoRsiSpec(symbolKey), [symbolKey]);
  return <StrategyPage key={spec.tag} spec={spec} />;
}
