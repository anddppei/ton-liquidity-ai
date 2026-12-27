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

function provider(overrides: Partial<StonV1PoolStateProvider> = {}): StonV1PoolStateProvider {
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

function repository(overrides: Partial<StonV1StateRepository> = {}): StonV1StateRepository {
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

test("reads, verifies, and persists one STON.fi V1 observation", async () => {
  let appendedState: unknown;
  const result = await observeStonV1PoolOnce({
    ...input,
    provider: provider(),
    repository: repository({
      append: async (state) => { appendedState = state; return undefined; },
    }),
  });
  assert.equal(result.accepted, true);
  if (!result.accepted) return;
  assert.equal(result.masterchainSeqno, 42);
  assert.equal(result.observedAt, "2026-12-27T13:00:00.000Z");
  assert.equal(result.sequenceGap, false);
  assert.equal(result.skippedMasterchainBlocks, 0);
  assert.ok(appendedState);
});

test("provider or wallet-verification failures are blocked before persistence", async () => {
  let appendCalls = 0;
  const result = await observeStonV1PoolOnce({
    ...input,
    provider: provider({ getMasterchainAnchor: async () => { throw new Error("RPC unavailable"); } }),
    repository: repository({ append: async () => { appendCalls += 1; return undefined; } }),
  });
  assert.deepEqual(result, { accepted: false, stage: "read", reason: "RPC unavailable" });
  assert.equal(appendCalls, 0);
});

test("wallet reconciliation failures do not reach the repository", async () => {
  let appendCalls = 0;
  const result = await observeStonV1PoolOnce({
    ...input,
    provider: provider({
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
    repository: repository({ append: async () => { appendCalls += 1; return undefined; } }),
  });
  assert.equal(result.accepted, false);
  if (!result.accepted) assert.equal(result.stage, "read");
  assert.equal(appendCalls, 0);
});

test("repository rejection is reported as persistence failure, never accepted", async () => {
  const result = await observeStonV1PoolOnce({
    ...input,
    provider: provider(),
    repository: repository({
      append: async () => { throw new Error("duplicate or regressing masterchain seqno"); },
    }),
  });
  assert.deepEqual(result, {
    accepted: false,
    stage: "persist",
    reason: "duplicate or regressing masterchain seqno",
  });
});


test("refuses to append into a repository already scoped to another pool", async () => {
  let appendCalls = 0;
  const previous = {
    dex: "stonfi" as const,
    version: "v1" as const,
    poolAddress: "another-pool",
  } as Awaited<ReturnType<StonV1StateRepository["latest"]>>;
  const result = await observeStonV1PoolOnce({
    ...input,
    provider: provider(),
    repository: repository({
      latest: async () => previous,
      append: async () => { appendCalls += 1; return undefined; },
    }),
  });
  assert.deepEqual(result, {
    accepted: false,
    stage: "persist",
    reason: "Repository already contains observations for a different pool address",
  });
  assert.equal(appendCalls, 0);
});

test("repository latest-read failures fail closed before append", async () => {
  let appendCalls = 0;
  const result = await observeStonV1PoolOnce({
    ...input,
    provider: provider(),
    repository: repository({
      latest: async () => { throw new Error("journal read failed"); },
      append: async () => { appendCalls += 1; return undefined; },
    }),
  });
  assert.deepEqual(result, {
    accepted: false,
    stage: "persist",
    reason: "journal read failed",
  });
  assert.equal(appendCalls, 0);
});


test("refuses to append when the repository is already bound to another pool", async () => {
  let appendCalls = 0;
  const result = await observeStonV1PoolOnce({
    ...input,
    provider: provider(),
    repository: repository({
      latest: async () => ({ poolAddress: "another-pool" } as never),
      append: async () => { appendCalls += 1; return undefined; },
    }),
  });
  assert.deepEqual(result, {
    accepted: false,
    stage: "persist",
    reason: "STON.fi V1 repository contains a different pool; refusing cross-pool append",
  });
  assert.equal(appendCalls, 0);
});

test("surfaces skipped masterchain blocks without hiding the accepted transition", async () => {
  const result = await observeStonV1PoolOnce({
    ...input,
    provider: provider(),
    repository: repository({
      append: async () => ({
        status: "accepted",
        poolAddress: "pool",
        source: "https://toncenter.com/api/v2",
        previousSeqno: 39,
        currentSeqno: 42,
        seqnoDelta: 3,
        elapsedMs: 1000,
        reserve0DeltaRaw: "0",
        reserve1DeltaRaw: "0",
        token0Master: "master-0",
        token1Master: "master-1",
      }),
    }),
  });
  assert.equal(result.accepted, true);
  if (!result.accepted) return;
  assert.equal(result.sequenceGap, true);
  assert.equal(result.skippedMasterchainBlocks, 2);
});
