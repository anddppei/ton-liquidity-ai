import test from "node:test";
import assert from "node:assert/strict";
import { assessTokenUsdPriceConsensus } from "./token-usd-price.js";

const nowMs = Date.parse("2026-12-27T13:00:00.000Z");
const policy = {
  expectedMasterAddress: "0:token",
  trustedSourceIds: ["oracle-a", "oracle-b", "oracle-c", "oracle-d"],
  nowMs,
  maxAgeMs: 30_000,
  maxDeviationFraction: 0.02,
};
const observations = [
  { masterAddress: "0:token", sourceId: "oracle-a", providerGroup: "market-a", priceUsd: 1, observedAt: "2026-12-27T12:59:50Z", source: "https://a.example/prices" },
  { masterAddress: "0:token", sourceId: "oracle-b", providerGroup: "market-b", priceUsd: 1.01, observedAt: "2026-12-27T12:59:51Z", source: "https://b.example/prices" },
  { masterAddress: "0:token", sourceId: "oracle-c", providerGroup: "market-c", priceUsd: 0.99, observedAt: "2026-12-27T12:59:52Z", source: "https://c.example/prices" },
];

test("accepts fresh, trusted, independently grouped prices and returns median consensus", () => {
  const result = assessTokenUsdPriceConsensus(observations, policy);
  assert.equal(result.status, "ready");
  assert.equal(result.priceUsd, 1);
  assert.equal(result.sourceCount, 3);
  assert.deepEqual(result.sourceIds, ["oracle-a", "oracle-b", "oracle-c"]);
});

test("rejects too few sources, untrusted sources and mismatched token masters", () => {
  assert.throws(() => assessTokenUsdPriceConsensus(observations.slice(0, 2), policy), /at least 3/);
  assert.throws(() => assessTokenUsdPriceConsensus(observations.map((x, i) => i === 0 ? { ...x, sourceId: "unknown" } : x), policy), /not trusted/);
  assert.throws(() => assessTokenUsdPriceConsensus(observations.map((x, i) => i === 0 ? { ...x, masterAddress: "0:other" } : x), policy), /master address/);
});

test("rejects correlated provider groups and duplicate source identifiers", () => {
  assert.throws(() => assessTokenUsdPriceConsensus(observations.map((x, i) => i === 2 ? { ...x, providerGroup: "market-a" } : x), policy), /distinct source IDs and provider groups/);
  assert.throws(() => assessTokenUsdPriceConsensus(observations.map((x, i) => i === 2 ? { ...x, sourceId: "oracle-a" } : x), policy), /distinct source IDs and provider groups/);
});

test("rejects stale, materially future-dated and excessively divergent prices", () => {
  assert.throws(() => assessTokenUsdPriceConsensus(observations.map((x, i) => i === 0 ? { ...x, observedAt: "2026-12-27T12:00:00Z" } : x), policy), /stale/);
  assert.throws(() => assessTokenUsdPriceConsensus(observations.map((x, i) => i === 0 ? { ...x, observedAt: "2026-12-27T13:00:10Z" } : x), policy), /future-dated/);
  assert.throws(() => assessTokenUsdPriceConsensus(observations.map((x, i) => i === 2 ? { ...x, priceUsd: 0.8 } : x), policy), /disagree/);
});

test("rejects invalid prices, unsafe URLs and invalid timestamps", () => {
  assert.throws(() => assessTokenUsdPriceConsensus(observations.map((x, i) => i === 0 ? { ...x, priceUsd: 0 } : x), policy), /positive and finite/);
  assert.throws(() => assessTokenUsdPriceConsensus(observations.map((x, i) => i === 0 ? { ...x, source: "http://a.example" } : x), policy), /HTTPS/);
  assert.throws(() => assessTokenUsdPriceConsensus(observations.map((x, i) => i === 0 ? { ...x, observedAt: "2026-02-30T12:00:00Z" } : x), policy), /calendar date/);
});
