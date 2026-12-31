/**
 * Independent pool-volume consensus and fee-APR screening.
 * Observations must be normalized by source-specific adapters; no URLs are fetched here.
 */

export interface PoolVolumeObservation {
  poolId: string;
  dex: "stonfi" | "dedust" | "tonco";
  sourceId: string;
  providerGroup: string;
  volumeUsd: number;
  windowStart: string;
  windowEnd: string;
  observedAt: string;
  source: string;
}

export interface TrustedPoolVolumeSource {
  sourceId: string;
  providerGroup: string;
}

export interface PoolVolumePolicy {
  expectedPoolId: string;
  expectedDex: PoolVolumeObservation["dex"];
  trustedSources: readonly TrustedPoolVolumeSource[];
  nowMs: number;
  maxObservationAgeMs: number;
  maxFutureSkewMs?: number;
  windowToleranceMs?: number;
  minIndependentSources?: number;
  maxObservations?: number;
  maxDeviationFraction: number;
}

export interface PoolVolumeConsensus {
  status: "ready";
  poolId: string;
  dex: PoolVolumeObservation["dex"];
  volume24hUsd: number;
  sourceCount: number;
  sourceIds: string[];
  sources: TrustedPoolVolumeSource[];
  windowStart: string;
  windowEnd: string;
  oldestObservedAt: string;
  newestObservedAt: string;
  maxDeviationFraction: number;
}

function parseTime(value: string, label: string): number {
  if (typeof value !== "string"
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new RangeError(`${label} must be a timezone-qualified ISO timestamp`);
  }
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month! - 1 || date.getUTCDate() !== day) {
    throw new RangeError(`${label} must contain a valid calendar date`);
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new RangeError(`${label} is invalid`);
  return parsed;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : sorted[mid - 1]! / 2 + sorted[mid]! / 2;
}

export function assessPoolVolumeConsensus(
  observations: readonly PoolVolumeObservation[],
  policy: PoolVolumePolicy,
): PoolVolumeConsensus {
  if (!Array.isArray(observations) || !Array.isArray(policy.trustedSources)) {
    throw new RangeError("Volume observations and trusted source registry must be arrays");
  }
  if (typeof policy.expectedPoolId !== "string" || !policy.expectedPoolId.trim()
    || policy.expectedPoolId !== policy.expectedPoolId.trim() || /[\u0000-\u001f\u007f]/.test(policy.expectedPoolId)
    || !["stonfi", "dedust", "tonco"].includes(policy.expectedDex)) {
    throw new RangeError("Expected pool identity is invalid");
  }
  if (!Number.isFinite(policy.nowMs) || !Number.isSafeInteger(policy.maxObservationAgeMs)
    || policy.maxObservationAgeMs <= 0) throw new RangeError("Volume freshness policy is invalid");
  const futureSkew = policy.maxFutureSkewMs ?? 5_000;
  const windowTolerance = policy.windowToleranceMs ?? 60_000;
  const minSources = policy.minIndependentSources ?? 3;
  const maxObservations = policy.maxObservations ?? 10;
  if (!Number.isSafeInteger(futureSkew) || futureSkew < 0
    || !Number.isSafeInteger(windowTolerance) || windowTolerance < 0
    || !Number.isSafeInteger(minSources) || minSources < 2
    || !Number.isSafeInteger(maxObservations) || maxObservations < minSources || maxObservations > 50
    || !Number.isFinite(policy.maxDeviationFraction) || policy.maxDeviationFraction < 0
    || policy.maxDeviationFraction >= 1) throw new RangeError("Volume consensus policy is invalid");
  const trustedGroups = new Map<string, string>();
  for (const trusted of policy.trustedSources) {
    if (!trusted || typeof trusted !== "object"
      || typeof trusted.sourceId !== "string" || !trusted.sourceId.trim()
      || trusted.sourceId !== trusted.sourceId.trim() || trusted.sourceId.length > 128
      || /[\u0000-\u001f\u007f]/.test(trusted.sourceId)
      || typeof trusted.providerGroup !== "string" || !trusted.providerGroup.trim()
      || trusted.providerGroup !== trusted.providerGroup.trim() || trusted.providerGroup.length > 128
      || /[\u0000-\u001f\u007f]/.test(trusted.providerGroup)
      || trustedGroups.has(trusted.sourceId)) {
      throw new RangeError("Trusted source registry must contain unique canonical source mappings");
    }
    trustedGroups.set(trusted.sourceId, trusted.providerGroup);
  }
  if (observations.length < minSources) {
    throw new Error(`Insufficient independent volume sources: need at least ${minSources}`);
  }
  if (observations.length > maxObservations) {
    throw new RangeError(`Too many volume observations: maximum is ${maxObservations}`);
  }

  const sourceIds = new Set<string>();
  const groups = new Set<string>();
  const normalized = observations.map((item) => {
    if (!item || typeof item !== "object") throw new RangeError("Volume observation must be an object");
    if (item.poolId !== policy.expectedPoolId || item.dex !== policy.expectedDex) {
      throw new Error("Volume observation pool identity does not match expected pool");
    }
    if (typeof item.sourceId !== "string" || typeof item.providerGroup !== "string"
      || !item.sourceId.trim() || !item.providerGroup.trim()
      || item.sourceId !== item.sourceId.trim() || item.providerGroup !== item.providerGroup.trim()
      || item.sourceId.length > 128 || item.providerGroup.length > 128
      || /[\u0000-\u001f\u007f]/.test(item.sourceId)
      || /[\u0000-\u001f\u007f]/.test(item.providerGroup)
      || !trustedGroups.has(item.sourceId)
      || trustedGroups.get(item.sourceId) !== item.providerGroup) {
      throw new Error("Volume source is empty or not trusted");
    }
    if (sourceIds.has(item.sourceId) || groups.has(item.providerGroup)) {
      throw new Error("Volume observations must use distinct source IDs and provider groups");
    }
    sourceIds.add(item.sourceId);
    groups.add(item.providerGroup);
    if (!Number.isFinite(item.volumeUsd) || item.volumeUsd < 0) {
      throw new RangeError("USD volume must be non-negative and finite");
    }
    let url: URL;
    try { url = new URL(item.source); } catch { throw new RangeError("Volume source must be HTTPS"); }
    if (url.protocol !== "https:" || !url.hostname
      || url.username || url.password || url.search || url.hash) {
      throw new RangeError("Volume source must be HTTPS without credentials, query, or fragment");
    }
    const start = parseTime(item.windowStart, "Volume windowStart");
    const end = parseTime(item.windowEnd, "Volume windowEnd");
    const observed = parseTime(item.observedAt, "Volume observedAt");
    if (end <= start || Math.abs((end - start) - 86_400_000) > windowTolerance) {
      throw new Error("Volume observation must cover a 24-hour window within configured tolerance");
    }
    const age = policy.nowMs - observed;
    if (age < -futureSkew || age > policy.maxObservationAgeMs) {
      throw new Error("Volume observation is future-dated or stale");
    }
    if (observed < end - windowTolerance || observed > end + policy.maxObservationAgeMs) {
      throw new Error("Volume observation timestamp is inconsistent with its window end");
    }
    return { sourceId: item.sourceId, providerGroup: item.providerGroup, volumeUsd: item.volumeUsd, start, end, observed };
  });

  const starts = normalized.map((item) => item.start);
  const ends = normalized.map((item) => item.end);
  if (Math.max(...starts) - Math.min(...starts) > windowTolerance
    || Math.max(...ends) - Math.min(...ends) > windowTolerance) {
    throw new Error("Volume sources do not describe the same 24-hour window");
  }
  const consensus = median(normalized.map((item) => item.volumeUsd));
  const deviation = consensus === 0
    ? (normalized.some((item) => item.volumeUsd !== 0) ? Infinity : 0)
    : Math.max(...normalized.map((item) => Math.abs(item.volumeUsd - consensus) / consensus));
  if (deviation > policy.maxDeviationFraction) {
    throw new Error("Volume sources disagree beyond the configured maximum deviation");
  }
  const minStart = Math.min(...starts);
  const maxEnd = Math.max(...ends);
  const observedTimes = normalized.map((item) => item.observed);
  return {
    status: "ready",
    poolId: policy.expectedPoolId,
    dex: policy.expectedDex,
    volume24hUsd: consensus,
    sourceCount: normalized.length,
    sourceIds: [...sourceIds].sort(),
    sources: normalized.map(({ sourceId, providerGroup }) => ({ sourceId, providerGroup }))
      .sort((a, b) => a.sourceId.localeCompare(b.sourceId)),
    windowStart: new Date(minStart).toISOString(),
    windowEnd: new Date(maxEnd).toISOString(),
    oldestObservedAt: new Date(Math.min(...observedTimes)).toISOString(),
    newestObservedAt: new Date(Math.max(...observedTimes)).toISOString(),
    maxDeviationFraction: deviation,
  };
}

/**
 * Re-checks provenance against an operator-owned registry at every consumer
 * boundary. A consensus object's self-reported groups are never sufficient.
 */
export function assertTrustedPoolVolumeProvenance(
  consensus: PoolVolumeConsensus,
  trustedSources: readonly TrustedPoolVolumeSource[],
): void {
  if (!Array.isArray(trustedSources)) {
    throw new RangeError("Trusted volume source registry is required");
  }
  const registry = new Map<string, string>();
  for (const trusted of trustedSources) {
    if (!trusted || typeof trusted !== "object"
      || typeof trusted.sourceId !== "string" || !trusted.sourceId.trim()
      || trusted.sourceId !== trusted.sourceId.trim() || trusted.sourceId.length > 128
      || /[\u0000-\u001f\u007f]/.test(trusted.sourceId)
      || typeof trusted.providerGroup !== "string" || !trusted.providerGroup.trim()
      || trusted.providerGroup !== trusted.providerGroup.trim() || trusted.providerGroup.length > 128
      || /[\u0000-\u001f\u007f]/.test(trusted.providerGroup)
      || registry.has(trusted.sourceId)) {
      throw new RangeError("Trusted source registry must contain unique canonical source mappings");
    }
    registry.set(trusted.sourceId, trusted.providerGroup);
  }
  if (!consensus || !Array.isArray(consensus.sources)
    || !Array.isArray(consensus.sourceIds)
    || consensus.sources.length !== consensus.sourceCount
    || consensus.sourceIds.length !== consensus.sourceCount) {
    throw new Error("Volume consensus provenance is missing or inconsistent");
  }
  const seenIds = new Set<string>();
  const seenGroups = new Set<string>();
  for (const source of consensus.sources) {
    if (!source || typeof source !== "object"
      || typeof source.sourceId !== "string" || typeof source.providerGroup !== "string"
      || registry.get(source.sourceId) !== source.providerGroup
      || seenIds.has(source.sourceId) || seenGroups.has(source.providerGroup)) {
      throw new Error("Volume source provenance does not match the trusted registry");
    }
    seenIds.add(source.sourceId);
    seenGroups.add(source.providerGroup);
  }
  if (seenIds.size !== consensus.sourceIds.length
    || consensus.sourceIds.some((id) => !seenIds.has(id))
    || new Set(consensus.sourceIds).size !== consensus.sourceIds.length) {
    throw new Error("Volume source IDs do not match trusted provenance");
  }
}

export interface FeeAprScreening {
  status: "ready";
  poolId: string;
  volume24hUsd: number;
  tvlUsd: number;
  lpFeeRate: number;
  feeAprPercent: number;
  annualizedFeeRevenueUsd: number;
  assumptions: string[];
}

/**
 * Annualizes a single validated 24h volume window as a screening metric.
 * This is not a forecast and excludes IL, rewards, costs and volume decay.
 */
export function estimateFeeAprFromVolume(input: {
  poolId: string;
  volume: PoolVolumeConsensus;
  trustedSources: readonly TrustedPoolVolumeSource[];
  tvlUsd: number;
  lpFeeRate: number;
  valuationObservedAt: string;
  maxTimestampSkewMs: number;
}): FeeAprScreening {
  if (!input || typeof input !== "object" || !input.volume || typeof input.volume !== "object"
    || typeof input.poolId !== "string" || !input.poolId.trim()
    || input.poolId !== input.poolId.trim() || input.poolId.length > 256
    || /[\u0000-\u001f\u007f]/.test(input.poolId)) {
    throw new RangeError("Fee APR input identity or volume consensus is invalid");
  }
  const consensus = input.volume;
  if (consensus.status !== "ready" || consensus.poolId !== input.poolId
    || !["stonfi", "dedust", "tonco"].includes(consensus.dex)
    || !Number.isSafeInteger(consensus.sourceCount) || consensus.sourceCount < 2
    || !Array.isArray(consensus.sourceIds) || consensus.sourceIds.length !== consensus.sourceCount
    || !Array.isArray(consensus.sources) || consensus.sources.length !== consensus.sourceCount
    || consensus.sourceIds.some((id) => typeof id !== "string" || !id.trim()
      || id !== id.trim() || id.length > 128 || /[\u0000-\u001f\u007f]/.test(id))
    || new Set(consensus.sourceIds).size !== consensus.sourceIds.length
    || consensus.sources.some((source) => !source || typeof source !== "object"
      || typeof source.sourceId !== "string" || !source.sourceId.trim()
      || source.sourceId !== source.sourceId.trim() || source.sourceId.length > 128
      || /[\u0000-\u001f\u007f]/.test(source.sourceId)
      || typeof source.providerGroup !== "string" || !source.providerGroup.trim()
      || source.providerGroup !== source.providerGroup.trim() || source.providerGroup.length > 128
      || /[\u0000-\u001f\u007f]/.test(source.providerGroup))
    || new Set(consensus.sources.map((source) => source.sourceId)).size !== consensus.sources.length
    || new Set(consensus.sources.map((source) => source.providerGroup)).size !== consensus.sources.length
    || consensus.sources.map((source) => source.sourceId).sort().join("\\0") !== [...consensus.sourceIds].sort().join("\\0")
    || !Number.isFinite(consensus.maxDeviationFraction)
    || consensus.maxDeviationFraction < 0 || consensus.maxDeviationFraction >= 1) {
    throw new Error("Volume consensus provenance or integrity is invalid");
  }
  assertTrustedPoolVolumeProvenance(consensus, input.trustedSources);
  if (!Number.isFinite(input.tvlUsd) || input.tvlUsd <= 0
    || !Number.isFinite(input.lpFeeRate) || input.lpFeeRate < 0 || input.lpFeeRate > 0.1) {
    throw new RangeError("TVL or LP fee rate is outside supported bounds");
  }
  if (!Number.isSafeInteger(input.maxTimestampSkewMs) || input.maxTimestampSkewMs < 0) {
    throw new RangeError("maxTimestampSkewMs must be a non-negative safe integer");
  }
  const valuationTime = parseTime(input.valuationObservedAt, "Valuation observedAt");
  const volumeEnd = parseTime(consensus.windowEnd, "Volume windowEnd");
  const volumeStart = parseTime(consensus.windowStart, "Volume windowStart");
  const oldestObserved = parseTime(consensus.oldestObservedAt, "Volume oldestObservedAt");
  const newestObserved = parseTime(consensus.newestObservedAt, "Volume newestObservedAt");
  for (const [label, value, parsed] of [
    ["windowStart", consensus.windowStart, volumeStart],
    ["windowEnd", consensus.windowEnd, volumeEnd],
    ["oldestObservedAt", consensus.oldestObservedAt, oldestObserved],
    ["newestObservedAt", consensus.newestObservedAt, newestObserved],
  ] as const) {
    if (new Date(parsed).toISOString() !== value) {
      throw new RangeError(`Volume consensus ${label} must use canonical UTC ISO format`);
    }
  }
  if (volumeEnd <= volumeStart || Math.abs((volumeEnd - volumeStart) - 86_400_000) > 60_000
    || oldestObserved > newestObserved || newestObserved > volumeEnd + input.maxTimestampSkewMs
    || oldestObserved < volumeEnd - 60_000 || newestObserved < volumeEnd - 60_000) {
    throw new Error("Volume consensus observation window or timestamps are invalid");
  }
  if (Math.abs(valuationTime - volumeEnd) > input.maxTimestampSkewMs) {
    throw new Error("TVL valuation and 24-hour volume window are not time-aligned");
  }
  if (volumeEnd <= volumeStart || !Number.isFinite(input.volume.volume24hUsd)
    || input.volume.volume24hUsd < 0) {
    throw new Error("Volume consensus window or amount is invalid");
  }
  const annualizedFeeRevenueUsd = input.volume.volume24hUsd * input.lpFeeRate * 365;
  const feeAprPercent = annualizedFeeRevenueUsd / input.tvlUsd * 100;
  if (![annualizedFeeRevenueUsd, feeAprPercent].every(Number.isFinite)) {
    throw new RangeError("Fee APR calculation exceeds supported numeric precision");
  }
  return {
    status: "ready",
    poolId: input.poolId,
    volume24hUsd: input.volume.volume24hUsd,
    tvlUsd: input.tvlUsd,
    lpFeeRate: input.lpFeeRate,
    feeAprPercent,
    annualizedFeeRevenueUsd,
    assumptions: [
      "Uses one validated trailing 24-hour volume window annualized by 365.",
      "Assumes constant future volume and unchanged LP fee share.",
      "Excludes impermanent loss, rewards, compounding, gas, slippage and exit costs.",
      "Is a screening estimate, not realized or forecast return.",
    ],
  };
}
