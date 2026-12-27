import test from "node:test";
import assert from "node:assert/strict";
import { analyzeConstantProductCapitalSensitivity } from "./capital-sensitivity.js";

const bar = {
  timestamp: "2026-01-02T00:00:00.000Z",
  relativePriceRatio: 1,
  hodlValueUsd: 1_000,
  intervalVolumeUsd: 10_000,
  tvlUsd: 10_000,
  feeRate: 0.003,
  rewardUsd: 0,
  costsUsd: 0,
};

test("capital sensitivity keeps valid sizes and blocks sizes above interval TVL", () => {
  const report = analyzeConstantProductCapitalSensitivity([bar], [100, 1_000, 20_000]);
  assert.equal(report.status, "partially_blocked");
  assert.equal(report.readyScenarios, 2);
  assert.equal(report.blockedScenarios, 1);
  assert.equal(report.scenarios[0]!.status, "ready");
  assert.equal(report.scenarios[0]!.allocationAtMinimumTvlPercent, 1);
  assert.equal(report.scenarios[0]!.allocationAtMaximumTvlPercent, 1);
  assert.equal(report.scenarios[2]!.status, "blocked");
  assert.match(report.scenarios[2]!.blockingReason!, /configured TVL share limit|cannot exceed pool TVL/);
  assert.equal(report.scenarios[2]!.result, null);
});

test("capital sensitivity uses the lowest and highest TVL across the complete history", () => {
  const report = analyzeConstantProductCapitalSensitivity([
    { ...bar, timestamp: "2026-01-01T00:00:00.000Z", tvlUsd: 20_000 },
    { ...bar, timestamp: "2026-01-02T00:00:00.000Z", tvlUsd: 10_000 },
  ], [1_000]);
  assert.equal(report.scenarios[0]!.allocationAtMinimumTvlPercent, 10);
  assert.equal(report.scenarios[0]!.allocationAtMaximumTvlPercent, 5);
});

test("capital sensitivity blocks every size when the shared history is invalid", () => {
  const report = analyzeConstantProductCapitalSensitivity(
    [{ ...bar, tvlUsd: 0 }],
    [100, 200],
  );
  assert.equal(report.status, "blocked");
  assert.equal(report.blockedScenarios, 2);
  assert.ok(report.scenarios.every((scenario) => scenario.result === null));
  assert.ok(report.scenarios.every((scenario) =>
    scenario.allocationAtMinimumTvlPercent === null &&
    scenario.allocationAtMaximumTvlPercent === null
  ));
});

test("capital levels must be positive, strictly increasing and unique", () => {
  assert.throws(() => analyzeConstantProductCapitalSensitivity([bar], [100, 100]), /strictly increasing/);
  assert.throws(() => analyzeConstantProductCapitalSensitivity([bar], [100, 0]), /greater than zero/);
  assert.throws(() => analyzeConstantProductCapitalSensitivity([bar], []), /At least one capital/);
});

test("capital sensitivity rejects empty history and invalid exit costs", () => {
  assert.throws(() => analyzeConstantProductCapitalSensitivity([], [100]), /historical bar/);
  assert.throws(() => analyzeConstantProductCapitalSensitivity([bar], [100], -1), /non-negative/);
});

test("configurable TVL share policy blocks sizes above the conservative ceiling", () => {
  const report = analyzeConstantProductCapitalSensitivity(
    [
      { ...bar, timestamp: "2026-01-01T00:00:00.000Z", tvlUsd: 20_000 },
      { ...bar, timestamp: "2026-01-02T00:00:00.000Z", tvlUsd: 10_000 },
    ],
    [400, 600, 1_000],
    0,
    { maxTvlShareFraction: 0.05 },
  );
  assert.equal(report.status, "partially_blocked");
  assert.equal(report.maxTvlShareFraction, 0.05);
  assert.equal(report.maxAllowedCapitalUsd, 500);
  assert.deepEqual(report.scenarios.map((scenario) => scenario.status), ["ready", "blocked", "blocked"]);
  assert.match(report.scenarios[1]!.blockingReason!, /configured TVL share limit/);
});

test("TVL share policy must be within (0, 1]", () => {
  assert.throws(() => analyzeConstantProductCapitalSensitivity([bar], [100], 0, {
    maxTvlShareFraction: 0,
  }), /maxTvlShareFraction/);
  assert.throws(() => analyzeConstantProductCapitalSensitivity([bar], [100], 0, {
    maxTvlShareFraction: 1.1,
  }), /maxTvlShareFraction/);
});
