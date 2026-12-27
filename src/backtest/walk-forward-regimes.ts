import { constantProductIlPercent } from "../engine/yield.js";
import { inspectConstantProductHistory } from "./data-quality.js";
import type { ConstantProductBar } from "./constant-product.js";
import { calculateConstantProductIntervalFees, type FeeShareMode } from "./fee-allocation.js";
import type { MarketRegimeAssessment } from "./market-regime.js";
import type { WalkForwardFold } from "./walk-forward.js";

export type EvaluatedMarketRegime = Exclude<MarketRegimeAssessment["regime"], "insufficient_data">;
export type RegimeSampleStatus = "sufficient" | "insufficient";

export interface WalkForwardRegimeOptions {
  /** Minimum unique out-of-sample intervals required to describe a regime. */
  minimumIntervalsPerRegime?: number;
  /** Minimum distinct test folds required to describe a regime. */
  minimumFoldsPerRegime?: number;
  /** Must match the fee-share assumption used in the corresponding backtest. */
  feeShareMode?: FeeShareMode;
}

export interface RegimePerformance {
  regime: EvaluatedMarketRegime;
  sampleStatus: RegimeSampleStatus;
  minimumIntervalsRequired: number;
  minimumFoldsRequired: number;
  intervals: number;
  folds: number;
  positiveFolds: number;
  lpPnlUsd: number;
  hodlPnlUsd: number;
  outperformanceUsd: number;
  positiveLpIntervalRatePct: number;
  averageOutperformancePerIntervalUsd: number;
  foldPnlStdDevUsd: number;
  worstFoldMaxDrawdownUsd: number;
}

export interface FoldRegimePerformance {
  regime: EvaluatedMarketRegime;
  intervals: number;
  lpPnlUsd: number;
  hodlPnlUsd: number;
  outperformanceUsd: number;
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
}

export interface WalkForwardFoldPerformance {
  foldIndex: number;
  testIntervals: number;
  evaluatedRegimeIntervals: number;
  excludedInsufficientRegimeIntervals: number;
  lpPnlUsd: number;
  hodlPnlUsd: number;
  outperformanceUsd: number;
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  lpIntervalPnlStdDevUsd: number;
  positiveLpIntervalRatePct: number;
  byRegime: FoldRegimePerformance[];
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
  byFold: WalkForwardFoldPerformance[];
}

interface MutableRegimePerformance {
  intervals: number;
  folds: Map<number, number>;
  lpPnlUsd: number;
  hodlPnlUsd: number;
  outperformanceUsd: number;
  positiveLpIntervals: number;
  positiveFolds: number;
  foldPnl: number[];
  worstFoldMaxDrawdownUsd: number;
}

interface IntervalPnl {
  lp: number;
  hodl: number;
  outperformance: number;
}

interface EquityRisk {
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  pnlStdDevUsd: number;
  positiveIntervalRatePct: number;
}

function principalMark(bar: ConstantProductBar): number {
  const ilPercent = constantProductIlPercent(bar.relativePriceRatio);
  return bar.hodlValueUsd * (1 - ilPercent / 100);
}

function standardDeviation(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function equityRisk(pnls: readonly number[], initialCapitalUsd: number): EquityRisk {
  let equity = initialCapitalUsd;
  let peak = initialCapitalUsd;
  let maxDrawdownUsd = 0;
  let maxDrawdownPct = 0;
  let positiveIntervals = 0;
  for (const pnl of pnls) {
    equity += pnl;
    if (equity > peak) peak = equity;
    const drawdownUsd = peak - equity;
    const drawdownPct = peak > 0 ? drawdownUsd / peak * 100 : 0;
    maxDrawdownUsd = Math.max(maxDrawdownUsd, drawdownUsd);
    maxDrawdownPct = Math.max(maxDrawdownPct, drawdownPct);
    if (pnl > 0) positiveIntervals += 1;
  }
  return {
    maxDrawdownUsd,
    maxDrawdownPct,
    pnlStdDevUsd: standardDeviation(pnls),
    positiveIntervalRatePct: pnls.length > 0 ? positiveIntervals / pnls.length * 100 : 0,
  };
}

/**
 * Attributes out-of-sample interval PnL to the regime observed at the end of
 * each test interval. Fold risk is measured on the sequential LP equity path.
 * Regime-conditional drawdown uses only intervals assigned to that regime.
 *
 * This is a diagnostic PnL attribution for the simplified 50/50 CP model,
 * not a compounded portfolio simulation, forecast, or trade signal.
 */
export function evaluateWalkForwardByRegime(
  bars: readonly ConstantProductBar[],
  assessments: readonly MarketRegimeAssessment[],
  folds: readonly WalkForwardFold<ConstantProductBar>[],
  initialCapitalUsd: number,
  options: WalkForwardRegimeOptions = {},
): WalkForwardRegimeReport {
  if (bars.length !== assessments.length) {
    throw new Error("Every historical bar must have exactly one regime assessment");
  }
  if (!Number.isFinite(initialCapitalUsd) || initialCapitalUsd <= 0) {
    throw new Error("initialCapitalUsd must be finite and greater than zero");
  }
  const minimumIntervalsPerRegime = options.minimumIntervalsPerRegime ?? 30;
  const minimumFoldsPerRegime = options.minimumFoldsPerRegime ?? 3;
  for (const [name, value] of [
    ["minimumIntervalsPerRegime", minimumIntervalsPerRegime],
    ["minimumFoldsPerRegime", minimumFoldsPerRegime],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new RangeError(`${name} must be a positive safe integer`);
    }
  }

  const quality = inspectConstantProductHistory(bars, initialCapitalUsd);
  if (quality.status === "blocked") {
    throw new Error(`Historical data quality check failed: ${quality.issues
      .filter((issue) => issue.severity === "error")
      .map((issue) => issue.message)
      .join("; ")}`);
  }

  const feeShareMode = options.feeShareMode ?? "fixed_initial_capital";
  const intervalFeesByBar = calculateConstantProductIntervalFees(initialCapitalUsd, bars, feeShareMode);
  const indexByTimestamp = new Map<string, number>();
  bars.forEach((bar, index) => indexByTimestamp.set(bar.timestamp, index));
  for (let index = 0; index < assessments.length; index += 1) {
    if (assessments[index]!.timestamp !== bars[index]!.timestamp) {
      throw new Error(`Regime assessment timestamp mismatch at index ${index}`);
    }
  }

  const seenTestIndices = new Set<number>();
  const byRegime = new Map<EvaluatedMarketRegime, MutableRegimePerformance>();
  const byFold: WalkForwardFoldPerformance[] = [];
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

    const foldLpPnls: number[] = [];
    const foldRegimes = new Map<EvaluatedMarketRegime, {
      pnls: IntervalPnl[];
      indices: number[];
    }>();
    let foldExcluded = 0;

    for (let offset = 0; offset < fold.testing.length; offset += 1) {
      const foldBar = fold.testing[offset]!;
      const index = indexByTimestamp.get(foldBar.timestamp);
      if (index === undefined || index !== firstTestIndex + offset ||
          bars[index]!.timestamp !== foldBar.timestamp) {
        throw new Error("Fold testing bars must be a contiguous slice of the source history");
      }
      const bar = bars[index]!;
      if (seenTestIndices.has(index)) {
        throw new Error("Walk-forward test windows must not overlap");
      }
      seenTestIndices.add(index);
      testIntervals += 1;

      const previousBar = bars[index - 1]!;
      const intervalPnl: IntervalPnl = {
        lp: principalMark(bar) - principalMark(previousBar) +
          intervalFeesByBar[index]! +
          bar.rewardUsd - bar.costsUsd,
        hodl: bar.hodlValueUsd - previousBar.hodlValueUsd,
        outperformance: 0,
      };
      intervalPnl.outperformance = intervalPnl.lp - intervalPnl.hodl;
      foldLpPnls.push(intervalPnl.lp);
      totalLpPnlUsd += intervalPnl.lp;
      totalHodlPnlUsd += intervalPnl.hodl;
      totalOutperformanceUsd += intervalPnl.outperformance;

      const regime = assessments[index]!.regime;
      if (regime === "insufficient_data") {
        foldExcluded += 1;
        excludedInsufficientRegimeIntervals += 1;
        continue;
      }

      let regimeFold = foldRegimes.get(regime);
      if (!regimeFold) {
        regimeFold = { pnls: [], indices: [] };
        foldRegimes.set(regime, regimeFold);
      }
      regimeFold.pnls.push(intervalPnl);
      regimeFold.indices.push(index);

      let group = byRegime.get(regime);
      if (!group) {
        group = {
          intervals: 0,
          folds: new Map<number, number>(),
          lpPnlUsd: 0,
          hodlPnlUsd: 0,
          outperformanceUsd: 0,
          positiveLpIntervals: 0,
          positiveFolds: 0,
          foldPnl: [],
          worstFoldMaxDrawdownUsd: 0,
        };
        byRegime.set(regime, group);
      }
      group.intervals += 1;
      group.folds.set(foldPosition, (group.folds.get(foldPosition) ?? 0) + intervalPnl.lp);
      group.lpPnlUsd += intervalPnl.lp;
      group.hodlPnlUsd += intervalPnl.hodl;
      group.outperformanceUsd += intervalPnl.outperformance;
      if (intervalPnl.lp > 0) group.positiveLpIntervals += 1;
      evaluatedIntervals += 1;
    }

    const overallRisk = equityRisk(foldLpPnls, initialCapitalUsd);
    const foldRegimeReport: FoldRegimePerformance[] = [];
    for (const [regime, values] of foldRegimes) {
      const lpPnlUsd = values.pnls.reduce((sum, item) => sum + item.lp, 0);
      const hodlPnlUsd = values.pnls.reduce((sum, item) => sum + item.hodl, 0);
      const risk = equityRisk(values.pnls.map((item) => item.lp), initialCapitalUsd);
      foldRegimeReport.push({
        regime,
        intervals: values.pnls.length,
        lpPnlUsd,
        hodlPnlUsd,
        outperformanceUsd: lpPnlUsd - hodlPnlUsd,
        maxDrawdownUsd: risk.maxDrawdownUsd,
        maxDrawdownPct: risk.maxDrawdownPct,
      });
      const group = byRegime.get(regime)!;
      group.foldPnl.push(lpPnlUsd);
      group.positiveFolds += lpPnlUsd > 0 ? 1 : 0;
      group.worstFoldMaxDrawdownUsd = Math.max(group.worstFoldMaxDrawdownUsd, risk.maxDrawdownUsd);
    }

    byFold.push({
      foldIndex: foldPosition,
      testIntervals: fold.testing.length,
      evaluatedRegimeIntervals: fold.testing.length - foldExcluded,
      excludedInsufficientRegimeIntervals: foldExcluded,
      lpPnlUsd: foldLpPnls.reduce((sum, pnl) => sum + pnl, 0),
      hodlPnlUsd: fold.testing.reduce((sum, _bar, offset) =>
        sum + bars[firstTestIndex + offset]!.hodlValueUsd - bars[firstTestIndex + offset - 1]!.hodlValueUsd, 0),
      outperformanceUsd: foldLpPnls.reduce((sum, pnl, offset) =>
        sum + pnl - (bars[firstTestIndex + offset]!.hodlValueUsd - bars[firstTestIndex + offset - 1]!.hodlValueUsd), 0),
      maxDrawdownUsd: overallRisk.maxDrawdownUsd,
      maxDrawdownPct: overallRisk.maxDrawdownPct,
      lpIntervalPnlStdDevUsd: overallRisk.pnlStdDevUsd,
      positiveLpIntervalRatePct: overallRisk.positiveIntervalRatePct,
      byRegime: foldRegimeReport,
    });
  }

  const byRegimeReport = [...byRegime.entries()].map(([regime, group]) => {
    const foldsCount = group.folds.size;
    return {
      regime,
      sampleStatus: group.intervals >= minimumIntervalsPerRegime && foldsCount >= minimumFoldsPerRegime
        ? "sufficient" as const : "insufficient" as const,
      minimumIntervalsRequired: minimumIntervalsPerRegime,
      minimumFoldsRequired: minimumFoldsPerRegime,
      intervals: group.intervals,
      folds: foldsCount,
      positiveFolds: group.positiveFolds,
      lpPnlUsd: group.lpPnlUsd,
      hodlPnlUsd: group.hodlPnlUsd,
      outperformanceUsd: group.outperformanceUsd,
      positiveLpIntervalRatePct: group.positiveLpIntervals / group.intervals * 100,
      averageOutperformancePerIntervalUsd: group.outperformanceUsd / group.intervals,
      foldPnlStdDevUsd: standardDeviation(group.foldPnl),
      worstFoldMaxDrawdownUsd: group.worstFoldMaxDrawdownUsd,
    };
  });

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
    byFold,
  };
}
