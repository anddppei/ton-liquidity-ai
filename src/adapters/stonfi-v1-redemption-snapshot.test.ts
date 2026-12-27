import test from "node:test";
import assert from "node:assert/strict";
import { normalizeStonV1RedemptionSnapshot } from "./stonfi-v1-redemption-snapshot.js";

const input = {
  expectedOwnerAddress: "EQOwner",
  expectedLpWalletAddress: "EQLpWallet",
  token0Address: "EQToken0",
  token1Address: "EQToken1",
  token0Decimals: 9,
  token1Decimals: 6,
  lpTokenDecimals: 9,
  lpTokenAmountRaw: "2500000000",
  pool: {
    blockId: "master:100/shard:200/root:abc",
    poolAddress: "EQPool",
    totalSupplyRaw: "10000000000",
  },
  lpWallet: {
    blockId: "master:100/shard:200/root:abc",
    walletAddress: "EQLpWallet",
    ownerAddress: "EQOwner",
    jettonMasterAddress: "EQPool",
    balanceRaw: "5000000000",
  },
  expectedLiquidity: {
    blockId: "master:100/shard:200/root:abc",
    poolAddress: "EQPool",
    jettonAmountRaw: "2500000000",
    amount0Raw: "1234500000",
    amount1Raw: "987654",
  },
  observedAt: "2026-12-27T13:00:00.000Z",
  source: "https://toncenter.com/api/v2/jsonRPC",
};

test("normalizes a coherent STON.fi V1 snapshot at one block", () => {
  const result = normalizeStonV1RedemptionSnapshot(input);
  assert.equal(result.dex, "stonfi");
  assert.equal(result.poolId, "EQPool");
  assert.equal(result.lpTokenAmount, 2.5);
  assert.equal(result.totalLpSupply, 10);
  assert.equal(result.redeemedToken0Amount, 1.2345);
  assert.equal(result.redeemedToken1Amount, 0.987654);
});

test("rejects LP wallet owner, address, and minter mismatches", () => {
  assert.throws(() => normalizeStonV1RedemptionSnapshot({
    ...input,
    lpWallet: { ...input.lpWallet, ownerAddress: "EQAttacker" },
  }), /owner does not match/);
  assert.throws(() => normalizeStonV1RedemptionSnapshot({
    ...input,
    lpWallet: { ...input.lpWallet, walletAddress: "EQOtherWallet" },
  }), /wallet address does not match/);
  assert.throws(() => normalizeStonV1RedemptionSnapshot({
    ...input,
    lpWallet: { ...input.lpWallet, jettonMasterAddress: "EQOtherPool" },
  }), /jetton master does not match/);
});

test("rejects cross-pool and cross-block reads", () => {
  assert.throws(() => normalizeStonV1RedemptionSnapshot({
    ...input,
    expectedLiquidity: { ...input.expectedLiquidity, poolAddress: "EQOtherPool" },
  }), /getter pool does not match/);
  assert.throws(() => normalizeStonV1RedemptionSnapshot({
    ...input,
    lpWallet: { ...input.lpWallet, blockId: "master:101/shard:201/root:def" },
  }), /same block anchor/);
});

test("rejects a getter amount different from the selected position", () => {
  assert.throws(() => normalizeStonV1RedemptionSnapshot({
    ...input,
    expectedLiquidity: { ...input.expectedLiquidity, jettonAmountRaw: "2500000001" },
  }), /exactly match/);
});

test("rejects LP position amounts above wallet balance or total supply", () => {
  assert.throws(() => normalizeStonV1RedemptionSnapshot({
    ...input,
    lpTokenAmountRaw: "5000000001",
    expectedLiquidity: { ...input.expectedLiquidity, jettonAmountRaw: "5000000001" },
  }), /wallet balance/);
  assert.throws(() => normalizeStonV1RedemptionSnapshot({
    ...input,
    pool: { ...input.pool, totalSupplyRaw: "2000000000" },
  }), /total supply/);
});

test("rejects malformed atomic values and missing block anchors", () => {
  assert.throws(() => normalizeStonV1RedemptionSnapshot({
    ...input,
    lpWallet: { ...input.lpWallet, balanceRaw: "5.0" },
  }), /integer string/);
  assert.throws(() => normalizeStonV1RedemptionSnapshot({
    ...input,
    pool: { ...input.pool, blockId: " " },
  }), /must not be empty/);
});
