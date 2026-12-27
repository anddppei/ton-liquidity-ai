import test from "node:test";
import assert from "node:assert/strict";
import type { PoolSnapshot } from "../domain/types.js";
import { acceptSnapshot, InMemorySnapshotStore } from "./snapshot-store.js";

const snapshot = (observedAt: string, poolId = "pool-1"): PoolSnapshot => ({
  poolId, dex: "stonfi", poolCurve: "constant_product",
  token0: "TON", token1: "USDT", tvlUsd: 100_000, volume24hUsd: 25_000,
  feeRate: 0.002, observedAt, source: "https://api.ston.fi/v1/pools",
});

test("stores the first snapshot and advances only to newer observations", async () => {
  const store = new InMemorySnapshotStore();
  assert.deepEqual(await acceptSnapshot(snapshot("2026-12-27T12:00:00Z"), store, 2), { accepted: true });
  assert.deepEqual(await acceptSnapshot(snapshot("2026-12-27T12:00:01Z"), store, 2), { accepted: true });
  assert.equal(store.get("pool-1")?.observedAt, "2026-12-27T12:00:01Z");
});

test("rejects duplicate and out-of-order snapshots without replacing current state or history", async () => {
  const store = new InMemorySnapshotStore();
  const current = snapshot("2026-12-27T12:00:01Z");
  store.set(current.poolId, current);
  assert.deepEqual(await acceptSnapshot(snapshot(current.observedAt), store, 2), { accepted: false, reason: "stale" });
  assert.deepEqual(await acceptSnapshot(snapshot("2026-12-27T11:59:59Z"), store, 2), { accepted: false, reason: "stale" });
  assert.equal(store.get("pool-1")?.observedAt, current.observedAt);
  assert.equal(store.history("pool-1").length, 1);
});

test("enforces capacity for new pools but permits updates to tracked pools", async () => {
  const store = new InMemorySnapshotStore();
  store.set("pool-1", snapshot("2026-12-27T12:00:00Z"));
  assert.deepEqual(await acceptSnapshot(snapshot("2026-12-27T12:00:01Z", "pool-1"), store, 1), { accepted: true });
  assert.deepEqual(await acceptSnapshot(snapshot("2026-12-27T12:00:00Z", "pool-2"), store, 1), { accepted: false, reason: "capacity" });
  assert.equal(store.size, 1);
});

test("isolates latest snapshots and history from caller mutations", async () => {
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
  const history = store.history("pool-1");
  history[0]!.tvlUsd = 4;
  assert.equal(store.get("pool-1")?.tvlUsd, 100_000);
  assert.equal(store.history("pool-1")[0]?.tvlUsd, 100_000);
});

test("keeps bounded per-pool history and returns the newest requested observations", async () => {
  const store = new InMemorySnapshotStore(2);
  store.set("pool-1", snapshot("2026-12-27T12:00:00Z"));
  store.set("pool-1", snapshot("2026-12-27T12:00:01Z"));
  store.set("pool-1", snapshot("2026-12-27T12:00:02Z"));
  assert.deepEqual(store.history("pool-1").map((item) => item.observedAt), [
    "2026-12-27T12:00:01Z", "2026-12-27T12:00:02Z",
  ]);
  assert.deepEqual(store.history("pool-1", 1).map((item) => item.observedAt), [
    "2026-12-27T12:00:02Z",
  ]);
  assert.equal(store.history("pool-1", 0).length, 0);
  assert.equal(store.history("pool-1", Number.NaN).length, 0);
});

test("rejects invalid history retention configuration and mismatched keys", async () => {
  assert.throws(() => new InMemorySnapshotStore(0), /positive safe integer/);
  assert.throws(() => new InMemorySnapshotStore(1.5), /positive safe integer/);
  const store = new InMemorySnapshotStore();
  assert.throws(() => store.set("wrong-key", snapshot("2026-12-27T12:00:00Z")), /must match/);
});

test("rejects invalid capacity limits", async () => {
  const store = new InMemorySnapshotStore();
  await assert.rejects(acceptSnapshot(snapshot("2026-12-27T12:00:00Z"), store, 0), /positive safe integer/);
  await assert.rejects(acceptSnapshot(snapshot("2026-12-27T12:00:00Z"), store, 1.2), /positive safe integer/);
});

test("retains a bounded per-pool observation history in chronological order", async () => {
  const store = new InMemorySnapshotStore(2);
  for (const second of [0, 1, 2]) {
    const timestamp = `2026-12-27T12:00:0${second}Z`;
    assert.deepEqual(await acceptSnapshot(snapshot(timestamp), store, 1), { accepted: true });
  }
  assert.deepEqual(store.history("pool-1").map((entry) => entry.observedAt), [
    "2026-12-27T12:00:01Z",
    "2026-12-27T12:00:02Z",
  ]);
  assert.equal(store.history("pool-1", 1)[0]?.observedAt, "2026-12-27T12:00:02Z");
  assert.deepEqual(store.history("missing-pool"), []);
});

test("history results are defensive copies and invalid history limits fail closed", async () => {
  const store = new InMemorySnapshotStore(2);
  store.set("pool-1", snapshot("2026-12-27T12:00:00Z"));
  const history = store.history("pool-1");
  history[0]!.tvlUsd = 0;
  assert.equal(store.history("pool-1")[0]?.tvlUsd, 100_000);
  assert.deepEqual(store.history("pool-1", Number.NaN), []);
  assert.deepEqual(store.history("pool-1", Number.POSITIVE_INFINITY), []);
  assert.deepEqual(store.history("pool-1", -1), []);
});

test("rejects invalid per-pool history capacities", async () => {
  for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => new InMemorySnapshotStore(limit), /positive safe integer/);
  }
});


test("store-level accept is the atomic freshness and capacity boundary", async () => {
  const store = new InMemorySnapshotStore();
  assert.deepEqual(await store.accept(snapshot("2026-12-27T12:00:00Z"), 1), { accepted: true });
  assert.deepEqual(await store.accept(snapshot("2026-12-27T12:00:00Z"), 1), { accepted: false, reason: "stale" });
  assert.deepEqual(await store.accept(snapshot("2026-12-27T12:00:01Z", "pool-2"), 1), { accepted: false, reason: "capacity" });
  assert.deepEqual(await store.accept(snapshot("2026-12-27T12:00:01Z"), 1), { accepted: true });
  assert.equal(store.size, 1);
  assert.deepEqual(store.history("pool-1").map((item) => item.observedAt), [
    "2026-12-27T12:00:00Z", "2026-12-27T12:00:01Z",
  ]);
});

test("low-level set rejects duplicate and out-of-order observations", async () => {
  const store = new InMemorySnapshotStore();
  store.set("pool-1", snapshot("2026-12-27T12:00:01Z"));
  assert.throws(() => store.set("pool-1", snapshot("2026-12-27T12:00:01Z")), /strictly newer/);
  assert.throws(() => store.set("pool-1", snapshot("2026-12-27T12:00:00Z")), /strictly newer/);
  assert.equal(store.history("pool-1").length, 1);
});


test("concurrent duplicate submissions accept exactly one observation", async () => {
  const store = new InMemorySnapshotStore();
  const candidate = snapshot("2026-12-27T12:00:00Z");
  const results = await Promise.all([
    store.accept(candidate, 1),
    store.accept(candidate, 1),
  ]);
  assert.equal(results.filter((result) => result.accepted).length, 1);
  assert.equal(results.filter((result) => !result.accepted && result.reason === "stale").length, 1);
  assert.equal(store.history("pool-1").length, 1);
});

test("concurrent first observations cannot exceed the configured pool capacity", async () => {
  const store = new InMemorySnapshotStore();
  const results = await Promise.all([
    store.accept(snapshot("2026-12-27T12:00:00Z", "pool-1"), 1),
    store.accept(snapshot("2026-12-27T12:00:00Z", "pool-2"), 1),
  ]);
  assert.equal(results.filter((result) => result.accepted).length, 1);
  assert.equal(results.filter((result) => !result.accepted && result.reason === "capacity").length, 1);
  assert.equal(store.size, 1);
});
