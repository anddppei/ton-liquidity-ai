import { constantProductIlPercent } from "../engine/yield.js";
import { inspectConstantProductHistory } from "./data-quality.js";
import type { ConstantProductBar } from "./constant-product.js";
import type { MarketRegimeAssessment } from "./market-regime.js";
import type { WalkForwardFold } from "./walk-forward.js";

export type EvaluatedMarketRegime = Exclude<MarketRegimeAssessment["regime"], "insufficient_data">;

export interface RegimePerformance {
  regime: EvaluatedMarketRegime;
  intervals: number;
  folds: number;
  lpPnlUsd: number;
  hodlPnlUsd: number;
  outperformanceUsd: number;
  positiveLpIntervalRatePct: number;
  averageOutperformancePerIntervalUsd: number;
}

export interface WalkForwardRegimeReport {
  status: "ready" | "insufficient_regime_history";
  foldsEvaluated: number;
  testIntervals: number;
  evaluatedIntervals: number;
  excludedInsufficientRegimeIntervals: number;
  totalLpPnlUsd: number;
  totalHodlPnlUsd: number;
  totalOutperformanceUsd: number;
  byRegime: RegimePerformance[];
}

interface MutableRegimePerformance {
  intervals: number;
  folds: Set<number>;
  lpPnlUsd: number;
  hodlPnlUsd: number;
  outperformanceUsd: number;
  positiveLpIntervals: number;
}

function principalMark(bar: ConstantProductBar): number {
  const ilPercent = constantProductIlPercent(bar.relativePriceRatio);
  return bar.hodlValueUsd * (1 - ilPercent / 100);
}

/**
 * Attributes out-of-sample interval PnL to the regime observed at the end of
 * each test interval. The previous bar is used only as the mark-to-market
 * anchor; it is not counted as a test observation.
 *
 * This is a diagnostic PnL attribution for the simplified 50/50 CP model,
 * not a compounded portfolio simulation, forecast, or trade signal.
 */
export function evaluateWalkForwardByRegime(
  bars: readonly ConstantProductBar[],
  assessments: readonly MarketRegimeAssessment[],
  folds: readonly WalkForwardFold<ConstantProductBar>[],
  initialCapitalUsd: number,
): WalkForwardRegimeReport {
  if (bars.length !== assessments.length) {
    throw new Error("Every historical bar must have exactly one regime assessment");
  }
  if (!Number.isFinite(initialCapitalUsd) || initialCapitalUsd <= 0) {
    throw new Error("initialCapitalUsd must be finite and greater than zero");
  }
  const quality = inspectConstantProductHistory(bars, initialCapitalUsd);
  if (quality.status === "blocked") {
    throw new Error(`Historical data quality check failed: ${quality.issues
      .filter((issue) => issue.severity === "error")
      .map((issue) => issue.message)
      .join("; ")}`);
  }

  const indexByTimestamp = new Map<string, number>();
  bars.forEach((bar, index) => indexByTimestamp.set(bar.timestamp, index));
  for (let index = 0; index < assessments.length; index += 1) {
    if (assessments[index]!.timestamp !== bars[index]!.timestamp) {
      throw new Error(`Regime assessment timestamp mismatch at index ${index}`);
    }
  }

  const seenTestIndices = new Set<number>();
  const byRegime = new Map<EvaluatedMarketRegime, MutableRegimePerformance>();
  let testIntervals = 0;
  let evaluatedIntervals = 0;
  let excludedInsufficientRegimeIntervals = 0;
  let totalLpPnlUsd = 0;
  let totalHodlPnlUsd = 0;
  let totalOutperformanceUsd = 0;

  for (const [foldPosition, fold] of folds.entries()) {
    if (fold.testing.length === 0 || fold.training.length === 0) {
      throw new Error("Each walk-forward fold must have non-empty training and testing windows");
    }
    const firstTestIndex = indexByTimestamp.get(fold.testing[0]!.timestamp);
    const trainingEndIndex = indexByTimestamp.get(fold.training[fold.training.length - 1]!.timestamp);
    if (firstTestIndex === undefined || trainingEndIndex === undefined ||
        fold.index !== foldPosition || fold.training.length !== firstTestIndex ||
        trainingEndIndex !== firstTestIndex - 1 ||
        fold.trainingStart !== bars[0]!.timestamp ||
        fold.trainingEnd !== fold.training[fold.training.length - 1]!.timestamp ||
        fold.testingStart !== fold.testing[0]!.timestamp ||
        fold.testingEnd !== fold.testing[fold.testing.length - 1]!.timestamp) {
      throw new Error("Fold boundaries must match an expanding source-history prefix with training immediately before testing");
    }
    for (let offset = 0; offset < fold.training.length; offset += 1) {
      if (fold.training[offset]!.timestamp !== bars[offset]!.timestamp) {
        throw new Error("Fold training data must be the exact source-history prefix");
      }
    }

    for (let offset = 0; offset < fold.testing.length; offset += 1) {
      const bar = fold.testing[offset]!;
      const index = indexByTimestamp.get(bar.timestamp);
      if (index === undefined || index !== firstTestIndex + offset ||
          bars[index]!.timestamp !== bar.timestamp) {
        throw new Error("Fold testing bars must be a contiguous slice of the source history");
      }
      if (seenTestIndices.has(index)) {
        throw new Error("Walk-forward test windows must not overlap");
      }
      seenTestIndices.add(index);
      testIntervals += 1;

      const regime = assessments[index]!.regime;
      if (regime === "insufficient_data") {
        excludedInsufficientRegimeIntervals += 1;
        continue;
      }

      const previousBar = bars[index - 1]!;
      const lpPnlUsd = principalMark(bar) - principalMark(previousBar) +
        bar.intervalVolumeUsd * bar.feeRate * (initialCapitalUsd / bar.tvlUsd) +
        bar.rewardUsd - bar.costsUsd;
      const hodlPnlUsd = bar.hodlValueUsd - previousBar.hodlValueUsd;
      const outperformanceUsd = lpPnlUsd - hodlPnlUsd;
      let group = byRegime.get(regime);
      if (!group) {
        group = {
          intervals: 0,
          folds: new Set<number>(),
          lpPnlUsd: 0,
          hodlPnlUsd: 0,
          outperformanceUsd: 0,
          positiveLpIntervals: 0,
        };
        byRegime.set(regime, group);
      }
      group.intervals += 1;
      group.folds.add(foldPosition);
      group.lpPnlUsd += lpPnlUsd;
      group.hodlPnlUsd += hodlPnlUsd;
      group.outperformanceUsd += outperformanceUsd;
      if (lpPnlUsd > 0) group.positiveLpIntervals += 1;

      evaluatedIntervals += 1;
      totalLpPnlUsd += lpPnlUsd;
      totalHodlPnlUsd += hodlPnlUsd;
      totalOutperformanceUsd += outperformanceUsd;
    }
  }

  const byRegimeReport = [...byRegime.entries()].map(([regime, group]) => ({
    regime,
    intervals: group.intervals,
    folds: group.folds.size,
    lpPnlUsd: group.lpPnlUsd,
    hodlPnlUsd: group.hodlPnlUsd,
    outperformanceUsd: group.outperformanceUsd,
    positiveLpIntervalRatePct: group.positiveLpIntervals / group.intervals * 100,
    averageOutperformancePerIntervalUsd: group.outperformanceUsd / group.intervals,
  }));

  return {
    status: evaluatedIntervals > 0 ? "ready" : "insufficient_regime_history",
    foldsEvaluated: folds.length,
    testIntervals,
    evaluatedIntervals,
    excludedInsufficientRegimeIntervals,
    totalLpPnlUsd,
    totalHodlPnlUsd,
    totalOutperformanceUsd,
    byRegime: byRegimeReport,
  };
}
