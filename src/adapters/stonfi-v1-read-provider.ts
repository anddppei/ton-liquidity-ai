import {
  normalizeStonV1RedemptionSnapshot,
  type StonV1ExpectedLiquidityRead,
  type StonV1LpWalletRead,
  type StonV1PoolMinterRead,
} from "./stonfi-v1-redemption-snapshot.js";
import type { LpRedemptionObservation } from "./lp-redemption.js";

export interface StonV1MasterchainAnchor {
  seqno: number;
  rootHash: string;
}

export interface StonV1ExecutionBlock {
  /** Block containing the execution context; may be a shard block. */
  workchain: number;
  shard: string;
  seqno: number;
  rootHash: string;
  fileHash: string;
}

export interface StonV1PinnedRead<T> {
  /** Masterchain seqno/root requested by the caller and sent to the RPC. */
  anchor: StonV1MasterchainAnchor;
  /** TON Center's returned execution block, which may be a different shard block. */
  executionBlock?: StonV1ExecutionBlock;
  value: T;
}

export interface StonV1LpMinterData {
  totalSupplyRaw: string;
}

export interface StonV1LpWalletData {
  walletAddress: string;
  ownerAddress: string;
  jettonMasterAddress: string;
  balanceRaw: string;
}

export interface StonV1LiquidityAmounts {
  amount0Raw: string;
  amount1Raw: string;
}

/**
 * Provider boundary for read-only TON calls. Implementations must pin each
 * read to the supplied masterchain seqno and report the requested anchor.
 * Execution block metadata is kept separately because it may refer to a shard.
 * This interface does not itself prove provider honesty or verify state proofs.
 */
export interface StonV1ReadProvider {
  readonly source: string;
  /** Optional canonicalization for raw/friendly TON address inputs. */
  normalizeAddress?(address: string): string;
  getMasterchainAnchor(): Promise<StonV1MasterchainAnchor>;
  getLpWalletAddress(
    poolAddress: string,
    ownerAddress: string,
    atMasterchainSeqno: number,
  ): Promise<StonV1PinnedRead<string>>;
  getLpMinterData(
    poolAddress: string,
    atMasterchainSeqno: number,
  ): Promise<StonV1PinnedRead<StonV1LpMinterData>>;
  getLpWalletData(
    lpWalletAddress: string,
    atMasterchainSeqno: number,
  ): Promise<StonV1PinnedRead<StonV1LpWalletData>>;
  getExpectedLiquidity(
    poolAddress: string,
    lpTokenAmountRaw: string,
    atMasterchainSeqno: number,
  ): Promise<StonV1PinnedRead<StonV1LiquidityAmounts>>;
}

export interface ReadStonV1RedemptionInput {
  provider: StonV1ReadProvider;
  poolAddress: string;
  ownerAddress: string;
  token0Address: string;
  token1Address: string;
  token0Decimals: number;
  token1Decimals: number;
  lpTokenDecimals: number;
  lpTokenAmountRaw: string;
  /** Optional deterministic clock for tests; defaults to Date.now(). */
  now?: () => number;
}

function nonEmpty(name: string, value: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new RangeError(`${name} must not be empty`);
  }
}

function validateAnchor(anchor: StonV1MasterchainAnchor, name: string): void {
  if (!Number.isSafeInteger(anchor.seqno) || anchor.seqno < 0) {
    throw new RangeError(`${name}.seqno must be a non-negative safe integer`);
  }
  if (typeof anchor.rootHash !== "string") {
    throw new RangeError(`${name}.rootHash must be a 32-byte hexadecimal or base64 hash`);
  }
  canonicalRootHash(anchor.rootHash, name);
}

function canonicalRootHash(value: string, name: string): string {
  if (/^[0-9a-fA-F]{64}$/.test(value)) return value.toLowerCase();
  // TON Center's ton.blockIdExt root_hash is commonly serialized as base64.
  // Require a canonical encoding of exactly 32 bytes; Buffer.from alone is permissive.
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    throw new RangeError(`${name}.rootHash must be a 32-byte hexadecimal or base64 hash`);
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== value) {
    throw new RangeError(`${name}.rootHash must be a canonical base64 encoding of 32 bytes`);
  }
  return bytes.toString("hex");
}

function sameAnchor(
  actual: StonV1MasterchainAnchor,
  expected: StonV1MasterchainAnchor,
  name: string,
): void {
  validateAnchor(actual, name);
  if (actual.seqno !== expected.seqno
    || canonicalRootHash(actual.rootHash, name) !== canonicalRootHash(expected.rootHash, "expected anchor")) {
    throw new Error(`${name} was not read at the pinned masterchain anchor`);
  }
}

/**
 * Read-only STON.fi V1 LP redemption pipeline. The provider must implement
 * real get-method calls at the requested masterchain seqno. The provider's
 * metadata is not a cryptographic proof of state.
 * This orchestrator does not construct transactions or access a wallet key.
 */
export async function readStonV1Redemption(
  input: ReadStonV1RedemptionInput,
): Promise<LpRedemptionObservation> {
  const { provider } = input;
  const normalizeAddress = provider.normalizeAddress ?? ((address: string) => address);
  const poolAddress = normalizeAddress(input.poolAddress);
  const ownerAddress = normalizeAddress(input.ownerAddress);
  const token0Address = normalizeAddress(input.token0Address);
  const token1Address = normalizeAddress(input.token1Address);
  for (const [name, value] of Object.entries({
    source: provider.source,
    poolAddress,
    ownerAddress,
    token0Address,
    token1Address,
    lpTokenAmountRaw: input.lpTokenAmountRaw,
  })) nonEmpty(name, value);
  if (token0Address === token1Address) {
    throw new RangeError("STON.fi V1 pool token addresses must be distinct");
  }
  if (typeof input.lpTokenAmountRaw !== "string"
    || input.lpTokenAmountRaw.length > 78
    || !/^[1-9]\d*$/.test(input.lpTokenAmountRaw)) {
    throw new RangeError("lpTokenAmountRaw must be a bounded positive atomic integer string");
  }
  const lpTokenAmount = BigInt(input.lpTokenAmountRaw);
  if (lpTokenAmount >= (1n << 256n)) {
    throw new RangeError("lpTokenAmountRaw exceeds the 256-bit raw amount limit");
  }
  const sourceUrl = new URL(provider.source);
  if (sourceUrl.protocol !== "https:" || !sourceUrl.hostname
    || sourceUrl.username || sourceUrl.password) {
    throw new RangeError("provider source must be a valid HTTPS URL");
  }

  const anchor = await provider.getMasterchainAnchor();
  validateAnchor(anchor, "masterchainAnchor");

  const [walletAddressRead, minterRead, expectedLiquidityRead] = await Promise.all([
    provider.getLpWalletAddress(poolAddress, ownerAddress, anchor.seqno),
    provider.getLpMinterData(poolAddress, anchor.seqno),
    provider.getExpectedLiquidity(poolAddress, input.lpTokenAmountRaw, anchor.seqno),
  ]);
  const walletRead = await provider.getLpWalletData(
    walletAddressRead.value,
    anchor.seqno,
  );

  sameAnchor(walletAddressRead.anchor, anchor, "get_wallet_address");
  sameAnchor(minterRead.anchor, anchor, "get_jetton_data");
  sameAnchor(expectedLiquidityRead.anchor, anchor, "get_expected_liquidity");
  sameAnchor(walletRead.anchor, anchor, "get_wallet_data");

  const pool: StonV1PoolMinterRead = {
    blockId: `master:${anchor.seqno}:${anchor.rootHash.toLowerCase()}`,
    poolAddress,
    totalSupplyRaw: minterRead.value.totalSupplyRaw,
  };
  const lpWallet: StonV1LpWalletRead = {
    blockId: pool.blockId,
    walletAddress: walletRead.value.walletAddress,
    ownerAddress: walletRead.value.ownerAddress,
    jettonMasterAddress: walletRead.value.jettonMasterAddress,
    balanceRaw: walletRead.value.balanceRaw,
  };
  const expectedLiquidity: StonV1ExpectedLiquidityRead = {
    blockId: pool.blockId,
    poolAddress,
    jettonAmountRaw: input.lpTokenAmountRaw,
    amount0Raw: expectedLiquidityRead.value.amount0Raw,
    amount1Raw: expectedLiquidityRead.value.amount1Raw,
  };

  const nowMs = (input.now ?? Date.now)();
  if (!Number.isFinite(nowMs)) throw new RangeError("clock must return a finite timestamp");
  const observation = normalizeStonV1RedemptionSnapshot({
    expectedOwnerAddress: ownerAddress,
    expectedLpWalletAddress: walletAddressRead.value,
    token0Address,
    token1Address,
    token0Decimals: input.token0Decimals,
    token1Decimals: input.token1Decimals,
    lpTokenDecimals: input.lpTokenDecimals,
    lpTokenAmountRaw: input.lpTokenAmountRaw,
    pool,
    lpWallet,
    expectedLiquidity,
    observedAt: new Date(nowMs).toISOString(),
    source: provider.source,
  });

  const reads = [
    { method: "get_wallet_address", read: walletAddressRead },
    { method: "get_jetton_data", read: minterRead },
    { method: "get_expected_liquidity", read: expectedLiquidityRead },
    { method: "get_wallet_data", read: walletRead },
  ];
  const executionBlockCount = reads.filter(({ read }) => read.executionBlock !== undefined).length;
  if (executionBlockCount !== 0 && executionBlockCount !== reads.length) {
    throw new Error("Provider must return execution block metadata for every getter or none");
  }
  if (executionBlockCount === 0) return observation;

  return {
    ...observation,
    blockContext: {
      masterchainSeqno: anchor.seqno,
      masterchainRootHash: canonicalRootHash(anchor.rootHash, "masterchainAnchor"),
      executionBlocks: reads.map(({ method, read }) => ({
        method,
        ...read.executionBlock!,
      })),
    },
  };
}
