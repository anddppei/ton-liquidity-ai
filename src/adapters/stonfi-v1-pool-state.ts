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

function positiveAtomic(value: string, name: string): bigint {
  if (!/^(0|[1-9]\\d*)$/.test(value)) throw new RangeError(`${name} must be an atomic integer string`);
  const parsed = BigInt(value);
  if (parsed <= 0n) throw new RangeError(`${name} must be positive`);
  return parsed;
}

function nonNegativeAtomic(value: string, name: string): bigint {
  if (!/^(0|[1-9]\\d*)$/.test(value)) throw new RangeError(`${name} must be an atomic integer string`);
  return BigInt(value);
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
  if (!provider.source.startsWith("https://")) throw new RangeError("Provider source must use HTTPS");
  if (typeof input.poolAddress !== "string" || input.poolAddress.trim() === "") {
    throw new RangeError("poolAddress must not be empty");
  }
  const poolAddress = provider.normalizeAddress
    ? provider.normalizeAddress(input.poolAddress)
    : input.poolAddress;
  const anchor = await provider.getMasterchainAnchor();
  if (!Number.isSafeInteger(anchor.seqno) || anchor.seqno < 0
    || typeof anchor.rootHash !== "string" || anchor.rootHash.trim() === "") {
    throw new RangeError("Provider returned an invalid masterchain anchor");
  }
  const read = await provider.getPoolData(poolAddress, anchor.seqno);
  if (read.anchor.seqno !== anchor.seqno || read.anchor.rootHash !== anchor.rootHash) {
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
    source: provider.source,
    masterchainAnchor: { ...anchor },
    ...(executionBlock ? { executionBlock } : {}),
    ...data,
    lpFeeRate: Number(lpFee) / 10_000,
  };
}
