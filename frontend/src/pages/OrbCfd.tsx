// Opening-range breakout on CFDs (OANDA M5 bid/ask). Live bot: orb_cfd_live.py (orb-cfd@nas / orb-cfd@oil).
// The shared strategy page (owner's Replit design).
import { useMemo } from "react";
import { StrategyPage } from "@/components/strategy/StrategyPage";
import type { OrbMarket } from "@/lib/api";
import { orbSpec } from "@/lib/strategy-specs";

export default function OrbCfd({ market }: { market: OrbMarket }) {
  const spec = useMemo(() => orbSpec(market), [market]);
  return <StrategyPage key={spec.tag} spec={spec} />;
}
