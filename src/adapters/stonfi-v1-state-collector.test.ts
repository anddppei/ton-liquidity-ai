import test from "node:test";
import assert from "node:assert/strict";
import { StonV1StateHistory } from "./stonfi-v1-state-history.js";
import type { StonV1StateRepository } from "./stonfi-v1-state-repository.js";
import { collectAndPersistStonV1PoolState } from "./stonfi-v1-state-collector.js";
import type { StonV1PoolStateProvider } from "./stonfi-v1-pool-state.js";

function provider(options: {
  seqno?: number;
  poolAddress?: string;
  reserve0Raw?: string;
  reserve1Raw?: string;
  wallet0BalanceRaw?: string;
  wallet1BalanceRaw?: string;
} = {}): StonV1PoolStateProvider {
  const seqno = options.seqno ?? 100;
  const poolAddress = options.poolAddress ?? "pool-address";
  const reserve0Raw = options.reserve0Raw ?? "1000";
  const reserve1Raw = options.reserve1Raw ?? "2000";
  return {
    source: "https://toncenter.com/api/v2",
    getMasterchainAnchor: async () => ({ seqno, rootHash: seqno.toString(16).padStart(64, "0") }),
    getPoolData: async () => ({
      anchor: { seqno, rootHash: seqno.toString(16).padStart(64, "0") },
      value: {
        reserve0Raw,
        reserve1Raw,
        token0WalletAddress: "wallet-0",
        token1WalletAddress: "wallet-1",
        lpFeeRaw: "20",
        protocolFeeRaw: "5",
        referralFeeRaw: "3",
        protocolFeeAddress: "protocol-wallet",
        collectedProtocolFee0Raw: "0",
        collectedProtocolFee1Raw: "0",
      },
    }),
    getLpWalletData: async (walletAddress, atSeqno) => ({
      anchor: { seqno: atSeqno, rootHash: seqno.toString(16).padStart(64, "0") },
      value: {
        walletAddress,
        ownerAddress: poolAddress,
        jettonMasterAddress: walletAddress === "wallet-0" ? "master-0" : "master-1",
        balanceRaw: walletAddress === "wallet-0"
          ? (options.wallet0BalanceRaw ?? reserve0Raw)
          : (options.wallet1BalanceRaw ?? reserve1Raw),
      },
    }),
    getLpWalletAddress: async () => { throw new Error("not used"); },
    getLpMinterData: async () => { throw new Error("not used"); },
    getExpectedLiquidity: async () => { throw new Error("not used"); },
  };
}

function repository(): { value: StonV1StateRepository; history: StonV1StateHistory } {
  const history = new StonV1StateHistory(10);
  return {
    history,
    value: {
      append: async (state) => history.append(state),
      latest: async () => history.latest(),
      list: async () => history.list(),
      close: async () => undefined,
    },
  };
}

test("collects one pinned verified STON.fi V1 state and persists it", async () => {
  const store = repository();
  const result = await collectAndPersistStonV1PoolState({
    provider: provider(),
    poolAddress: "pool-address",
    expectedToken0Master: "master-0",
    expectedToken1Master: "master-1",
    repository: store.value,
    now: () => Date.parse("2026-12-27T13:00:00.000Z"),
  });
  assert.equal(result.state.masterchainAnchor.seqno, 100);
  assert.equal(result.state.token0BalanceReconciliation.status, "matched");
  assert.equal(result.transition, undefined);
  assert.equal(store.history.size, 1);
  assert.equal((await store.value.latest())?.reserve1Raw, "2000");
});

test("appends only after all pool and wallet checks pass", async () => {
  const store = repository();
  await assert.rejects(collectAndPersistStonV1PoolState({
    provider: provider({ wallet0BalanceRaw: "1001" }),
    poolAddress: "pool-address",
    expectedToken0Master: "master-0",
    expectedToken1Master: "master-1",
    repository: store.value,
    now: () => Date.parse("2026-12-27T13:00:00.000Z"),
  }), /wallet balance mismatch/);
  assert.equal(store.history.size, 0);
});

test("refuses to write a different pool into an already-bound repository", async () => {
  const store = repository();
  await collectAndPersistStonV1PoolState({
    provider: provider(),
    poolAddress: "pool-address",
    expectedToken0Master: "master-0",
    expectedToken1Master: "master-1",
    repository: store.value,
    now: () => Date.parse("2026-12-27T13:00:00.000Z"),
  });
  await assert.rejects(collectAndPersistStonV1PoolState({
    provider: provider({ seqno: 101, poolAddress: "other-pool" }),
    poolAddress: "other-pool",
    expectedToken0Master: "master-0",
    expectedToken1Master: "master-1",
    repository: store.value,
    now: () => Date.parse("2026-12-27T13:00:01.000Z"),
  }), /already bound to a different pool/);
  assert.equal((await store.value.latest())?.poolAddress, "pool-address");
  assert.equal(store.history.size, 1);
});


test("does not report a collected state when repository append fails", async () => {
  let appendCalls = 0;
  const store = repository();
  const failing: StonV1StateRepository = {
    ...store.value,
    append: async () => {
      appendCalls += 1;
      throw new Error("journal capacity reached");
    },
  };
  await assert.rejects(collectAndPersistStonV1PoolState({
    provider: provider(),
    poolAddress: "pool-address",
    expectedToken0Master: "master-0",
    expectedToken1Master: "master-1",
    repository: failing,
    now: () => Date.parse("2026-12-27T13:00:00.000Z"),
  }), /journal capacity reached/);
  assert.equal(appendCalls, 1);
  assert.equal(store.history.size, 0);
});

test("does not append when repository head lookup fails", async () => {
  let appendCalls = 0;
  const store = repository();
  const failing: StonV1StateRepository = {
    ...store.value,
    latest: async () => { throw new Error("repository unavailable"); },
    append: async (state) => {
      appendCalls += 1;
      return store.value.append(state);
    },
  };
  await assert.rejects(collectAndPersistStonV1PoolState({
    provider: provider(),
    poolAddress: "pool-address",
    expectedToken0Master: "master-0",
    expectedToken1Master: "master-1",
    repository: failing,
    now: () => Date.parse("2026-12-27T13:00:00.000Z"),
  }), /repository unavailable/);
  assert.equal(appendCalls, 0);
  assert.equal(store.history.size, 0);
});


test("returns exact forward-sequence diagnostics for the next accepted observation", async () => {
  const store = repository();
  await collectAndPersistStonV1PoolState({
    provider: provider({ seqno: 100 }),
    poolAddress: "pool-address",
    expectedToken0Master: "master-0",
    expectedToken1Master: "master-1",
    repository: store.value,
    now: () => Date.parse("2026-12-27T13:00:00.000Z"),
  });
  const next = await collectAndPersistStonV1PoolState({
    provider: provider({ seqno: 102, reserve0Raw: "1100", reserve1Raw: "1900" }),
    poolAddress: "pool-address",
    expectedToken0Master: "master-0",
    expectedToken1Master: "master-1",
    repository: store.value,
    now: () => Date.parse("2026-12-27T13:00:02.000Z"),
  });
  assert.deepEqual(next.transition && {
    previousSeqno: next.transition.previousSeqno,
    currentSeqno: next.transition.currentSeqno,
    seqnoDelta: next.transition.seqnoDelta,
    reserve0DeltaRaw: next.transition.reserve0DeltaRaw,
    reserve1DeltaRaw: next.transition.reserve1DeltaRaw,
  }, {
    previousSeqno: 100,
    currentSeqno: 102,
    seqnoDelta: 2,
    reserve0DeltaRaw: "100",
    reserve1DeltaRaw: "-100",
  });
  assert.equal(store.history.size, 2);
});
