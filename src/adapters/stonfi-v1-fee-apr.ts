import type { FeeAprScreening, PoolVolumeConsensus, TrustedPoolVolumeSource } from "./pool-volume.js";
import { assertTrustedPoolVolumeProvenance, estimateFeeAprFromVolume } from "./pool-volume.js";
import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";
import type { StonV1PoolUsdValuation } from "./stonfi-v1-valuation.js";

function positiveDecimal(value: string, label: string): number {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) {
    throw new RangeError(`${label} must be a canonical decimal string`);
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new RangeError(`${label} must be finite and positive`);
  return parsed;
}

function verifyWalletAccounting(
  pool: StonV1VerifiedPoolState,
  side: "token0" | "token1",
): void {
  const audit = side === "token0" ? pool.token0WalletAudit : pool.token1WalletAudit;
  const reconciliation = side === "token0"
    ? pool.token0BalanceReconciliation : pool.token1BalanceReconciliation;
  const walletAddress = side === "token0" ? pool.token0WalletAddress : pool.token1WalletAddress;
  const reserveRaw = side === "token0" ? pool.reserve0Raw : pool.reserve1Raw;
  const collectedRaw = side === "token0"
    ? pool.collectedProtocolFee0Raw : pool.collectedProtocolFee1Raw;
  if (audit.walletAddress !== walletAddress || audit.ownerAddress !== pool.poolAddress
    || audit.balanceRaw !== reconciliation.observedWalletBalanceRaw
    || reconciliation.reserveRaw !== reserveRaw
    || reconciliation.collectedProtocolFeeRaw !== collectedRaw) {
    throw new Error(`${side} wallet audit and reserve reconciliation are inconsistent`);
  }
  if (!/^(0|[1-9]\d*)$/.test(reserveRaw)
    || !/^(0|[1-9]\d*)$/.test(collectedRaw)
    || !/^(0|[1-9]\d*)$/.test(audit.balanceRaw)) {
    throw new RangeError(`${side} wallet accounting must use atomic integer strings`);
  }
  if (BigInt(reserveRaw) + BigInt(collectedRaw) !== BigInt(audit.balanceRaw)
    || reconciliation.expectedWalletBalanceRaw !== (BigInt(reserveRaw) + BigInt(collectedRaw)).toString()) {
    throw new Error(`${side} wallet balance does not reconcile to reserve plus collected protocol fees`);
  }
}

/**
 * Joins only a reconciled STON.fi V1 state, its own internally consistent
 * reserve valuation and matching 24h volume consensus. Pool IDs remain
 * caller-defined; this helper never equates them with an on-chain address.
 * Runtime consistency checks protect this integration boundary from stale,
 * hand-assembled or accidentally mutated typed objects.
 */
export function estimateStonV1FeeApr(input: {
  poolId: string;
  pool: StonV1VerifiedPoolState;
  valuation: StonV1PoolUsdValuation;
  volume: PoolVolumeConsensus;
  trustedSources: readonly TrustedPoolVolumeSource[];
  maxTimestampSkewMs: number;
}): FeeAprScreening {
  const { pool, valuation, volume } = input;
  if (typeof input.poolId !== "string" || !input.poolId.trim()) {
    throw new RangeError("poolId must not be empty");
  }
  if (!Number.isSafeInteger(input.maxTimestampSkewMs) || input.maxTimestampSkewMs < 0) {
    throw new RangeError("maxTimestampSkewMs must be a non-negative safe integer");
  }
  if (pool.dex !== "stonfi" || pool.version !== "v1"
    || pool.token0BalanceReconciliation.status !== "matched"
    || pool.token1BalanceReconciliation.status !== "matched"
    || !pool.poolAddress.trim()) {
    throw new Error("Fee APR requires a reconciled STON.fi V1 pool state");
  }
  verifyWalletAccounting(pool, "token0");
  verifyWalletAccounting(pool, "token1");

  if (valuation.status !== "ready" || valuation.valuationMethod !== "verified-v1-reserves-times-independent-median-prices"
    || valuation.poolAddress !== pool.poolAddress
    || valuation.token0Master !== pool.token0WalletAudit.jettonMasterAddress
    || valuation.token1Master !== pool.token1WalletAudit.jettonMasterAddress) {
    throw new Error("USD valuation must belong to this exact STON.fi V1 pool and token order");
  }

  const token0Amount = positiveDecimal(valuation.token0Amount, "valuation.token0Amount");
  const token1Amount = positiveDecimal(valuation.token1Amount, "valuation.token1Amount");
  if (!Number.isFinite(valuation.token0PriceUsd) || valuation.token0PriceUsd <= 0
    || !Number.isFinite(valuation.token1PriceUsd) || valuation.token1PriceUsd <= 0
    || !Number.isFinite(valuation.tvlUsd) || valuation.tvlUsd <= 0) {
    throw new RangeError("USD valuation prices and TVL must be finite and positive");
  }
  const recomputedTvl = token0Amount * valuation.token0PriceUsd
    + token1Amount * valuation.token1PriceUsd;
  const valuationTolerance = 1e-9 * Math.max(1, Math.abs(recomputedTvl), Math.abs(valuation.tvlUsd));
  if (!Number.isFinite(recomputedTvl) || Math.abs(recomputedTvl - valuation.tvlUsd) > valuationTolerance) {
    throw new Error("USD valuation TVL does not match its token amounts and price marks");
  }

  if (volume.status !== "ready" || volume.dex !== "stonfi" || volume.poolId !== input.poolId
    || !Number.isFinite(volume.volume24hUsd) || volume.volume24hUsd < 0
    || !Number.isSafeInteger(volume.sourceCount) || volume.sourceCount < 2
    || !Array.isArray(volume.sourceIds) || volume.sourceIds.length !== volume.sourceCount
    || !Array.isArray(volume.sources) || volume.sources.length !== volume.sourceCount
    || volume.sourceIds.some((id) => typeof id !== "string" || id.length === 0 || id.trim() !== id)
    || new Set(volume.sourceIds).size !== volume.sourceIds.length
    || volume.sources.some((source) => !source || typeof source !== "object"
      || typeof source.sourceId !== "string" || !source.sourceId.trim()
      || source.sourceId !== source.sourceId.trim() || source.sourceId.length > 128
      || /[\u0000-\u001f\u007f]/.test(source.sourceId)
      || typeof source.providerGroup !== "string" || !source.providerGroup.trim()
      || source.providerGroup !== source.providerGroup.trim() || source.providerGroup.length > 128
      || /[\u0000-\u001f\u007f]/.test(source.providerGroup))
    || new Set(volume.sources.map((source) => source.sourceId)).size !== volume.sources.length
    || new Set(volume.sources.map((source) => source.providerGroup)).size !== volume.sources.length
    || volume.sources.map((source) => source.sourceId).sort().join("\\0") !== [...volume.sourceIds].sort().join("\\0")) {
    throw new Error("Volume consensus must be internally consistent for the exact STON.fi pool ID");
  }
  assertTrustedPoolVolumeProvenance(volume, input.trustedSources);
  const volumeStartMs = Date.parse(volume.windowStart);
  const volumeEndMs = Date.parse(volume.windowEnd);
  const oldestVolumeObservationMs = Date.parse(volume.oldestObservedAt);
  const newestVolumeObservationMs = Date.parse(volume.newestObservedAt);
  const volumeTimestamps = [
    [volumeStartMs, volume.windowStart],
    [volumeEndMs, volume.windowEnd],
    [oldestVolumeObservationMs, volume.oldestObservedAt],
    [newestVolumeObservationMs, volume.newestObservedAt],
  ] as const;
  if (!volumeTimestamps.every(([timestamp, original]) => Number.isFinite(timestamp)
      && new Date(timestamp).toISOString() === original)
    || volumeEndMs <= volumeStartMs
    || Math.abs((volumeEndMs - volumeStartMs) - 86_400_000) > 60_000
    || oldestVolumeObservationMs > newestVolumeObservationMs
    || oldestVolumeObservationMs < volumeEndMs - 60_000
    || newestVolumeObservationMs > volumeEndMs + input.maxTimestampSkewMs
    || newestVolumeObservationMs < volumeEndMs - 60_000
    || !Number.isFinite(volume.maxDeviationFraction) || volume.maxDeviationFraction < 0
    || volume.maxDeviationFraction >= 1) {
    throw new Error("Volume consensus window, observation range or deviation is invalid");
  }

  if (!/^(0|[1-9]\d*)$/.test(pool.lpFeeRaw)) {
    throw new RangeError("Verified STON.fi V1 LP fee raw value is invalid");
  }
  const lpFeeRaw = BigInt(pool.lpFeeRaw);
  if (lpFeeRaw > 10_000n || !Number.isFinite(pool.lpFeeRate)
    || pool.lpFeeRate !== Number(lpFeeRaw) / 10_000) {
    throw new RangeError("Verified STON.fi V1 LP fee rate does not match its raw on-chain component");
  }

  return estimateFeeAprFromVolume({
    poolId: input.poolId,
    volume,
    trustedSources: input.trustedSources,
    tvlUsd: valuation.tvlUsd,
    lpFeeRate: pool.lpFeeRate,
    valuationObservedAt: valuation.observedAt,
    maxTimestampSkewMs: input.maxTimestampSkewMs,
  });
}
