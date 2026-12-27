import test from "node:test";
import assert from "node:assert/strict";
import { stressTestConstantProduct, type ConstantProductStressScenario } from "./stress-test.js";

const bar = {
  timestamp: "2026-01-02T00:00:00.000Z",
  relativePriceRatio: 4,
  hodlValueUsd: 1_000,
  intervalVolumeUsd: 100_000,
  tvlUsd: 100_000,
  feeRate: 0.003,
  rewardUsd: 1,
  costsUsd: 0.1,
};

const neutral: ConstantProductStressScenario = {
  name: "neutral",
  relativePriceRatioMultiplier: 1,
  hodlValueMultiplier: 1,
  tvlMultiplier: 1,
  volumeMultiplier: 1,
  feeRateMultiplier: 1,
  additionalExitCostUsd: 0,
};

test("neutral stress scenario reproduces baseline without mutating source bars", () => {
  const source = [{ ...bar }];
  const before = structuredClone(source);
  const result = stressTestConstantProduct(1_000, source, neutral);
  assert.deepEqual(source, before);
  assert.deepEqual(result.stressed, result.baseline);
  assert.equal(result.delta.lpValueUsd, 0);
  assert.equal(result.delta.feesEarnedUsd, 0);
  assert.equal(result.delta.totalCostsUsd, 0);
  assert.equal(result.delta.maxDrawdownUsd, 0);
  assert.equal(result.delta.maxDrawdownPercentagePoints, 0);
  assert.equal(result.delta.worstIntervalPnlUsd, 0);
  assert.equal(result.delta.positiveIntervalRatePercentagePoints, 0);
});

test("stress scenario applies explicit price, HODL, TVL, volume, fee and exit shocks", () => {
  const result = stressTestConstantProduct(1_000, [bar], {
    name: "liquidity-and-volume-shock",
    relativePriceRatioMultiplier: 2,
    hodlValueMultiplier: 0.8,
    tvlMultiplier: 0.5,
    volumeMultiplier: 0.25,
    feeRateMultiplier: 2,
    additionalExitCostUsd: 10,
  });
  assert.equal(result.stressed.finalHodlValueUsd, 800);
  assert.equal(result.stressed.feesEarnedUsd, 3);
  assert.equal(result.stressed.costsUsd, 10.1);
  assert.ok(result.stressed.finalIlPercentVsHodl > result.baseline.finalIlPercentVsHodl);
  assert.equal(result.delta.hodlValueUsd, -200);
  assert.equal(result.delta.totalCostsUsd, 10);
});

test("stress scenario rejects empty names and invalid factors", () => {
  assert.throws(() => stressTestConstantProduct(1_000, [bar], { ...neutral, name: " " }), /name/);
  assert.throws(() => stressTestConstantProduct(1_000, [bar], { ...neutral, relativePriceRatioMultiplier: 0 }), /relativePriceRatioMultiplier/);
  assert.throws(() => stressTestConstantProduct(1_000, [bar], { ...neutral, hodlValueMultiplier: Number.NaN }), /hodlValueMultiplier/);
  assert.throws(() => stressTestConstantProduct(1_000, [bar], { ...neutral, tvlMultiplier: -1 }), /tvlMultiplier/);
  assert.throws(() => stressTestConstantProduct(1_000, [bar], { ...neutral, volumeMultiplier: -1 }), /volumeMultiplier/);
  assert.throws(() => stressTestConstantProduct(1_000, [bar], { ...neutral, feeRateMultiplier: Number.POSITIVE_INFINITY }), /feeRateMultiplier/);
  assert.throws(() => stressTestConstantProduct(1_000, [bar], { ...neutral, additionalExitCostUsd: -1 }), /additionalExitCostUsd/);
});

test("stress scenario fails closed when shocked TVL cannot support the paper allocation", () => {
  assert.throws(
    () => stressTestConstantProduct(1_000, [bar], { ...neutral, tvlMultiplier: 0.005 }),
    /cannot exceed pool TVL/,
  );
});

test("stress scenario fails closed when shocked LP fee exceeds validated bounds", () => {
  assert.throws(
    () => stressTestConstantProduct(1_000, [bar], { ...neutral, feeRateMultiplier: 100 }),
    /feeRate/,
  );
});

test("stress scenario rejects invalid baseline history", () => {
  assert.throws(
    () => stressTestConstantProduct(1_000, [{ ...bar, intervalVolumeUsd: -1 }], neutral),
    /intervalVolumeUsd/,
  );
});


test("stress report compares drawdown and interval-quality metrics", () => {
  const result = stressTestConstantProduct(1_000, [
    { ...bar, timestamp: "2026-01-01T00:00:00.000Z", relativePriceRatio: 1,
      hodlValueUsd: 1_000, intervalVolumeUsd: 0, rewardUsd: 0, costsUsd: 0 },
    bar,
    { ...bar, timestamp: "2026-01-03T00:00:00.000Z", relativePriceRatio: 1,
      hodlValueUsd: 1_000, intervalVolumeUsd: 0, rewardUsd: 0, costsUsd: 0 },
  ], {
    ...neutral,
    name: "drawdown-shock",
    relativePriceRatioMultiplier: 1.5,
    hodlValueMultiplier: 0.9,
  });
  assert.notEqual(result.delta.maxDrawdownUsd, 0);
  assert.notEqual(result.delta.maxDrawdownPercentagePoints, 0);
  assert.ok(Number.isFinite(result.delta.worstIntervalPnlUsd));
  assert.ok(Number.isFinite(result.delta.positiveIntervalRatePercentagePoints));
});
