import test from "node:test";
import assert from "node:assert/strict";
import { compareConstantProductFeeShareModes } from "./fee-share-sensitivity.js";
import type { ConstantProductBar } from "./constant-product.js";

const bar = (timestamp: string, hodlValueUsd = 1_000): ConstantProductBar => ({
  timestamp,
  relativePriceRatio: 1,
  hodlValueUsd,
  intervalVolumeUsd: 10_000,
  tvlUsd: 10_000,
  feeRate: 0.003,
  rewardUsd: 0,
  costsUsd: 0,
});

test("compares both fee-share assumptions using canonical backtests", () => {
  const report = compareConstantProductFeeShareModes(1_000, [
    bar("2026-01-01T00:00:00.000Z"),
    bar("2026-01-01T01:00:00.000Z", 2_000),
  ]);
  assert.equal(report.fixed.feeShareMode, "fixed_initial_capital");
  assert.equal(report.dynamic.feeShareMode, "dynamic_marked_equity");
  assert.equal(report.fixed.feesEarnedUsd, 6);
  assert.ok(report.dynamic.feesEarnedUsd > report.fixed.feesEarnedUsd);
  assert.ok(report.delta.feesEarnedUsd > 0);
  assert.ok(report.delta.finalLpValueUsd > 0);
  assert.ok(report.terminalValueSensitivityPercent > 0);
});

test("neutral market path produces zero terminal fee-share sensitivity", () => {
  const report = compareConstantProductFeeShareModes(1_000, [
    { ...bar("2026-01-01T00:00:00.000Z"), intervalVolumeUsd: 0 },
    { ...bar("2026-01-01T01:00:00.000Z"), intervalVolumeUsd: 0 },
  ]);
  assert.equal(report.delta.finalLpValueUsd, 0);
  assert.equal(report.delta.lpReturnPercentagePoints, 0);
  assert.equal(report.delta.feesEarnedUsd, 0);
  assert.equal(report.terminalValueSensitivityPercent, 0);
});

test("dynamic allocation cap failure blocks the comparison instead of hiding one mode", () => {
  assert.throws(() => compareConstantProductFeeShareModes(1_000, [
    { ...bar("2026-01-01T00:00:00.000Z", 2_000), intervalVolumeUsd: 0, feeRate: 0 },
    { ...bar("2026-01-01T01:00:00.000Z", 2_000), tvlUsd: 1_000 },
  ]), /cannot exceed interval pool TVL/);
});
