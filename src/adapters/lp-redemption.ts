import type { DexId } from "../domain/types.js";

export type SupportedRedemptionDex = Exclude<DexId, "unknown">;

export interface LpRedemptionExpectation {
  dex: SupportedRedemptionDex;
  poolId: string;
  token0: string;
  token1: string;
}

export interface LpRedemptionExecutionBlock {
  method: string;
  workchain: number;
  shard: string;
  seqno: number;
  rootHash: string;
  fileHash: string;
}

export interface LpRedemptionBlockContext {
  masterchainSeqno: number;
  masterchainRootHash: string;
  executionBlocks: LpRedemptionExecutionBlock[];
}

export interface LpRedemptionObservation {
  dex: SupportedRedemptionDex;
  blockContext?: LpRedemptionBlockContext;
  poolId: string;
  token0: string;
  token1: string;
  /** LP token amount being redeemed, normalized to human-readable units. */
  lpTokenAmount: number;
  /** Total LP token supply in the same normalized units and observation. */
  totalLpSupply: number;
  /** Exact normalized outputs returned by a DEX-specific quote/decoder. */
  redeemedToken0Amount: number;
  redeemedToken1Amount: number;
  observedAt: string;
  source: string;
}

export interface LpRedemptionPolicy {
  nowMs?: number;
  maxObservationAgeMs: number;
  /** Maximum share of the total LP supply represented by this redemption. */
  maxPositionShareFraction: number;
}

export interface LpRedemptionAssessment {
  status: "ready" | "blocked";
  blockContext?: LpRedemptionBlockContext;
  dex: SupportedRedemptionDex;
  poolId: string;
  token0: string;
  token1: string;
  lpTokenAmount: number;
  totalLpSupply: number;
  redeemedToken0Amount: number;
  redeemedToken1Amount: number;
  positionShareFraction: number;
  observedAt: string;
  source: string;
  ageMs: number;
  reasons: string[];
}

function positive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be finite and greater than zero`);
  }
}

function timestamp(value: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)
    || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new RangeError("observedAt must be a timezone-qualified ISO timestamp");
  }
  return parsed;
}

function validateBlockContext(value: LpRedemptionBlockContext): void {
  if (!Number.isSafeInteger(value.masterchainSeqno) || value.masterchainSeqno < 0
    || !/^[0-9a-f]{64}$/.test(value.masterchainRootHash)
    || !Array.isArray(value.executionBlocks)
    || value.executionBlocks.length < 1 || value.executionBlocks.length > 16) {
    throw new RangeError("blockContext must contain a valid masterchain anchor and execution blocks");
  }
  for (const block of value.executionBlocks) {
    if (typeof block.method !== "string" || block.method.trim().length === 0
      || !Number.isSafeInteger(block.workchain)
      || typeof block.shard !== "string" || !/^-?\\d+$/.test(block.shard)
      || !Number.isSafeInteger(block.seqno) || block.seqno < 0
      || !/^[0-9a-f]{64}$/.test(block.rootHash)
      || !/^[0-9a-f]{64}$/.test(block.fileHash)) {
      throw new RangeError("blockContext contains an invalid execution block");
    }
  }
}

function validateHttpsSource(value: string): void {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) throw new Error();
  } catch {
    throw new RangeError("source must be a valid HTTPS URL");
  }
}

/**
 * Structural/freshness gate for a DEX-specific LP redemption observation.
 * It does not authenticate the provider, prove an on-chain execution, or
 * derive redemption outputs from generic reserve/LP-supply assumptions.
 */
export function assessLpRedemption(
  observation: LpRedemptionObservation,
  expected: LpRedemptionExpectation,
  policy: LpRedemptionPolicy,
): LpRedemptionAssessment {
  for (const [name, value] of Object.entries({
    dex: observation.dex,
    poolId: observation.poolId,
    token0: observation.token0,
    token1: observation.token1,
  })) {
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new RangeError(`${name} must not be empty`);
    }
  }
  if (!["stonfi", "dedust", "tonco"].includes(observation.dex)) throw new RangeError("unknown DEX cannot provide a verified redemption");
  if (observation.dex !== expected.dex || observation.poolId !== expected.poolId
    || observation.token0 !== expected.token0 || observation.token1 !== expected.token1) {
    throw new RangeError("Redemption identity does not match the expected DEX pool and token order");
  }
  if (observation.token0 === observation.token1) throw new RangeError("Redemption tokens must be distinct");

  positive("lpTokenAmount", observation.lpTokenAmount);
  positive("totalLpSupply", observation.totalLpSupply);
  positive("redeemedToken0Amount", observation.redeemedToken0Amount);
  positive("redeemedToken1Amount", observation.redeemedToken1Amount);
  if (observation.lpTokenAmount > observation.totalLpSupply) {
    throw new RangeError("lpTokenAmount cannot exceed totalLpSupply");
  }
  positive("maxObservationAgeMs", policy.maxObservationAgeMs);
  if (!Number.isFinite(policy.maxPositionShareFraction)
    || policy.maxPositionShareFraction <= 0 || policy.maxPositionShareFraction > 1) {
    throw new RangeError("maxPositionShareFraction must be greater than 0 and at most 1");
  }
  const observedMs = timestamp(observation.observedAt);
  const nowMs = policy.nowMs ?? Date.now();
  if (!Number.isFinite(nowMs)) throw new RangeError("nowMs must be finite");
  validateHttpsSource(observation.source);
  if (observation.blockContext !== undefined) validateBlockContext(observation.blockContext);

  const ageMs = nowMs - observedMs;
  const positionShareFraction = observation.lpTokenAmount / observation.totalLpSupply;
  const reasons: string[] = [];
  if (ageMs < -60_000 || ageMs > policy.maxObservationAgeMs) {
    reasons.push("LP redemption observation is stale or timestamp is invalid");
  }
  if (positionShareFraction > policy.maxPositionShareFraction) {
    reasons.push("LP redemption share exceeds the configured position limit");
  }

  return {
    status: reasons.length === 0 ? "ready" : "blocked",
    ...(observation.blockContext === undefined
      ? {}
      : { blockContext: {
        masterchainSeqno: observation.blockContext.masterchainSeqno,
        masterchainRootHash: observation.blockContext.masterchainRootHash,
        executionBlocks: observation.blockContext.executionBlocks.map((block) => ({ ...block })),
      } }),
    dex: observation.dex,
    poolId: observation.poolId,
    token0: observation.token0,
    token1: observation.token1,
    lpTokenAmount: observation.lpTokenAmount,
    totalLpSupply: observation.totalLpSupply,
    redeemedToken0Amount: observation.redeemedToken0Amount,
    redeemedToken1Amount: observation.redeemedToken1Amount,
    positionShareFraction,
    observedAt: observation.observedAt,
    source: observation.source,
    ageMs,
    reasons,
  };
}
