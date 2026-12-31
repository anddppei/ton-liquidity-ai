import test from "node:test";
import assert from "node:assert/strict";
import { estimateStonV1FeeApr as calculateStonV1FeeApr } from "./stonfi-v1-fee-apr.js";
import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";
import type { StonV1PoolUsdValuation } from "./stonfi-v1-valuation.js";
import type { PoolVolumeConsensus, TrustedPoolVolumeSource } from "./pool-volume.js";

const trustedSources: TrustedPoolVolumeSource[] = [{ sourceId: "a", providerGroup: "group-a" }, { sourceId: "b", providerGroup: "group-b" }, { sourceId: "c", providerGroup: "group-c" }];
function estimateStonV1FeeApr(input: Omit<Parameters<typeof calculateStonV1FeeApr>[0], "trustedSources"> & { trustedSources?: readonly TrustedPoolVolumeSource[] }) {
  return calculateStonV1FeeApr({ ...input, trustedSources: input.trustedSources ?? trustedSources });
}

const observedAt = "2026-12-27T12:59:00.000Z";
const pool = {
  dex: "stonfi" as const, version: "v1" as const, poolAddress: "EQpool",
  observedAt, source: "https://toncenter.com/api/v2",
  masterchainAnchor: { seqno: 42, rootHash: "ab".repeat(32) },
  reserve0Raw: "1000000000", reserve1Raw: "200000000",
  token0WalletAddress: "wallet-0", token1WalletAddress: "wallet-1",
  lpFeeRaw: "20", protocolFeeRaw: "5", referralFeeRaw: "3",
  lpFeeRate: 0.002, protocolFeeAddress: "protocol",
  collectedProtocolFee0Raw: "0", collectedProtocolFee1Raw: "0",
  token0WalletAudit: { walletAddress: "wallet-0", ownerAddress: "EQpool", jettonMasterAddress: "master-0", balanceRaw: "1000000000" },
  token1WalletAudit: { walletAddress: "wallet-1", ownerAddress: "EQpool", jettonMasterAddress: "master-1", balanceRaw: "200000000" },
  token0BalanceReconciliation: { status: "matched" as const, reserveRaw: "1000000000", collectedProtocolFeeRaw: "0", expectedWalletBalanceRaw: "1000000000", observedWalletBalanceRaw: "1000000000" },
  token1BalanceReconciliation: { status: "matched" as const, reserveRaw: "200000000", collectedProtocolFeeRaw: "0", expectedWalletBalanceRaw: "200000000", observedWalletBalanceRaw: "200000000" },
} satisfies StonV1VerifiedPoolState;
const valuation = {
  status: "ready", poolAddress: "EQpool", token0Master: "master-0", token1Master: "master-1",
  token0Amount: "1", token1Amount: "200", token0PriceUsd: 2, token1PriceUsd: 0.5,
  tvlUsd: 102, observedAt,
  priceSourceIds: { token0: ["a", "b", "c"], token1: ["d", "e", "f"] },
  valuationMethod: "verified-v1-reserves-times-independent-median-prices",
} satisfies StonV1PoolUsdValuation;
const volume = {
  status: "ready", poolId: "canonical-pool-1", dex: "stonfi", volume24hUsd: 100_000,
  sourceCount: 3, sourceIds: ["a", "b", "c"],
  sources: [{ sourceId: "a", providerGroup: "group-a" }, { sourceId: "b", providerGroup: "group-b" }, { sourceId: "c", providerGroup: "group-c" }],
  windowStart: "2026-12-26T12:59:00.000Z", windowEnd: observedAt,
  oldestObservedAt: observedAt, newestObservedAt: observedAt, maxDeviationFraction: 0.01,
} satisfies PoolVolumeConsensus;

test("binds verified STON.fi V1 LP fee, reserve TVL and matching volume into one screening result", () => {
  const result = estimateStonV1FeeApr({
    poolId: "canonical-pool-1", pool, valuation, volume, maxTimestampSkewMs: 1_000,
  });
  assert.equal(result.tvlUsd, 102);
  assert.equal(result.lpFeeRate, 0.002);
  assert.equal(result.annualizedFeeRevenueUsd, 73_000);
  assert.equal(result.feeAprPercent, 73_000 / 102 * 100);
});

test("rejects cross-pool valuation, wrong DEX or volume identity", () => {
  assert.throws(() => estimateStonV1FeeApr({
    poolId: "canonical-pool-1", pool, valuation: { ...valuation, poolAddress: "other" },
    volume, maxTimestampSkewMs: 1_000,
  }), /exact STON.fi V1 pool/);
  assert.throws(() => estimateStonV1FeeApr({
    poolId: "canonical-pool-1", pool, valuation,
    volume: { ...volume, dex: "dedust" }, maxTimestampSkewMs: 1_000,
  }), /exact STON.fi pool ID/);
  assert.throws(() => estimateStonV1FeeApr({
    poolId: "different-pool", trustedSources: [{ sourceId: "a", providerGroup: "group-a" }, { sourceId: "b", providerGroup: "group-b" }, { sourceId: "c", providerGroup: "group-c" }], pool, valuation, volume, maxTimestampSkewMs: 1_000,
  }), /exact STON.fi pool ID/);
});

test("rejects unreconciled state, token-order mismatch and invalid LP fee", () => {
  assert.throws(() => estimateStonV1FeeApr({
    poolId: "canonical-pool-1",
    pool: { ...pool, token0BalanceReconciliation: { ...pool.token0BalanceReconciliation, status: "blocked" as never } },
    valuation, volume, maxTimestampSkewMs: 1_000,
  }), /reconciled/);
  assert.throws(() => estimateStonV1FeeApr({
    poolId: "canonical-pool-1", pool, valuation: { ...valuation, token1Master: "wrong-master" },
    volume, maxTimestampSkewMs: 1_000,
  }), /exact STON.fi V1 pool and token order/);
  assert.throws(() => estimateStonV1FeeApr({
    poolId: "canonical-pool-1", pool: { ...pool, lpFeeRate: 0.2 },
    valuation, volume, maxTimestampSkewMs: 1_000,
  }), /does not match its raw on-chain component/);
});

test("inherits the timestamp alignment guard from the canonical fee APR calculator", () => {
  assert.throws(() => estimateStonV1FeeApr({
    poolId: "canonical-pool-1", pool,
    valuation: { ...valuation, observedAt: "2026-12-27T11:00:00Z" },
    volume, maxTimestampSkewMs: 1_000,
  }), /not time-aligned/);
});


test("rejects a tampered TVL that no longer matches the valuation components", () => {
  assert.throws(() => estimateStonV1FeeApr({
    poolId: "canonical-pool-1", pool, valuation: { ...valuation, tvlUsd: 999 },
    volume, maxTimestampSkewMs: 1_000,
  }), /does not match its token amounts/);
});

test("rejects fee-rate drift from the raw on-chain LP fee and broken wallet accounting", () => {
  assert.throws(() => estimateStonV1FeeApr({
    poolId: "canonical-pool-1", pool: { ...pool, lpFeeRate: 0.003 },
    valuation, volume, maxTimestampSkewMs: 1_000,
  }), /does not match its raw on-chain component/);
  assert.throws(() => estimateStonV1FeeApr({
    poolId: "canonical-pool-1",
    pool: { ...pool, token0WalletAudit: { ...pool.token0WalletAudit, balanceRaw: "1000000001" } },
    valuation, volume, maxTimestampSkewMs: 1_000,
  }), /wallet audit and reserve reconciliation/);
  assert.throws(() => estimateStonV1FeeApr({
    poolId: "canonical-pool-1",
    pool: { ...pool, token1BalanceReconciliation: { ...pool.token1BalanceReconciliation, expectedWalletBalanceRaw: "200000001" } },
    valuation, volume, maxTimestampSkewMs: 1_000,
  }), /wallet balance does not reconcile/);
});

test("rejects forged volume windows and inconsistent observation metadata", () => {
  const base = {
    poolId: "canonical-pool-1", pool, valuation, volume, maxTimestampSkewMs: 1_000,
  };
  assert.throws(() => estimateStonV1FeeApr({
    ...base,
    volume: { ...volume, windowStart: "2026-12-27T12:58:00.000Z" },
  }), /Volume consensus window, observation range or deviation is invalid/);
  assert.throws(() => estimateStonV1FeeApr({
    ...base,
    volume: { ...volume, oldestObservedAt: "2026-12-27T13:01:00.000Z" },
  }), /Volume consensus window, observation range or deviation is invalid/);
  assert.throws(() => estimateStonV1FeeApr({
    ...base,
    volume: { ...volume, maxDeviationFraction: 1.5 },
  }), /Volume consensus window, observation range or deviation is invalid/);
});

test("rejects stale or future-dated volume observations and non-canonical timestamps", () => {
  const base = {
    poolId: "canonical-pool-1", pool, valuation, volume, maxTimestampSkewMs: 1_000,
  };
  assert.throws(() => estimateStonV1FeeApr({
    ...base,
    volume: { ...volume, oldestObservedAt: "2026-12-26T12:59:00.000Z" },
  }), /Volume consensus window, observation range or deviation is invalid/);
  assert.throws(() => estimateStonV1FeeApr({
    ...base,
    volume: { ...volume, newestObservedAt: "2026-12-27T13:00:02.000Z" },
  }), /Volume consensus window, observation range or deviation is invalid/);
  assert.throws(() => estimateStonV1FeeApr({
    ...base,
    volume: { ...volume, windowEnd: "2026-12-27T12:59:00+00:00" },
  }), /Volume consensus window, observation range or deviation is invalid/);
  assert.throws(() => estimateStonV1FeeApr({
    ...base, maxTimestampSkewMs: -1,
  }), /maxTimestampSkewMs must be a non-negative safe integer/);
});

test("rejects forged or correlated source provenance before annualization", () => {
  assert.throws(() => estimateStonV1FeeApr({ poolId: "canonical-pool-1", pool, valuation, volume: { ...volume, sources: volume.sources.map((source, index) => index === 2 ? { ...source, providerGroup: "group-a" } : source) }, maxTimestampSkewMs: 1_000 }), /internally consistent/);
  assert.throws(() => estimateStonV1FeeApr({ poolId: "canonical-pool-1", pool, valuation, volume: { ...volume, sources: volume.sources.map((source, index) => index === 1 ? { ...source, sourceId: "forged" } : source) }, maxTimestampSkewMs: 1_000 }), /internally consistent/);
});

test("rejects internally inconsistent volume consensus before annualization", () => {
  assert.throws(() => estimateStonV1FeeApr({
    poolId: "canonical-pool-1", pool, valuation,
    volume: { ...volume, sourceCount: 4 }, maxTimestampSkewMs: 1_000,
  }), /internally consistent/);
});


test("requires the operator registry to match STON.fi volume provenance", () => {
  const trustedSources = [{ sourceId: "a", providerGroup: "group-a" },
    { sourceId: "b", providerGroup: "group-b" }, { sourceId: "c", providerGroup: "group-c" }];
  assert.throws(() => estimateStonV1FeeApr({
    poolId: "canonical-pool-1", trustedSources, pool, valuation,
    volume: { ...volume, sources: volume.sources.map((source, index) =>
      index === 0 ? { ...source, providerGroup: "forged-group" } : source) },
    maxTimestampSkewMs: 1_000,
  }), /trusted registry/);
});
