import test from "node:test";
import assert from "node:assert/strict";
import { classifyMarketRegimes, type MarketRegimeObservation } from "./market-regime.js";

function observations(prices: number[], tvls: number[] = prices.map(() => 1_000)): MarketRegimeObservation[] {
  return prices.map((priceRatio, index) => ({
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    priceRatio,
    tvlUsd: tvls[index]!,
  }));
}

test("classifies a sustained rising market using a trailing window", () => {
  const result = classifyMarketRegimes(observations([1, 1.02, 1.04]), { windowSize: 3 });
  assert.equal(result[0]!.regime, "insufficient_data");
  assert.equal(result[2]!.trend, "rising");
  assert.equal(result[2]!.regime, "rising");
});

test("classifies a sustained falling market", () => {
  const result = classifyMarketRegimes(observations([1, 0.98, 0.95]), { windowSize: 3 });
  assert.equal(result[2]!.trend, "falling");
  assert.equal(result[2]!.regime, "falling");
});

test("classifies a low-movement market as sideways", () => {
  const result = classifyMarketRegimes(observations([1, 1.002, 0.999]), { windowSize: 3 });
  assert.equal(result[2]!.trend, "sideways");
});

test("detects high volatility independently of trend", () => {
  const result = classifyMarketRegimes(observations([1, 1.2, 1, 1.2]), {
    windowSize: 4, trendThreshold: 0.5, highVolatilityThreshold: 0.05,
  });
  assert.equal(result[3]!.volatility, "high");
  assert.equal(result[3]!.regime, "high_volatility");
});

test("liquidity stress has priority while preserving trend and volatility axes", () => {
  const result = classifyMarketRegimes(observations([1, 1.02, 1.04], [1_000, 900, 700]), {
    windowSize: 3,
  });
  assert.equal(result[2]!.trend, "rising");
  assert.equal(result[2]!.liquidity, "deteriorating");
  assert.equal(result[2]!.regime, "liquidity_stress");
});

test("uses a rolling trailing window rather than observations older than the window", () => {
  const result = classifyMarketRegimes(observations([1, 1.5, 1.49, 1.5]), {
    windowSize: 3, trendThreshold: 0.03,
  });
  assert.equal(result[3]!.trend, "sideways");
  assert.equal(result[3]!.windowBars, 3);
});

test("assessment at a timestamp is not affected by future observations", () => {
  const prefix = observations([1, 1.02, 1.04]);
  const extended = observations([1, 1.02, 1.04, 0.2, 0.1]);
  const first = classifyMarketRegimes(prefix, { windowSize: 3 })[2]!;
  const second = classifyMarketRegimes(extended, { windowSize: 3 })[2]!;
  assert.deepEqual(first, second);
});

test("rejects invalid timestamps and non-increasing observations", () => {
  const invalid = observations([1, 1.01]);
  invalid[0]!.timestamp = "2026-01-01T00:00:00";
  assert.throws(() => classifyMarketRegimes(invalid, { windowSize: 2 }), /timestamp/i);
  const invalidCalendar = observations([1, 1.01]);
  invalidCalendar[0]!.timestamp = "2026-02-31T00:00:00Z";
  assert.throws(() => classifyMarketRegimes(invalidCalendar, { windowSize: 2 }), /timestamp/i);
  const duplicate = observations([1, 1.01]);
  duplicate[1]!.timestamp = duplicate[0]!.timestamp;
  assert.throws(() => classifyMarketRegimes(duplicate, { windowSize: 2 }), /strictly increasing/i);
});

test("rejects invalid prices, TVL and configuration", () => {
  assert.throws(() => classifyMarketRegimes(observations([1, 0]), { windowSize: 2 }), /priceRatio/i);
  assert.throws(() => classifyMarketRegimes(observations([1, 1], [1_000, 0]), { windowSize: 2 }), /tvlUsd/i);
  assert.throws(() => classifyMarketRegimes(observations([1, 1]), { windowSize: 1 }), /windowSize/i);
  assert.throws(() => classifyMarketRegimes(observations([1, 1]), { windowSize: 2, trendThreshold: 1 }), /trendThreshold/i);
});

test("empty input returns an empty assessment list", () => {
  assert.deepEqual(classifyMarketRegimes([], { windowSize: 2 }), []);
});
