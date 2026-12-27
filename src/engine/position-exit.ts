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

function validateLeg(name: string, leg: PositionExitLeg): void {
  if (!leg.token.trim()) throw new RangeError(`${name}.token must not be empty`);
  if (!leg.settlementAsset.trim()) throw new RangeError(`${name}.settlementAsset must not be empty`);
  positive(`${name}.redeemedAmount`, leg.redeemedAmount);
  if (!Number.isFinite(leg.quote.amountIn) || leg.quote.amountIn !== leg.redeemedAmount) {
    throw new RangeError(`${name} quote amountIn must exactly match the redeemed amount`);
  }
  if (leg.quote.amountOut <= 0) throw new RangeError(`${name}.quote.amountOut must be greater than zero`);
  for (const [field, value] of Object.entries({
    amountOut: leg.quote.amountOut,
    grossProceedsUsd: leg.quote.grossProceedsUsd,
    slippageCostUsd: leg.quote.slippageCostUsd,
    gasCostUsd: leg.quote.gasCostUsd,
    estimatedExitCostUsd: leg.quote.estimatedExitCostUsd,
  })) nonNegative(`${name}.quote.${field}`, value);
  if (!Number.isFinite(leg.quote.netProceedsUsd)) throw new RangeError(`${name}.quote.netProceedsUsd must be finite`);
  const expectedExitCost = leg.quote.slippageCostUsd + leg.quote.gasCostUsd;
  const expectedNet = leg.quote.grossProceedsUsd - expectedExitCost;
  const tolerance = 1e-9 * Math.max(1, Math.abs(expectedNet), Math.abs(leg.quote.netProceedsUsd));
  if (Math.abs(leg.quote.estimatedExitCostUsd - expectedExitCost) > tolerance
    || Math.abs(leg.quote.netProceedsUsd - expectedNet) > tolerance) {
    throw new RangeError(`${name} quote proceeds and exit costs are inconsistent`);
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
  validateLeg("token0", input.token0);
  validateLeg("token1", input.token1);
  positive("initialCostBasisUsd", input.initialCostBasisUsd);

  if (input.token0.token === input.token1.token) {
    throw new RangeError("Position tokens must be distinct");
  }
  if (input.token0.settlementAsset !== input.token1.settlementAsset) {
    throw new RangeError("Both exit legs must use the same settlement asset");
  }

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
