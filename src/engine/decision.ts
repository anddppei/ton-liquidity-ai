import type { PoolAssessment, PoolSnapshot, SignalAction } from "../domain/types.js";
import { estimateNetYield } from "./yield.js";
import { assessPoolRisk } from "./risk.js";

export interface DecisionConfig {
  minNetApr: number;
  maxRiskScore: number;
  staleAfterMs: number;
}
export const DEFAULT_DECISION_CONFIG: DecisionConfig = {
  minNetApr: 8,
  maxRiskScore: 45,
  staleAfterMs: 5 * 60_000,
};

export function assessPool(pool: PoolSnapshot, config = DEFAULT_DECISION_CONFIG): PoolAssessment {
  const yieldEstimate = estimateNetYield(pool, {
    estimatedIlApr: pool.volatility30d === undefined ? 0 : Math.min(100, pool.volatility30d * 0.15),
    exitCostApr: 1,
  });
  const risk = assessPoolRisk(pool);
  const rationale: string[] = [];
  const ageMs = Date.now() - Date.parse(pool.observedAt);
  let signal: SignalAction = "NO_ACTION";

  if (!Number.isFinite(ageMs) || ageMs > config.staleAfterMs) {
    rationale.push("Data is stale or timestamp is invalid; no new entry is allowed");
  } else if (pool.volatility30d === undefined || !Number.isFinite(pool.volatility30d) || pool.volatility30d < 0) {
    rationale.push("30d volatility is missing or invalid; no new entry is allowed");
  } else if (risk.score > config.maxRiskScore) {
    rationale.push("Risk score exceeds configured entry limit");
  } else if (yieldEstimate.netAprEstimate >= config.minNetApr) {
    signal = "ENTER";
    rationale.push("Estimated net APR clears the configured research threshold");
  } else {
    rationale.push("Estimated net APR does not clear the configured threshold");
  }

  return {
    poolId: pool.poolId,
    netAprEstimate: yieldEstimate.netAprEstimate,
    feeAprEstimate: yieldEstimate.feeAprEstimate,
    rewardApr: yieldEstimate.rewardApr,
    impermanentLossEstimate: yieldEstimate.impermanentLossEstimate,
    riskScore: risk.score,
    confidence: risk.confidence,
    warnings: [...yieldEstimate.warnings, ...risk.warnings],
    signal,
    rationale,
  };
}
