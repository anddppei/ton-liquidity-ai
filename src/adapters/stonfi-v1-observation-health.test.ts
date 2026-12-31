import test from "node:test";
import assert from "node:assert/strict";
import { assessStonV1ObservationHealth } from "./stonfi-v1-observation-health.js";
import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";
import type { StonV1StateRepository } from "./stonfi-v1-state-repository.js";

function state(seqno: number, observedAt: string): StonV1VerifiedPoolState {
  return {
    dex: "stonfi", version: "v1", poolAddress: "pool-address",
    observedAt, source: "https://toncenter.com/api/v2",
    masterchainAnchor: { seqno, rootHash: seqno.toString(16).padStart(2, "0").repeat(32) },
    reserve0Raw: "1000", reserve1Raw: "2000",
    token0WalletAddress: "wallet-0", token1WalletAddress: "wallet-1",
    lpFeeRaw: "20", protocolFeeRaw: "5", referralFeeRaw: "3", lpFeeRate: 0.002,
    protocolFeeAddress: "protocol-wallet",
    collectedProtocolFee0Raw: "0", collectedProtocolFee1Raw: "0",
    token0WalletAudit: {
      walletAddress: "wallet-0", ownerAddress: "pool-address",
      jettonMasterAddress: "master-0", balanceRaw: "1000",
    },
    token1WalletAudit: {
      walletAddress: "wallet-1", ownerAddress: "pool-address",
      jettonMasterAddress: "master-1", balanceRaw: "2000",
    },
    token0BalanceReconciliation: {
      status: "matched", reserveRaw: "1000", collectedProtocolFeeRaw: "0",
      expectedWalletBalanceRaw: "1000", observedWalletBalanceRaw: "1000",
    },
    token1BalanceReconciliation: {
      status: "matched", reserveRaw: "2000", collectedProtocolFeeRaw: "0",
      expectedWalletBalanceRaw: "2000", observedWalletBalanceRaw: "2000",
    },
  };
}

function repository(states: StonV1VerifiedPoolState[]): StonV1StateRepository {
  return {
    append: async () => undefined,
    latest: async () => states.length > 0 ? states[states.length - 1] : undefined,
    list: async () => states.map((item) => structuredClone(item)),
    close: async () => undefined,
  };
}

const nowMs = Date.parse("2026-12-27T13:01:00.000Z");

test("reports no data without inventing freshness", async () => {
  const result = await assessStonV1ObservationHealth({
    repository: repository([]), nowMs, maxAgeMs: 30_000,
  });
  assert.equal(result.status, "no_data");
  assert.equal(result.ageMs, null);
  assert.equal(result.coverage, "retained_window_only");
});

test("reports a fresh contiguous retained window", async () => {
  const result = await assessStonV1ObservationHealth({
    repository: repository([
      state(100, "2026-12-27T13:00:50.000Z"),
      state(101, "2026-12-27T13:00:55.000Z"),
      state(102, "2026-12-27T13:01:00.000Z"),
    ]),
    nowMs,
    maxAgeMs: 30_000,
  });
  assert.equal(result.status, "fresh_contiguous");
  assert.equal(result.gapsDetected, 0);
  assert.equal(result.skippedMasterchainBlocks, 0);
  assert.equal(result.latestSeqno, 102);
});

test("reports gaps and counts skipped masterchain seqnos within retained history", async () => {
  const result = await assessStonV1ObservationHealth({
    repository: repository([
      state(100, "2026-12-27T13:00:50.000Z"),
      state(103, "2026-12-27T13:00:55.000Z"),
      state(108, "2026-12-27T13:01:00.000Z"),
    ]),
    nowMs,
    maxAgeMs: 30_000,
  });
  assert.equal(result.status, "fresh_with_gaps");
  assert.equal(result.gapsDetected, 2);
  assert.equal(result.skippedMasterchainBlocks, 6);
});

test("stale data takes precedence over continuity status", async () => {
  const result = await assessStonV1ObservationHealth({
    repository: repository([
      state(100, "2026-12-27T12:59:00.000Z"),
      state(101, "2026-12-27T12:59:30.000Z"),
    ]),
    nowMs,
    maxAgeMs: 10_000,
  });
  assert.equal(result.status, "stale");
  assert.equal(result.ageMs, 90_000);
});

test("rejects future-dated and non-monotonic retained data as invalid", async () => {
  const future = await assessStonV1ObservationHealth({
    repository: repository([state(101, "2026-12-27T13:01:01.000Z")]),
    nowMs,
    maxAgeMs: 30_000,
  });
  assert.equal(future.status, "invalid_data");

  const unordered = await assessStonV1ObservationHealth({
    repository: repository([
      state(101, "2026-12-27T13:00:55.000Z"),
      state(100, "2026-12-27T13:00:56.000Z"),
    ]),
    nowMs,
    maxAgeMs: 30_000,
  });
  assert.equal(unordered.status, "invalid_data");
});

test("validates health policy arguments", async () => {
  await assert.rejects(
    assessStonV1ObservationHealth({ repository: repository([]), nowMs: Number.NaN, maxAgeMs: 1 }),
    /nowMs must be finite/,
  );
  await assert.rejects(
    assessStonV1ObservationHealth({ repository: repository([]), nowMs, maxAgeMs: 0 }),
    /maxAgeMs must be a positive safe integer/,
  );
});


test("rejects timezone-less and impossible calendar timestamps", async () => {
  for (const observedAt of ["2026-12-27T13:00:00", "2026-02-30T13:00:00.000Z"]) {
    const result = await assessStonV1ObservationHealth({
      repository: repository([state(100, observedAt)]),
      nowMs,
      maxAgeMs: 30_000,
    });
    assert.equal(result.status, "invalid_data");
  }
});

test("rejects mixed pool versions or provider sources in one retained history", async () => {
  const changedSource = state(101, "2026-12-27T13:00:55.000Z");
  changedSource.source = "https://different-provider.example/api";
  const sourceResult = await assessStonV1ObservationHealth({
    repository: repository([
      state(100, "2026-12-27T13:00:50.000Z"),
      changedSource,
    ]),
    nowMs,
    maxAgeMs: 30_000,
  });
  assert.equal(sourceResult.status, "invalid_data");

  const changedVersion = {
    ...state(101, "2026-12-27T13:00:55.000Z"),
    version: "v2",
  } as unknown as StonV1VerifiedPoolState;
  const versionResult = await assessStonV1ObservationHealth({
    repository: repository([
      state(100, "2026-12-27T13:00:50.000Z"),
      changedVersion,
    ]),
    nowMs,
    maxAgeMs: 30_000,
  });
  assert.equal(versionResult.status, "invalid_data");
});


test("rejects malformed or credential-bearing provider source URLs", async () => {
  for (const source of [
    "https://",
    "https://user:secret@provider.example/api",
    "http://provider.example/api",
    "https://provider.example/api?api_key=secret",
    "https://provider.example/api#credential-fragment",
  ]) {
    const item = state(100, "2026-12-27T13:00:55.000Z");
    item.source = source;
    const result = await assessStonV1ObservationHealth({
      repository: repository([item]),
      nowMs,
      maxAgeMs: 30_000,
    });
    assert.equal(result.status, "invalid_data");
  }
});


test("rejects retained observations whose wallet reconciliation was corrupted", async () => {
  const corrupted = state(100, "2026-12-27T13:00:55.000Z");
  corrupted.token0WalletAudit.balanceRaw = "999";
  const result = await assessStonV1ObservationHealth({
    repository: repository([corrupted]),
    nowMs,
    maxAgeMs: 30_000,
  });
  assert.equal(result.status, "invalid_data");
});

test("rejects token master or wallet identity changes inside retained history", async () => {
  const changedMaster = state(101, "2026-12-27T13:00:56.000Z");
  changedMaster.token1WalletAudit.jettonMasterAddress = "different-master";
  const masterResult = await assessStonV1ObservationHealth({
    repository: repository([
      state(100, "2026-12-27T13:00:55.000Z"),
      changedMaster,
    ]),
    nowMs,
    maxAgeMs: 30_000,
  });
  assert.equal(masterResult.status, "invalid_data");

  const changedWallet = state(101, "2026-12-27T13:00:56.000Z");
  changedWallet.token0WalletAddress = "different-wallet";
  changedWallet.token0WalletAudit.walletAddress = "different-wallet";
  const walletResult = await assessStonV1ObservationHealth({
    repository: repository([
      state(100, "2026-12-27T13:00:55.000Z"),
      changedWallet,
    ]),
    nowMs,
    maxAgeMs: 30_000,
  });
  assert.equal(walletResult.status, "invalid_data");
});


test("fails closed when retained storage returns malformed runtime values", async () => {
  const malformedRepository = (value: unknown) => ({
    append: async () => undefined,
    latest: async () => undefined,
    list: async () => value,
    close: async () => undefined,
  }) as unknown as StonV1StateRepository;

  for (const value of [null, {}, "corrupt", [null], [42]]) {
    const result = await assessStonV1ObservationHealth({
      repository: malformedRepository(value),
      nowMs,
      maxAgeMs: 30_000,
    });
    assert.equal(result.status, "invalid_data");
    assert.equal(result.latestSeqno, null);
    assert.equal(result.latestObservedAt, null);
  }
});


test("fails closed when retained history storage rejects its read", async () => {
  const repositoryWithReadFailure = {
    append: async () => undefined,
    latest: async () => undefined,
    list: async () => { throw new Error("postgres://user:secret@db.example/private"); },
    close: async () => undefined,
  } as unknown as StonV1StateRepository;

  const result = await assessStonV1ObservationHealth({
    repository: repositoryWithReadFailure,
    nowMs,
    maxAgeMs: 30_000,
  });
  assert.equal(result.status, "unavailable");
  assert.equal(result.historySize, 0);
  assert.equal(result.latestSeqno, null);
  assert.equal(result.latestObservedAt, null);
  assert.equal(result.ageMs, null);
});


test("keeps malformed retained values classified as invalid data rather than unavailable", async () => {
  const malformedRepository = {
    append: async () => undefined,
    latest: async () => undefined,
    list: async () => null,
    close: async () => undefined,
  } as unknown as StonV1StateRepository;
  const result = await assessStonV1ObservationHealth({
    repository: malformedRepository,
    nowMs,
    maxAgeMs: 30_000,
  });
  assert.equal(result.status, "invalid_data");
});
