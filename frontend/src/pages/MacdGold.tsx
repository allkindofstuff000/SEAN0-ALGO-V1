// Gold MACD page: the shared strategy page (owner's Replit design) with the Gold MACD spec.
import { StrategyPage } from "@/components/strategy/StrategyPage";
import { MACD_GOLD_SPEC } from "@/lib/strategy-specs";

export default function MacdGold() {
  return <StrategyPage key={MACD_GOLD_SPEC.tag} spec={MACD_GOLD_SPEC} />;
}
