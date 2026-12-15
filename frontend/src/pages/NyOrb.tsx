// NY opening-range breakout (range 13:30-14:30 UTC, first M5 close beyond it, stop at the far side, 1.5R,
// flat at 21:00 UTC): the shared strategy page (owner's Replit design).
import { useMemo } from "react";
import { StrategyPage } from "@/components/strategy/StrategyPage";
import type { CryptoKey } from "@/lib/api";
import { nyorbSpec } from "@/lib/strategy-specs";

export default function NyOrb({ symbolKey = "ETH" }: { symbolKey?: CryptoKey }) {
  const spec = useMemo(() => nyorbSpec(symbolKey), [symbolKey]);
  return <StrategyPage key={spec.tag} spec={spec} />;
}
