import test from "node:test";
import assert from "node:assert/strict";
import type { PoolSnapshot } from "../domain/types.js";
import { summarizeSnapshotFreshness } from "./freshness.js";

const makeSnapshot = (observedAt: string): PoolSnapshot => ({
  poolId: "pool", dex: "stonfi", poolCurve: "constant_product",
  token0: "TON", token1: "USDT", tvlUsd: 100_000, volume24hUsd: 25_000,
  feeRate: 0.002, observedAt, source: "https://api.ston.fi/v1/pools",
});
const now = Date.parse("2026-12-27T12:10:00.000Z");

test("reports no data explicitly", () => {
  assert.deepEqual(summarizeSnapshotFreshness([], now), {
    status: "no_data", tracked: 0, fresh: 0, stale: 0,
    newestObservedAt: null, oldestObservedAt: null,
  });
});
test("counts fresh and stale snapshots at request time", () => {
  const result = summarizeSnapshotFreshness([
    makeSnapshot("2026-12-27T12:09:00Z"),
    makeSnapshot("2026-12-27T12:00:00Z"),
  ], now);
  assert.equal(result.status, "mixed");
  assert.equal(result.fresh, 1);
  assert.equal(result.stale, 1);
  assert.equal(result.newestObservedAt, "2026-12-27T12:09:00.000Z");
  assert.equal(result.oldestObservedAt, "2026-12-27T12:00:00.000Z");
});
test("treats future and invalid timestamps as stale", () => {
  const result = summarizeSnapshotFreshness([
    makeSnapshot("2026-12-27T12:11:00Z"),
    makeSnapshot("not-a-date"),
  ], now);
  assert.equal(result.status, "stale");
  assert.equal(result.stale, 2);
});
