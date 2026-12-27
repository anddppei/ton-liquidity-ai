export interface ConstantProductExitQuoteInput {
  /** Exact token amount expected to be swapped after the LP position is redeemed. */
  /** Explicit route identity; these values must match the position leg. */
  dex: string;
  poolId: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: number;
  reserveIn: number;
  reserveOut: number;
  /** LP + protocol swap fee fraction charged on input, e.g. 0.003 = 0.30%. */
  feeRate: number;
  tokenOutPriceUsd: number;
  observedAt: string;
  priceObservedAt: string;
  source: string;
  priceSource: string;
}

export interface ConstantProductExitQuotePolicy {
  nowMs?: number;
  maxQuoteAgeMs: number;
  maxPriceAgeMs: number;
  /** Maximum amountIn / reserveIn, as a fraction. */
  maxReserveShareFraction: number;
  /** Maximum total output shortfall versus the reserve-ratio spot output, including swap fee. */
  maxTotalPriceImpactFraction: number;
}

export interface ConstantProductExitQuote {
  /** Exact route identity retained for downstream provenance checks. */
  dex: string;
  poolId: string;
  tokenIn: string;
  tokenOut: string;
  /** Exact normalized input amount used to produce this quote. */
  amountIn: number;
  /** Reserve and fee inputs retained so downstream aggregation can revalidate arithmetic. */
  reserveIn: number;
  reserveOut: number;
  feeRate: number;
  tokenOutPriceUsd: number;
  /** Original observation provenance and the policy clock used to assess freshness. */
  source: string;
  priceSource: string;
  observedAt: string;
  priceObservedAt: string;
  asOfMs: number;
  maxQuoteAgeMs: number;
  maxPriceAgeMs: number;
  status: "ready" | "blocked";
  amountOut: number;
  /** Generic fee-on-input constant-product reference state after the swap. */
  reserveInAfter: number;
  reserveOutAfter: number;
  invariantBefore: number;
  invariantAfter: number;
  effectiveExecutionPrice: number;
  reserveOutDepletionFraction: number;
  spotAmountOut: number;
  feeAmountIn: number;
  curveImpactFraction: number;
  feeImpactFraction: number;
  totalPriceImpactFraction: number;
  reserveShareFraction: number;
  slippageCostUsd: number;
  grossProceedsUsd: number;
  gasCostUsd: number;
  estimatedExitCostUsd: number;
  netProceedsUsd: number;
  quoteAgeMs: number;
  priceAgeMs: number;
  reasons: string[];
}

function positive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} must be finite and greater than zero`);
}
function nonNegative(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`${name} must be finite and non-negative`);
}
function fraction(name: string, value: number, allowZero = true): void {
  if (!Number.isFinite(value) || value < (allowZero ? 0 : Number.EPSILON) || value > 1) {
    throw new RangeError(`${name} must be a fraction between ${allowZero ? "0" : "greater than 0"} and 1`);
  }
}
function timestamp(name: string, value: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new RangeError(`${name} must be a timezone-qualified ISO timestamp`);
  }
  return parsed;
}
function httpsSource(name: string, value: string): void {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) throw new Error();
  } catch {
    throw new RangeError(`${name} must be a valid HTTPS source URL`);
  }
}

/**
 * Research-only swap quote for a constant-product pool. amountIn must already
 * reflect the exact token quantity expected from LP redemption. This does not
 * estimate LP-token redemption, routing across pools, transaction success,
 * or chain execution. All provider and price inputs must refer to compatible
 * observations; the caller is responsible for token decimals/normalization.
 */
export function quoteConstantProductExit(
  input: ConstantProductExitQuoteInput,
  policy: ConstantProductExitQuotePolicy,
  gasCostUsd: number,
): ConstantProductExitQuote {
  for (const [name, value] of Object.entries({ dex: input.dex, poolId: input.poolId, tokenIn: input.tokenIn, tokenOut: input.tokenOut })) {
    if (typeof value !== "string" || !value.trim()) throw new RangeError(name + " must not be empty");
  }
  if (input.tokenIn === input.tokenOut) throw new RangeError("tokenIn and tokenOut must be distinct");
  positive("amountIn", input.amountIn);
  positive("reserveIn", input.reserveIn);
  positive("reserveOut", input.reserveOut);
  if (!Number.isFinite(input.feeRate) || input.feeRate < 0 || input.feeRate > 0.1) {
    throw new RangeError("feeRate must be between 0 and 0.1");
  }
  positive("tokenOutPriceUsd", input.tokenOutPriceUsd);
  nonNegative("gasCostUsd", gasCostUsd);
  positive("maxQuoteAgeMs", policy.maxQuoteAgeMs);
  positive("maxPriceAgeMs", policy.maxPriceAgeMs);
  fraction("maxReserveShareFraction", policy.maxReserveShareFraction, false);
  fraction("maxTotalPriceImpactFraction", policy.maxTotalPriceImpactFraction);
  httpsSource("source", input.source);
  httpsSource("priceSource", input.priceSource);

  const quoteTime = timestamp("observedAt", input.observedAt);
  const priceTime = timestamp("priceObservedAt", input.priceObservedAt);
  const nowMs = policy.nowMs ?? Date.now();
  if (!Number.isFinite(nowMs)) throw new RangeError("nowMs must be finite");
  const quoteAgeMs = nowMs - quoteTime;
  const priceAgeMs = nowMs - priceTime;
  const reasons: string[] = [];

  if (quoteAgeMs < -60_000 || quoteAgeMs > policy.maxQuoteAgeMs) reasons.push("Pool reserves quote is stale or timestamp is invalid");
  if (priceAgeMs < -60_000 || priceAgeMs > policy.maxPriceAgeMs) reasons.push("Output-token USD price is stale or timestamp is invalid");

  const reserveShareFraction = input.amountIn / input.reserveIn;
  if (!Number.isFinite(reserveShareFraction) || reserveShareFraction > policy.maxReserveShareFraction) {
    reasons.push("Exit swap size exceeds the configured share of input-side pool reserves");
  }

  const spotAmountOut = input.amountIn * input.reserveOut / input.reserveIn;
  const feeAmountIn = input.amountIn * input.feeRate;
  const effectiveInput = input.amountIn - feeAmountIn;
  const amountOut = input.reserveOut * effectiveInput / (input.reserveIn + effectiveInput);
  const noFeeAmountOut = input.reserveOut * input.amountIn / (input.reserveIn + input.amountIn);
  // Reference model assumes the full input (including fee) remains in the pool.
  const reserveInAfter = input.reserveIn + input.amountIn;
  const reserveOutAfter = input.reserveOut - amountOut;
  const invariantBefore = input.reserveIn * input.reserveOut;
  const invariantAfter = reserveInAfter * reserveOutAfter;
  const effectiveExecutionPrice = amountOut / input.amountIn;
  const reserveOutDepletionFraction = amountOut / input.reserveOut;
  const curveImpactFraction = 1 - noFeeAmountOut / spotAmountOut;
  const feeImpactFraction = noFeeAmountOut > 0 ? 1 - amountOut / noFeeAmountOut : 1;
  const totalPriceImpactFraction = 1 - amountOut / spotAmountOut;

  if (![spotAmountOut, amountOut, curveImpactFraction, feeImpactFraction, totalPriceImpactFraction,
    reserveInAfter, reserveOutAfter, invariantBefore, invariantAfter, effectiveExecutionPrice,
    reserveOutDepletionFraction].every(Number.isFinite)
    || amountOut <= 0 || reserveInAfter <= 0 || reserveOutAfter <= 0 || invariantBefore <= 0
    || invariantAfter < invariantBefore - 1e-10 * Math.max(1, invariantBefore)
    || effectiveExecutionPrice <= 0 || reserveOutDepletionFraction <= 0 || reserveOutDepletionFraction >= 1
    || totalPriceImpactFraction < 0 || totalPriceImpactFraction > 1) {
    throw new RangeError("Exit quote calculation produced an invalid result");
  }
  if (totalPriceImpactFraction > policy.maxTotalPriceImpactFraction) {
    reasons.push("Estimated total price impact exceeds the configured limit");
  }

  const slippageCostUsd = (spotAmountOut - amountOut) * input.tokenOutPriceUsd;
  const grossProceedsUsd = spotAmountOut * input.tokenOutPriceUsd;
  const netProceedsUsd = grossProceedsUsd - slippageCostUsd - gasCostUsd;
  if (netProceedsUsd <= 0) reasons.push("Estimated gas cost consumes all quoted output value");

  return {
    dex: input.dex,
    poolId: input.poolId,
    tokenIn: input.tokenIn,
    tokenOut: input.tokenOut,
    amountIn: input.amountIn,
    reserveIn: input.reserveIn,
    reserveOut: input.reserveOut,
    feeRate: input.feeRate,
    tokenOutPriceUsd: input.tokenOutPriceUsd,
    source: input.source,
    priceSource: input.priceSource,
    observedAt: input.observedAt,
    priceObservedAt: input.priceObservedAt,
    asOfMs: nowMs,
    maxQuoteAgeMs: policy.maxQuoteAgeMs,
    maxPriceAgeMs: policy.maxPriceAgeMs,
    status: reasons.length === 0 ? "ready" : "blocked",
    amountOut,
    reserveInAfter,
    reserveOutAfter,
    invariantBefore,
    invariantAfter,
    effectiveExecutionPrice,
    reserveOutDepletionFraction,
    spotAmountOut,
    feeAmountIn,
    curveImpactFraction,
    feeImpactFraction,
    totalPriceImpactFraction,
    reserveShareFraction,
    slippageCostUsd,
    grossProceedsUsd,
    gasCostUsd,
    estimatedExitCostUsd: slippageCostUsd + gasCostUsd,
    netProceedsUsd,
    quoteAgeMs,
    priceAgeMs,
    reasons,
  };
}
