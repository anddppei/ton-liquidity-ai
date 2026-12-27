import test from "node:test";
import assert from "node:assert/strict";
import { evaluateWalkForwardByRegime } from "./walk-forward-regimes.js";
import { classifyMarketRegimes } from "./market-regime.js";
import { createWalkForwardFolds } from "./walk-forward.js";
import type { ConstantProductBar } from "./constant-product.js";
import type { MarketRegimeAssessment } from "./market-regime.js";

function bars(count: number): ConstantProductBar[] {
  return Array.from({ length: count }, (_, index) => ({
    timestamp: new Date(Date.UTC(2026, 0, 1, index)).toISOString(),
    relativePriceRatio: 1 + index * 0.01,
    hodlValueUsd: 1_000 + index * 10,
    intervalVolumeUsd: 10_000,
    tvlUsd: 100_000,
    feeRate: 0.002,
    rewardUsd: 0,
    costsUsd: 1,
  }));
}

function regimeAssessments(input: ConstantProductBar[]): MarketRegimeAssessment[] {
  return classifyMarketRegimes(input.map((bar) => ({
    timestamp: bar.timestamp,
    priceRatio: bar.relativePriceRatio,
    tvlUsd: bar.tvlUsd,
  })), { windowSize: 3, trendThreshold: 0.001 }).map((assessment) => assessment);
}

test("attributes only out-of-sample interval PnL to the contemporaneous regime", () => {
  const history = bars(7);
  const folds = createWalkForwardFolds(history, 3, 2);
  const assessments = regimeAssessments(history);
  const report = evaluateWalkForwardByRegime(history, assessments, folds, 1_000);
  assert.equal(report.status, "ready");
  assert.equal(report.foldsEvaluated, 2);
  assert.equal(report.testIntervals, 4);
  assert.equal(report.evaluatedIntervals, 4);
  assert.equal(report.excludedInsufficientRegimeIntervals, 0);
  assert.equal(report.byRegime.reduce((sum, item) => sum + item.intervals, 0), 4);
  assert.ok(report.totalLpPnlUsd > 0);
});

test("excludes intervals whose regime window is not yet populated", () => {
  const history = bars(5);
  const assessments = regimeAssessments(history);
  const folds = createWalkForwardFolds(history, 1, 2);
  const report = evaluateWalkForwardByRegime(history, assessments, folds, 1_000);
  assert.equal(report.testIntervals, 4);
  assert.equal(report.excludedInsufficientRegimeIntervals, 1);
  assert.equal(report.evaluatedIntervals, 3);
});

test("returns insufficient status when no test interval has a valid regime", () => {
  const history = bars(3);
  const assessments = regimeAssessments(history).map((assessment) => ({
    ...assessment, regime: "insufficient_data" as const,
  }));
  const folds = createWalkForwardFolds(history, 1, 1);
  const report = evaluateWalkForwardByRegime(history, assessments, folds, 1_000);
  assert.equal(report.status, "insufficient_regime_history");
  assert.equal(report.evaluatedIntervals, 0);
});

test("rejects overlapping test windows to prevent double counting", () => {
  const history = bars(7);
  const folds = createWalkForwardFolds(history, 2, 3, 1);
  assert.throws(() => evaluateWalkForwardByRegime(history, regimeAssessments(history), folds, 1_000), /must not overlap/);
});

test("rejects assessments that are misaligned with historical bars", () => {
  const history = bars(5);
  const assessments = regimeAssessments(history);
  assessments[2] = { ...assessments[2]!, timestamp: "2026-01-01T22:00:00.000Z" };
  const folds = createWalkForwardFolds(history, 2, 2);
  assert.throws(() => evaluateWalkForwardByRegime(history, assessments, folds, 1_000), /timestamp mismatch/);
});

test("rejects folds whose training and testing boundary does not match source history", () => {
  const history = bars(5);
  const folds = createWalkForwardFolds(history, 2, 2);
  const malformed = [{ ...folds[0]!, training: [history[0]!] }];
  assert.throws(() => evaluateWalkForwardByRegime(history, regimeAssessments(history), malformed, 1_000), /boundaries/);
});

test("rejects missing assessments and invalid historical data", () => {
  const history = bars(5);
  const folds = createWalkForwardFolds(history, 2, 2);
  assert.throws(() => evaluateWalkForwardByRegime(history, [], folds, 1_000), /exactly one/);
  const invalid = bars(5);
  invalid[2]!.tvlUsd = 0;
  assert.throws(() => evaluateWalkForwardByRegime(invalid, regimeAssessments(history), folds, 1_000), /data quality/i);
});

test("reports regime-specific LP versus HODL attribution", () => {
  const history = bars(5);
  const folds = createWalkForwardFolds(history, 2, 2);
  const assessments = regimeAssessments(history).map((assessment, index) =>
    index < 3 ? { ...assessment, regime: "rising" as const } : { ...assessment, regime: "falling" as const });
  const report = evaluateWalkForwardByRegime(history, assessments, folds, 1_000);
  assert.deepEqual(report.byRegime.map((item) => item.regime), ["rising", "falling"]);
  assert.ok(report.byRegime.every((item) => item.intervals > 0 && item.folds > 0));
});

test("reports per-fold drawdown, PnL dispersion and positive interval rate", () => {
  const history = bars(7);
  history[4] = { ...history[4]!, relativePriceRatio: 2, hodlValueUsd: 900 };
  history[5] = { ...history[5]!, relativePriceRatio: 2.1, hodlValueUsd: 910 };
  const folds = createWalkForwardFolds(history, 3, 2);
  const report = evaluateWalkForwardByRegime(history, regimeAssessments(history), folds, 1_000);
  assert.equal(report.byFold.length, 2);
  assert.ok(report.byFold[0]!.maxDrawdownUsd > 0);
  assert.ok(report.byFold[0]!.maxDrawdownPct > 0);
  assert.ok(report.byFold[0]!.lpIntervalPnlStdDevUsd > 0);
  assert.ok(report.byFold.every((fold) => fold.positiveLpIntervalRatePct >= 0 &&
    fold.positiveLpIntervalRatePct <= 100));
});

test("marks regimes insufficient until both interval and fold minimums are met", () => {
  const history = bars(7);
  const folds = createWalkForwardFolds(history, 3, 2);
  const assessments = regimeAssessments(history).map((assessment) => ({
    ...assessment, regime: "rising" as const,
  }));
  const insufficient = evaluateWalkForwardByRegime(history, assessments, folds, 1_000, {
    minimumIntervalsPerRegime: 5, minimumFoldsPerRegime: 2,
  });
  assert.equal(insufficient.byRegime[0]!.sampleStatus, "insufficient");
  const sufficient = evaluateWalkForwardByRegime(history, assessments, folds, 1_000, {
    minimumIntervalsPerRegime: 4, minimumFoldsPerRegime: 2,
  });
  assert.equal(sufficient.byRegime[0]!.sampleStatus, "sufficient");
});

test("rejects invalid minimum sample configuration", () => {
  const history = bars(5);
  const folds = createWalkForwardFolds(history, 2, 2);
  assert.throws(() => evaluateWalkForwardByRegime(
    history, regimeAssessments(history), folds, 1_000, { minimumIntervalsPerRegime: 0 },
  ), /minimumIntervalsPerRegime/);
  assert.throws(() => evaluateWalkForwardByRegime(
    history, regimeAssessments(history), folds, 1_000, { minimumFoldsPerRegime: 1.5 },
  ), /minimumFoldsPerRegime/);
});

test("uses source-history values rather than altered fold payloads", () => {
  const history = bars(5);
  const folds = createWalkForwardFolds(history, 2, 2);
  const tampered = folds.map((fold) => ({
    ...fold,
    testing: fold.testing.map((bar) => ({ ...bar, hodlValueUsd: 999_999 })),
  }));
  const report = evaluateWalkForwardByRegime(history, regimeAssessments(history), tampered, 1_000);
  assert.notEqual(report.totalHodlPnlUsd, 999_999);
  assert.equal(report.totalHodlPnlUsd, 20);
});


test("walk-forward regime evaluator uses the selected chronological fee-share mode", () => {
  const history = bars(7);
  const folds = createWalkForwardFolds(history, 3, 2);
  const assessments = regimeAssessments(history).map((assessment) => ({
    ...assessment, regime: "rising" as const,
  }));
  const fixed = evaluateWalkForwardByRegime(history, assessments, folds, 1_000);
  const dynamic = evaluateWalkForwardByRegime(history, assessments, folds, 1_000, {
    feeShareMode: "dynamic_marked_equity",
  });
  assert.notEqual(dynamic.totalLpPnlUsd, fixed.totalLpPnlUsd);
});
