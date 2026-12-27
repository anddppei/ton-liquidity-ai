import test from "node:test";
import assert from "node:assert/strict";
import { calculateConstantProductIntervalFees } from "./fee-allocation.js";
import type { ConstantProductBar } from "./constant-product.js";

const bar = (timestamp: string, hodlValueUsd = 1_000, tvlUsd = 10_000): ConstantProductBar => ({
  timestamp,
  relativePriceRatio: 1,
  hodlValueUsd,
  intervalVolumeUsd: 10_000,
  tvlUsd,
  feeRate: 0.003,
  rewardUsd: 0,
  costsUsd: 0,
});

test("fixed initial-capital mode preserves the legacy constant share", () => {
  const fees = calculateConstantProductIntervalFees(1_000, [
    bar("2026-01-01T00:00:00.000Z"),
    bar("2026-01-01T01:00:00.000Z", 2_000, 10_000),
  ]);
  assert.deepEqual(fees, [3, 3]);
});

test("dynamic mode uses prior interval marked equity, not the current bar mark", () => {
  const fees = calculateConstantProductIntervalFees(1_000, [
    bar("2026-01-01T00:00:00.000Z"),
    bar("2026-01-01T01:00:00.000Z", 2_000),
    bar("2026-01-01T02:00:00.000Z", 2_000),
  ], "dynamic_marked_equity");
  assert.equal(fees[0], 3);
  assert.ok(Math.abs(fees[1]! - 3.009) < 1e-12);
  assert.ok(Math.abs(fees[2]! - 6.018027) < 1e-12);
});

test("dynamic mode blocks a position share that grows beyond pool TVL", () => {
  assert.throws(() => calculateConstantProductIntervalFees(1_000, [
    bar("2026-01-01T00:00:00.000Z", 2_000),
    bar("2026-01-01T01:00:00.000Z", 2_000, 1_000),
  ], "dynamic_marked_equity"), /cannot exceed interval pool TVL/);
});

test("rejects unknown fee-share modes and invalid capital", () => {
  assert.throws(() => calculateConstantProductIntervalFees(0, [bar("2026-01-01T00:00:00.000Z")]), /initialCapitalUsd/);
  assert.throws(() => calculateConstantProductIntervalFees(1_000, [], "unknown" as never), /feeShareMode/);
});
