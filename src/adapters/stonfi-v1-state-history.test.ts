import test from "node:test";
import assert from "node:assert/strict";
import { StonV1StateHistory } from "./stonfi-v1-state-history.js";
import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";

function state(seqno: number, observedAt: string, root: string): StonV1VerifiedPoolState {
  return {
    dex: "stonfi", version: "v1", poolAddress: "pool-address",
    observedAt, source: "https://toncenter.com/api/v2",
    masterchainAnchor: { seqno, rootHash: root.repeat(32) },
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

test("appends only forward-validated states and returns transition metadata", () => {
  const history = new StonV1StateHistory(2);
  assert.equal(history.append(state(100, "2026-12-27T13:00:00.000Z", "ab")), undefined);
  const transition = history.append(state(102, "2026-12-27T13:00:02.000Z", "cd"));
  assert.equal(transition?.seqnoDelta, 2);
  assert.equal(history.size, 2);
});

test("rejected transition does not mutate history", () => {
  const history = new StonV1StateHistory();
  history.append(state(100, "2026-12-27T13:00:00.000Z", "ab"));
  assert.throws(() => history.append(state(100, "2026-12-27T13:00:01.000Z", "ab")), /duplicate masterchain snapshot/);
  assert.equal(history.size, 1);
  assert.equal(history.latest()?.masterchainAnchor.seqno, 100);
});

test("bounds history and returns defensive nested copies", () => {
  const history = new StonV1StateHistory(2);
  history.append(state(100, "2026-12-27T13:00:00.000Z", "ab"));
  history.append(state(101, "2026-12-27T13:00:01.000Z", "cd"));
  history.append(state(102, "2026-12-27T13:00:02.000Z", "ef"));
  assert.deepEqual(history.list().map((entry) => entry.masterchainAnchor.seqno), [101, 102]);
  const latest = history.latest();
  assert.ok(latest);
  latest.masterchainAnchor.seqno = 1;
  latest.token0WalletAudit.balanceRaw = "1";
  assert.equal(history.latest()?.masterchainAnchor.seqno, 102);
  assert.equal(history.latest()?.token0WalletAudit.balanceRaw, "1000");
});

test("rejects invalid retention settings", () => {
  assert.throws(() => new StonV1StateHistory(0), /positive safe integer/);
  assert.throws(() => new StonV1StateHistory(1.5), /positive safe integer/);
});

test("rejects an invalid first snapshot without creating history", () => {
  const history = new StonV1StateHistory();
  assert.throws(() => history.append(state(100, "2026-02-30T13:00:00.000Z", "ab")), /invalid calendar date\/time/);
  assert.equal(history.size, 0);
  assert.equal(history.latest(), undefined);
});
