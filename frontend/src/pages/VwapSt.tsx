// VWAP + Supertrend page: the shared strategy page (owner's Replit design) with the VWAP+ST spec.
import { StrategyPage } from "@/components/strategy/StrategyPage";
import { VWAP_ST_SPEC } from "@/lib/strategy-specs";

export default function VwapSt() {
  return <StrategyPage key={VWAP_ST_SPEC.tag} spec={VWAP_ST_SPEC} />;
}
