import test from "node:test";
import assert from "node:assert/strict";
import { readStonV1PoolState, readVerifiedStonV1PoolState, reconcileStonV1WalletBalance, type StonV1PoolStateProvider } from "./stonfi-v1-pool-state.js";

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

test("rejects malformed masterchain root hashes before requesting pool data", async () => {
  for (const rootHash of ["", "not-a-hash", "ab".repeat(31), "A".repeat(44)]) {
    let poolReads = 0;
    const provider = makeProvider({
      getMasterchainAnchor: async () => ({ seqno: 42, rootHash }),
      getPoolData: async (_pool, seqno) => {
        poolReads += 1;
        return { anchor: { ...anchor, seqno }, value: { ...value } };
      },
    });
    await assert.rejects(
      readStonV1PoolState({ provider, poolAddress: "pool" }),
      /root hash that does not encode exactly 32 bytes/,
    );
    assert.equal(poolReads, 0);
  }
});
test("compares equivalent hex and base64 masterchain roots canonically", async () => {
  const rootHashHex = "ab".repeat(32);
  const rootHashBase64 = Buffer.from(rootHashHex, "hex").toString("base64");
  const provider = makeProvider({
    getMasterchainAnchor: async () => ({ seqno: 42, rootHash: rootHashHex.toUpperCase() }),
    getPoolData: async (_pool, seqno) => ({
      anchor: { seqno, rootHash: rootHashBase64 },
      value: { ...value },
    }),
  });
  const result = await readStonV1PoolState({ provider, poolAddress: "pool-address" });
  assert.equal(result.masterchainAnchor.rootHash, rootHashHex);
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
  await assert.rejects(readStonV1PoolState({ provider: zeroReserve, poolAddress: "pool" }), /reserve0Raw must be a bounded positive atomic integer string/);

  const invalidFee = makeProvider({
    getPoolData: async (_pool, seqno) => ({
      anchor: { ...anchor, seqno },
      value: { ...value, lpFeeRaw: "10001" },
    }),
  });
  await assert.rejects(readStonV1PoolState({ provider: invalidFee, poolAddress: "pool" }), /exceeds the 10,000 fee divider/);
});

test("rejects unsafe provider source URLs before persisting their provenance", async () => {
  for (const source of [
    "http://example.com",
    "https://user:password@example.com/api",
    "https://example.com/api?api_key=secret",
    "https://example.com/api#credential-fragment",
  ]) {
    await assert.rejects(
      readStonV1PoolState({ provider: makeProvider({ source }), poolAddress: "pool" }),
      /Provider source must be HTTPS without credentials, query, or fragment/,
      `unsafe provider source must be rejected: ${source}`,
    );
  }
  const canonical = await readStonV1PoolState({
    provider: makeProvider({ source: "https://example.com/api/../api/" }),
    poolAddress: "pool",
  });
  assert.equal(canonical.source, "https://example.com/api");
});

test("rejects identical token wallet addresses", async () => {
  const sameToken = makeProvider({
    getPoolData: async (_pool, seqno) => ({
      anchor: { ...anchor, seqno },
      value: { ...value, token1WalletAddress: value.token0WalletAddress },
    }),
  });
  await assert.rejects(readStonV1PoolState({ provider: sameToken, poolAddress: "pool" }), /distinct/);
});


test("verifies both pool token wallets against expected masters and pool ownership", async () => {
  const provider = makeProvider({
    getLpWalletData: async (walletAddress, seqno) => ({
      anchor: { ...anchor, seqno },
      value: {
        walletAddress,
        ownerAddress: "pool-address",
        jettonMasterAddress: walletAddress === value.token0WalletAddress ? "master-0" : "master-1",
        balanceRaw: walletAddress === value.token0WalletAddress ? "1000000" : "2000009",
      },
    }),
  });
  const result = await readVerifiedStonV1PoolState({
    provider,
    poolAddress: "pool-address",
    expectedToken0Master: "master-0",
    expectedToken1Master: "master-1",
    now: () => Date.parse("2026-12-27T13:00:00.000Z"),
  });
  assert.equal(result.token0WalletAudit.ownerAddress, "pool-address");
  assert.equal(result.token1WalletAudit.jettonMasterAddress, "master-1");
  assert.equal(result.token0BalanceReconciliation.expectedWalletBalanceRaw, "1000000");
  assert.equal(result.token1BalanceReconciliation.expectedWalletBalanceRaw, "2000009");
});

test("accepts equivalent hex and base64 roots for verified token-wallet reads", async () => {
  const rootHashBase64 = Buffer.from(anchor.rootHash, "hex").toString("base64");
  const provider = makeProvider({
    getLpWalletData: async (walletAddress, seqno) => ({
      anchor: { seqno, rootHash: rootHashBase64 },
      value: {
        walletAddress,
        ownerAddress: "pool-address",
        jettonMasterAddress: walletAddress === value.token0WalletAddress ? "master-0" : "master-1",
        balanceRaw: walletAddress === value.token0WalletAddress ? "1000000" : "2000009",
      },
    }),
  });
  const result = await readVerifiedStonV1PoolState({
    provider,
    poolAddress: "pool-address",
    expectedToken0Master: "master-0",
    expectedToken1Master: "master-1",
  });
  assert.equal(result.masterchainAnchor.rootHash, anchor.rootHash);
});

test("blocks token wallet master mismatch, wrong owner, and mismatched read anchor", async () => {
  const wrongMaster = makeProvider({
    getLpWalletData: async (walletAddress, seqno) => ({
      anchor: { ...anchor, seqno },
      value: {
        walletAddress,
        ownerAddress: "pool-address",
        jettonMasterAddress: "unexpected-master",
        balanceRaw: "10",
      },
    }),
  });
  await assert.rejects(readVerifiedStonV1PoolState({
    provider: wrongMaster, poolAddress: "pool-address",
    expectedToken0Master: "master-0", expectedToken1Master: "master-1",
  }), /does not match configured token master/);

  const wrongOwner = makeProvider({
    getLpWalletData: async (walletAddress, seqno) => ({
      anchor: { ...anchor, seqno },
      value: {
        walletAddress, ownerAddress: "attacker-address",
        jettonMasterAddress: walletAddress === value.token0WalletAddress ? "master-0" : "master-1",
        balanceRaw: "10",
      },
    }),
  });
  await assert.rejects(readVerifiedStonV1PoolState({
    provider: wrongOwner, poolAddress: "pool-address",
    expectedToken0Master: "master-0", expectedToken1Master: "master-1",
  }), /owner is not the expected pool contract/);

  const wrongAnchor = makeProvider({
    getLpWalletData: async (walletAddress, seqno) => ({
      anchor: { ...anchor, seqno: seqno + 1 },
      value: {
        walletAddress, ownerAddress: "pool-address",
        jettonMasterAddress: walletAddress === value.token0WalletAddress ? "master-0" : "master-1",
        balanceRaw: "10",
      },
    }),
  });
  await assert.rejects(readVerifiedStonV1PoolState({
    provider: wrongAnchor, poolAddress: "pool-address",
    expectedToken0Master: "master-0", expectedToken1Master: "master-1",
  }), /pinned masterchain anchor/);
});


test("reconciles STON.fi V1 token wallet balance as reserve plus collected protocol fees", () => {
  const result = reconcileStonV1WalletBalance({
    reserveRaw: "2000000",
    collectedProtocolFeeRaw: "9",
    observedWalletBalanceRaw: "2000009",
  });
  assert.equal(result.status, "matched");
  assert.equal(result.expectedWalletBalanceRaw, "2000009");
  assert.throws(() => reconcileStonV1WalletBalance({
    reserveRaw: "2000000",
    collectedProtocolFeeRaw: "9",
    observedWalletBalanceRaw: "2000010",
  }), /wallet balance mismatch/);
  assert.throws(() => reconcileStonV1WalletBalance({
    reserveRaw: "2000000",
    collectedProtocolFeeRaw: "9",
    observedWalletBalanceRaw: "1999999",
  }), /wallet balance mismatch/);
  const maxRawAmount = ((1n << 256n) - 1n).toString();
  assert.throws(() => reconcileStonV1WalletBalance({
    reserveRaw: maxRawAmount,
    collectedProtocolFeeRaw: "1",
    observedWalletBalanceRaw: maxRawAmount,
  }), /Expected Jetton wallet balance exceeds the 256-bit raw amount limit/);
});

test("blocks an otherwise correctly identified STON.fi V1 pool when wallet accounting does not reconcile", async () => {
  const provider = makeProvider({
    getLpWalletData: async (walletAddress, seqno) => ({
      anchor: { ...anchor, seqno },
      value: {
        walletAddress,
        ownerAddress: "pool-address",
        jettonMasterAddress: walletAddress === value.token0WalletAddress ? "master-0" : "master-1",
        balanceRaw: walletAddress === value.token0WalletAddress ? "1000001" : "2000009",
      },
    }),
  });
  await assert.rejects(readVerifiedStonV1PoolState({
    provider,
    poolAddress: "pool-address",
    expectedToken0Master: "master-0",
    expectedToken1Master: "master-1",
  }), /wallet balance mismatch/);
});

test("bounds provider-supplied pool reserves and token-wallet balances to 256 bits", async () => {
  const above256Bits = (1n << 256n).toString();
  const oversizedReserve = makeProvider({
    getPoolData: async (_pool, seqno) => ({
      anchor: { ...anchor, seqno },
      value: { ...value, reserve0Raw: above256Bits },
    }),
  });
  await assert.rejects(
    readStonV1PoolState({ provider: oversizedReserve, poolAddress: "pool" }),
    /256-bit raw amount limit/,
  );

  const oversizedWallet = makeProvider({
    getLpWalletData: async (walletAddress, seqno) => ({
      anchor: { ...anchor, seqno },
      value: {
        walletAddress,
        ownerAddress: "pool-address",
        jettonMasterAddress: walletAddress === value.token0WalletAddress ? "master-0" : "master-1",
        balanceRaw: "9".repeat(10_000),
      },
    }),
  });
  await assert.rejects(
    readVerifiedStonV1PoolState({
      provider: oversizedWallet,
      poolAddress: "pool-address",
      expectedToken0Master: "master-0",
      expectedToken1Master: "master-1",
    }),
    /bounded positive atomic integer string/,
  );
});

test("bounds pool reserves, wallet balances, and collected fees to 256-bit raw amounts", async () => {
  const above256Bits = (1n << 256n).toString();
  const oversizedReserve = makeProvider({
    getPoolData: async (_pool, seqno) => ({
      anchor: { ...anchor, seqno },
      value: { ...value, reserve0Raw: above256Bits },
    }),
  });
  await assert.rejects(readStonV1PoolState({ provider: oversizedReserve, poolAddress: "pool" }), /256-bit raw amount limit/);

  const oversizedFee = makeProvider({
    getPoolData: async (_pool, seqno) => ({
      anchor: { ...anchor, seqno },
      value: { ...value, collectedProtocolFee1Raw: "9".repeat(10_000) },
    }),
  });
  await assert.rejects(readStonV1PoolState({ provider: oversizedFee, poolAddress: "pool" }), /bounded non-negative atomic integer string/);

  const oversizedWallet = makeProvider({
    getLpWalletData: async (walletAddress, seqno) => ({
      anchor: { ...anchor, seqno },
      value: {
        walletAddress,
        ownerAddress: "pool-address",
        jettonMasterAddress: walletAddress === value.token0WalletAddress ? "master-0" : "master-1",
        balanceRaw: above256Bits,
      },
    }),
  });
  await assert.rejects(readVerifiedStonV1PoolState({
    provider: oversizedWallet,
    poolAddress: "pool-address",
    expectedToken0Master: "master-0",
    expectedToken1Master: "master-1",
  }), /256-bit raw amount limit/);
});

