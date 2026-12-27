export interface MarketRegimeObservation {
  timestamp: string;
  /** Continuous, consistently denominated token price ratio; never re-base per bar. */
  priceRatio: number;
  /** Pool TVL in USD at this observation. */
  tvlUsd: number;
}

export type MarketTrend = "rising" | "falling" | "sideways" | "insufficient_data";
export type MarketVolatility = "high" | "normal" | "insufficient_data";
export type MarketLiquidity = "deteriorating" | "stable" | "insufficient_data";
export type MarketRegime = "liquidity_stress" | "high_volatility" | "rising" | "falling" | "sideways" | "insufficient_data";

export interface MarketRegimeOptions {
  /** Number of trailing observations, including the current observation. */
  windowSize?: number;
  /** Absolute cumulative return threshold for rising/falling, e.g. 0.03 = 3%. */
  trendThreshold?: number;
  /** Sample standard deviation of per-bar log returns, e.g. 0.05 = 5%. */
  highVolatilityThreshold?: number;
  /** Drawdown from the maximum TVL in the trailing window, e.g. 0.2 = 20%. */
  liquidityDrawdownThreshold?: number;
}

export interface MarketRegimeAssessment {
  timestamp: string;
  windowBars: number;
  trend: MarketTrend;
  volatility: MarketVolatility;
  liquidity: MarketLiquidity;
  regime: MarketRegime;
  cumulativeReturnPct: number | null;
  returnVolatility: number | null;
  liquidityDrawdownPct: number | null;
}

function isValidTimestamp(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) &&
    Number.isFinite(Date.parse(value));
}

function sampleStandardDeviation(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

/**
 * Produces a trailing-window, multi-axis market-regime diagnostic.
 * Each assessment uses only observations up to and including its timestamp.
 * This is a deterministic research classifier, not ML and not a trade signal.
 */
export function classifyMarketRegimes(
  observations: readonly MarketRegimeObservation[],
  options: MarketRegimeOptions = {},
): MarketRegimeAssessment[] {
  const windowSize = options.windowSize ?? 20;
  const trendThreshold = options.trendThreshold ?? 0.03;
  const highVolatilityThreshold = options.highVolatilityThreshold ?? 0.05;
  const liquidityDrawdownThreshold = options.liquidityDrawdownThreshold ?? 0.2;

  if (!Number.isSafeInteger(windowSize) || windowSize < 2) {
    throw new RangeError("windowSize must be a safe integer of at least two");
  }
  for (const [name, value] of [
    ["trendThreshold", trendThreshold],
    ["highVolatilityThreshold", highVolatilityThreshold],
    ["liquidityDrawdownThreshold", liquidityDrawdownThreshold],
  ] as const) {
    if (!Number.isFinite(value) || value <= 0 || value >= 1) {
      throw new RangeError(`${name} must be finite and between zero and one`);
    }
  }

  let previousTimestamp = Number.NEGATIVE_INFINITY;
  for (const [index, observation] of observations.entries()) {
    if (!isValidTimestamp(observation.timestamp)) {
      throw new Error(`Invalid timezone-qualified timestamp at index ${index}`);
    }
    const timestamp = Date.parse(observation.timestamp);
    if (timestamp <= previousTimestamp) {
      throw new Error(`Timestamps must be strictly increasing at index ${index}`);
    }
    previousTimestamp = timestamp;
    if (!Number.isFinite(observation.priceRatio) || observation.priceRatio <= 0) {
      throw new Error(`priceRatio must be finite and greater than zero at index ${index}`);
    }
    if (!Number.isFinite(observation.tvlUsd) || observation.tvlUsd <= 0) {
      throw new Error(`tvlUsd must be finite and greater than zero at index ${index}`);
    }
  }

  return observations.map((observation, index) => {
    const start = Math.max(0, index - windowSize + 1);
    const window = observations.slice(start, index + 1);
    if (window.length < windowSize) {
      return {
        timestamp: observation.timestamp,
        windowBars: window.length,
        trend: "insufficient_data",
        volatility: "insufficient_data",
        liquidity: "insufficient_data",
        regime: "insufficient_data",
        cumulativeReturnPct: null,
        returnVolatility: null,
        liquidityDrawdownPct: null,
      };
    }

    const first = window[0]!;
    const cumulativeReturn = observation.priceRatio / first.priceRatio - 1;
    const logReturns = window.slice(1).map((bar, i) =>
      Math.log(bar.priceRatio / window[i]!.priceRatio));
    const returnVolatility = sampleStandardDeviation(logReturns);
    const peakTvl = Math.max(...window.map((bar) => bar.tvlUsd));
    const liquidityDrawdown = 1 - observation.tvlUsd / peakTvl;

    const trend: MarketTrend = cumulativeReturn >= trendThreshold
      ? "rising"
      : cumulativeReturn <= -trendThreshold ? "falling" : "sideways";
    const volatility: MarketVolatility = returnVolatility >= highVolatilityThreshold ? "high" : "normal";
    const liquidity: MarketLiquidity = liquidityDrawdown >= liquidityDrawdownThreshold
      ? "deteriorating" : "stable";
    const regime: MarketRegime = liquidity === "deteriorating"
      ? "liquidity_stress"
      : volatility === "high" ? "high_volatility" : trend;

    return {
      timestamp: observation.timestamp,
      windowBars: window.length,
      trend,
      volatility,
      liquidity,
      regime,
      cumulativeReturnPct: cumulativeReturn * 100,
      returnVolatility,
      liquidityDrawdownPct: liquidityDrawdown * 100,
    };
  });
}
