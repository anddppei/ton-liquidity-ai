import test from "node:test";
import assert from "node:assert/strict";
import { assessStonV1PoolUsdValuation } from "./stonfi-v1-valuation.js";

const observedAt = "2026-12-27T13:00:00.000Z";
const pool = {
  dex: "stonfi" as const,
  version: "v1" as const,
  poolAddress: "pool",
  observedAt,
  source: "https://toncenter.com/api/v2",
  masterchainAnchor: { seqno: 42, rootHash: "ab".repeat(32) },
  reserve0Raw: "1000000000",
  reserve1Raw: "200000000",
  token0WalletAddress: "wallet-0",
  token1WalletAddress: "wallet-1",
  lpFeeRaw: "20",
  protocolFeeRaw: "5",
  referralFeeRaw: "3",
  lpFeeRate: 0.002,
  protocolFeeAddress: "protocol",
  collectedProtocolFee0Raw: "0",
  collectedProtocolFee1Raw: "0",
  token0WalletAudit: { walletAddress: "wallet-0", ownerAddress: "pool", jettonMasterAddress: "master-0", balanceRaw: "1000000000" },
  token1WalletAudit: { walletAddress: "wallet-1", ownerAddress: "pool", jettonMasterAddress: "master-1", balanceRaw: "200000000" },
  token0BalanceReconciliation: { status: "matched" as const, reserveRaw: "1000000000", collectedProtocolFeeRaw: "0", expectedWalletBalanceRaw: "1000000000", observedWalletBalanceRaw: "1000000000" },
  token1BalanceReconciliation: { status: "matched" as const, reserveRaw: "200000000", collectedProtocolFeeRaw: "0", expectedWalletBalanceRaw: "200000000", observedWalletBalanceRaw: "200000000" },
};
const metadata = (masterAddress: string, decimals: number) => ({
  status: "ready" as const, masterAddress, resolverId: "registry",
  name: "Token", symbol: "TKN", decimals, observedAt,
});
const price = (masterAddress: string, priceUsd: number) => ({
  status: "ready" as const, masterAddress, priceUsd, sourceCount: 3,
  sourceIds: ["a", "b", "c"], oldestObservedAt: observedAt,
  newestObservedAt: observedAt, maxDeviationFraction: 0.01,
});

test("values both verified reserves using matching metadata and independent price consensus", () => {
  const result = assessStonV1PoolUsdValuation({
    pool,
    token0Metadata: metadata("master-0", 9),
    token1Metadata: metadata("master-1", 6),
    token0Price: price("master-0", 2),
    token1Price: price("master-1", 0.5),
    policy: { maxObservationSkewMs: 1_000 },
  });
  assert.equal(result.token0Amount, "1");
  assert.equal(result.token1Amount, "200");
  assert.equal(result.tvlUsd, 102);
  assert.equal(result.valuationMethod, "verified-v1-reserves-times-independent-median-prices");
});

test("rejects token-order/master mismatches and unaligned observations", () => {
  assert.throws(() => assessStonV1PoolUsdValuation({
    pool, token0Metadata: metadata("master-1", 9), token1Metadata: metadata("master-0", 6),
    token0Price: price("master-1", 2), token1Price: price("master-0", 0.5),
    policy: { maxObservationSkewMs: 1_000 },
  }), /exact pool token masters and order/);
  assert.throws(() => assessStonV1PoolUsdValuation({
    pool, token0Metadata: { ...metadata("master-0", 9), observedAt: "2026-12-27T12:00:00Z" },
    token1Metadata: metadata("master-1", 6), token0Price: price("master-0", 2),
    token1Price: price("master-1", 0.5), policy: { maxObservationSkewMs: 1_000 },
  }), /not sufficiently time-aligned/);
});

test("rejects forged price consensus with duplicate sources, invalid price or reversed time window", () => {
  const base = {
    pool,
    token0Metadata: metadata("master-0", 9),
    token1Metadata: metadata("master-1", 6),
    token0Price: price("master-0", 2),
    token1Price: price("master-1", 0.5),
    policy: { maxObservationSkewMs: 1_000 },
  };
  assert.throws(() => assessStonV1PoolUsdValuation({
    ...base,
    token0Price: { ...base.token0Price, sourceIds: ["a", "a", "c"] },
  }), /source accounting is inconsistent/);
  assert.throws(() => assessStonV1PoolUsdValuation({
    ...base,
    token1Price: { ...base.token1Price, priceUsd: Number.NaN },
  }), /consensus price must be finite and positive/);
  assert.throws(() => assessStonV1PoolUsdValuation({
    ...base,
    token1Price: { ...base.token1Price, oldestObservedAt: "2026-12-27T13:00:01Z" },
  }), /observation window is invalid/);
});

test("rejects non-canonical source IDs and non-canonical consensus timestamps", () => {
  const base = {
    pool,
    token0Metadata: metadata("master-0", 9),
    token1Metadata: metadata("master-1", 6),
    token0Price: price("master-0", 2),
    token1Price: price("master-1", 0.5),
    policy: { maxObservationSkewMs: 1_000 },
  };
  assert.throws(() => assessStonV1PoolUsdValuation({
    ...base,
    token0Price: { ...base.token0Price, sourceIds: ["a", " b", "c"] },
  }), /source accounting is inconsistent/);
  assert.throws(() => assessStonV1PoolUsdValuation({
    ...base,
    token1Price: { ...base.token1Price, sourceIds: ["d", "e\\n", "f"] },
  }), /source accounting is inconsistent/);
  assert.throws(() => assessStonV1PoolUsdValuation({
    ...base,
    token0Price: { ...base.token0Price, oldestObservedAt: "2026-12-27T13:00:00+00:00" },
  }), /observation window is invalid/);
});

test("rejects unreconciled pool state and invalid numeric valuation", () => {
  assert.throws(() => assessStonV1PoolUsdValuation({
    pool: { ...pool, token1BalanceReconciliation: { ...pool.token1BalanceReconciliation, status: "blocked" as never } },
    token0Metadata: metadata("master-0", 9), token1Metadata: metadata("master-1", 6),
    token0Price: price("master-0", 2), token1Price: price("master-1", 0.5),
    policy: { maxObservationSkewMs: 1_000 },
  }), /fully verified/);
  assert.throws(() => assessStonV1PoolUsdValuation({
    pool, token0Metadata: metadata("master-0", 9), token1Metadata: metadata("master-1", 6),
    token0Price: price("master-0", Number.MAX_VALUE), token1Price: price("master-1", Number.MAX_VALUE),
    policy: { maxObservationSkewMs: 1_000 },
  }), /numeric precision/);
});
