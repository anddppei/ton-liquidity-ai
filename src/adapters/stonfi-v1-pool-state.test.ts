import test from "node:test";
import assert from "node:assert/strict";
import { readStonV1PoolState, type StonV1PoolStateProvider } from "./stonfi-v1-pool-state.js";

const anchor = { seqno: 42, rootHash: "ab".repeat(32) };
const value = {
  reserve0Raw: "1000000",
  reserve1Raw: "2000000",
  token0WalletAddress: "token-wallet-0",
  token1WalletAddress: "token-wallet-1",
  lpFeeRaw: "20",
  protocolFeeRaw: "5",
  referralFeeRaw: "3",
  protocolFeeAddress: "protocol-address",
  collectedProtocolFee0Raw: "0",
  collectedProtocolFee1Raw: "9",
};

function makeProvider(overrides: Partial<StonV1PoolStateProvider> = {}): StonV1PoolStateProvider {
  return {
    source: "https://toncenter.com/api/v2",
    getMasterchainAnchor: async () => ({ ...anchor }),
    getLpWalletAddress: async () => { throw new Error("not used"); },
    getLpMinterData: async () => { throw new Error("not used"); },
    getLpWalletData: async () => { throw new Error("not used"); },
    getExpectedLiquidity: async () => { throw new Error("not used"); },
    getPoolData: async (_pool, seqno) => ({
      anchor: { ...anchor, seqno },
      value: { ...value },
      executionBlock: { workchain: 0, shard: "0", seqno: 7, rootHash: "cd".repeat(32), fileHash: "ef".repeat(32) },
    }),
    ...overrides,
  };
}

test("normalizes pinned STON.fi V1 pool state without inventing USD metrics", async () => {
  const result = await readStonV1PoolState({
    provider: makeProvider(),
    poolAddress: "pool-address",
    now: () => Date.parse("2026-12-27T13:00:00.000Z"),
  });
  assert.equal(result.lpFeeRate, 0.002);
  assert.equal(result.reserve0Raw, "1000000");
  assert.equal(result.reserve1Raw, "2000000");
  assert.equal(result.observedAt, "2026-12-27T13:00:00.000Z");
  assert.equal("tvlUsd" in result, false);
  assert.equal("volume24hUsd" in result, false);
  assert.equal(result.executionBlock?.seqno, 7);
});

test("blocks pool-state reads from a different masterchain anchor", async () => {
  const provider = makeProvider({
    getPoolData: async () => ({ anchor: { ...anchor, seqno: 43 }, value: { ...value } }),
  });
  await assert.rejects(readStonV1PoolState({ provider, poolAddress: "pool" }), /pinned masterchain anchor/);
});

test("rejects malformed reserves and fee components outside the documented divider", async () => {
  const zeroReserve = makeProvider({
    getPoolData: async (_pool, seqno) => ({
      anchor: { ...anchor, seqno },
      value: { ...value, reserve0Raw: "0" },
    }),
  });
  await assert.rejects(readStonV1PoolState({ provider: zeroReserve, poolAddress: "pool" }), /reserve0Raw must be positive/);

  const invalidFee = makeProvider({
    getPoolData: async (_pool, seqno) => ({
      anchor: { ...anchor, seqno },
      value: { ...value, lpFeeRaw: "10001" },
    }),
  });
  await assert.rejects(readStonV1PoolState({ provider: invalidFee, poolAddress: "pool" }), /exceeds the 10,000 fee divider/);
});

test("rejects non-HTTPS sources and identical token wallet addresses", async () => {
  await assert.rejects(readStonV1PoolState({
    provider: makeProvider({ source: "http://example.com" }),
    poolAddress: "pool",
  }), /HTTPS/);
  const sameToken = makeProvider({
    getPoolData: async (_pool, seqno) => ({
      anchor: { ...anchor, seqno },
      value: { ...value, token1WalletAddress: value.token0WalletAddress },
    }),
  });
  await assert.rejects(readStonV1PoolState({ provider: sameToken, poolAddress: "pool" }), /distinct/);
});
