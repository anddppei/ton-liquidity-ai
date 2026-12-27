import test from "node:test";
import assert from "node:assert/strict";
import type { PoolSnapshot } from "../domain/types.js";
import { estimateNetYield } from "./yield.js";
import { assessPool } from "./decision.js";
import { paperPnl, markToMarket } from "../paper/ledger.js";

const freshPool: PoolSnapshot = {
  poolId: "test-pool", dex: "stonfi", token0: "TON", token1: "USDT",
  tvlUsd: 100_000, volume24hUsd: 50_000, feeRate: 0.003,
  rewardApr: 2, volatility30d: 10, observedAt: new Date().toISOString(), source: "unit-test",
};

test("fee APR uses volume * fee * 365 / TVL", () => {
  const result = estimateNetYield(freshPool);
  assert.equal(Number(result.feeAprEstimate.toFixed(4)), 54.75);
});
test("invalid TVL is rejected", () => {
  assert.throws(() => estimateNetYield({ ...freshPool, tvlUsd: 0 }), /TVL/);
});
test("decision never enters on stale data", () => {
  const result = assessPool({ ...freshPool, observedAt: new Date(Date.now() - 60 * 60_000).toISOString() });
  assert.equal(result.signal, "NO_ACTION");
});
test("decision never enters when 30d volatility is missing", () => {
  const { volatility30d: _removed, ...withoutVolatility } = freshPool;
  const result = assessPool(withoutVolatility);
  assert.equal(result.signal, "NO_ACTION");
});
test("paper PnL includes fees/rewards and exit costs", () => {
  const p = markToMarket({
    id: "p1", poolId: "pool", openedAt: new Date().toISOString(), entryValueUsd: 100,
    currentValueUsd: 100, feesEarnedUsd: 0, rewardsEarnedUsd: 0, estimatedExitCostUsd: 0, status: "open",
  }, 95, 4, 2, 1);
  assert.equal(paperPnl(p), 0);
});
