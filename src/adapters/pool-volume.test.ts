import test from "node:test";
import assert from "node:assert/strict";
import { assessPoolVolumeConsensus, estimateFeeAprFromVolume as calculateFeeAprFromVolume } from "./pool-volume.js";

function estimateFeeAprFromVolume(input: Omit<Parameters<typeof calculateFeeAprFromVolume>[0], "trustedSources"> & { trustedSources?: readonly { sourceId: string; providerGroup: string }[] }) {
  return calculateFeeAprFromVolume({ ...input, trustedSources: input.trustedSources ?? policy.trustedSources });
}

const nowMs = Date.parse("2026-12-27T13:00:00Z");
const policy = {
  expectedPoolId: "pool-1", expectedDex: "stonfi" as const,
  trustedSources: [{ sourceId: "a", providerGroup: "group-a" }, { sourceId: "b", providerGroup: "group-b" }, { sourceId: "c", providerGroup: "group-c" }, { sourceId: "d", providerGroup: "group-d" }], nowMs,
  maxObservationAgeMs: 120_000, maxDeviationFraction: 0.03,
};
const observations = [
  { poolId: "pool-1", dex: "stonfi" as const, sourceId: "a", providerGroup: "group-a", volumeUsd: 100_000, windowStart: "2026-12-26T12:59:00Z", windowEnd: "2026-12-27T12:59:00Z", observedAt: "2026-12-27T12:59:30Z", source: "https://a.example/volume" },
  { poolId: "pool-1", dex: "stonfi" as const, sourceId: "b", providerGroup: "group-b", volumeUsd: 101_000, windowStart: "2026-12-26T12:59:00Z", windowEnd: "2026-12-27T12:59:00Z", observedAt: "2026-12-27T12:59:35Z", source: "https://b.example/volume" },
  { poolId: "pool-1", dex: "stonfi" as const, sourceId: "c", providerGroup: "group-c", volumeUsd: 99_000, windowStart: "2026-12-26T12:59:00Z", windowEnd: "2026-12-27T12:59:00Z", observedAt: "2026-12-27T12:59:40Z", source: "https://c.example/volume" },
];

test("accepts independent sources for the same fresh 24h window and returns median", () => {
  const result = assessPoolVolumeConsensus(observations, policy);
  assert.equal(result.volume24hUsd, 100_000);
  assert.equal(result.sourceCount, 3);
  assert.equal(result.status, "ready");
});

test("rejects insufficient, untrusted, duplicate or wrong-pool observations", () => {
  assert.throws(() => assessPoolVolumeConsensus(observations.slice(0, 2), policy), /at least 3/);
  assert.throws(() => assessPoolVolumeConsensus(observations.map((x, i) => i === 0 ? { ...x, sourceId: "unknown" } : x), policy), /not trusted/);
  assert.throws(() => assessPoolVolumeConsensus(observations.map((x, i) => i === 0 ? { ...x, poolId: "other" } : x), policy), /pool identity/);
  assert.throws(() => assessPoolVolumeConsensus(observations.map((x, i) => i === 2 ? { ...x, providerGroup: "group-a" } : x), policy), /not trusted/);
  assert.throws(() => assessPoolVolumeConsensus(observations.map((item, index) => index === 2 ? { ...item, providerGroup: "group-a" } : item), { ...policy, trustedSources: policy.trustedSources.map((source) => source.sourceId === "c" ? { ...source, providerGroup: "group-a" } : source) }), /distinct source IDs and provider groups/);
});

test("rejects stale, mismatched and malformed 24h windows", () => {
  assert.throws(() => assessPoolVolumeConsensus(observations.map((x, i) => i === 0 ? { ...x, observedAt: "2026-12-27T11:00:00Z" } : x), policy), /stale/);
  assert.throws(() => assessPoolVolumeConsensus(observations.map((x, i) => i === 0 ? { ...x, windowStart: "2026-12-26T10:00:00Z" } : x), policy), /24-hour window/);
  assert.throws(() => assessPoolVolumeConsensus(observations.map((x, i) => i === 0 ? { ...x, windowEnd: "2026-12-27T11:00:00Z" } : x), policy), /24-hour window/);
  assert.throws(() => assessPoolVolumeConsensus(observations.map((x, i) => i === 0 ? { ...x, volumeUsd: 500_000 } : x), policy), /disagree/);
});

test("rejects volume source URLs containing credentials, query parameters or fragments", () => {
  for (const source of [
    "http://a.example/volume",
    "https://user:password@a.example/volume",
    "https://a.example/volume?api_key=secret",
    "https://a.example/volume#credential-fragment",
  ]) {
    assert.throws(
      () => assessPoolVolumeConsensus(observations.map((item, index) =>
        index === 0 ? { ...item, source } : item), policy),
      /Volume source must be HTTPS without credentials, query, or fragment/,
      `unsafe volume source must be rejected: ${source}`,
    );
  }
});

test("calculates fee APR only when TVL and 24h volume are aligned", () => {
  const volume = assessPoolVolumeConsensus(observations, policy);
  const result = estimateFeeAprFromVolume({
    poolId: "pool-1", volume, tvlUsd: 1_000_000, lpFeeRate: 0.002,
    valuationObservedAt: "2026-12-27T12:59:00Z", maxTimestampSkewMs: 60_000,
  });
  assert.equal(result.annualizedFeeRevenueUsd, 73_000);
  assert.equal(result.feeAprPercent, 7.3);
  assert.throws(() => estimateFeeAprFromVolume({
    poolId: "pool-1", volume, tvlUsd: 1_000_000, lpFeeRate: 0.002,
    valuationObservedAt: "2026-12-27T12:00:00Z", maxTimestampSkewMs: 60_000,
  }), /not time-aligned/);
});


test("bounds observation count and validates canonical source identifiers", () => {
  assert.throws(() => assessPoolVolumeConsensus([...observations, ...observations, ...observations, ...observations], policy), /Too many volume observations/);
  assert.throws(() => assessPoolVolumeConsensus(observations, { ...policy, trustedSources: [{ sourceId: "a", providerGroup: "group-a" }, { sourceId: "a", providerGroup: "group-a" }, { sourceId: "b", providerGroup: "group-b" }, { sourceId: "c", providerGroup: "group-c" }] }), /unique canonical source mappings/);
  assert.throws(() => assessPoolVolumeConsensus(observations.map((item, index) => index === 0 ? { ...item, sourceId: " a" } : item), policy), /empty or not trusted/);
  assert.throws(() => assessPoolVolumeConsensus(observations.map((item, index) => index === 0 ? { ...item, providerGroup: "group-a\n" } : item), policy), /empty or not trusted/);
  assert.throws(() => assessPoolVolumeConsensus(observations, { ...policy, maxObservations: 2 }), /policy is invalid/);
});

test("rejects non-finite volume at the public fee APR calculation boundary", () => {
  const volume = assessPoolVolumeConsensus(observations, policy);
  assert.throws(() => estimateFeeAprFromVolume({
    poolId: "pool-1", volume: { ...volume, volume24hUsd: Number.POSITIVE_INFINITY },
    tvlUsd: 1_000_000, lpFeeRate: 0.002,
    valuationObservedAt: "2026-12-27T12:59:00Z", maxTimestampSkewMs: 60_000,
  }), /window or amount is invalid/);
});


test("revalidates consensus provenance and timestamps at the fee APR boundary", () => {
  const volume = assessPoolVolumeConsensus(observations, policy);
  const base = {
    poolId: "pool-1", volume, tvlUsd: 1_000_000, lpFeeRate: 0.002,
    valuationObservedAt: "2026-12-27T12:59:00.000Z", maxTimestampSkewMs: 60_000,
  };
  assert.throws(() => estimateFeeAprFromVolume({
    ...base, volume: { ...volume, sourceCount: 4 },
  }), /provenance or integrity/);
  assert.throws(() => estimateFeeAprFromVolume({
    ...base, volume: { ...volume, sourceIds: ["a", "a", "c"] },
  }), /provenance or integrity/);
  assert.throws(() => estimateFeeAprFromVolume({
    ...base, volume: { ...volume, maxDeviationFraction: Number.NaN },
  }), /provenance or integrity/);
  assert.throws(() => estimateFeeAprFromVolume({
    ...base, volume: { ...volume, windowEnd: "2026-12-27T14:59:00+02:00" },
  }), /canonical UTC ISO/);
  assert.throws(() => estimateFeeAprFromVolume({
    ...base, volume: { ...volume, oldestObservedAt: "2026-12-27T10:00:00.000Z" },
  }), /observation window or timestamps/);
});


test("rejects control characters in forged consensus source identifiers", () => {
  const volume = assessPoolVolumeConsensus(observations, policy);
  assert.throws(() => estimateFeeAprFromVolume({
    poolId: "pool-1",
    volume: { ...volume, sourceIds: ["a", "b\nc"] },
    tvlUsd: 1_000_000, lpFeeRate: 0.002,
    valuationObservedAt: "2026-12-27T12:59:00Z", maxTimestampSkewMs: 60_000,
  }), /provenance or integrity/);
});


test("rejects control characters in fee APR pool identity", () => {
  const volume = assessPoolVolumeConsensus(observations, policy);
  assert.throws(() => estimateFeeAprFromVolume({
    poolId: "pool-1\n", volume, tvlUsd: 1_000_000, lpFeeRate: 0.002,
    valuationObservedAt: "2026-12-27T12:59:00Z", maxTimestampSkewMs: 60_000,
  }), /Fee APR input identity or volume consensus is invalid/);
});

test("rejects malformed pool and provider identity fields before consensus", () => {
  assert.throws(() => assessPoolVolumeConsensus(observations, {
    ...policy, expectedPoolId: "pool-1\n",
  }), /Expected pool identity/);
  assert.throws(() => assessPoolVolumeConsensus(observations.map((item, index) =>
    index === 1 ? { ...item, providerGroup: "group-b\t" } : item), policy), /empty or not trusted/);
});


test("rejects forged provider groups even when the source ID is trusted", () => {
  assert.throws(() => assessPoolVolumeConsensus(observations.map((item, index) => index === 1 ? { ...item, providerGroup: "attacker-controlled-group" } : item), policy), /not trusted/);
});


test("rejects forged provider groups at the public fee APR boundary", () => {
  const volume = assessPoolVolumeConsensus(observations, policy);
  assert.throws(() => estimateFeeAprFromVolume({
    poolId: "pool-1", trustedSources: policy.trustedSources,
    volume: { ...volume, sources: volume.sources.map((source, index) =>
      index === 1 ? { ...source, providerGroup: "attacker-group" } : source) },
    tvlUsd: 1_000_000, lpFeeRate: 0.002,
    valuationObservedAt: "2026-12-27T12:59:00Z", maxTimestampSkewMs: 60_000,
  }), /trusted registry/);
  assert.throws(() => estimateFeeAprFromVolume({
    poolId: "pool-1", trustedSources: [{ sourceId: "a", providerGroup: "group-a" },
      { sourceId: "b", providerGroup: "attacker-group" }, { sourceId: "c", providerGroup: "group-c" }],
    volume, tvlUsd: 1_000_000, lpFeeRate: 0.002,
    valuationObservedAt: "2026-12-27T12:59:00Z", maxTimestampSkewMs: 60_000,
  }), /trusted registry/);
});
