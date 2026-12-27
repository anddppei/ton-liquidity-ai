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


test("reports marked-equity drawdown and interval risk, including terminal exit cost", () => {
  const result = backtestConstantProduct(1_000, [bar], 0.2);
  assert.ok(Math.abs(result.maxDrawdownUsd - 196.3) < 1e-9);
  assert.ok(Math.abs(result.maxDrawdownPercent - 19.63) < 1e-9);
  assert.ok(Math.abs(result.worstIntervalPnlUsd - (-196.1)) < 1e-9);
  assert.equal(result.positiveIntervalRate, 0);
  assert.ok(Math.abs(result.costsUsd - 0.3) < 1e-9);
});

test("drawdown uses the full chronological marked-equity path rather than only final return", () => {
  const result = backtestConstantProduct(1_000, [
    { ...bar, timestamp: "2026-01-01T00:00:00.000Z", relativePriceRatio: 1,
      hodlValueUsd: 1_000, intervalVolumeUsd: 0, rewardUsd: 0, costsUsd: 0 },
    bar,
    { ...bar, timestamp: "2026-01-03T00:00:00.000Z", relativePriceRatio: 1,
      hodlValueUsd: 1_000, intervalVolumeUsd: 0, rewardUsd: 0, costsUsd: 0 },
  ]);
  assert.ok(result.maxDrawdownUsd > 196);
  assert.ok(result.maxDrawdownPercent > 19);
  assert.ok(result.positiveIntervalRate > 0);
  assert.ok(result.worstIntervalPnlUsd < 0);
});

test("rejects arithmetic overflow instead of returning infinite risk or PnL", () => {
  assert.throws(() => backtestConstantProduct(1e308, [{
    ...bar, hodlValueUsd: 1e308, intervalVolumeUsd: 1e308, tvlUsd: 1e308,
    feeRate: 0.1, rewardUsd: 1e308, costsUsd: 0,
  }]), /overflowed/);
});


test("dynamic marked-equity fee share compounds only from prior interval equity", () => {
  const history = [
    { ...bar, timestamp: "2026-01-01T00:00:00.000Z", relativePriceRatio: 1,
      hodlValueUsd: 1_000, intervalVolumeUsd: 10_000, tvlUsd: 10_000,
      feeRate: 0.003, rewardUsd: 0, costsUsd: 0 },
    { ...bar, timestamp: "2026-01-01T01:00:00.000Z", relativePriceRatio: 1,
      hodlValueUsd: 2_000, intervalVolumeUsd: 10_000, tvlUsd: 10_000,
      feeRate: 0.003, rewardUsd: 0, costsUsd: 0 },
  ];
  const fixed = backtestConstantProduct(1_000, history);
  const dynamic = backtestConstantProduct(1_000, history, 0, {
    feeShareMode: "dynamic_marked_equity",
  });
  assert.equal(fixed.feeShareMode, "fixed_initial_capital");
  assert.equal(dynamic.feeShareMode, "dynamic_marked_equity");
  assert.equal(fixed.feesEarnedUsd, 6);
  assert.ok(Math.abs(dynamic.feesEarnedUsd - 6.009) < 1e-12);
  assert.ok(dynamic.finalLpValueUsd > fixed.finalLpValueUsd);
});

test("dynamic fee share blocks when marked position exceeds pool TVL", () => {
  const history = [
    { ...bar, timestamp: "2026-01-01T00:00:00.000Z", relativePriceRatio: 1,
      hodlValueUsd: 2_000, intervalVolumeUsd: 0, tvlUsd: 10_000,
      feeRate: 0, rewardUsd: 0, costsUsd: 0 },
    { ...bar, timestamp: "2026-01-01T01:00:00.000Z", relativePriceRatio: 1,
      hodlValueUsd: 2_000, intervalVolumeUsd: 10_000, tvlUsd: 1_000,
      feeRate: 0.003, rewardUsd: 0, costsUsd: 0 },
  ];
  assert.throws(() => backtestConstantProduct(1_000, history, 0, {
    feeShareMode: "dynamic_marked_equity",
  }), /cannot exceed interval pool TVL/);
});
