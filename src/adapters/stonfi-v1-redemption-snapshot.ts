import {
  normalizeStonV1ExpectedLiquidity,
  type StonV1ExpectedLiquidityInput,
} from "./stonfi-v1-redemption.js";

export interface StonV1BlockAnchor {
  /** Provider-defined canonical block identifier shared by all reads. */
  blockId: string;
}

export interface StonV1PoolMinterRead extends StonV1BlockAnchor {
  /** Pool V1 address; it is also the LP jetton master/minter. */
  poolAddress: string;
  totalSupplyRaw: string;
}

export interface StonV1LpWalletRead extends StonV1BlockAnchor {
  walletAddress: string;
  ownerAddress: string;
  /** Must identify the pool's LP jetton master. */
  jettonMasterAddress: string;
  balanceRaw: string;
}

export interface StonV1ExpectedLiquidityRead extends StonV1BlockAnchor {
  poolAddress: string;
  /** Exact LP amount passed to PoolV1.getExpectedLiquidity. */
  jettonAmountRaw: string;
  amount0Raw: string;
  amount1Raw: string;
}

export interface StonV1RedemptionSnapshotInput {
  expectedOwnerAddress: string;
  expectedLpWalletAddress: string;
  token0Address: string;
  token1Address: string;
  token0Decimals: number;
  token1Decimals: number;
  lpTokenDecimals: number;
  /** The exact LP amount this position intends to redeem, in atomic units. */
  lpTokenAmountRaw: string;
  pool: StonV1PoolMinterRead;
  lpWallet: StonV1LpWalletRead;
  expectedLiquidity: StonV1ExpectedLiquidityRead;
  observedAt: string;
  source: string;
}

function nonEmpty(name: string, value: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new RangeError(`${name} must not be empty`);
  }
}

function atomic(name: string, value: string): bigint {
  if (!/^(0|[1-9]\\d*)$/.test(value)) {
    throw new RangeError(`${name} must be a non-negative integer string`);
  }
  return BigInt(value);
}

/**
 * Builds a STON.fi V1 redemption observation only when the LP wallet identity,
 * LP minter, exact getter input, and block anchors agree. This is a pure
 * consistency boundary: the caller remains responsible for obtaining
 * authenticated provider reads at the stated block.
 */
export function normalizeStonV1RedemptionSnapshot(
  input: StonV1RedemptionSnapshotInput,
): ReturnType<typeof normalizeStonV1ExpectedLiquidity> {
  for (const [name, value] of Object.entries({
    expectedOwnerAddress: input.expectedOwnerAddress,
    expectedLpWalletAddress: input.expectedLpWalletAddress,
    token0Address: input.token0Address,
    token1Address: input.token1Address,
    poolAddress: input.pool.poolAddress,
    lpWalletAddress: input.lpWallet.walletAddress,
    lpWalletOwnerAddress: input.lpWallet.ownerAddress,
    lpWalletJettonMasterAddress: input.lpWallet.jettonMasterAddress,
    getterPoolAddress: input.expectedLiquidity.poolAddress,
    poolBlockId: input.pool.blockId,
    walletBlockId: input.lpWallet.blockId,
    getterBlockId: input.expectedLiquidity.blockId,
  })) nonEmpty(name, value);

  if (input.token0Address === input.token1Address) {
    throw new RangeError("STON.fi V1 token addresses must be distinct");
  }
  if (input.lpWallet.walletAddress !== input.expectedLpWalletAddress) {
    throw new RangeError("LP wallet address does not match the expected wallet");
  }
  if (input.lpWallet.ownerAddress !== input.expectedOwnerAddress) {
    throw new RangeError("LP wallet owner does not match the expected owner");
  }
  if (input.lpWallet.jettonMasterAddress !== input.pool.poolAddress) {
    throw new RangeError("LP wallet jetton master does not match the STON.fi V1 pool minter");
  }
  if (input.expectedLiquidity.poolAddress !== input.pool.poolAddress) {
    throw new RangeError("Expected-liquidity getter pool does not match the LP minter");
  }
  if (input.pool.blockId !== input.lpWallet.blockId
    || input.pool.blockId !== input.expectedLiquidity.blockId) {
    throw new RangeError("STON.fi V1 reads must share the same block anchor");
  }

  const positionAmount = atomic("lpTokenAmountRaw", input.lpTokenAmountRaw);
  const walletBalance = atomic("lpWallet.balanceRaw", input.lpWallet.balanceRaw);
  const totalSupply = atomic("pool.totalSupplyRaw", input.pool.totalSupplyRaw);
  const getterAmount = atomic("expectedLiquidity.jettonAmountRaw", input.expectedLiquidity.jettonAmountRaw);
  if (positionAmount <= 0n) throw new RangeError("LP position amount must be positive");
  if (walletBalance <= 0n || totalSupply <= 0n) {
    throw new RangeError("LP wallet balance and total supply must be positive");
  }
  if (positionAmount > walletBalance) {
    throw new RangeError("LP position amount exceeds the verified wallet balance");
  }
  if (positionAmount > totalSupply) {
    throw new RangeError("LP position amount exceeds the LP total supply");
  }
  if (getterAmount !== positionAmount) {
    throw new RangeError("Expected-liquidity getter amount must exactly match the position LP amount");
  }

  const normalized: StonV1ExpectedLiquidityInput = {
    poolAddress: input.pool.poolAddress,
    token0Address: input.token0Address,
    token1Address: input.token1Address,
    token0Decimals: input.token0Decimals,
    token1Decimals: input.token1Decimals,
    lpTokenDecimals: input.lpTokenDecimals,
    lpTokenAmountRaw: input.lpTokenAmountRaw,
    totalLpSupplyRaw: input.pool.totalSupplyRaw,
    expectedAmount0Raw: input.expectedLiquidity.amount0Raw,
    expectedAmount1Raw: input.expectedLiquidity.amount1Raw,
    observedAt: input.observedAt,
    source: input.source,
  };
  return normalizeStonV1ExpectedLiquidity(normalized);
}
