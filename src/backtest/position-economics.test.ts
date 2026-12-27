import test from "node:test";
import assert from "node:assert/strict";
import { backtestConstantProduct } from "./constant-product.js";
import { summarizePositionEconomics } from "./position-economics.js";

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

test("reports complete LP cash economics with separate entry, operating and exit costs", () => {
  const backtest = backtestConstantProduct(1_000, [bar], 0.2);
  const report = summarizePositionEconomics(backtest, 2);
  assert.equal(report.totalCashOutlayUsd, 1_002);
  assert.equal(report.entryCostUsd, 2);
  assert.equal(report.operatingCostsUsd, 0.1);
  assert.equal(report.exitCostUsd, 0.2);
  assert.ok(Math.abs(report.totalCostsUsd - 2.3) < 1e-10);
  assert.ok(Math.abs(report.finalLpProceedsUsd - 803.7) < 1e-10);
  assert.ok(Math.abs(report.netLpPnlUsd - (-198.3)) < 1e-10);
  assert.ok(Math.abs(report.netLpReturnPercent - (-19.79041916167665)) < 1e-10);
  assert.ok(Math.abs(report.hodlNetPnlUsd - (-2)) < 1e-10);
  assert.ok(Math.abs(report.lpOutperformanceVsHodlUsd - (-196.3)) < 1e-10);
});

test("zero entry friction preserves the existing backtest capital denominator", () => {
  const backtest = backtestConstantProduct(1_000, [bar]);
  const report = summarizePositionEconomics(backtest, 0);
  assert.equal(report.totalCashOutlayUsd, 1_000);
  assert.equal(report.netLpPnlUsd, backtest.finalLpValueUsd - 1_000);
  assert.ok(Math.abs(report.netLpReturnPercent - backtest.lpReturnPercent) < 1e-12);
});

test("rejects negative entry costs and inconsistent backtest cost breakdown", () => {
  const backtest = backtestConstantProduct(1_000, [bar], 0.2);
  assert.throws(() => summarizePositionEconomics(backtest, -1), /entryCostUsd/);
  assert.throws(() => summarizePositionEconomics({
    ...backtest, costsUsd: backtest.costsUsd + 1,
  }, 0), /inconsistent/);
});

test("rejects non-finite summary arithmetic", () => {
  const backtest = backtestConstantProduct(1_000, [bar]);
  assert.throws(() => summarizePositionEconomics({
    ...backtest,
    initialCapitalUsd: Number.MAX_VALUE,
    finalLpValueUsd: Number.MAX_VALUE,
    finalHodlValueUsd: Number.MAX_VALUE,
    finalIlPercentVsHodl: 0,
    lpReturnPercent: 0,
    hodlReturnPercent: 0,
    outperformanceUsd: 0,
    feesEarnedUsd: 0,
    rewardsEarnedUsd: 0,
    operatingCostsUsd: 0,
    exitCostUsd: 0,
    costsUsd: 0,
  }, Number.MAX_VALUE), /overflowed/);
});


test("rejects tampered backtest final-value arithmetic", () => {
  const backtest = backtestConstantProduct(1_000, [bar], 0.2);
  assert.throws(() => summarizePositionEconomics({
    ...backtest, finalLpValueUsd: backtest.finalLpValueUsd + 1,
  }, 0), /arithmetic is inconsistent/);
});
