import test from "node:test";
import assert from "node:assert/strict";
import { quoteConstantProductExit, type ConstantProductExitQuoteInput, type ConstantProductExitQuotePolicy } from "./exit-quote.js";

const nowMs = Date.parse("2026-12-27T12:00:00.000Z");
const input: ConstantProductExitQuoteInput = {
  dex: "stonfi",
  poolId: "ton-usdt-pool",
  tokenIn: "TON",
  tokenOut: "USDT",
  amountIn: 10,
  reserveIn: 1_000,
  reserveOut: 1_000,
  feeRate: 0.003,
  tokenOutPriceUsd: 2,
  observedAt: new Date(nowMs).toISOString(),
  priceObservedAt: new Date(nowMs).toISOString(),
  source: "https://provider.example/pool",
  priceSource: "https://oracle.example/price",
};
const policy: ConstantProductExitQuotePolicy = {
  nowMs,
  maxQuoteAgeMs: 60_000,
  maxPriceAgeMs: 60_000,
  maxReserveShareFraction: 0.02,
  maxTotalPriceImpactFraction: 0.02,
};

test("fresh small exit quote reports AMM fee, curve impact, slippage and gas separately", () => {
  const quote = quoteConstantProductExit(input, policy, 0.1);
  assert.equal(quote.status, "ready");
  assert.ok(quote.amountOut > 0 && quote.amountOut < quote.spotAmountOut);
  assert.ok(quote.curveImpactFraction > 0);
  assert.ok(quote.feeImpactFraction > 0);
  assert.ok(quote.totalPriceImpactFraction > quote.curveImpactFraction);
  assert.equal(quote.feeAmountIn, 0.03);
  assert.equal(quote.gasCostUsd, 0.1);
  assert.equal(quote.estimatedExitCostUsd, quote.slippageCostUsd + 0.1);
  assert.equal(quote.netProceedsUsd, quote.amountOut * 2 - 0.1);
});

test("stale pool reserve or oracle observations block the quote", () => {
  const stalePool = quoteConstantProductExit({
    ...input,
    observedAt: new Date(nowMs - 120_000).toISOString(),
  }, policy, 0.1);
  assert.equal(stalePool.status, "blocked");
  assert.ok(stalePool.reasons.some((reason) => reason.includes("reserves quote is stale")));

  const stalePrice = quoteConstantProductExit({
    ...input,
    priceObservedAt: new Date(nowMs - 120_000).toISOString(),
  }, policy, 0.1);
  assert.equal(stalePrice.status, "blocked");
  assert.ok(stalePrice.reasons.some((reason) => reason.includes("USD price is stale")));
});

test("large exit relative to reserve depth blocks even if the arithmetic quote exists", () => {
  const quote = quoteConstantProductExit({ ...input, amountIn: 30 }, policy, 0.1);
  assert.equal(quote.status, "blocked");
  assert.ok(quote.reasons.some((reason) => reason.includes("share of input-side")));
});

test("excessive total price impact blocks the quote", () => {
  const quote = quoteConstantProductExit(input, {
    ...policy,
    maxTotalPriceImpactFraction: 0.001,
  }, 0.1);
  assert.equal(quote.status, "blocked");
  assert.ok(quote.reasons.some((reason) => reason.includes("price impact")));
});

test("gas that consumes all output value blocks the quote", () => {
  const quote = quoteConstantProductExit(input, policy, 100);
  assert.equal(quote.status, "blocked");
  assert.ok(quote.reasons.some((reason) => reason.includes("gas cost consumes")));
});

test("invalid reserves, fees, timestamps, policies and sources are rejected", () => {
  assert.throws(() => quoteConstantProductExit({ ...input, reserveIn: 0 }, policy, 0), /reserveIn/);
  assert.throws(() => quoteConstantProductExit({ ...input, feeRate: 0.2 }, policy, 0), /feeRate/);
  assert.throws(() => quoteConstantProductExit({ ...input, observedAt: "yesterday" }, policy, 0), /timestamp/);
  assert.throws(() => quoteConstantProductExit(input, { ...policy, maxReserveShareFraction: 0 }, 0), /maxReserveShareFraction/);
  assert.throws(() => quoteConstantProductExit({ ...input, source: "http://insecure.example" }, policy, 0), /HTTPS/);
  assert.throws(() => quoteConstantProductExit(input, policy, -1), /gasCostUsd/);
});

test("zero-fee quote has no fee impact but retains curve impact", () => {
  const quote = quoteConstantProductExit({ ...input, feeRate: 0 }, policy, 0);
  assert.ok(Math.abs(quote.curveImpactFraction - 0.00990099009900991) < 1e-12);
  assert.equal(quote.feeImpactFraction, 0);
});

test("reports deterministic post-swap reserves, invariant growth and execution price", () => {
  const quote = quoteConstantProductExit(input, policy, 0.1);
  assert.equal(quote.reserveInAfter, input.reserveIn + input.amountIn);
  assert.equal(quote.reserveOutAfter, input.reserveOut - quote.amountOut);
  assert.equal(quote.invariantBefore, input.reserveIn * input.reserveOut);
  assert.ok(quote.invariantAfter >= quote.invariantBefore);
  assert.equal(quote.effectiveExecutionPrice, quote.amountOut / input.amountIn);
  assert.equal(quote.reserveOutDepletionFraction, quote.amountOut / input.reserveOut);
});

test("rejects arithmetic overflow in the post-swap invariant", () => {
  assert.throws(() => quoteConstantProductExit({ ...input, reserveIn: Number.MAX_VALUE, reserveOut: 2 }, policy, 0), /invalid result/);
});
