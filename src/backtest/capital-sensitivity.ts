import type { ConstantProductBar, ConstantProductBacktestResult } from "./constant-product.js";
import { backtestConstantProduct } from "./constant-product.js";
import type { FeeShareMode } from "./fee-allocation.js";

export interface CapitalSensitivityPoint {
  capitalUsd: number;
  /** Initial position size divided by the lowest observed interval TVL. */
  allocationAtMinimumTvlPercent: number | null;
  /** Initial position size divided by the highest observed interval TVL. */
  allocationAtMaximumTvlPercent: number | null;
  status: "ready" | "blocked";
  result: ConstantProductBacktestResult | null;
  blockingReason: string | null;
}

export interface CapitalSensitivityReport {
  status: "ready" | "partially_blocked" | "blocked";
  scenarios: CapitalSensitivityPoint[];
  readyScenarios: number;
  blockedScenarios: number;
  /** Conservative capital ceiling implied by the lowest observed TVL and policy. */
  maxAllowedCapitalUsd: number | null;
  maxTvlShareFraction: number;
}

/**
 * Re-runs one canonical history at several explicit position sizes.
 * Each size is independently passed through the normal backtest/data-quality
 * gates. A failed size remains visible as a blocked scenario.
 */
export function analyzeConstantProductCapitalSensitivity(
  bars: readonly ConstantProductBar[],
  capitalLevelsUsd: readonly number[],
  exitCostUsd = 0,
  options: { feeShareMode?: FeeShareMode; maxTvlShareFraction?: number } = {},
): CapitalSensitivityReport {
  if (bars.length === 0) throw new RangeError("At least one historical bar is required");
  if (capitalLevelsUsd.length === 0) throw new RangeError("At least one capital level is required");
  if (!Number.isFinite(exitCostUsd) || exitCostUsd < 0) {
    throw new RangeError("exitCostUsd must be finite and non-negative");
  }

  let previousCapital = 0;
  for (const capital of capitalLevelsUsd) {
    if (!Number.isFinite(capital) || capital <= 0) {
      throw new RangeError("Every capital level must be finite and greater than zero");
    }
    if (capital <= previousCapital) {
      throw new RangeError("Capital levels must be strictly increasing and unique");
    }
    previousCapital = capital;
  }

  const maxTvlShareFraction = options.maxTvlShareFraction ?? 1;
  if (!Number.isFinite(maxTvlShareFraction) || maxTvlShareFraction <= 0 || maxTvlShareFraction > 1) {
    throw new RangeError("maxTvlShareFraction must be greater than zero and at most one");
  }
  const tvls = bars.map((bar) => bar.tvlUsd);
  const validTvls = tvls.filter((value) => Number.isFinite(value) && value > 0);
  const minTvl = validTvls.length === bars.length
    ? validTvls.reduce((minimum, value) => Math.min(minimum, value), Number.POSITIVE_INFINITY)
    : Number.NaN;
  const maxTvl = validTvls.length === bars.length
    ? validTvls.reduce((maximum, value) => Math.max(maximum, value), Number.NEGATIVE_INFINITY)
    : Number.NaN;
  const maxAllowedCapitalUsd = Number.isFinite(minTvl) ? minTvl * maxTvlShareFraction : null;
  const allocationPercent = (capitalUsd: number, tvlUsd: number): number | null => {
    if (!Number.isFinite(tvlUsd) || tvlUsd <= 0) return null;
    const percentage = capitalUsd / tvlUsd * 100;
    return Number.isFinite(percentage) ? percentage : null;
  };
  const scenarios = capitalLevelsUsd.map((capitalUsd): CapitalSensitivityPoint => {
    const allocationAtMinimumTvlPercent = allocationPercent(capitalUsd, minTvl);
    const allocationAtMaximumTvlPercent = allocationPercent(capitalUsd, maxTvl);
    try {
      if (Number.isFinite(minTvl) && bars.some((bar) =>
        capitalUsd > bar.tvlUsd * maxTvlShareFraction)) {
        throw new Error(`Position exceeds configured TVL share limit (${maxTvlShareFraction * 100}% of interval TVL)`);
      }
      const result = backtestConstantProduct(capitalUsd, [...bars], exitCostUsd, options);
      return {
        capitalUsd,
        allocationAtMinimumTvlPercent,
        allocationAtMaximumTvlPercent,
        status: "ready",
        result,
        blockingReason: null,
      };
    } catch (error) {
      return {
        capitalUsd,
        allocationAtMinimumTvlPercent,
        allocationAtMaximumTvlPercent,
        status: "blocked",
        result: null,
        blockingReason: error instanceof Error ? error.message : "Unknown backtest failure",
      };
    }
  });

  const readyScenarios = scenarios.filter((scenario) => scenario.status === "ready").length;
  const blockedScenarios = scenarios.length - readyScenarios;
  return {
    status: readyScenarios === 0 ? "blocked" : blockedScenarios === 0 ? "ready" : "partially_blocked",
    scenarios,
    readyScenarios,
    blockedScenarios,
    maxAllowedCapitalUsd,
    maxTvlShareFraction,
  };
}
