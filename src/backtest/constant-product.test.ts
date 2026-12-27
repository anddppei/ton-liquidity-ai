import test from "node:test";
import assert from "node:assert/strict";
import { backtestConstantProduct } from "./constant-product.js";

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

test("backtest separates LP value from HODL and includes costs", () => {
  const result = backtestConstantProduct(1_000, [bar], 0.2);
  assert.ok(Math.abs(result.finalIlPercentVsHodl - 20) < 1e-10);
  assert.equal(result.feesEarnedUsd, 3);
  assert.equal(result.rewardsEarnedUsd, 1);
  assert.ok(Math.abs(result.costsUsd - 0.3) < 1e-10);
  assert.equal(Number(result.finalLpValueUsd.toFixed(2)), 803.7);
  assert.equal(Number(result.outperformanceUsd.toFixed(2)), -196.3);
});
test("backtest rejects rolling/invalid price ratio input", () => {
  assert.throws(() => backtestConstantProduct(1_000, [{ ...bar, relativePriceRatio: 0 }]), /relativePriceRatio/);
});
test("backtest rejects unordered history", () => {
  assert.throws(() => backtestConstantProduct(1_000, [bar, bar]), /strictly increasing/);
});
test("backtest rejects zero TVL", () => {
  assert.throws(() => backtestConstantProduct(1_000, [{ ...bar, tvlUsd: 0 }]), /tvlUsd/);
});
test("backtest rejects paper allocation larger than pool TVL", () => {
  assert.throws(() => backtestConstantProduct(200_000, [bar]), /cannot exceed pool TVL/);
});
