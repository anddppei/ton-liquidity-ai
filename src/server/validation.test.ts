import test from "node:test";
import assert from "node:assert/strict";
import { isHttpsUrl, isIsoTimestamp, isSnapshot } from "./validation.js";
import type { PoolSnapshot } from "../domain/types.js";

const valid: PoolSnapshot = {
  poolId: "pool-1", dex: "stonfi", poolCurve: "constant_product",
  token0: "TON", token1: "USDT", tvlUsd: 100_000, volume24hUsd: 25_000,
  feeRate: 0.002, observedAt: "2026-12-27T12:00:00.000Z",
  source: "https://api.ston.fi/v1/pools",
};

test("accepts a valid normalized snapshot", () => {
  assert.equal(isSnapshot(valid, Date.parse("2026-12-27T12:01:00Z")), true);
});
test("rejects malformed, future, or unsupported pool metadata", () => {
  const now = Date.parse("2026-12-27T12:00:00Z");
  assert.equal(isSnapshot({ ...valid, token1: "TON" }, now), false);
  assert.equal(isSnapshot({ ...valid, poolCurve: "guessed_curve" }, now), false);
  assert.equal(isSnapshot({ ...valid, dex: "unlisted_dex" }, now), false);
  assert.equal(isSnapshot({ ...valid, observedAt: "2026-12-27T12:02:00Z" }, now), false);
  assert.equal(isSnapshot({ ...valid, tvlUsd: Number.POSITIVE_INFINITY }, now), false);
});
test("rejects unsafe source URLs and control characters", () => {
  assert.equal(isHttpsUrl("http://api.example.com"), false);
  assert.equal(isHttpsUrl("https://user:pass@example.com/data"), false);
  assert.equal(isHttpsUrl("https://api.example.com/data?api_key=secret"), false);
  assert.equal(isHttpsUrl("https://api.example.com/data#credential-fragment"), false);
  assert.equal(isSnapshot({ ...valid, source: "https://user:pass@example.com" }), false);
  assert.equal(isSnapshot({ ...valid, source: "https://api.example.com/data?api_key=secret" }), false);
  assert.equal(isSnapshot({ ...valid, source: "https://api.example.com/data#credential-fragment" }), false);
  assert.equal(isSnapshot({ ...valid, poolId: "pool" + String.fromCharCode(10) + "forged" }), false);
});
test("timestamp parser requires an explicit timezone", () => {
  assert.equal(isIsoTimestamp("2026-12-27T12:00:00Z"), true);
  assert.equal(isIsoTimestamp("2026-12-27T12:00:00"), false);
  assert.equal(isIsoTimestamp("2026-02-30T12:00:00Z"), false);
  assert.equal(isIsoTimestamp("2026-13-01T12:00:00Z"), false);
  assert.equal(isIsoTimestamp("2024-02-29T12:00:00Z"), true);
  assert.equal(isIsoTimestamp("2025-02-29T12:00:00Z"), false);
  assert.equal(isIsoTimestamp("2026-12-27T25:00:00Z"), false);
});
