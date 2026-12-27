import test from "node:test";
import assert from "node:assert/strict";
import { normalizeStonV1ExpectedLiquidity } from "./stonfi-v1-redemption.js";
import { assessLpRedemption } from "./lp-redemption.js";

const input = {
  poolAddress: "EQPoolAddress",
  token0Address: "EQToken0",
  token1Address: "EQToken1",
  token0Decimals: 9,
  token1Decimals: 6,
  lpTokenDecimals: 9,
  lpTokenAmountRaw: "2500000000",
  totalLpSupplyRaw: "10000000000",
  expectedAmount0Raw: "1234500000",
  expectedAmount1Raw: "987654",
  observedAt: "2026-12-27T13:00:00.000Z",
  source: "https://toncenter.com/api/v2/jsonRPC",
};

test("normalizes STON.fi V1 expected liquidity atomic amounts", () => {
  const result = normalizeStonV1ExpectedLiquidity(input);
  assert.equal(result.dex, "stonfi");
  assert.equal(result.lpTokenAmount, 2.5);
  assert.equal(result.totalLpSupply, 10);
  assert.equal(result.redeemedToken0Amount, 1.2345);
  assert.equal(result.redeemedToken1Amount, 0.987654);
  const assessment = assessLpRedemption(result, {
    dex: "stonfi",
    poolId: input.poolAddress,
    token0: input.token0Address,
    token1: input.token1Address,
  }, {
    nowMs: Date.parse(input.observedAt),
    maxObservationAgeMs: 60_000,
    maxPositionShareFraction: 0.3,
  });
  assert.equal(assessment.status, "ready");
  assert.equal(assessment.positionShareFraction, 0.25);
});

test("rejects malformed atomic integers, invalid decimals and excessive LP amount", () => {
  assert.throws(() => normalizeStonV1ExpectedLiquidity({
    ...input,
    expectedAmount0Raw: "1.5",
  }), /non-negative integer string/);
  assert.throws(() => normalizeStonV1ExpectedLiquidity({
    ...input,
    token1Decimals: 31,
  }), /token1Decimals/);
  assert.throws(() => normalizeStonV1ExpectedLiquidity({
    ...input,
    lpTokenAmountRaw: "10000000001",
  }), /cannot exceed/);
  assert.throws(() => normalizeStonV1ExpectedLiquidity({
    ...input,
    expectedAmount1Raw: "0",
  }), /must be positive/);
});

test("rejects invalid token identities and unrepresentable normalized values", () => {
  assert.throws(() => normalizeStonV1ExpectedLiquidity({
    ...input,
    token1Address: input.token0Address,
  }), /distinct/);
  assert.throws(() => normalizeStonV1ExpectedLiquidity({
    ...input,
    expectedAmount0Raw: `1${"0".repeat(400)}`,
    token0Decimals: 9,
  }), /positive finite normalized amount/);
});
