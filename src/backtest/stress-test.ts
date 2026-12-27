import { backtestConstantProduct, type ConstantProductBacktestResult, type ConstantProductBar } from "./constant-product.js";

/**
 * Explicit multiplicative shocks. These are scenario assumptions, not inferred
 * market forecasts. A factor of 1 leaves a field unchanged.
 */
export interface ConstantProductStressScenario {
  name: string;
  /** Multiplies every bar's entry-relative price ratio. */
  relativePriceRatioMultiplier: number;
  /** Multiplies every bar's original 50/50 HODL basket USD mark. */
  hodlValueMultiplier: number;
  /** Multiplies interval TVL; lower values model liquidity withdrawal. */
  tvlMultiplier: number;
  /** Multiplies interval volume; lower values model activity decline. */
  volumeMultiplier: number;
  /** Multiplies LP fee fraction; must remain within the backtest's fee bounds. */
  feeRateMultiplier: number;
  /** Additional one-time USD exit cost, e.g. a user-specified liquidity haircut proxy. */
  additionalExitCostUsd: number;
}

export interface ConstantProductStressResult {
  scenario: string;
  assumptions: Omit<ConstantProductStressScenario, "name">;
  baseline: ConstantProductBacktestResult;
  stressed: ConstantProductBacktestResult;
  delta: {
    lpValueUsd: number;
    lpReturnPercentagePoints: number;
    hodlValueUsd: number;
    outperformanceUsd: number;
    feesEarnedUsd: number;
    totalCostsUsd: number;
    maxDrawdownUsd: number;
    maxDrawdownPercentagePoints: number;
    worstIntervalPnlUsd: number;
    positiveIntervalRatePercentagePoints: number;
  };
}

function requirePositiveFactor(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be finite and greater than zero`);
  }
}

function requireNonNegative(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be finite and non-negative`);
  }
}

/**
 * Re-runs the same historical bars under a fully explicit deterministic shock.
 * No bars are mutated, no missing observations are synthesized, and invalid
 * stressed inputs fail closed through the canonical backtest data-quality gate.
 */
export function stressTestConstantProduct(
  initialCapitalUsd: number,
  bars: readonly ConstantProductBar[],
  scenario: ConstantProductStressScenario,
): ConstantProductStressResult {
  if (typeof scenario.name !== "string" || scenario.name.trim().length === 0) {
    throw new RangeError("scenario.name must be a non-empty string");
  }
  requirePositiveFactor("relativePriceRatioMultiplier", scenario.relativePriceRatioMultiplier);
  requirePositiveFactor("hodlValueMultiplier", scenario.hodlValueMultiplier);
  requirePositiveFactor("tvlMultiplier", scenario.tvlMultiplier);
  requireNonNegative("volumeMultiplier", scenario.volumeMultiplier);
  requireNonNegative("feeRateMultiplier", scenario.feeRateMultiplier);
  requireNonNegative("additionalExitCostUsd", scenario.additionalExitCostUsd);

  const baseline = backtestConstantProduct(initialCapitalUsd, [...bars]);
  const stressedBars = bars.map((bar) => ({
    ...bar,
    relativePriceRatio: bar.relativePriceRatio * scenario.relativePriceRatioMultiplier,
    hodlValueUsd: bar.hodlValueUsd * scenario.hodlValueMultiplier,
    tvlUsd: bar.tvlUsd * scenario.tvlMultiplier,
    intervalVolumeUsd: bar.intervalVolumeUsd * scenario.volumeMultiplier,
    feeRate: bar.feeRate * scenario.feeRateMultiplier,
  }));

  const stressed = backtestConstantProduct(
    initialCapitalUsd,
    stressedBars,
    scenario.additionalExitCostUsd,
  );

  const deltas = [
    stressed.finalLpValueUsd - baseline.finalLpValueUsd,
    stressed.lpReturnPercent - baseline.lpReturnPercent,
    stressed.finalHodlValueUsd - baseline.finalHodlValueUsd,
    stressed.outperformanceUsd - baseline.outperformanceUsd,
    stressed.feesEarnedUsd - baseline.feesEarnedUsd,
    stressed.costsUsd - baseline.costsUsd,
    stressed.maxDrawdownUsd - baseline.maxDrawdownUsd,
    stressed.maxDrawdownPercent - baseline.maxDrawdownPercent,
    stressed.worstIntervalPnlUsd - baseline.worstIntervalPnlUsd,
    (stressed.positiveIntervalRate - baseline.positiveIntervalRate) * 100,
  ];
  if (!deltas.every(Number.isFinite)) {
    throw new RangeError("Stress comparison arithmetic overflowed");
  }

  return {
    scenario: scenario.name,
    assumptions: {
      relativePriceRatioMultiplier: scenario.relativePriceRatioMultiplier,
      hodlValueMultiplier: scenario.hodlValueMultiplier,
      tvlMultiplier: scenario.tvlMultiplier,
      volumeMultiplier: scenario.volumeMultiplier,
      feeRateMultiplier: scenario.feeRateMultiplier,
      additionalExitCostUsd: scenario.additionalExitCostUsd,
    },
    baseline,
    stressed,
    delta: {
      lpValueUsd: stressed.finalLpValueUsd - baseline.finalLpValueUsd,
      lpReturnPercentagePoints: stressed.lpReturnPercent - baseline.lpReturnPercent,
      hodlValueUsd: stressed.finalHodlValueUsd - baseline.finalHodlValueUsd,
      outperformanceUsd: stressed.outperformanceUsd - baseline.outperformanceUsd,
      feesEarnedUsd: stressed.feesEarnedUsd - baseline.feesEarnedUsd,
      totalCostsUsd: deltas[5]!,
      maxDrawdownUsd: deltas[6]!,
      maxDrawdownPercentagePoints: deltas[7]!,
      worstIntervalPnlUsd: deltas[8]!,
      positiveIntervalRatePercentagePoints: deltas[9]!,
    },
  };
}
