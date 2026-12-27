import type { PoolAssessment, PoolSnapshot, SignalAction } from "../domain/types.js";
import { estimatePreIlYield } from "./yield.js";
import { assessPoolRisk } from "./risk.js";

export interface DecisionConfig {
  minAprBeforeIl: number;
  maxRiskScore: number;
  staleAfterMs: number;
}
export const DEFAULT_DECISION_CONFIG: DecisionConfig = {
  minAprBeforeIl: 8,
  maxRiskScore: 45,
  staleAfterMs: 5 * 60_000,
};

export function assessPool(pool: PoolSnapshot, config = DEFAULT_DECISION_CONFIG): PoolAssessment {
  const yieldEstimate = estimatePreIlYield(pool);
  const risk = assessPoolRisk(pool);
  const rationale: string[] = [];
  const ageMs = Date.now() - Date.parse(pool.observedAt);
  let signal: SignalAction = "NO_ACTION";
  const ilEstimateAvailable = false;

  if (!Number.isFinite(ageMs) || ageMs < -60_000 || ageMs > config.staleAfterMs) {
    rationale.push("Data is stale or timestamp is invalid; no new entry is allowed");
  } else if (pool.volatility30d === undefined || !Number.isFinite(pool.volatility30d) || pool.volatility30d < 0) {
    rationale.push("30d volatility is missing or invalid; no new entry is allowed");
  } else if (risk.score > config.maxRiskScore) {
    rationale.push("Risk score exceeds configured entry limit");
  } else if (pool.poolCurve !== "constant_product") {
    rationale.push("The active IL model supports only full-range constant-product pools");
  } else if (!ilEstimateAvailable) {
    rationale.push("No validated pool-type-specific IL and exit-cost estimate; entry is blocked");
  } else if (yieldEstimate.aprBeforeIlEstimate >= config.minAprBeforeIl) {
    signal = "ENTER";
    rationale.push("Pre-IL APR clears the configured research threshold; all risk gates passed");
  } else {
    rationale.push("Pre-IL APR does not clear the configured research threshold");
  }

  return {
    poolId: pool.poolId,
    poolCurve: pool.poolCurve,
    aprBeforeIlEstimate: yieldEstimate.aprBeforeIlEstimate,
    netAprEstimate: null,
    feeAprEstimate: yieldEstimate.feeAprEstimate,
    rewardApr: yieldEstimate.rewardApr,
    impermanentLossEstimate: null,
    ilEstimateStatus: "unavailable",
    riskScore: risk.score,
    confidence: "low",
    warnings: [...yieldEstimate.warnings, ...risk.warnings, "Net LP return is unavailable until IL, gas, slippage, and exit costs are modelled"],
    signal,
    rationale,
  };
}
