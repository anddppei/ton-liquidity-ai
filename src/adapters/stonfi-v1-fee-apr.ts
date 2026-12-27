import type { FeeAprScreening, PoolVolumeConsensus } from "./pool-volume.js";
import { estimateFeeAprFromVolume } from "./pool-volume.js";
import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";
import type { StonV1PoolUsdValuation } from "./stonfi-v1-valuation.js";

/**
 * Joins only a reconciled STON.fi V1 state, its own reserve valuation and
 * matching 24h volume consensus. Pool IDs remain caller-defined; the helper
 * never assumes a provider's pool ID is the on-chain address.
 */
export function estimateStonV1FeeApr(input: {
  poolId: string;
  pool: StonV1VerifiedPoolState;
  valuation: StonV1PoolUsdValuation;
  volume: PoolVolumeConsensus;
  maxTimestampSkewMs: number;
}): FeeAprScreening {
  const { pool, valuation, volume } = input;
  if (!input.poolId.trim()) throw new RangeError("poolId must not be empty");
  if (pool.dex !== "stonfi" || pool.version !== "v1"
    || pool.token0BalanceReconciliation.status !== "matched"
    || pool.token1BalanceReconciliation.status !== "matched") {
    throw new Error("Fee APR requires a reconciled STON.fi V1 pool state");
  }
  if (valuation.status !== "ready" || valuation.poolAddress !== pool.poolAddress
    || valuation.token0Master !== pool.token0WalletAudit.jettonMasterAddress
    || valuation.token1Master !== pool.token1WalletAudit.jettonMasterAddress) {
    throw new Error("USD valuation must belong to this exact STON.fi V1 pool and token order");
  }
  if (volume.status !== "ready" || volume.dex !== "stonfi" || volume.poolId !== input.poolId) {
    throw new Error("Volume consensus must belong to the exact STON.fi pool ID");
  }
  if (!Number.isFinite(pool.lpFeeRate) || pool.lpFeeRate < 0 || pool.lpFeeRate > 0.1) {
    throw new RangeError("Verified STON.fi V1 LP fee rate is invalid");
  }
  return estimateFeeAprFromVolume({
    poolId: input.poolId,
    volume,
    tvlUsd: valuation.tvlUsd,
    lpFeeRate: pool.lpFeeRate,
    valuationObservedAt: valuation.observedAt,
    maxTimestampSkewMs: input.maxTimestampSkewMs,
  });
}
