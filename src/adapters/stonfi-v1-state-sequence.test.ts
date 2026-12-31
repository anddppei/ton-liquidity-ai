import test from "node:test";
import assert from "node:assert/strict";
import { validateStonV1StateSnapshot, validateStonV1StateTransition } from "./stonfi-v1-state-sequence.js";
import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";

function state(overrides: Partial<StonV1VerifiedPoolState> = {}): StonV1VerifiedPoolState {
  return {
    dex: "stonfi",
    version: "v1",
    poolAddress: "pool-address",
    observedAt: "2026-12-27T13:00:00.000Z",
    source: "https://toncenter.com/api/v2",
    masterchainAnchor: { seqno: 100, rootHash: "ab".repeat(32) },
    reserve0Raw: "1000",
    reserve1Raw: "2000",
    token0WalletAddress: "wallet-0",
    token1WalletAddress: "wallet-1",
    lpFeeRaw: "20",
    protocolFeeRaw: "5",
    referralFeeRaw: "3",
    lpFeeRate: 0.002,
    protocolFeeAddress: "protocol-wallet",
    collectedProtocolFee0Raw: "0",
    collectedProtocolFee1Raw: "0",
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
    ...overrides,
  };
}

test("accepts a forward state sequence and reports reserve deltas and seqno gaps", () => {
  const result = validateStonV1StateTransition(
    state(),
    state({
      observedAt: "2026-12-27T13:00:05.000Z",
      masterchainAnchor: { seqno: 107, rootHash: "cd".repeat(32) },
      reserve0Raw: "1250",
      reserve1Raw: "1800",
      token0WalletAudit: { ...state().token0WalletAudit, balanceRaw: "1250" },
      token1WalletAudit: { ...state().token1WalletAudit, balanceRaw: "1800" },
      token0BalanceReconciliation: {
        status: "matched", reserveRaw: "1250", collectedProtocolFeeRaw: "0",
        expectedWalletBalanceRaw: "1250", observedWalletBalanceRaw: "1250",
      },
      token1BalanceReconciliation: {
        status: "matched", reserveRaw: "1800", collectedProtocolFeeRaw: "0",
        expectedWalletBalanceRaw: "1800", observedWalletBalanceRaw: "1800",
      },
    }),
  );
  assert.equal(result.status, "accepted");
  assert.equal(result.seqnoDelta, 7);
  assert.equal(result.elapsedMs, 5000);
  assert.equal(result.reserve0DeltaRaw, "250");
  assert.equal(result.reserve1DeltaRaw, "-200");
});

test("rejects duplicate seqno even when root hash matches", () => {
  assert.throws(() => validateStonV1StateTransition(state(), state({
    observedAt: "2026-12-27T13:00:01.000Z",
  })), /duplicate masterchain snapshot/);
});

test("rejects conflicting roots at one seqno and seqno regression", () => {
  assert.throws(() => validateStonV1StateTransition(state(), state({
    observedAt: "2026-12-27T13:00:01.000Z",
    masterchainAnchor: { seqno: 100, rootHash: "cd".repeat(32) },
  })), /conflicting masterchain roots/);
  assert.throws(() => validateStonV1StateTransition(state(), state({
    observedAt: "2026-12-27T13:00:01.000Z",
    masterchainAnchor: { seqno: 99, rootHash: "cd".repeat(32) },
  })), /seqno regressed/);
});

test("rejects changed pool, provider source, token order and wallet identity", () => {
  const next = { observedAt: "2026-12-27T13:00:01.000Z", masterchainAnchor: { seqno: 101, rootHash: "cd".repeat(32) } };
  assert.throws(() => validateStonV1StateTransition(state(), state({
    ...next,
    poolAddress: "other-pool",
    token0WalletAudit: { ...state().token0WalletAudit, ownerAddress: "other-pool" },
    token1WalletAudit: { ...state().token1WalletAudit, ownerAddress: "other-pool" },
  })), /pool address changed/);
  assert.throws(() => validateStonV1StateTransition(state(), state({ ...next, source: "https://other.example/rpc" })), /provider source changed/);
  assert.throws(() => validateStonV1StateTransition(state(), state({
    ...next,
    token1WalletAudit: { ...state().token1WalletAudit, jettonMasterAddress: "master-2" },
  })), /token master identity or token order changed/);
  assert.throws(() => validateStonV1StateTransition(state(), state({
    ...next,
    token0WalletAddress: "other-wallet",
    token0WalletAudit: { ...state().token0WalletAudit, walletAddress: "other-wallet" },
  })), /token-wallet identity changed/);
});

test("rejects unverified wallet reconciliation and non-monotonic timestamps", () => {
  const next = { masterchainAnchor: { seqno: 101, rootHash: "cd".repeat(32) } };
  assert.throws(() => validateStonV1StateTransition(state(), state({
    ...next,
    observedAt: "2026-12-27T13:00:01.000Z",
    token0BalanceReconciliation: undefined as never,
  })), /not reconciled/);
  assert.throws(() => validateStonV1StateTransition(state(), state({
    ...next,
    observedAt: "2026-12-27T12:59:59.000Z",
  })), /timestamp is not strictly increasing/);
});

test("rejects provider source URLs with query strings or fragments", () => {
  for (const source of [
    "https://toncenter.com/api/v2?api_key=secret",
    "https://toncenter.com/api/v2#credential-fragment",
  ]) {
    assert.throws(
      () => validateStonV1StateSnapshot(state({ source })),
      /without query or fragment/,
    );
  }
});

test("normalizes equivalent source URL spelling and rejects malformed timestamps", () => {
  const result = validateStonV1StateTransition(
    state(),
    state({
      source: "https://TONCENTER.com:443/api/v2",
      observedAt: "2026-12-27T13:00:01.000Z",
      masterchainAnchor: { seqno: 101, rootHash: "cd".repeat(32) },
    }),
  );
  assert.equal(result.source, "https://toncenter.com/api/v2");
  assert.throws(() => validateStonV1StateTransition(state(), state({
    observedAt: "not-a-date",
    masterchainAnchor: { seqno: 101, rootHash: "cd".repeat(32) },
  })), /timezone-qualified ISO timestamp/);
});


test("recomputes wallet accounting instead of trusting a matched status flag", () => {
  const next = {
    observedAt: "2026-12-27T13:00:01.000Z",
    masterchainAnchor: { seqno: 101, rootHash: "cd".repeat(32) },
  };
  assert.throws(() => validateStonV1StateTransition(state(), state({
    ...next,
    token0WalletAudit: { ...state().token0WalletAudit, balanceRaw: "1001" },
  })), /wallet balance reconciliation is inconsistent/);
  assert.throws(() => validateStonV1StateTransition(state(), state({
    ...next,
    token1WalletAudit: { ...state().token1WalletAudit, ownerAddress: "other-pool" },
  })), /wallet audit identity does not match/);
});


test("validates a standalone first snapshot and checks fee encoding", () => {
  assert.doesNotThrow(() => validateStonV1StateSnapshot(state()));
  assert.throws(() => validateStonV1StateSnapshot(state({
    observedAt: "2026-02-30T13:00:00.000Z",
  })), /invalid calendar date\/time/);
  assert.throws(() => validateStonV1StateSnapshot(state({
    lpFeeRate: 0.003,
  })), /lpFeeRate does not match lpFeeRaw/);
  assert.throws(() => validateStonV1StateSnapshot(state({
    protocolFeeRaw: "10001",
  })), /exceeds the 10,000 fee divider/);
});

test("validates optional execution block metadata before accepting a snapshot", () => {
  const valid = {
    workchain: 0,
    shard: "0",
    seqno: 77,
    rootHash: "cd".repeat(32),
    fileHash: "ef".repeat(32),
  };
  assert.doesNotThrow(() => validateStonV1StateSnapshot(state({ executionBlock: valid })));

  const invalidBlocks = [
    { ...valid, workchain: 2 ** 31 },
    { ...valid, workchain: 0.5 },
    { ...valid, shard: "01" },
    { ...valid, shard: "-0" },
    { ...valid, shard: "9223372036854775808" },
    { ...valid, seqno: -1 },
    { ...valid, seqno: Number.MAX_SAFE_INTEGER + 1 },
    { ...valid, rootHash: "not-a-hash" },
    { ...valid, fileHash: "ab".repeat(31) },
    null,
  ];
  for (const executionBlock of invalidBlocks) {
    assert.throws(
      () => validateStonV1StateSnapshot(state({ executionBlock: executionBlock as never })),
      /execution block/,
    );
  }
});

test("bounds raw reserves and wallet balances before BigInt accounting", () => {
  const above256Bits = (1n << 256n).toString();
  assert.throws(() => validateStonV1StateSnapshot(state({
    reserve0Raw: above256Bits,
  })), /256-bit raw amount limit/);
  assert.throws(() => validateStonV1StateSnapshot(state({
    reserve1Raw: "9".repeat(10_000),
  })), /bounded positive atomic integer/);
  assert.throws(() => validateStonV1StateSnapshot(state({
    token0WalletAudit: { ...state().token0WalletAudit, balanceRaw: above256Bits },
  })), /256-bit raw amount limit/);
});

