import test from "node:test";
import assert from "node:assert/strict";
import type { PoolSnapshot } from "../domain/types.js";
import { acceptSnapshot, InMemorySnapshotStore } from "./snapshot-store.js";

const snapshot = (observedAt: string, poolId = "pool-1"): PoolSnapshot => ({
  poolId, dex: "stonfi", poolCurve: "constant_product",
  token0: "TON", token1: "USDT", tvlUsd: 100_000, volume24hUsd: 25_000,
  feeRate: 0.002, observedAt, source: "https://api.ston.fi/v1/pools",
});

test("stores the first snapshot and advances only to newer observations", () => {
  const store = new InMemorySnapshotStore();
  assert.deepEqual(acceptSnapshot(snapshot("2026-12-27T12:00:00Z"), store, 2), { accepted: true });
  assert.deepEqual(acceptSnapshot(snapshot("2026-12-27T12:00:01Z"), store, 2), { accepted: true });
  assert.equal(store.get("pool-1")?.observedAt, "2026-12-27T12:00:01Z");
});

test("rejects duplicate and out-of-order snapshots without replacing current state", () => {
  const store = new InMemorySnapshotStore();
  const current = snapshot("2026-12-27T12:00:01Z");
  store.set(current.poolId, current);
  assert.deepEqual(acceptSnapshot(snapshot(current.observedAt), store, 2), { accepted: false, reason: "stale" });
  assert.deepEqual(acceptSnapshot(snapshot("2026-12-27T11:59:59Z"), store, 2), { accepted: false, reason: "stale" });
  assert.equal(store.get("pool-1")?.observedAt, current.observedAt);
});

test("enforces capacity for new pools but permits updates to tracked pools", () => {
  const store = new InMemorySnapshotStore();
  store.set("pool-1", snapshot("2026-12-27T12:00:00Z"));
  assert.deepEqual(acceptSnapshot(snapshot("2026-12-27T12:00:01Z", "pool-1"), store, 1), { accepted: true });
  assert.deepEqual(acceptSnapshot(snapshot("2026-12-27T12:00:00Z", "pool-2"), store, 1), { accepted: false, reason: "capacity" });
  assert.equal(store.size, 1);
});

test("rejects mismatched storage keys without changing state", () => {
  const store = new InMemorySnapshotStore();
  assert.throws(() => store.set("wrong-key", snapshot("2026-12-27T12:00:00Z")), /must match/);
  assert.equal(store.size, 0);
});

test("rejects invalid capacity configuration before mutation", () => {
  const store = new InMemorySnapshotStore();
  for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => acceptSnapshot(snapshot("2026-12-27T12:00:00Z"), store, limit), RangeError);
    assert.equal(store.size, 0);
  }
});

test("isolates stored snapshots from caller mutations", () => {
  const store = new InMemorySnapshotStore();
  const original = snapshot("2026-12-27T12:00:00Z");
  store.set(original.poolId, original);
  original.tvlUsd = 1;
  assert.equal(store.get("pool-1")?.tvlUsd, 100_000);

  const retrieved = store.get("pool-1");
  assert.ok(retrieved);
  retrieved.tvlUsd = 2;
  const listed = store.list();
  listed[0]!.tvlUsd = 3;
  assert.equal(store.get("pool-1")?.tvlUsd, 100_000);
});
