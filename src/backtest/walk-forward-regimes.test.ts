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
  const history = bars(6);
  const folds = createWalkForwardFolds(history, 3, 2);
  const assessments = regimeAssessments(history);
  const report = evaluateWalkForwardByRegime(history, assessments, folds, 1_000);
  assert.equal(report.status, "ready");
  assert.equal(report.foldsEvaluated, 2);
  assert.equal(report.testIntervals, 3);
  assert.equal(report.evaluatedIntervals, 3);
  assert.equal(report.excludedInsufficientRegimeIntervals, 0);
  assert.equal(report.byRegime.reduce((sum, item) => sum + item.intervals, 0), 3);
  assert.ok(report.totalLpPnlUsd > 0);
});

test("excludes intervals whose regime window is not yet populated", () => {
  const history = bars(5);
  const assessments = regimeAssessments(history);
  const folds = createWalkForwardFolds(history, 1, 2);
  const report = evaluateWalkForwardByRegime(history, assessments, folds, 1_000);
  assert.equal(report.testIntervals, 4);
  assert.equal(report.excludedInsufficientRegimeIntervals, 2);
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
