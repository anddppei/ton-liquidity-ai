import test from "node:test";
import assert from "node:assert/strict";
import { diagnoseStonV1ReserveChange, diagnoseStonV1ReserveChangeWindow } from "./stonfi-v1-reserve-anomaly.js";
import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";

function state(seqno: number, observedAt: string, reserve0Raw: string, reserve1Raw: string): StonV1VerifiedPoolState {
  const makeAudit = (walletAddress: string, jettonMasterAddress: string, balanceRaw: string) => ({
    walletAddress, ownerAddress: "pool-address", jettonMasterAddress, balanceRaw,
  });
  const makeReconciliation = (reserveRaw: string) => ({
    status: "matched" as const, reserveRaw, collectedProtocolFeeRaw: "0",
    expectedWalletBalanceRaw: reserveRaw, observedWalletBalanceRaw: reserveRaw,
  });
  return {
    dex: "stonfi", version: "v1", poolAddress: "pool-address", observedAt,
    source: "https://toncenter.com/api/v2",
    masterchainAnchor: { seqno, rootHash: seqno.toString(16).padStart(2, "0").repeat(32) },
    reserve0Raw, reserve1Raw, token0WalletAddress: "wallet-0", token1WalletAddress: "wallet-1",
    lpFeeRaw: "20", protocolFeeRaw: "5", referralFeeRaw: "3", lpFeeRate: 0.002,
    protocolFeeAddress: "protocol-wallet", collectedProtocolFee0Raw: "0", collectedProtocolFee1Raw: "0",
    token0WalletAudit: makeAudit("wallet-0", "master-0", reserve0Raw),
    token1WalletAudit: makeAudit("wallet-1", "master-1", reserve1Raw),
    token0BalanceReconciliation: makeReconciliation(reserve0Raw),
    token1BalanceReconciliation: makeReconciliation(reserve1Raw),
  };
}

test("reports reserve changes with exact basis-point arithmetic without trading action", () => {
  const result = diagnoseStonV1ReserveChange({
    previous: state(100, "2026-12-27T13:00:00.000Z", "100000", "200000"),
    current: state(101, "2026-12-27T13:00:05.000Z", "98000", "204000"),
    maxReserveChangeBps: 150,
  });
  assert.equal(result.status, "threshold_exceeded");
  assert.equal(result.reserve0DeltaRaw, "-2000");
  assert.equal(result.reserve1DeltaRaw, "4000");
  assert.equal(result.reserve0ChangeBps, 200);
  assert.equal(result.reserve1ChangeBps, 200);
  assert.equal(result.tradingAction, "none");
});

test("does not flag a change exactly at the configured threshold", () => {
  const result = diagnoseStonV1ReserveChange({
    previous: state(100, "2026-12-27T13:00:00.000Z", "100000", "200000"),
    current: state(101, "2026-12-27T13:00:05.000Z", "99000", "202000"),
    maxReserveChangeBps: 100,
  });
  assert.equal(result.status, "within_threshold");
  assert.equal(result.reserve0ChangeBps, 100);
  assert.equal(result.reserve1ChangeBps, 100);
});

test("rejects invalid thresholds and non-monotonic/unverified snapshots", () => {
  const previous = state(100, "2026-12-27T13:00:00.000Z", "100000", "200000");
  const current = state(101, "2026-12-27T13:00:05.000Z", "100000", "200000");
  for (const threshold of [0, -1, 10_001, 1.5, Number.NaN]) {
    assert.throws(() => diagnoseStonV1ReserveChange({ previous, current, maxReserveChangeBps: threshold }));
  }
  current.token0WalletAudit.balanceRaw = "99999";
  assert.throws(() => diagnoseStonV1ReserveChange({ previous, current, maxReserveChangeBps: 500 }));
});


test("uses exact integer comparisons when the displayed bps value is rounded down", () => {
  const result = diagnoseStonV1ReserveChange({
    previous: state(100, "2026-12-27T13:00:00.000Z", "3", "3"),
    current: state(101, "2026-12-27T13:00:05.000Z", "2", "3"),
    maxReserveChangeBps: 3333,
  });
  assert.equal(result.status, "threshold_exceeded");
  assert.equal(result.reserve0ChangeBps, 3333);
});

test("handles maximum 256-bit reserves without floating-point threshold errors", () => {
  const max = ((1n << 256n) - 1n).toString();
  const almostMax = (BigInt(max) - 1n).toString();
  const result = diagnoseStonV1ReserveChange({
    previous: state(100, "2026-12-27T13:00:00.000Z", max, max),
    current: state(101, "2026-12-27T13:00:05.000Z", almostMax, max),
    maxReserveChangeBps: 1,
  });
  assert.equal(result.status, "within_threshold");
  assert.equal(result.reserve0DeltaRaw, "-1");
  assert.equal(result.reserve0ChangeBps, 0);
});

test("reports one-sided reserve shocks without misclassifying the other reserve", () => {
  const result = diagnoseStonV1ReserveChange({
    previous: state(100, "2026-12-27T13:00:00.000Z", "100000", "200000"),
    current: state(101, "2026-12-27T13:00:05.000Z", "100000", "180000"),
    maxReserveChangeBps: 500,
  });
  assert.equal(result.status, "threshold_exceeded");
  assert.equal(result.reserve0ChangeBps, 0);
  assert.equal(result.reserve1ChangeBps, 1000);
});

test("diagnoses every adjacent transition in a retained window with stable event IDs", () => {
  const first = state(100, "2026-12-27T13:00:00.000Z", "100000", "200000");
  const second = state(101, "2026-12-27T13:00:05.000Z", "98000", "200000");
  const third = state(102, "2026-12-27T13:00:10.000Z", "98000", "190000");
  const result = diagnoseStonV1ReserveChangeWindow({
    states: [first, second, third],
    maxReserveChangeBps: 150,
  });
  assert.equal(result.transitionsChecked, 2);
  assert.equal(result.thresholdExceeded, 2);
  assert.equal(result.withinThreshold, 0);
  assert.equal(result.tradingAuthorized, false);
  assert.equal(result.diagnostics[0]?.eventId, "pool-address:100:101");
  assert.equal(result.diagnostics[1]?.eventId, "pool-address:101:102");
  const repeated = diagnoseStonV1ReserveChangeWindow({
    states: [first, second, third],
    maxReserveChangeBps: 150,
  });
  assert.deepEqual(repeated.diagnostics.map((item) => item.eventId),
    result.diagnostics.map((item) => item.eventId));
});

test("returns an empty diagnostic window for zero or one observation", () => {
  assert.deepEqual(diagnoseStonV1ReserveChangeWindow({
    states: [], maxReserveChangeBps: 100,
  }), { diagnostics: [], transitionsChecked: 0, thresholdExceeded: 0, withinThreshold: 0, tradingAuthorized: false });
  assert.equal(diagnoseStonV1ReserveChangeWindow({
    states: [state(100, "2026-12-27T13:00:00.000Z", "100000", "200000")],
    maxReserveChangeBps: 100,
  }).transitionsChecked, 0);
});

test("rejects duplicate or regressed observations instead of emitting duplicate events", () => {
  const first = state(100, "2026-12-27T13:00:00.000Z", "100000", "200000");
  const duplicate = state(100, "2026-12-27T13:00:05.000Z", "100000", "200000");
  assert.throws(() => diagnoseStonV1ReserveChangeWindow({
    states: [first, duplicate], maxReserveChangeBps: 100,
  }));
  assert.throws(() => diagnoseStonV1ReserveChangeWindow({
    states: [duplicate, first], maxReserveChangeBps: 100,
  }));
});

test("validates threshold even when the retained window has no transitions", () => {
  assert.throws(() => diagnoseStonV1ReserveChangeWindow({ states: [], maxReserveChangeBps: 0 }));
});