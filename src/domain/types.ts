export type DexId = "stonfi" | "dedust" | "tonco" | "unknown";
export type SignalAction = "ENTER" | "HOLD" | "EXIT" | "NO_ACTION";
export type PoolCurve = "constant_product" | "stable_swap" | "weighted_stable_swap" | "weighted_constant_product" | "concentrated" | "unknown";

export interface PoolSnapshot {
  poolId: string;
  dex: DexId;
  poolCurve: PoolCurve;
  token0: string;
  token1: string;
  /** USD TVL and 24h volume must use a consistent valuation timestamp. */
  tvlUsd: number;
  volume24hUsd: number;
  /** LP-distributed fee fraction only (not total swap fee or protocol share); 0.002 = 0.20%. */
  feeRate: number;
  /** Provider-reported APR in percent units, for comparison only. */
  aprReported?: number;
  /** LP-attributable reward APR in percent units, not total farm APR. */
  rewardApr?: number;
  /** 30d realized volatility: standard deviation of daily log returns, in percent units. */
  volatility30d?: number;
  /** Provider observation time in ISO 8601 format. */
  observedAt: string;
  /** HTTPS URL identifying the provider/source of this snapshot. */
  source: string;
}

export interface PoolAssessment {
  poolId: string;
  poolCurve: PoolCurve;
  /** Annualized fee + reward screening APR before IL and position-specific exit costs. */
  aprBeforeIlEstimate: number;
  /** Null until a validated position-specific IL model and exit-cost estimate exist. */
  netAprEstimate: number | null;
  feeAprEstimate: number;
  rewardApr: number;
  impermanentLossEstimate: number | null;
  ilEstimateStatus: "unavailable" | "estimated";
  riskScore: number;
  confidence: "low" | "medium" | "high";
  warnings: string[];
  signal: SignalAction;
  rationale: string[];
}

export interface PaperPosition {
  id: string;
  poolId: string;
  openedAt: string;
  entryValueUsd: number;
  currentValueUsd: number;
  feesEarnedUsd: number;
  rewardsEarnedUsd: number;
  estimatedExitCostUsd: number;
  status: "open" | "closed";
}

export interface DecisionRecord {
  id: string;
  createdAt: string;
  assessment: PoolAssessment;
  snapshotObservedAt: string;
}
