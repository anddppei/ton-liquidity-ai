import {
  backtestConstantProduct,
  type ConstantProductBacktestResult,
  type ConstantProductBar,
} from "./constant-product.js";

export interface FeeShareSensitivityReport {
  fixed: ConstantProductBacktestResult;
  dynamic: ConstantProductBacktestResult;
  delta: {
    finalLpValueUsd: number;
    lpReturnPercentagePoints: number;
    feesEarnedUsd: number;
    maxDrawdownUsd: number;
    maxDrawdownPercentagePoints: number;
    worstIntervalPnlUsd: number;
    positiveIntervalRatePercentagePoints: number;
  };
  /** Absolute terminal LP value difference divided by fixed-mode initial capital. */
  terminalValueSensitivityPercent: number;
}

/**
 * Runs the canonical CP backtest under both supported fee-share assumptions.
 * The difference is model sensitivity, not a confidence interval or forecast.
 */
export function compareConstantProductFeeShareModes(
  initialCapitalUsd: number,
  bars: ConstantProductBar[],
  exitCostUsd = 0,
): FeeShareSensitivityReport {
  const fixed = backtestConstantProduct(initialCapitalUsd, bars, exitCostUsd, {
    feeShareMode: "fixed_initial_capital",
  });
  const dynamic = backtestConstantProduct(initialCapitalUsd, bars, exitCostUsd, {
    feeShareMode: "dynamic_marked_equity",
  });

  const delta = {
    finalLpValueUsd: dynamic.finalLpValueUsd - fixed.finalLpValueUsd,
    lpReturnPercentagePoints: dynamic.lpReturnPercent - fixed.lpReturnPercent,
    feesEarnedUsd: dynamic.feesEarnedUsd - fixed.feesEarnedUsd,
    maxDrawdownUsd: dynamic.maxDrawdownUsd - fixed.maxDrawdownUsd,
    maxDrawdownPercentagePoints: dynamic.maxDrawdownPercent - fixed.maxDrawdownPercent,
    worstIntervalPnlUsd: dynamic.worstIntervalPnlUsd - fixed.worstIntervalPnlUsd,
    positiveIntervalRatePercentagePoints:
      (dynamic.positiveIntervalRate - fixed.positiveIntervalRate) * 100,
  };
  if (!Object.values(delta).every(Number.isFinite)) {
    throw new RangeError("Fee-share sensitivity arithmetic overflowed");
  }
  const terminalValueSensitivityPercent =
    Math.abs(delta.finalLpValueUsd) / initialCapitalUsd * 100;
  if (!Number.isFinite(terminalValueSensitivityPercent)) {
    throw new RangeError("Fee-share sensitivity percentage overflowed");
  }

  return { fixed, dynamic, delta, terminalValueSensitivityPercent };
}
