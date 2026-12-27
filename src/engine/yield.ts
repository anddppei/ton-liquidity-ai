import type { PoolSnapshot } from "../domain/types.js";

export interface YieldEstimate {
  feeAprEstimate: number;
  rewardApr: number;
  /** Simple annualized screening APR before IL, gas, slippage, and exit costs. */
  aprBeforeIlEstimate: number;
  warnings: string[];
}

const finiteNonNegative = (n: number): boolean => Number.isFinite(n) && n >= 0;

/**
 * Annualizes a single 24h fee observation. This is intentionally labelled
 * pre-IL APR: it is not net LP return and is not a forecast.
 * feeRate must be a decimal fraction (0.003 = 0.30%).
 */
export function estimatePreIlYield(pool: PoolSnapshot): YieldEstimate {
  const warnings: string[] = [];
  if (!finiteNonNegative(pool.tvlUsd) || pool.tvlUsd === 0) throw new Error("TVL must be greater than zero");
  if (!finiteNonNegative(pool.volume24hUsd)) throw new Error("24h volume must be non-negative");
  if (!finiteNonNegative(pool.feeRate) || pool.feeRate > 0.1) throw new Error("feeRate must be a decimal between 0 and 0.1");

  const feeAprEstimate = (pool.volume24hUsd * pool.feeRate * 365 / pool.tvlUsd) * 100;
  const rewardApr = pool.rewardApr ?? 0;
  if (!finiteNonNegative(rewardApr)) throw new Error("rewardApr must be finite and non-negative");
  const volumeToTvl = pool.volume24hUsd / pool.tvlUsd;
  if (volumeToTvl < 0.05) warnings.push("Low 24h volume relative to TVL");
  if (volumeToTvl > 10) warnings.push("Unusually high volume/TVL; verify wash-volume and data quality");
  if (pool.aprReported !== undefined) {
    if (!finiteNonNegative(pool.aprReported)) throw new Error("aprReported must be finite and non-negative");
    if (Math.abs(pool.aprReported - feeAprEstimate - rewardApr) > Math.max(10, feeAprEstimate * 0.5)) {
      warnings.push("Reported APR materially differs from independently estimated fee and reward APR");
    }
  }
  warnings.push("APR is annualized from one 24h observation and excludes impermanent loss, gas, slippage, and exit costs");

  return {
    feeAprEstimate,
    rewardApr,
    aprBeforeIlEstimate: feeAprEstimate + rewardApr,
    warnings,
  };
}

/**
 * Exact impermanent-loss percentage for a 50/50 constant-product pool
 * after a relative price ratio change. ratio = (token0/token1)_now /
 * (token0/token1)_entry. This is a historical scenario calculation,
 * not a prediction and not applicable to stable or concentrated pools.
 */
export function constantProductIlPercent(relativePriceRatio: number): number {
  if (!Number.isFinite(relativePriceRatio) || relativePriceRatio <= 0) {
    throw new Error("relativePriceRatio must be finite and greater than zero");
  }
  const ratioRoot = Math.sqrt(relativePriceRatio);
  return (1 - 2 * ratioRoot / (1 + relativePriceRatio)) * 100;
}
