import { constantProductIlPercent } from "../engine/yield.js";
import { inspectConstantProductHistory } from "./data-quality.js";

export interface ConstantProductBar {
  timestamp: string;
  /** Relative token price ratio versus the position's entry ratio. */
  relativePriceRatio: number;
  /** USD value of holding the original 50/50 token basket at this timestamp. */
  hodlValueUsd: number;
  /** USD trading volume over this exact bar interval (not a rolling 24h value). */
  intervalVolumeUsd: number;
  /** USD TVL measured for the same interval. */
  tvlUsd: number;
  /** LP fee fraction, e.g. 0.003 = 0.30%. */
  feeRate: number;
  /** Rewards actually attributable to this paper position over this interval. */
  rewardUsd: number;
  /** Gas and other costs actually attributable to this position over this interval. */
  costsUsd: number;
}

export interface ConstantProductBacktestResult {
  bars: number;
  initialCapitalUsd: number;
  finalHodlValueUsd: number;
  finalLpValueUsd: number;
  feesEarnedUsd: number;
  rewardsEarnedUsd: number;
  costsUsd: number;
  finalIlPercentVsHodl: number;
  lpReturnPercent: number;
  hodlReturnPercent: number;
  outperformanceUsd: number;
}

/**
 * Historical scenario backtest for a 50/50 full-range constant-product LP.
 * Fee allocation uses initialCapital / interval TVL as a simplified constant
 * liquidity-share proxy. Use interval volume, not rolling 24h volume.
 * This is not valid for stable-swap or concentrated-liquidity positions.
 */
export function backtestConstantProduct(
  initialCapitalUsd: number,
  bars: ConstantProductBar[],
  exitCostUsd = 0,
): ConstantProductBacktestResult {
  if (!Number.isFinite(initialCapitalUsd) || initialCapitalUsd <= 0) {
    throw new Error("initialCapitalUsd must be greater than zero");
  }
  if (!Number.isFinite(exitCostUsd) || exitCostUsd < 0) {
    throw new Error("exitCostUsd must be finite and non-negative");
  }
  if (bars.length === 0) throw new Error("At least one historical bar is required");

  const quality = inspectConstantProductHistory(bars, initialCapitalUsd);
  if (quality.status === "blocked") {
    throw new Error(`Historical data quality check failed: ${quality.issues
      .filter((issue) => issue.severity === "error")
      .map((issue) => issue.message)
      .join("; ")}`);
  }

  let feesEarnedUsd = 0;
  let rewardsEarnedUsd = 0;
  let costsUsd = exitCostUsd;

  for (const bar of bars) {
    feesEarnedUsd += bar.intervalVolumeUsd * bar.feeRate * (initialCapitalUsd / bar.tvlUsd);
    rewardsEarnedUsd += bar.rewardUsd;
    costsUsd += bar.costsUsd;
  }

  const last = bars[bars.length - 1]!;
  const finalIlPercentVsHodl = constantProductIlPercent(last.relativePriceRatio);
  const finalLpPrincipalUsd = last.hodlValueUsd * (1 - finalIlPercentVsHodl / 100);
  const finalLpValueUsd = finalLpPrincipalUsd + feesEarnedUsd + rewardsEarnedUsd - costsUsd;
  const lpReturnPercent = (finalLpValueUsd / initialCapitalUsd - 1) * 100;
  const hodlReturnPercent = (last.hodlValueUsd / initialCapitalUsd - 1) * 100;

  return {
    bars: bars.length,
    initialCapitalUsd,
    finalHodlValueUsd: last.hodlValueUsd,
    finalLpValueUsd,
    feesEarnedUsd,
    rewardsEarnedUsd,
    costsUsd,
    finalIlPercentVsHodl,
    lpReturnPercent,
    hodlReturnPercent,
    outperformanceUsd: finalLpValueUsd - last.hodlValueUsd,
  };
}
