import type { AssessedJettonMetadata } from "./jetton-metadata.js";
import { jettonAtomicToDecimal } from "./jetton-metadata.js";
import type { TokenUsdPriceConsensus } from "./token-usd-price.js";
import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";

export interface StonV1PoolUsdValuation {
  status: "ready";
  poolAddress: string;
  token0Master: string;
  token1Master: string;
  token0Amount: string;
  token1Amount: string;
  token0PriceUsd: number;
  token1PriceUsd: number;
  tvlUsd: number;
  observedAt: string;
  priceSourceIds: { token0: string[]; token1: string[] };
  valuationMethod: "verified-v1-reserves-times-independent-median-prices";
}

export interface StonV1PoolValuationPolicy {
  /** Maximum allowed timestamp distance between pool state, metadata and price consensus. */
  maxObservationSkewMs: number;
}

function verifyPriceConsensus(price: TokenUsdPriceConsensus, label: string): void {
  if (!Number.isFinite(price.priceUsd) || price.priceUsd <= 0) {
    throw new RangeError(`${label} consensus price must be finite and positive`);
  }
  if (!Number.isSafeInteger(price.sourceCount) || price.sourceCount < 2
    || !Array.isArray(price.sourceIds) || price.sourceIds.length !== price.sourceCount
    || price.sourceIds.some((id) => typeof id !== "string" || !id.trim()
      || id.trim() !== id || /[\\u0000-\\u001f\\u007f]/.test(id))
    || new Set(price.sourceIds).size !== price.sourceIds.length) {
    throw new Error(`${label} price consensus source accounting is inconsistent`);
  }
  if (!Number.isFinite(price.maxDeviationFraction) || price.maxDeviationFraction < 0
    || price.maxDeviationFraction >= 1) {
    throw new RangeError(`${label} price consensus deviation is invalid`);
  }
  const oldest = Date.parse(price.oldestObservedAt);
  const newest = Date.parse(price.newestObservedAt);
  if (!Number.isFinite(oldest) || !Number.isFinite(newest)
    || new Date(oldest).toISOString() !== price.oldestObservedAt
    || new Date(newest).toISOString() !== price.newestObservedAt
    || oldest > newest) {
    throw new Error(`${label} price consensus observation window is invalid`);
  }
}

/**
 * Produces a USD valuation only from a structurally verified STON.fi V1 pool,
 * trusted metadata assessments and independent price consensus for both
 * exact token masters. Volume/APR are deliberately not inferred.
 */
export function assessStonV1PoolUsdValuation(input: {
  pool: StonV1VerifiedPoolState;
  token0Metadata: AssessedJettonMetadata;
  token1Metadata: AssessedJettonMetadata;
  token0Price: TokenUsdPriceConsensus;
  token1Price: TokenUsdPriceConsensus;
  policy: StonV1PoolValuationPolicy;
}): StonV1PoolUsdValuation {
  const { pool, token0Metadata, token1Metadata, token0Price, token1Price } = input;
  if (pool.dex !== "stonfi" || pool.version !== "v1"
    || pool.token0BalanceReconciliation.status !== "matched"
    || pool.token1BalanceReconciliation.status !== "matched") {
    throw new Error("Pool must be a fully verified and reconciled STON.fi V1 state");
  }
  if (token0Metadata.status !== "ready" || token1Metadata.status !== "ready"
    || token0Price.status !== "ready" || token1Price.status !== "ready") {
    throw new Error("Both tokens require ready metadata and price consensus");
  }
  verifyPriceConsensus(token0Price, "token0");
  verifyPriceConsensus(token1Price, "token1");
  if (token0Metadata.masterAddress !== pool.token0WalletAudit.jettonMasterAddress
    || token1Metadata.masterAddress !== pool.token1WalletAudit.jettonMasterAddress
    || token0Price.masterAddress !== token0Metadata.masterAddress
    || token1Price.masterAddress !== token1Metadata.masterAddress) {
    throw new Error("Metadata and price consensus must match the exact pool token masters and order");
  }
  const maxSkew = input.policy.maxObservationSkewMs;
  if (!Number.isSafeInteger(maxSkew) || maxSkew < 0) {
    throw new RangeError("maxObservationSkewMs must be a non-negative safe integer");
  }
  const poolTime = Date.parse(pool.observedAt);
  const metadataTimes = [Date.parse(token0Metadata.observedAt), Date.parse(token1Metadata.observedAt)];
  const priceTimes = [
    Date.parse(token0Price.oldestObservedAt), Date.parse(token0Price.newestObservedAt),
    Date.parse(token1Price.oldestObservedAt), Date.parse(token1Price.newestObservedAt),
  ];
  const allTimes = [poolTime, ...metadataTimes, ...priceTimes];
  if (allTimes.some((value) => !Number.isFinite(value))) {
    throw new Error("Pool valuation contains an invalid observation timestamp");
  }
  if (Math.max(...allTimes) - Math.min(...allTimes) > maxSkew) {
    throw new Error("Pool, metadata and price observations are not sufficiently time-aligned");
  }

  const token0Amount = jettonAtomicToDecimal(pool.reserve0Raw, token0Metadata.decimals);
  const token1Amount = jettonAtomicToDecimal(pool.reserve1Raw, token1Metadata.decimals);
  const amount0Number = Number(token0Amount);
  const amount1Number = Number(token1Amount);
  const token0ValueUsd = amount0Number * token0Price.priceUsd;
  const token1ValueUsd = amount1Number * token1Price.priceUsd;
  const tvlUsd = token0ValueUsd + token1ValueUsd;
  if (![amount0Number, amount1Number, token0ValueUsd, token1ValueUsd, tvlUsd].every(Number.isFinite)
    || amount0Number <= 0 || amount1Number <= 0 || token0ValueUsd <= 0 || token1ValueUsd <= 0
    || !Number.isFinite(tvlUsd) || tvlUsd <= 0) {
    throw new RangeError("Pool reserve valuation is outside supported numeric precision");
  }
  return {
    status: "ready",
    poolAddress: pool.poolAddress,
    token0Master: token0Metadata.masterAddress,
    token1Master: token1Metadata.masterAddress,
    token0Amount,
    token1Amount,
    token0PriceUsd: token0Price.priceUsd,
    token1PriceUsd: token1Price.priceUsd,
    tvlUsd,
    observedAt: pool.observedAt,
    priceSourceIds: {
      token0: [...token0Price.sourceIds],
      token1: [...token1Price.sourceIds],
    },
    valuationMethod: "verified-v1-reserves-times-independent-median-prices",
  };
}
