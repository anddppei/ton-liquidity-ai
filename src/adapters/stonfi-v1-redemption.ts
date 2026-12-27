import type { LpRedemptionObservation } from "./lp-redemption.js";

export interface StonV1ExpectedLiquidityInput {
  poolAddress: string;
  token0Address: string;
  token1Address: string;
  token0Decimals: number;
  token1Decimals: number;
  lpTokenDecimals: number;
  /** User's LP jetton balance in atomic units. */
  lpTokenAmountRaw: string;
  /** LP jetton total supply in atomic units, read from the matching LP minter. */
  totalLpSupplyRaw: string;
  /** Raw amounts returned by the official SDK's PoolV1.getExpectedLiquidity. */
  expectedAmount0Raw: string;
  expectedAmount1Raw: string;
  observedAt: string;
  source: string;
}

function parseAtomic(name: string, value: string): bigint {
  if (!/^(0|[1-9]\d*)$/.test(value)) throw new RangeError(`${name} must be a non-negative integer string`);
  return BigInt(value);
}

function decimals(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 30) {
    throw new RangeError(`${name} must be an integer from 0 to 30`);
  }
}

/** Convert atomic integer units to the engine's normalized number representation. */
function toNormalizedAmount(name: string, raw: bigint, decimalsCount: number): number {
  const value = Number(raw) / (10 ** decimalsCount);
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} cannot be represented as a positive finite normalized amount`);
  }
  return value;
}

/**
 * Normalize only the STON.fi V1 SDK expected-liquidity getter output.
 * V2/V2.1/V2.2 are deliberately unsupported here. This helper performs no
 * network call, contract call, wallet action, or transaction construction.
 */
export function normalizeStonV1ExpectedLiquidity(
  input: StonV1ExpectedLiquidityInput,
): LpRedemptionObservation {
  for (const [name, value] of Object.entries({
    poolAddress: input.poolAddress,
    token0Address: input.token0Address,
    token1Address: input.token1Address,
  })) {
    if (!value.trim()) throw new RangeError(`${name} must not be empty`);
  }
  if (input.token0Address === input.token1Address) {
    throw new RangeError("STON.fi V1 redemption token addresses must be distinct");
  }
  decimals("token0Decimals", input.token0Decimals);
  decimals("token1Decimals", input.token1Decimals);
  decimals("lpTokenDecimals", input.lpTokenDecimals);

  const lpAmountRaw = parseAtomic("lpTokenAmountRaw", input.lpTokenAmountRaw);
  const totalSupplyRaw = parseAtomic("totalLpSupplyRaw", input.totalLpSupplyRaw);
  const amount0Raw = parseAtomic("expectedAmount0Raw", input.expectedAmount0Raw);
  const amount1Raw = parseAtomic("expectedAmount1Raw", input.expectedAmount1Raw);
  if (lpAmountRaw <= 0n || totalSupplyRaw <= 0n || amount0Raw <= 0n || amount1Raw <= 0n) {
    throw new RangeError("LP amount, total supply, and both expected token outputs must be positive");
  }
  if (lpAmountRaw > totalSupplyRaw) throw new RangeError("LP amount cannot exceed total LP supply");

  return {
    dex: "stonfi",
    poolId: input.poolAddress,
    token0: input.token0Address,
    token1: input.token1Address,
    lpTokenAmount: toNormalizedAmount("lpTokenAmountRaw", lpAmountRaw, input.lpTokenDecimals),
    totalLpSupply: toNormalizedAmount("totalLpSupplyRaw", totalSupplyRaw, input.lpTokenDecimals),
    redeemedToken0Amount: toNormalizedAmount("expectedAmount0Raw", amount0Raw, input.token0Decimals),
    redeemedToken1Amount: toNormalizedAmount("expectedAmount1Raw", amount1Raw, input.token1Decimals),
    observedAt: input.observedAt,
    source: input.source,
  };
}
