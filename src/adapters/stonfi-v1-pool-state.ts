import type {
  StonV1MasterchainAnchor,
  StonV1PinnedRead,
  StonV1ReadProvider,
} from "./stonfi-v1-read-provider.js";

export interface StonV1PoolData {
  reserve0Raw: string;
  reserve1Raw: string;
  token0WalletAddress: string;
  token1WalletAddress: string;
  lpFeeRaw: string;
  protocolFeeRaw: string;
  referralFeeRaw: string;
  protocolFeeAddress: string;
  collectedProtocolFee0Raw: string;
  collectedProtocolFee1Raw: string;
}

export interface StonV1PoolStateProvider extends StonV1ReadProvider {
  getPoolData(poolAddress: string, atMasterchainSeqno: number): Promise<StonV1PinnedRead<StonV1PoolData>>;
}

export interface StonV1PoolState {
  dex: "stonfi";
  version: "v1";
  poolAddress: string;
  observedAt: string;
  source: string;
  masterchainAnchor: StonV1MasterchainAnchor;
  executionBlock?: StonV1PinnedRead<StonV1PoolData>["executionBlock"];
  reserve0Raw: string;
  reserve1Raw: string;
  token0WalletAddress: string;
  token1WalletAddress: string;
  lpFeeRaw: string;
  protocolFeeRaw: string;
  referralFeeRaw: string;
  /** STON.fi V1 fee divider is 10,000; only this LP component accrues to LPs. */
  lpFeeRate: number;
  protocolFeeAddress: string;
  collectedProtocolFee0Raw: string;
  collectedProtocolFee1Raw: string;
}

const MAX_RAW_AMOUNT = (1n << 256n) - 1n;

function canonicalProviderSource(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new RangeError("Provider source must be a valid absolute HTTPS URL");
  }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password
    || url.search || url.hash) {
    throw new RangeError("Provider source must be HTTPS without credentials, query, or fragment");
  }
  return url.toString().replace(/\/+$/, "");
}

function canonicalMasterchainRootHash(value: string): string {
  if (/^[0-9a-fA-F]{64}$/.test(value)) return value.toLowerCase();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    throw new RangeError("Provider returned a masterchain root hash that does not encode exactly 32 bytes");
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== value) {
    throw new RangeError("Provider returned a non-canonical masterchain root hash");
  }
  return bytes.toString("hex");
}

function parseAtomic(value: string, name: string, allowZero: boolean): bigint {
  const pattern = allowZero ? /^(0|[1-9]\d*)$/ : /^[1-9]\d*$/;
  if (typeof value !== "string" || value.length > 78 || !pattern.test(value)) {
    throw new RangeError(`${name} must be a bounded ${allowZero ? "non-negative" : "positive"} atomic integer string`);
  }
  const parsed = BigInt(value);
  if (parsed > MAX_RAW_AMOUNT) throw new RangeError(`${name} exceeds the 256-bit raw amount limit`);
  return parsed;
}

function positiveAtomic(value: string, name: string): bigint {
  return parseAtomic(value, name, false);
}

function nonNegativeAtomic(value: string, name: string): bigint {
  return parseAtomic(value, name, true);
}

/**
 * Reads one STON.fi V1 pool getter at a single masterchain anchor. This returns
 * raw on-chain reserves and fee components only: it does not infer token
 * decimals, USD prices, TVL, volume, APR, or a trading signal.
 */
export async function readStonV1PoolState(input: {
  provider: StonV1PoolStateProvider;
  poolAddress: string;
  now?: () => number;
}): Promise<StonV1PoolState> {
  const { provider } = input;
  const source = canonicalProviderSource(provider.source);
  if (typeof input.poolAddress !== "string" || input.poolAddress.trim() === "") {
    throw new RangeError("poolAddress must not be empty");
  }
  const poolAddress = provider.normalizeAddress
    ? provider.normalizeAddress(input.poolAddress)
    : input.poolAddress;
  const providerAnchor = await provider.getMasterchainAnchor();
  if (!Number.isSafeInteger(providerAnchor.seqno) || providerAnchor.seqno < 0
    || typeof providerAnchor.rootHash !== "string") {
    throw new RangeError("Provider returned an invalid masterchain anchor");
  }
  const anchor = {
    seqno: providerAnchor.seqno,
    rootHash: canonicalMasterchainRootHash(providerAnchor.rootHash),
  };
  const read = await provider.getPoolData(poolAddress, anchor.seqno);
  if (!Number.isSafeInteger(read.anchor.seqno) || read.anchor.seqno !== anchor.seqno
    || typeof read.anchor.rootHash !== "string"
    || canonicalMasterchainRootHash(read.anchor.rootHash) !== anchor.rootHash) {
    throw new Error("STON.fi V1 pool data was not read at the pinned masterchain anchor");
  }
  const data = read.value;
  positiveAtomic(data.reserve0Raw, "reserve0Raw");
  positiveAtomic(data.reserve1Raw, "reserve1Raw");
  const lpFee = nonNegativeAtomic(data.lpFeeRaw, "lpFeeRaw");
  const protocolFee = nonNegativeAtomic(data.protocolFeeRaw, "protocolFeeRaw");
  const referralFee = nonNegativeAtomic(data.referralFeeRaw, "referralFeeRaw");
  nonNegativeAtomic(data.collectedProtocolFee0Raw, "collectedProtocolFee0Raw");
  nonNegativeAtomic(data.collectedProtocolFee1Raw, "collectedProtocolFee1Raw");
  // The documented V1 fee components are integer fractions over 10,000.
  // Reject out-of-range values rather than normalizing unknown fee encodings.
  for (const [name, fee] of [["lpFeeRaw", lpFee], ["protocolFeeRaw", protocolFee], ["referralFeeRaw", referralFee]] as const) {
    if (fee > 10_000n) throw new RangeError(`${name} exceeds the 10,000 fee divider`);
  }
  for (const [name, value] of Object.entries({
    token0WalletAddress: data.token0WalletAddress,
    token1WalletAddress: data.token1WalletAddress,
    protocolFeeAddress: data.protocolFeeAddress,
  })) {
    if (!value || value.trim() === "") throw new RangeError(`${name} must not be empty`);
  }
  if (data.token0WalletAddress === data.token1WalletAddress) {
    throw new RangeError("STON.fi V1 token wallet addresses must be distinct");
  }
  const nowMs = (input.now ?? Date.now)();
  if (!Number.isFinite(nowMs)) throw new RangeError("Clock must return a finite timestamp");
  const executionBlock = read.executionBlock ? { ...read.executionBlock } : undefined;
  return {
    dex: "stonfi",
    version: "v1",
    poolAddress,
    observedAt: new Date(nowMs).toISOString(),
    source,
    masterchainAnchor: { ...anchor },
    ...(executionBlock ? { executionBlock } : {}),
    ...data,
    lpFeeRate: Number(lpFee) / 10_000,
  };
}


export interface StonV1VerifiedTokenWallet {
  walletAddress: string;
  ownerAddress: string;
  jettonMasterAddress: string;
  balanceRaw: string;
  executionBlock?: StonV1PinnedRead<unknown>["executionBlock"];
}

export interface StonV1VerifiedPoolState extends StonV1PoolState {
  token0WalletAudit: StonV1VerifiedTokenWallet;
  token1WalletAudit: StonV1VerifiedTokenWallet;
  token0BalanceReconciliation: StonV1WalletBalanceReconciliation;
  token1BalanceReconciliation: StonV1WalletBalanceReconciliation;
}

export interface StonV1WalletBalanceReconciliation {
  status: "matched";
  reserveRaw: string;
  collectedProtocolFeeRaw: string;
  expectedWalletBalanceRaw: string;
  observedWalletBalanceRaw: string;
}

export function reconcileStonV1WalletBalance(input: {
  reserveRaw: string;
  collectedProtocolFeeRaw: string;
  observedWalletBalanceRaw: string;
}): StonV1WalletBalanceReconciliation {
  const reserve = positiveAtomic(input.reserveRaw, "reserveRaw");
  const collected = nonNegativeAtomic(input.collectedProtocolFeeRaw, "collectedProtocolFeeRaw");
  const observed = nonNegativeAtomic(input.observedWalletBalanceRaw, "observedWalletBalanceRaw");
  const expected = reserve + collected;
  if (expected > MAX_RAW_AMOUNT) {
    throw new RangeError("Expected Jetton wallet balance exceeds the 256-bit raw amount limit");
  }
  if (observed !== expected) {
    throw new Error(
      `STON.fi V1 wallet balance mismatch: expected reserve + collected protocol fees (${expected}), observed ${observed}, difference ${observed - expected}`,
    );
  }
  return {
    status: "matched",
    reserveRaw: reserve.toString(),
    collectedProtocolFeeRaw: collected.toString(),
    expectedWalletBalanceRaw: expected.toString(),
    observedWalletBalanceRaw: observed.toString(),
  };
}

/**
 * Reads pool data and independently inspects both token-wallet get_wallet_data
 * results at the same masterchain seqno. A wallet is accepted only when its
 * owner is the pool contract and its jetton master matches the configured
 * expected token master in the exact pool order.
 *
 * This verifies getter-reported structure, not provider honesty or state proofs.
 */
export async function readVerifiedStonV1PoolState(input: {
  provider: StonV1PoolStateProvider;
  poolAddress: string;
  expectedToken0Master: string;
  expectedToken1Master: string;
  now?: () => number;
}): Promise<StonV1VerifiedPoolState> {
  const { provider } = input;
  const normalize = provider.normalizeAddress ?? ((address: string) => address);
  const expected0 = normalize(input.expectedToken0Master);
  const expected1 = normalize(input.expectedToken1Master);
  if (!expected0 || !expected1 || expected0 === expected1) {
    throw new RangeError("Expected token master addresses must be non-empty and distinct");
  }
  const state = await readStonV1PoolState({
    provider,
    poolAddress: input.poolAddress,
    ...(input.now ? { now: input.now } : {}),
  });
  const seqno = state.masterchainAnchor.seqno;
  const [token0Read, token1Read] = await Promise.all([
    provider.getLpWalletData(state.token0WalletAddress, seqno),
    provider.getLpWalletData(state.token1WalletAddress, seqno),
  ]);
  for (const [name, read] of [["token0 wallet", token0Read], ["token1 wallet", token1Read]] as const) {
    if (!Number.isSafeInteger(read.anchor.seqno)
      || read.anchor.seqno !== state.masterchainAnchor.seqno
      || typeof read.anchor.rootHash !== "string"
      || canonicalMasterchainRootHash(read.anchor.rootHash) !== state.masterchainAnchor.rootHash) {
      throw new Error(`${name} was not read at the pinned masterchain anchor`);
    }
  }
  const pool = normalize(state.poolAddress);
  function audit(
    name: string,
    expectedWallet: string,
    expectedMaster: string,
    read: StonV1PinnedRead<{
      walletAddress: string;
      ownerAddress: string;
      jettonMasterAddress: string;
      balanceRaw: string;
    }>,
  ): StonV1VerifiedTokenWallet {
    const walletAddress = normalize(read.value.walletAddress);
    const ownerAddress = normalize(read.value.ownerAddress);
    const jettonMasterAddress = normalize(read.value.jettonMasterAddress);
    positiveAtomic(read.value.balanceRaw, `${name} balanceRaw`);
    if (walletAddress !== normalize(expectedWallet)) {
      throw new Error(`${name} getter returned a different wallet address`);
    }
    if (ownerAddress !== pool) {
      throw new Error(`${name} wallet owner is not the expected pool contract`);
    }
    if (jettonMasterAddress !== expectedMaster) {
      throw new Error(`${name} wallet jetton master does not match configured token master`);
    }
    return {
      walletAddress,
      ownerAddress,
      jettonMasterAddress,
      balanceRaw: read.value.balanceRaw,
      ...(read.executionBlock ? { executionBlock: { ...read.executionBlock } } : {}),
    };
  }
  const token0WalletAudit = audit("token0", state.token0WalletAddress, expected0, token0Read);
  const token1WalletAudit = audit("token1", state.token1WalletAddress, expected1, token1Read);
  // V1 keeps collected protocol fees in the Jetton wallet, outside AMM reserves.
  const token0BalanceReconciliation = reconcileStonV1WalletBalance({
    reserveRaw: state.reserve0Raw,
    collectedProtocolFeeRaw: state.collectedProtocolFee0Raw,
    observedWalletBalanceRaw: token0WalletAudit.balanceRaw,
  });
  const token1BalanceReconciliation = reconcileStonV1WalletBalance({
    reserveRaw: state.reserve1Raw,
    collectedProtocolFeeRaw: state.collectedProtocolFee1Raw,
    observedWalletBalanceRaw: token1WalletAudit.balanceRaw,
  });
  return {
    ...state,
    token0WalletAudit,
    token1WalletAudit,
    token0BalanceReconciliation,
    token1BalanceReconciliation,
  };
}
