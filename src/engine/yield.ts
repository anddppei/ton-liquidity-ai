import type { PoolSnapshot } from "../domain/types.js";

export interface YieldEstimate {
  feeAprEstimate: number;
  rewardApr: number;
  impermanentLossEstimate: number;
  netAprEstimate: number;
  warnings: string[];
}

const finiteNonNegative = (n: number): boolean => Number.isFinite(n) && n >= 0;

/**
 * Conservative annualized estimate from observed 24h volume and current TVL.
 * feeRate must be a decimal fraction (e.g. 0.003 for 0.30%), not a percentage.
 * This is a screening estimate, not a forecast or a promise of realized yield.
 */
export function estimateNetYield(
  pool: PoolSnapshot,
  options: { estimatedIlApr?: number; exitCostApr?: number } = {},
): YieldEstimate {
  const warnings: string[] = [];
  if (!finiteNonNegative(pool.tvlUsd) || pool.tvlUsd === 0) throw new Error("TVL must be greater than zero");
  if (!finiteNonNegative(pool.volume24hUsd)) throw new Error("24h volume must be non-negative");
  if (!finiteNonNegative(pool.feeRate) || pool.feeRate > 0.1) throw new Error("feeRate must be a decimal between 0 and 0.1");

  const feeAprEstimate = (pool.volume24hUsd * pool.feeRate * 365 / pool.tvlUsd) * 100;
  const rewardApr = finiteNonNegative(pool.rewardApr ?? 0) ? (pool.rewardApr ?? 0) : 0;
  if (pool.rewardApr !== undefined && !finiteNonNegative(pool.rewardApr)) warnings.push("Invalid reward APR ignored");
  const impermanentLossEstimate = Math.max(0, options.estimatedIlApr ?? 0);
  const exitCostApr = Math.max(0, options.exitCostApr ?? 0);
  if (pool.volume24hUsd / pool.tvlUsd < 0.05) warnings.push("Low 24h volume relative to TVL");
  if (pool.volume24hUsd / pool.tvlUsd > 10) warnings.push("Unusually high volume/TVL; verify wash-volume and data quality");
  if (pool.aprReported !== undefined && Math.abs(pool.aprReported - feeAprEstimate - rewardApr) > Math.max(10, feeAprEstimate * 0.5)) {
    warnings.push("Reported APR materially differs from independently estimated fee and reward APR");
  }

  return {
    feeAprEstimate,
    rewardApr,
    impermanentLossEstimate,
    netAprEstimate: feeAprEstimate + rewardApr - impermanentLossEstimate - exitCostApr,
    warnings,
  };
}
