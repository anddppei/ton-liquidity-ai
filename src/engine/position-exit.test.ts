import test from "node:test";
import assert from "node:assert/strict";
import { quoteConstantProductExit } from "./exit-quote.js";
import { assessConstantProductPositionExit, assessPositionExitFromRedemption, type PositionExitLeg } from "./position-exit.js";
import { assessLpRedemption } from "../adapters/lp-redemption.js";

const nowMs = Date.parse("2026-12-27T12:00:00.000Z");
const policy = {
  nowMs,
  maxQuoteAgeMs: 60_000,
  maxPriceAgeMs: 60_000,
  maxReserveShareFraction: 0.02,
  maxTotalPriceImpactFraction: 0.02,
};

function leg(token: string, redeemedAmount: number, gasCostUsd: number): PositionExitLeg {
  return {
    token,
    settlementAsset: "USDT",
    redeemedAmount,
    quote: quoteConstantProductExit({
      dex: "stonfi",
      poolId: token.toLowerCase() + "-usdt-pool",
      tokenIn: token,
      tokenOut: "USDT",
      amountIn: redeemedAmount,
      reserveIn: 10_000,
      reserveOut: 10_000,
      feeRate: 0.003,
      tokenOutPriceUsd: 1,
      observedAt: new Date(nowMs).toISOString(),
      priceObservedAt: new Date(nowMs).toISOString(),
      source: "https://provider.example/pool",
      priceSource: "https://oracle.example/price",
    }, policy, gasCostUsd),
  };
}

test("aggregates both redeemed assets into one net position exit estimate", () => {
  const token0 = leg("TON", 10, 0.1);
  const token1 = leg("GRAM", 20, 0.2);
  const result = assessConstantProductPositionExit({
    token0,
    token1,
    initialCostBasisUsd: 25,
  });

  assert.equal(result.status, "ready");
  assert.equal(result.settlementAsset, "USDT");
  assert.equal(result.grossProceedsUsd, token0.quote.grossProceedsUsd + token1.quote.grossProceedsUsd);
  assert.equal(result.slippageCostUsd, token0.quote.slippageCostUsd + token1.quote.slippageCostUsd);
  assert.ok(Math.abs(result.gasCostUsd! - 0.3) < 1e-12);
  assert.equal(result.totalExitCostUsd, result.slippageCostUsd! + result.gasCostUsd!);
  assert.equal(result.netProceedsUsd, token0.quote.netProceedsUsd + token1.quote.netProceedsUsd);
  assert.ok(Math.abs(result.grossProceedsUsd! - result.totalExitCostUsd! - result.netProceedsUsd!) < 1e-9);
  assert.equal(result.netPnlUsd, result.netProceedsUsd! - 25);
  assert.equal(result.netReturnFraction, result.netPnlUsd! / 25);
});

test("one blocked leg blocks the whole position and withholds partial net PnL", () => {
  const token0 = leg("TON", 10, 0.1);
  const token1 = leg("GRAM", 20, 100);
  assert.equal(token1.quote.status, "blocked");
  const result = assessConstantProductPositionExit({
    token0,
    token1,
    initialCostBasisUsd: 25,
  });

  assert.equal(result.status, "blocked");
  assert.equal(result.netProceedsUsd, null);
  assert.equal(result.netPnlUsd, null);
  assert.ok(result.reasons.some((reason) => reason.startsWith("Token1:")));
});

test("rejects mismatched redemption amounts and incompatible settlement assets", () => {
  const token0 = leg("TON", 10, 0.1);
  const token1 = leg("GRAM", 20, 0.1);
  assert.throws(() => assessConstantProductPositionExit({
    token0: { ...token0, redeemedAmount: 11 },
    token1,
    initialCostBasisUsd: 25,
  }), /exactly match/);
  assert.throws(() => assessConstantProductPositionExit({
    token0,
    token1: { ...token1, settlementAsset: "USDC" },
    initialCostBasisUsd: 25,
  }), /same settlement asset/);
});

test("rejects duplicate tokens, invalid amounts and cost basis", () => {
  const token0 = leg("TON", 10, 0.1);
  const token1 = leg("GRAM", 20, 0.1);
  assert.throws(() => assessConstantProductPositionExit({
    token0,
    token1: { ...token1, token: "TON" },
    initialCostBasisUsd: 25,
  }), /distinct/);
  assert.throws(() => assessConstantProductPositionExit({
    token0: { ...token0, redeemedAmount: 0 },
    token1,
    initialCostBasisUsd: 25,
  }), /redeemedAmount/);
  assert.throws(() => assessConstantProductPositionExit({
    token0,
    token1,
    initialCostBasisUsd: 0,
  }), /initialCostBasisUsd/);
});

test("rejects a valid quote borrowed from a different token route", () => {
  const token0 = leg("TON", 10, 0.1);
  const token1 = leg("GRAM", 20, 0.1);
  assert.throws(() => assessConstantProductPositionExit({
    token0: { ...token0, quote: { ...token0.quote, tokenIn: "OTHER" } },
    token1,
    initialCostBasisUsd: 25,
  }), /input token does not match/);
  assert.throws(() => assessConstantProductPositionExit({
    token0: { ...token0, quote: { ...token0.quote, tokenOut: "USDC" } },
    token1,
    initialCostBasisUsd: 25,
  }), /output token does not match/);
});

test("rejects altered provenance, source URLs and freshness metadata", () => {
  const token0 = leg("TON", 10, 0.1);
  const token1 = leg("GRAM", 20, 0.1);
  assert.throws(() => assessConstantProductPositionExit({
    token0: { ...token0, quote: { ...token0.quote, observedAt: new Date(nowMs - 120_000).toISOString() } },
    token1,
    initialCostBasisUsd: 25,
  }), /freshness ages do not match/);
  assert.throws(() => assessConstantProductPositionExit({
    token0: { ...token0, quote: { ...token0.quote, source: "http://untrusted.example/pool" } },
    token1,
    initialCostBasisUsd: 25,
  }), /valid HTTPS source URL/);
  assert.throws(() => assessConstantProductPositionExit({
    token0: { ...token0, quote: {
      ...token0.quote,
      observedAt: new Date(nowMs - 120_000).toISOString(),
      quoteAgeMs: 120_000,
      maxQuoteAgeMs: 1,
    } },
    token1,
    initialCostBasisUsd: 25,
  }), /cannot be ready with stale or future-dated observations/);
});

test("rejects internally inconsistent quote accounting", () => {
  const token0 = leg("TON", 10, 0.1);
  const token1 = leg("GRAM", 20, 0.1);
  assert.throws(() => assessConstantProductPositionExit({
    token0: { ...token0, quote: { ...token0.quote, netProceedsUsd: token0.quote.netProceedsUsd + 1 } },
    token1,
    initialCostBasisUsd: 25,
  }), /quote arithmetic is inconsistent|proceeds and exit costs are inconsistent/);
});

test("rejects tampered quote outputs even when aggregate proceeds still balance", () => {
  const token0 = leg("TON", 10, 0.1);
  const token1 = leg("GRAM", 20, 0.1);
  assert.throws(() => assessConstantProductPositionExit({
    token0: { ...token0, quote: { ...token0.quote, amountOut: token0.quote.amountOut + 0.5 } },
    token1,
    initialCostBasisUsd: 25,
  }), /quote arithmetic is inconsistent/);
});

test("keeps oversized but arithmetically valid exit quotes blocked instead of throwing", () => {
  const token0 = leg("TON", 20_000, 0.1);
  const token1 = leg("GRAM", 20, 0.1);
  assert.equal(token0.quote.status, "blocked");
  const result = assessConstantProductPositionExit({
    token0,
    token1,
    initialCostBasisUsd: 25,
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.netPnlUsd, null);
  assert.ok(result.reasons.some((reason) => reason.includes("input-side pool reserves")));
});

test("rejects quote status/reason contradictions", () => {
  const token0 = leg("TON", 10, 0.1);
  const token1 = leg("GRAM", 20, 0.1);
  assert.throws(() => assessConstantProductPositionExit({
    token0: { ...token0, quote: { ...token0.quote, reasons: ["unreported block"] } },
    token1,
    initialCostBasisUsd: 25,
  }), /status and reasons are inconsistent/);
  assert.throws(() => assessConstantProductPositionExit({
    token0: { ...token0, quote: { ...token0.quote, status: "blocked", reasons: [] } },
    token1,
    initialCostBasisUsd: 25,
  }), /status and reasons are inconsistent/);
});

test("connects a ready DEX redemption observation to exact two-leg exit quotes", () => {
  const redemption = assessLpRedemption({
    dex: "stonfi",
    poolId: "pool-1",
    token0: "TON",
    token1: "GRAM",
    lpTokenAmount: 10,
    totalLpSupply: 1_000,
    redeemedToken0Amount: 10,
    redeemedToken1Amount: 20,
    observedAt: new Date(nowMs).toISOString(),
    source: "https://api.ston.fi/pools/pool-1",
  }, {
    dex: "stonfi",
    poolId: "pool-1",
    token0: "TON",
    token1: "GRAM",
  }, {
    nowMs,
    maxObservationAgeMs: 60_000,
    maxPositionShareFraction: 0.05,
  });
  const result = assessPositionExitFromRedemption(
    redemption,
    "USDT",
    leg("TON", 10, 0.1).quote,
    leg("GRAM", 20, 0.2).quote,
    25,
  );
  assert.equal(result.status, "ready");
  assert.equal(result.netProceedsUsd, leg("TON", 10, 0.1).quote.netProceedsUsd
    + leg("GRAM", 20, 0.2).quote.netProceedsUsd);
});

test("blocked redemption prevents position exit aggregation", () => {
  const redemption = assessLpRedemption({
    dex: "stonfi",
    poolId: "pool-1",
    token0: "TON",
    token1: "GRAM",
    lpTokenAmount: 100,
    totalLpSupply: 1_000,
    redeemedToken0Amount: 10,
    redeemedToken1Amount: 20,
    observedAt: new Date(nowMs).toISOString(),
    source: "https://api.ston.fi/pools/pool-1",
  }, {
    dex: "stonfi",
    poolId: "pool-1",
    token0: "TON",
    token1: "GRAM",
  }, {
    nowMs,
    maxObservationAgeMs: 60_000,
    maxPositionShareFraction: 0.05,
  });
  const result = assessPositionExitFromRedemption(
    redemption,
    "USDT",
    leg("TON", 10, 0.1).quote,
    leg("GRAM", 20, 0.2).quote,
    25,
  );
  assert.equal(result.status, "blocked");
  assert.equal(result.netPnlUsd, null);
  assert.ok(result.reasons.some((reason) => reason.startsWith("LP redemption:")));
});

test("rejects tampered post-swap reserve and invariant diagnostics", () => {
  const token0 = leg("TON", 10, 0.1);
  const token1 = leg("GRAM", 20, 0.1);
  for (const patch of [
    { reserveInAfter: token0.quote.reserveInAfter + 1 },
    { reserveOutAfter: token0.quote.reserveOutAfter - 1 },
    { invariantBefore: token0.quote.invariantBefore + 1 },
    { invariantAfter: token0.quote.invariantAfter + 1 },
    { effectiveExecutionPrice: token0.quote.effectiveExecutionPrice + 1 },
    { reserveOutDepletionFraction: token0.quote.reserveOutDepletionFraction + 0.01 },
  ]) {
    assert.throws(() => assessConstantProductPositionExit({
      token0: { ...token0, quote: { ...token0.quote, ...patch } },
      token1,
      initialCostBasisUsd: 25,
    }), /quote arithmetic is inconsistent/);
  }
});


test("uses relative tolerances for tiny normalized reserve amounts", () => {
  const makeTinyLeg = (token: string, amount: number): PositionExitLeg => ({
    token,
    settlementAsset: "USDT",
    redeemedAmount: amount,
    quote: quoteConstantProductExit({
      dex: "stonfi",
      poolId: token.toLowerCase() + "-usdt-pool",
      tokenIn: token,
      tokenOut: "USDT",
      amountIn: amount,
      reserveIn: 1e-12,
      reserveOut: 1e-12,
      feeRate: 0.003,
      tokenOutPriceUsd: 1,
      observedAt: new Date(nowMs).toISOString(),
      priceObservedAt: new Date(nowMs).toISOString(),
      source: "https://provider.example/pool",
      priceSource: "https://oracle.example/price",
    }, policy, 0),
  });
  const token0 = makeTinyLeg("TINY0", 1e-15);
  const token1 = makeTinyLeg("TINY1", 1e-15);
  assert.throws(() => assessConstantProductPositionExit({
    token0: { ...token0, quote: {
      ...token0.quote,
      reserveOutAfter: token0.quote.reserveOutAfter * 1.1,
    } },
    token1,
    initialCostBasisUsd: 1e-12,
  }), /quote arithmetic is inconsistent/);
});
