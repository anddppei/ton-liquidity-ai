import { constantProductIlPercent } from "../engine/yield.js";
import { inspectConstantProductHistory } from "./data-quality.js";
import { calculateConstantProductIntervalFees, type FeeShareMode } from "./fee-allocation.js";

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
  feeShareMode: FeeShareMode;
  finalHodlValueUsd: number;
  finalLpValueUsd: number;
  feesEarnedUsd: number;
  rewardsEarnedUsd: number;
  /** Per-interval operating costs, excluding entry and terminal exit costs. */
  operatingCostsUsd: number;
  /** One-time terminal exit cost supplied to the backtest. */
  exitCostUsd: number;
  /** Sum of operating and terminal exit costs. */
  costsUsd: number;
  finalIlPercentVsHodl: number;
  lpReturnPercent: number;
  hodlReturnPercent: number;
  outperformanceUsd: number;
  /** Peak-to-trough drawdown on the marked LP equity path, including initial capital. */
  maxDrawdownUsd: number;
  /** Max drawdown as a percentage of the preceding equity peak. */
  maxDrawdownPercent: number;
  /** Lowest single-interval change in marked LP equity. */
  worstIntervalPnlUsd: number;
  /** Fraction of observed intervals with positive marked LP equity change. */
  positiveIntervalRate: number;
}

/**
 * Historical scenario backtest for a 50/50 full-range constant-product LP.
 * Fee allocation defaults to initialCapital / interval TVL for compatibility.
 * Dynamic marked-equity allocation is an optional, still simplified proxy.
 * Use interval volume, not rolling 24h volume. Not valid for stable-swap or
 * concentrated-liquidity positions.
 */
export function backtestConstantProduct(
  initialCapitalUsd: number,
  bars: ConstantProductBar[],
  exitCostUsd = 0,
  options: { feeShareMode?: FeeShareMode } = {},
): ConstantProductBacktestResult {
  if (!Number.isFinite(initialCapitalUsd) || initialCapitalUsd <= 0) {
    throw new Error("initialCapitalUsd must be greater than zero");
  }
  if (!Number.isFinite(exitCostUsd) || exitCostUsd < 0) {
    throw new Error("exitCostUsd must be finite and non-negative");
  }
  if (bars.length === 0) throw new Error("At least one historical bar is required");

  const feeShareMode = options.feeShareMode ?? "fixed_initial_capital";
  const quality = inspectConstantProductHistory(bars, initialCapitalUsd);
  if (quality.status === "blocked") {
    throw new Error(`Historical data quality check failed: ${quality.issues
      .filter((issue) => issue.severity === "error")
      .map((issue) => issue.message)
      .join("; ")}`);
  }

  let feesEarnedUsd = 0;
  let rewardsEarnedUsd = 0;
  let costsUsd = 0;
  let peakEquityUsd = initialCapitalUsd;
  let maxDrawdownUsd = 0;
  let maxDrawdownPercent = 0;
  let worstIntervalPnlUsd = Number.POSITIVE_INFINITY;
  let positiveIntervals = 0;
  let previousEquityUsd = initialCapitalUsd;
  const intervalFeesByBar = calculateConstantProductIntervalFees(initialCapitalUsd, bars, feeShareMode);

  for (const [index, bar] of bars.entries()) {
    const intervalFees = intervalFeesByBar[index]!;
    feesEarnedUsd += intervalFees;
    rewardsEarnedUsd += bar.rewardUsd;
    costsUsd += bar.costsUsd;

    const ilPercent = constantProductIlPercent(bar.relativePriceRatio);
    const principalUsd = bar.hodlValueUsd * (1 - ilPercent / 100);
    const equityUsd = principalUsd + feesEarnedUsd + rewardsEarnedUsd - costsUsd;
    const intervalPnlUsd = equityUsd - previousEquityUsd;
    if (![intervalFees, feesEarnedUsd, rewardsEarnedUsd, costsUsd, principalUsd, equityUsd, intervalPnlUsd]
      .every(Number.isFinite)) {
      throw new RangeError("Backtest arithmetic overflowed; inspect input magnitudes and units");
    }
    if (intervalPnlUsd > 0) positiveIntervals += 1;
    worstIntervalPnlUsd = Math.min(worstIntervalPnlUsd, intervalPnlUsd);
    peakEquityUsd = Math.max(peakEquityUsd, equityUsd);
    const drawdownUsd = peakEquityUsd - equityUsd;
    maxDrawdownUsd = Math.max(maxDrawdownUsd, drawdownUsd);
    if (peakEquityUsd > 0) {
      maxDrawdownPercent = Math.max(maxDrawdownPercent, drawdownUsd / peakEquityUsd * 100);
    }
    previousEquityUsd = equityUsd;
  }

  const last = bars[bars.length - 1]!;
  const finalIlPercentVsHodl = constantProductIlPercent(last.relativePriceRatio);
  const finalLpPrincipalUsd = last.hodlValueUsd * (1 - finalIlPercentVsHodl / 100);
  const finalLpValueUsd = finalLpPrincipalUsd + feesEarnedUsd + rewardsEarnedUsd - costsUsd - exitCostUsd;
  const lpReturnPercent = (finalLpValueUsd / initialCapitalUsd - 1) * 100;
  const hodlReturnPercent = (last.hodlValueUsd / initialCapitalUsd - 1) * 100;
  if (![finalLpPrincipalUsd, finalLpValueUsd, lpReturnPercent, hodlReturnPercent].every(Number.isFinite)) {
    throw new RangeError("Final backtest result overflowed; inspect input magnitudes and units");
  }
  const finalDrawdownUsd = peakEquityUsd - finalLpValueUsd;
  maxDrawdownUsd = Math.max(maxDrawdownUsd, finalDrawdownUsd);
  if (peakEquityUsd > 0) maxDrawdownPercent = Math.max(maxDrawdownPercent, finalDrawdownUsd / peakEquityUsd * 100);

  return {
    bars: bars.length,
    initialCapitalUsd,
    feeShareMode,
    finalHodlValueUsd: last.hodlValueUsd,
    finalLpValueUsd,
    feesEarnedUsd,
    rewardsEarnedUsd,
    operatingCostsUsd: costsUsd,
    exitCostUsd,
    costsUsd: costsUsd + exitCostUsd,
    finalIlPercentVsHodl,
    lpReturnPercent,
    hodlReturnPercent,
    outperformanceUsd: finalLpValueUsd - last.hodlValueUsd,
    maxDrawdownUsd,
    maxDrawdownPercent,
    worstIntervalPnlUsd,
    positiveIntervalRate: positiveIntervals / bars.length,
  };
}
