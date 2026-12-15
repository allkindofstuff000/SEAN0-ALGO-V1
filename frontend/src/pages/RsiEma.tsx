// Gold RSI EMA page: the shared strategy page (owner's Replit design) with the RSI EMA spec (+ live chart tab).
import { StrategyPage } from "@/components/strategy/StrategyPage";
import { RSI_EMA_SPEC } from "@/lib/strategy-specs";

export default function RsiEma() {
  return <StrategyPage key={RSI_EMA_SPEC.tag} spec={RSI_EMA_SPEC} />;
}
