export type DexId = "stonfi" | "dedust" | "tonco" | "unknown";
export type SignalAction = "ENTER" | "HOLD" | "EXIT" | "NO_ACTION";
export type PoolCurve = "constant_product" | "stable_swap" | "weighted_stable_swap" | "weighted_constant_product" | "concentrated" | "unknown";

export interface PoolSnapshot {
  poolId: string;
  dex: DexId;
  poolCurve: PoolCurve;
  token0: string;
  token1: string;
  tvlUsd: number;
  volume24hUsd: number;
  /** LP-distributed fee fraction only (not the total swap fee or protocol share). */
  feeRate: number;
  aprReported?: number;
  rewardApr?: number;
  volatility30d?: number;
  observedAt: string;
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
