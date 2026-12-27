import test from "node:test";
import assert from "node:assert/strict";
import { assessLpRedemption, type LpRedemptionObservation } from "./lp-redemption.js";

const nowMs = Date.parse("2026-12-27T13:00:00.000Z");
const observation: LpRedemptionObservation = {
  dex: "stonfi",
  poolId: "pool-1",
  token0: "TON",
  token1: "GRAM",
  lpTokenAmount: 10,
  totalLpSupply: 1_000,
  redeemedToken0Amount: 2,
  redeemedToken1Amount: 300,
  observedAt: new Date(nowMs).toISOString(),
  source: "https://api.ston.fi/pools/pool-1",
};
const expected = {
  dex: "stonfi" as const,
  poolId: "pool-1",
  token0: "TON",
  token1: "GRAM",
};
const policy = {
  nowMs,
  maxObservationAgeMs: 60_000,
  maxPositionShareFraction: 0.05,
};

test("accepts fresh redemption amounts bound to the exact expected pool identity", () => {
  const result = assessLpRedemption(observation, expected, policy);
  assert.equal(result.status, "ready");
  assert.equal(result.positionShareFraction, 0.01);
  assert.equal(result.redeemedToken0Amount, 2);
  assert.equal(result.redeemedToken1Amount, 300);
  assert.deepEqual(result.reasons, []);
});

test("blocks stale, future and oversized redemption observations", () => {
  const stale = assessLpRedemption({
    ...observation,
    observedAt: new Date(nowMs - 120_000).toISOString(),
  }, expected, policy);
  assert.equal(stale.status, "blocked");
  assert.ok(stale.reasons.some((reason) => reason.includes("stale")));

  const future = assessLpRedemption({
    ...observation,
    observedAt: new Date(nowMs + 120_000).toISOString(),
  }, expected, policy);
  assert.equal(future.status, "blocked");

  const oversized = assessLpRedemption({
    ...observation,
    lpTokenAmount: 100,
  }, expected, policy);
  assert.equal(oversized.status, "blocked");
  assert.ok(oversized.reasons.some((reason) => reason.includes("position limit")));
});

test("rejects pool, DEX and token-order mismatches", () => {
  assert.throws(() => assessLpRedemption(observation, {
    ...expected,
    poolId: "another-pool",
  }, policy), /identity/);
  assert.throws(() => assessLpRedemption(observation, {
    ...expected,
    dex: "dedust",
  }, policy), /identity/);
  assert.throws(() => assessLpRedemption(observation, {
    ...expected,
    token0: "GRAM",
    token1: "TON",
  }, policy), /identity/);
});

test("rejects invalid LP supply, amounts, timestamps, sources and policy", () => {
  assert.throws(() => assessLpRedemption({
    ...observation,
    lpTokenAmount: 1_001,
  }, expected, policy), /cannot exceed/);
  assert.throws(() => assessLpRedemption({
    ...observation,
    redeemedToken0Amount: 0,
  }, expected, policy), /redeemedToken0Amount/);
  assert.throws(() => assessLpRedemption({
    ...observation,
    observedAt: "yesterday",
  }, expected, policy), /timezone-qualified/);
  assert.throws(() => assessLpRedemption({
    ...observation,
    source: "http://provider.example/pool",
  }, expected, policy), /HTTPS/);
  assert.throws(() => assessLpRedemption(observation, expected, {
    ...policy,
    maxPositionShareFraction: 0,
  }), /maxPositionShareFraction/);
});

test("does not claim to authenticate a provider or calculate redemption outputs", () => {
  const result = assessLpRedemption(observation, expected, policy);
  assert.equal(result.status, "ready");
  assert.equal(result.source, observation.source);
  assert.equal(result.redeemedToken0Amount, observation.redeemedToken0Amount);
  assert.equal(result.redeemedToken1Amount, observation.redeemedToken1Amount);
});

test("preserves verified masterchain and getter execution block context", () => {
  const blockContext = {
    masterchainSeqno: 123456,
    masterchainRootHash: "a".repeat(64),
    executionBlocks: [{
      method: "get_expected_liquidity",
      workchain: 0,
      shard: "0",
      seqno: 987,
      rootHash: "b".repeat(64),
      fileHash: "c".repeat(64),
    }],
  };
  const result = assessLpRedemption({ ...observation, blockContext }, expected, policy);
  assert.deepEqual(result.blockContext, blockContext);
  assert.throws(() => assessLpRedemption({
    ...observation,
    blockContext: { ...blockContext, executionBlocks: [{
      ...blockContext.executionBlocks[0]!,
      rootHash: "not-a-hash",
    }] },
  }, expected, policy), /invalid execution block/);
});
