// Gold SMC sweep alerts, tracked since 2026-12-10 (tag "smc-gold"): the shared strategy page (owner's Replit
// design). Alerts + WIN/LOSS record only: the MT5 auto trader ignores this tag, so nothing here places an order.
import { StrategyPage } from "@/components/strategy/StrategyPage";
import { SMC_GOLD_SPEC } from "@/lib/strategy-specs";

export default function SmcGold() {
  return <StrategyPage key={SMC_GOLD_SPEC.tag} spec={SMC_GOLD_SPEC} />;
}
