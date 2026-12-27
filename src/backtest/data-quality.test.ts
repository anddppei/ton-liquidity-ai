import test from "node:test";
import assert from "node:assert/strict";
import { inspectConstantProductHistory } from "./data-quality.js";

const bar = {
  timestamp: "2026-01-01T00:00:00.000Z",
  relativePriceRatio: 1,
  hodlValueUsd: 1_000,
  intervalVolumeUsd: 10_000,
  tvlUsd: 100_000,
  feeRate: 0.002,
  rewardUsd: 0,
  costsUsd: 0,
};

test("accepts valid chronological history", () => {
  const report = inspectConstantProductHistory( [bar, {
    ...bar,
    timestamp: "2026-01-01T01:00:00.000Z",
  }], 1_000, { minimumBars: 2, expectedIntervalMs: 3_600_000 });
  assert.equal(report.status, "ready");
  assert.equal(report.barsChecked, 2);
  assert.equal(report.issues.length, 0);
});

test("blocks timezone-less, malformed, duplicate, and unordered timestamps", () => {
  for (const timestamp of ["2026-01-01T00:00:00", "2026-02-30T00:00:00.000Z", "2026-01-01T25:00:00.000Z", "not-a-date"]) {
    const report = inspectConstantProductHistory([{ ...bar, timestamp }], 1_000);
    assert.equal(report.status, "blocked");
    assert.ok(report.issues.some((issue) => issue.code === "invalid_timestamp"));
  }
  const duplicate = inspectConstantProductHistory([bar, bar], 1_000);
  assert.ok(duplicate.issues.some((issue) => issue.code === "non_increasing_timestamp"));
  const unordered = inspectConstantProductHistory([
    { ...bar, timestamp: "2026-01-01T01:00:00.000Z" },
    bar,
  ], 1_000);
  assert.ok(unordered.issues.some((issue) => issue.code === "non_increasing_timestamp"));
});

test("blocks invalid prices, values, fees, zero TVL, and oversized allocation", () => {
  const report = inspectConstantProductHistory([{
    ...bar,
    relativePriceRatio: 0,
    intervalVolumeUsd: -1,
    feeRate: 0.2,
    tvlUsd: 0,
  }], 1_000);
  assert.equal(report.status, "blocked");
  const codes = report.issues.map((issue) => issue.code);
  assert.ok(codes.includes("invalid_price_ratio"));
  assert.ok(codes.includes("invalid_non_negative_value"));
  assert.ok(codes.includes("invalid_fee_rate"));
  assert.ok(codes.includes("zero_tvl"));

  const oversized = inspectConstantProductHistory([bar], 200_000);
  assert.ok(oversized.issues.some((issue) => issue.code === "allocation_exceeds_tvl"));
});

test("reports large observation gaps as warnings without silently dropping data", () => {
  const report = inspectConstantProductHistory([
    bar,
    { ...bar, timestamp: "2026-01-01T04:00:00.000Z" },
  ], 1_000, { expectedIntervalMs: 3_600_000, maxGapMultiple: 1.5 });
  assert.equal(report.status, "ready");
  assert.equal(report.issues.length, 1);
  assert.equal(report.issues[0]!.severity, "warning");
  assert.equal(report.issues[0]!.code, "large_interval_gap");
});

test("blocks insufficient history and invalid options", () => {
  const report = inspectConstantProductHistory([bar], 1_000, { minimumBars: 2 });
  assert.equal(report.status, "blocked");
  assert.throws(() => inspectConstantProductHistory([bar], 1_000, { minimumBars: 0 }), /minimumBars/);
  assert.throws(() => inspectConstantProductHistory([bar], 1_000, { expectedIntervalMs: 0 }), /expectedIntervalMs/);
  assert.throws(() => inspectConstantProductHistory([bar], 1_000, { maxGapMultiple: 0.5 }), /maxGapMultiple/);
});
