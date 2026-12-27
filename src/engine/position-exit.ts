import type { ConstantProductExitQuote } from "./exit-quote.js";
import type { LpRedemptionAssessment } from "../adapters/lp-redemption.js";

export interface PositionExitLeg {
  /** Token identifier used by the verified redemption adapter. */
  token: string;
  /** Common settlement asset used by both swap quotes. */
  settlementAsset: string;
  /** Exact normalized amount returned by LP redemption. */
  redeemedAmount: number;
  quote: ConstantProductExitQuote;
}

export interface ConstantProductPositionExitInput {
  token0: PositionExitLeg;
  token1: PositionExitLeg;
  initialCostBasisUsd: number;
}

export interface ConstantProductPositionExitAssessment {
  status: "ready" | "blocked";
  settlementAsset: string;
  grossProceedsUsd: number | null;
  slippageCostUsd: number | null;
  gasCostUsd: number | null;
  totalExitCostUsd: number | null;
  netProceedsUsd: number | null;
  netPnlUsd: number | null;
  netReturnFraction: number | null;
  reasons: string[];
}

function positive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be finite and greater than zero`);
  }
}

function nonNegative(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be finite and non-negative`);
  }
}

function timestamp(name: string, value: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new RangeError(name + " must be a timezone-qualified ISO timestamp");
  }
  return parsed;
}

function httpsSource(name: string, value: string): void {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) throw new Error();
  } catch {
    throw new RangeError(name + " must be a valid HTTPS source URL");
  }
}

function approximatelyEqual(actual: number, expected: number): boolean {
  if (!Number.isFinite(actual) || !Number.isFinite(expected)) return false;
  const scale = Math.max(Number.MIN_VALUE, Math.abs(actual), Math.abs(expected));
  return Math.abs(actual - expected) <= 1e-9 * scale;
}

function validateLeg(name: string, leg: PositionExitLeg): void {
  if (!leg.token.trim()) throw new RangeError(name + ".token must not be empty");
  if (!leg.settlementAsset.trim()) throw new RangeError(name + ".settlementAsset must not be empty");
  if (leg.quote.tokenIn !== leg.token) throw new RangeError(name + " quote input token does not match the redeemed position token");
  if (leg.quote.tokenOut !== leg.settlementAsset) throw new RangeError(name + " quote output token does not match the settlement asset");
  if (!leg.quote.dex.trim() || !leg.quote.poolId.trim()) throw new RangeError(name + " quote route identity must not be empty");
  positive(name + ".redeemedAmount", leg.redeemedAmount);
  const quote = leg.quote;
  if (!Number.isFinite(quote.amountIn) || quote.amountIn !== leg.redeemedAmount) {
    throw new RangeError(name + " quote amountIn must exactly match the redeemed amount");
  }
  positive(name + ".quote.reserveIn", quote.reserveIn);
  positive(name + ".quote.reserveOut", quote.reserveOut);
  positive(name + ".quote.tokenOutPriceUsd", quote.tokenOutPriceUsd);
  if (!Number.isFinite(quote.feeRate) || quote.feeRate < 0 || quote.feeRate > 0.1) {
    throw new RangeError(name + ".quote.feeRate must be between 0 and 0.1");
  }
  for (const [field, value] of Object.entries({
    amountOut: quote.amountOut, reserveInAfter: quote.reserveInAfter, reserveOutAfter: quote.reserveOutAfter,
    invariantBefore: quote.invariantBefore, invariantAfter: quote.invariantAfter,
    effectiveExecutionPrice: quote.effectiveExecutionPrice,
    reserveOutDepletionFraction: quote.reserveOutDepletionFraction,
    spotAmountOut: quote.spotAmountOut, feeAmountIn: quote.feeAmountIn,
    slippageCostUsd: quote.slippageCostUsd, grossProceedsUsd: quote.grossProceedsUsd,
    gasCostUsd: quote.gasCostUsd, estimatedExitCostUsd: quote.estimatedExitCostUsd,
  })) nonNegative(name + ".quote." + field, value);
  for (const [field, value] of Object.entries({
    curveImpactFraction: quote.curveImpactFraction, feeImpactFraction: quote.feeImpactFraction,
    totalPriceImpactFraction: quote.totalPriceImpactFraction,
  })) {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError(name + ".quote." + field + " must be a fraction between 0 and 1");
    }
  }
  if (!Number.isFinite(quote.netProceedsUsd) || !Number.isFinite(quote.quoteAgeMs) || !Number.isFinite(quote.priceAgeMs)
    || !Number.isFinite(quote.asOfMs) || !Number.isFinite(quote.maxQuoteAgeMs) || quote.maxQuoteAgeMs <= 0
    || !Number.isFinite(quote.maxPriceAgeMs) || quote.maxPriceAgeMs <= 0) {
    throw new RangeError(name + " quote contains non-finite accounting or freshness values");
  }
  httpsSource(name + ".quote.source", quote.source);
  httpsSource(name + ".quote.priceSource", quote.priceSource);
  const observedAtMs = timestamp(name + ".quote.observedAt", quote.observedAt);
  const priceObservedAtMs = timestamp(name + ".quote.priceObservedAt", quote.priceObservedAt);
  const expectedQuoteAgeMs = quote.asOfMs - observedAtMs;
  const expectedPriceAgeMs = quote.asOfMs - priceObservedAtMs;
  if (!approximatelyEqual(quote.quoteAgeMs, expectedQuoteAgeMs)
    || !approximatelyEqual(quote.priceAgeMs, expectedPriceAgeMs)) {
    throw new RangeError(name + " quote freshness ages do not match retained timestamps");
  }
  const quoteFreshnessBlocked = expectedQuoteAgeMs < -60_000 || expectedQuoteAgeMs > quote.maxQuoteAgeMs;
  const priceFreshnessBlocked = expectedPriceAgeMs < -60_000 || expectedPriceAgeMs > quote.maxPriceAgeMs;
  if ((quoteFreshnessBlocked || priceFreshnessBlocked) && quote.status !== "blocked") {
    throw new RangeError(name + " quote cannot be ready with stale or future-dated observations");
  }
  if (!Array.isArray(quote.reasons) || quote.reasons.some((reason) => typeof reason !== "string" || !reason.trim())
    || (quote.status !== "ready" && quote.status !== "blocked")
    || (quote.status === "ready" && quote.reasons.length > 0)
    || (quote.status === "blocked" && quote.reasons.length === 0)) {
    throw new RangeError(name + " quote status and reasons are inconsistent");
  }

  nonNegative(name + ".quote.reserveShareFraction", quote.reserveShareFraction);

  const spotAmountOut = quote.amountIn * quote.reserveOut / quote.reserveIn;
  const feeAmountIn = quote.amountIn * quote.feeRate;
  const effectiveInput = quote.amountIn - feeAmountIn;
  const amountOut = quote.reserveOut * effectiveInput / (quote.reserveIn + effectiveInput);
  const noFeeAmountOut = quote.reserveOut * quote.amountIn / (quote.reserveIn + quote.amountIn);
  const reserveInAfter = quote.reserveIn + quote.amountIn;
  const reserveOutAfter = quote.reserveOut - amountOut;
  const invariantBefore = quote.reserveIn * quote.reserveOut;
  const invariantAfter = reserveInAfter * reserveOutAfter;
  const expected = {
    reserveInAfter, reserveOutAfter, invariantBefore, invariantAfter,
    effectiveExecutionPrice: amountOut / quote.amountIn,
    reserveOutDepletionFraction: amountOut / quote.reserveOut,
    spotAmountOut, feeAmountIn, amountOut,
    curveImpactFraction: 1 - noFeeAmountOut / spotAmountOut,
    feeImpactFraction: 1 - amountOut / noFeeAmountOut,
    totalPriceImpactFraction: 1 - amountOut / spotAmountOut,
    reserveShareFraction: quote.amountIn / quote.reserveIn,
    slippageCostUsd: (spotAmountOut - amountOut) * quote.tokenOutPriceUsd,
    grossProceedsUsd: spotAmountOut * quote.tokenOutPriceUsd,
  };
  const expectedExitCost = expected.slippageCostUsd + quote.gasCostUsd;
  const expectedNet = expected.grossProceedsUsd - expectedExitCost;
  const fields = ["spotAmountOut", "feeAmountIn", "amountOut", "reserveInAfter", "reserveOutAfter",
    "invariantBefore", "invariantAfter", "effectiveExecutionPrice", "reserveOutDepletionFraction", "curveImpactFraction",
    "feeImpactFraction", "totalPriceImpactFraction", "reserveShareFraction",
    "slippageCostUsd", "grossProceedsUsd"] as const;
  const invariantTolerance = 1e-10 * Math.max(Number.MIN_VALUE, Math.abs(invariantBefore));
  if (reserveOutAfter <= 0 || invariantAfter < invariantBefore - invariantTolerance
    || fields.some((field) => !approximatelyEqual(quote[field], expected[field]))
    || !approximatelyEqual(quote.estimatedExitCostUsd, expectedExitCost)
    || !approximatelyEqual(quote.netProceedsUsd, expectedNet)) {
    throw new RangeError(name + " quote arithmetic is inconsistent with its retained reserve/fee inputs");
  }
}

/**
 * Combines two swap-only quotes into a whole-position exit estimate.
 * Redemption quantities must come from a verified DEX-specific adapter;
 * both legs must be quoted into the same settlement asset. This helper does
 * not calculate LP redemption, token decimals, routing, or execution outcomes.
 */
export function assessConstantProductPositionExit(
  input: ConstantProductPositionExitInput,
): ConstantProductPositionExitAssessment {
  positive("initialCostBasisUsd", input.initialCostBasisUsd);

  if (input.token0.token === input.token1.token) {
    throw new RangeError("Position tokens must be distinct");
  }
  if (input.token0.settlementAsset !== input.token1.settlementAsset) {
    throw new RangeError("Both exit legs must use the same settlement asset");
  }

  validateLeg("token0", input.token0);
  validateLeg("token1", input.token1);

  const reasons: string[] = [];
  if (input.token0.quote.status !== "ready") {
    reasons.push(...input.token0.quote.reasons.map((reason) => `Token0: ${reason}`));
    if (input.token0.quote.reasons.length === 0) reasons.push("Token0 exit quote is blocked");
  }
  if (input.token1.quote.status !== "ready") {
    reasons.push(...input.token1.quote.reasons.map((reason) => `Token1: ${reason}`));
    if (input.token1.quote.reasons.length === 0) reasons.push("Token1 exit quote is blocked");
  }

  if (reasons.length > 0) {
    return {
      status: "blocked",
      settlementAsset: input.token0.settlementAsset,
      grossProceedsUsd: null,
      slippageCostUsd: null,
      gasCostUsd: null,
      totalExitCostUsd: null,
      netProceedsUsd: null,
      netPnlUsd: null,
      netReturnFraction: null,
      reasons,
    };
  }

  const grossProceedsUsd = input.token0.quote.grossProceedsUsd + input.token1.quote.grossProceedsUsd;
  const slippageCostUsd = input.token0.quote.slippageCostUsd + input.token1.quote.slippageCostUsd;
  const gasCostUsd = input.token0.quote.gasCostUsd + input.token1.quote.gasCostUsd;
  const totalExitCostUsd = slippageCostUsd + gasCostUsd;
  const netProceedsUsd = input.token0.quote.netProceedsUsd + input.token1.quote.netProceedsUsd;
  const netPnlUsd = netProceedsUsd - input.initialCostBasisUsd;

  if (![grossProceedsUsd, slippageCostUsd, gasCostUsd, totalExitCostUsd, netProceedsUsd, netPnlUsd].every(Number.isFinite)) {
    throw new RangeError("Position exit aggregation produced a non-finite result");
  }

  return {
    status: "ready",
    settlementAsset: input.token0.settlementAsset,
    grossProceedsUsd,
    slippageCostUsd,
    gasCostUsd,
    totalExitCostUsd,
    netProceedsUsd,
    netPnlUsd,
    netReturnFraction: netPnlUsd / input.initialCostBasisUsd,
    reasons: [],
  };
}

/**
 * End-to-end research assessment from a structurally accepted DEX redemption
 * observation plus two independent swap quotes. A blocked redemption prevents
 * quote aggregation; this still does not authenticate the provider or execute
 * an on-chain redemption.
 */
export function assessPositionExitFromRedemption(
  redemption: LpRedemptionAssessment,
  settlementAsset: string,
  token0Quote: ConstantProductExitQuote,
  token1Quote: ConstantProductExitQuote,
  initialCostBasisUsd: number,
): ConstantProductPositionExitAssessment {
  if (!settlementAsset.trim()) throw new RangeError("settlementAsset must not be empty");
  if (redemption.status !== "ready") {
    return {
      status: "blocked",
      settlementAsset,
      grossProceedsUsd: null,
      slippageCostUsd: null,
      gasCostUsd: null,
      totalExitCostUsd: null,
      netProceedsUsd: null,
      netPnlUsd: null,
      netReturnFraction: null,
      reasons: redemption.reasons.length > 0
        ? redemption.reasons.map((reason) => `LP redemption: ${reason}`)
        : ["LP redemption observation is blocked"],
    };
  }
  return assessConstantProductPositionExit({
    token0: {
      token: redemption.token0,
      settlementAsset,
      redeemedAmount: redemption.redeemedToken0Amount,
      quote: token0Quote,
    },
    token1: {
      token: redemption.token1,
      settlementAsset,
      redeemedAmount: redemption.redeemedToken1Amount,
      quote: token1Quote,
    },
    initialCostBasisUsd,
  });
}
