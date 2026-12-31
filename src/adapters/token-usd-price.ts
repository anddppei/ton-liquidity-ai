/**
 * Independent USD price consensus gate.
 *
 * Inputs must already be normalized by source-specific adapters. This module
 * validates provenance, identity, freshness and cross-source dispersion; it
 * does not fetch prices, prove source independence, or authenticate providers.
 */

export interface TokenUsdPriceObservation {
  masterAddress: string;
  sourceId: string;
  providerGroup: string;
  priceUsd: number;
  observedAt: string;
  source: string;
}

export interface TokenUsdPricePolicy {
  expectedMasterAddress: string;
  trustedSourceIds: readonly string[];
  nowMs: number;
  maxAgeMs: number;
  maxFutureSkewMs?: number;
  minIndependentSources?: number;
  maxDeviationFraction: number;
}

export interface TokenUsdPriceConsensus {
  status: "ready";
  masterAddress: string;
  priceUsd: number;
  sourceCount: number;
  sourceIds: string[];
  oldestObservedAt: string;
  newestObservedAt: string;
  maxDeviationFraction: number;
}

function timestamp(value: string): number {
  if (typeof value !== "string"
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new RangeError("Price observation timestamp must be timezone-qualified ISO 8601");
  }
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month! - 1 || date.getUTCDate() !== day) {
    throw new RangeError("Price observation timestamp must contain a valid calendar date");
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new RangeError("Price observation timestamp is invalid");
  return parsed;
}

function requiredText(name: string, value: string, maxLength: number): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength
    || value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new RangeError(`${name} must be non-empty trimmed text of at most ${maxLength} characters`);
  }
  return value;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : sorted[middle - 1]! / 2 + sorted[middle]! / 2;
}

export function assessTokenUsdPriceConsensus(
  observations: readonly TokenUsdPriceObservation[],
  policy: TokenUsdPricePolicy,
): TokenUsdPriceConsensus {
  const masterAddress = requiredText("expectedMasterAddress", policy.expectedMasterAddress, 256);
  if (!Array.isArray(observations)) throw new RangeError("Price observations must be an array");
  if (!Array.isArray(policy.trustedSourceIds)) throw new RangeError("Trusted source IDs must be an array");
  if (!Number.isFinite(policy.nowMs) || !Number.isSafeInteger(policy.maxAgeMs) || policy.maxAgeMs <= 0) {
    throw new RangeError("Price freshness policy is invalid");
  }
  const futureSkew = policy.maxFutureSkewMs ?? 5_000;
  const minSources = policy.minIndependentSources ?? 3;
  if (!Number.isSafeInteger(futureSkew) || futureSkew < 0
    || !Number.isSafeInteger(minSources) || minSources < 2
    || !Number.isFinite(policy.maxDeviationFraction) || policy.maxDeviationFraction < 0
    || policy.maxDeviationFraction >= 1) {
    throw new RangeError("Price consensus policy is invalid");
  }
  if (observations.length < minSources) {
    throw new Error(`Insufficient independent price sources: need at least ${minSources}`);
  }

  const sourceIds = new Set<string>();
  const providerGroups = new Set<string>();
  const normalized = observations.map((item) => {
    if (item.masterAddress !== masterAddress) {
      throw new Error("Price observation master address does not match expected token");
    }
    const sourceId = requiredText("sourceId", item.sourceId, 128);
    const providerGroup = requiredText("providerGroup", item.providerGroup, 128);
    if (!policy.trustedSourceIds.includes(sourceId)) {
      throw new Error(`Price source is not trusted: ${sourceId}`);
    }
    if (sourceIds.has(sourceId) || providerGroups.has(providerGroup)) {
      throw new Error("Price observations must use distinct source IDs and provider groups");
    }
    sourceIds.add(sourceId);
    providerGroups.add(providerGroup);
    if (!Number.isFinite(item.priceUsd) || item.priceUsd <= 0) {
      throw new RangeError("USD token price must be positive and finite");
    }
    let sourceUrl: URL;
    try { sourceUrl = new URL(item.source); } catch { throw new RangeError("Price source must be a valid HTTPS URL"); }
    if (sourceUrl.protocol !== "https:" || !sourceUrl.hostname
      || sourceUrl.username || sourceUrl.password || sourceUrl.search || sourceUrl.hash) {
      throw new RangeError("Price source must be HTTPS without credentials, query, or fragment");
    }
    const observedAtMs = timestamp(item.observedAt);
    const ageMs = policy.nowMs - observedAtMs;
    if (ageMs < -futureSkew || ageMs > policy.maxAgeMs) {
      throw new Error("Price observation is future-dated or stale");
    }
    return { sourceId, priceUsd: item.priceUsd, observedAtMs };
  });

  const consensusPrice = median(normalized.map((item) => item.priceUsd));
  if (!Number.isFinite(consensusPrice) || consensusPrice <= 0) {
    throw new Error("Price consensus is not a positive finite value");
  }
  const maxDeviation = Math.max(...normalized.map((item) => Math.abs(item.priceUsd - consensusPrice) / consensusPrice));
  if (maxDeviation > policy.maxDeviationFraction) {
    throw new Error("Price sources disagree beyond the configured maximum deviation");
  }
  const times = normalized.map((item) => item.observedAtMs);
  return {
    status: "ready",
    masterAddress,
    priceUsd: consensusPrice,
    sourceCount: normalized.length,
    sourceIds: [...sourceIds].sort(),
    oldestObservedAt: new Date(Math.min(...times)).toISOString(),
    newestObservedAt: new Date(Math.max(...times)).toISOString(),
    maxDeviationFraction: maxDeviation,
  };
}
