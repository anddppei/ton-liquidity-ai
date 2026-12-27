import test from "node:test";
import assert from "node:assert/strict";
import { observeStonV1PoolOnce } from "./stonfi-v1-observation-loop.js";
import type { StonV1PoolStateProvider } from "./stonfi-v1-pool-state.js";
import type { StonV1StateRepository } from "./stonfi-v1-state-repository.js";

const anchor = { seqno: 42, rootHash: "ab".repeat(32) };
const poolData = {
  reserve0Raw: "1000000",
  reserve1Raw: "2000000",
  token0WalletAddress: "wallet-0",
  token1WalletAddress: "wallet-1",
  lpFeeRaw: "20",
  protocolFeeRaw: "5",
  referralFeeRaw: "3",
  protocolFeeAddress: "protocol",
  collectedProtocolFee0Raw: "0",
  collectedProtocolFee1Raw: "9",
};

function makeProvider(overrides: Partial<StonV1PoolStateProvider> = {}): StonV1PoolStateProvider {
  return {
    source: "https://toncenter.com/api/v2",
    getMasterchainAnchor: async () => ({ ...anchor }),
    getPoolData: async (_pool, seqno) => ({ anchor: { ...anchor, seqno }, value: { ...poolData } }),
    getLpWalletData: async (walletAddress, seqno) => ({
      anchor: { ...anchor, seqno },
      value: {
        walletAddress,
        ownerAddress: "pool",
        jettonMasterAddress: walletAddress === "wallet-0" ? "master-0" : "master-1",
        balanceRaw: walletAddress === "wallet-0" ? "1000000" : "2000009",
      },
    }),
    getLpWalletAddress: async () => { throw new Error("unused"); },
    getLpMinterData: async () => { throw new Error("unused"); },
    getExpectedLiquidity: async () => { throw new Error("unused"); },
    ...overrides,
  };
}

function makeRepository(overrides: Partial<StonV1StateRepository> = {}): StonV1StateRepository {
  return {
    append: async () => undefined,
    latest: async () => undefined,
    list: async () => [],
    close: async () => undefined,
    ...overrides,
  };
}

const input = {
  poolAddress: "pool",
  expectedToken0Master: "master-0",
  expectedToken1Master: "master-1",
  now: () => Date.parse("2026-12-27T13:00:00.000Z"),
};

test("reports a continuous first observation without inventing a previous seqno", async () => {
  const result = await observeStonV1PoolOnce({
    ...input,
    provider: makeProvider(),
    repository: makeRepository(),
  });
  assert.equal(result.accepted, true);
  if (!result.accepted) return;
  assert.equal(result.masterchainSeqno, 42);
  assert.equal(result.sequenceGap, false);
  assert.equal(result.seqnoDelta, null);
  assert.equal(result.skippedMasterchainBlocks, null);
  assert.equal(result.elapsedMs, null);
});

test("surfaces a masterchain seqno gap from the committed transition", async () => {
  const result = await observeStonV1PoolOnce({
    ...input,
    provider: makeProvider(),
    repository: makeRepository({
      append: async () => ({
        status: "accepted",
        poolAddress: "pool",
        source: "https://toncenter.com/api/v2",
        previousSeqno: 39,
        currentSeqno: 42,
        seqnoDelta: 3,
        elapsedMs: 12000,
        reserve0DeltaRaw: "10",
        reserve1DeltaRaw: "-20",
        token0Master: "master-0",
        token1Master: "master-1",
      }),
    }),
  });
  assert.equal(result.accepted, true);
  if (!result.accepted) return;
  assert.equal(result.sequenceGap, true);
  assert.equal(result.seqnoDelta, 3);
  assert.equal(result.skippedMasterchainBlocks, 2);
  assert.equal(result.elapsedMs, 12000);
  assert.equal(result.transition?.previousSeqno, 39);
});

test("provider read failure is fail-closed and never appends", async () => {
  let appendCalls = 0;
  const result = await observeStonV1PoolOnce({
    ...input,
    provider: makeProvider({ getMasterchainAnchor: async () => { throw new Error("RPC unavailable"); } }),
    repository: makeRepository({ append: async () => { appendCalls += 1; return undefined; } }),
  });
  assert.deepEqual(result, {
    accepted: false,
    stage: "read",
    code: "provider_read_failed",
  });
  assert.equal(appendCalls, 0);
});

test("wallet reconciliation failure is fail-closed and never appends", async () => {
  let appendCalls = 0;
  const result = await observeStonV1PoolOnce({
    ...input,
    provider: makeProvider({
      getLpWalletData: async (walletAddress, seqno) => ({
        anchor: { ...anchor, seqno },
        value: {
          walletAddress,
          ownerAddress: "pool",
          jettonMasterAddress: walletAddress === "wallet-0" ? "master-0" : "master-1",
          balanceRaw: "1",
        },
      }),
    }),
    repository: makeRepository({ append: async () => { appendCalls += 1; return undefined; } }),
  });
  assert.equal(result.accepted, false);
  if (!result.accepted) assert.equal(result.stage, "read");
  assert.equal(appendCalls, 0);
});

test("repository write failure is not reported as an accepted observation", async () => {
  const result = await observeStonV1PoolOnce({
    ...input,
    provider: makeProvider(),
    repository: makeRepository({ append: async () => { throw new Error("write failed"); } }),
  });
  assert.deepEqual(result, {
    accepted: false,
    stage: "persist",
    code: "repository_write_failed",
  });
});


test("repository pool mismatch blocks append", async () => {
  let appendCalls = 0;
  const result = await observeStonV1PoolOnce({
    ...input,
    provider: makeProvider(),
    repository: makeRepository({
      latest: async () => ({ poolAddress: "another-pool" } as never),
      append: async () => { appendCalls += 1; return undefined; },
    }),
  });
  assert.deepEqual(result, {
    accepted: false,
    stage: "identity",
    code: "pool_identity_mismatch",
  });
  assert.equal(appendCalls, 0);
});

test("repository head read failure blocks append", async () => {
  let appendCalls = 0;
  const result = await observeStonV1PoolOnce({
    ...input,
    provider: makeProvider(),
    repository: makeRepository({
      latest: async () => { throw new Error("storage unavailable"); },
      append: async () => { appendCalls += 1; return undefined; },
    }),
  });
  assert.deepEqual(result, {
    accepted: false,
    stage: "persist",
    code: "repository_write_failed",
  });
  assert.equal(appendCalls, 0);
});
