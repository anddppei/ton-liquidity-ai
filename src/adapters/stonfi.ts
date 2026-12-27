import type { PoolCurve, PoolSnapshot } from "../domain/types.js";

export interface StonPoolRecord {
  address: string;
  token0_address: string;
  token1_address: string;
  lp_fee: string;
  lp_total_supply_usd: string | null;
  volume_24h_usd: string | null;
  deprecated: boolean;
  is_locked?: boolean | null;
  amp?: string | null;
  w0?: string | null;
}

export interface StonPoolResponse { pool_list: StonPoolRecord[] }

function isStonPoolRecord(value: unknown): value is StonPoolRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const pool = value as Record<string, unknown>;
  return typeof pool.address === "string" && pool.address.length > 0
    && typeof pool.token0_address === "string" && pool.token0_address.length > 0
    && typeof pool.token1_address === "string" && pool.token1_address.length > 0
    && typeof pool.lp_fee === "string"
    && (typeof pool.lp_total_supply_usd === "string" || pool.lp_total_supply_usd === null)
    && (typeof pool.volume_24h_usd === "string" || pool.volume_24h_usd === null)
    && pool.deprecated === false
    && (pool.is_locked === undefined || pool.is_locked === null || typeof pool.is_locked === "boolean")
    && (pool.amp === undefined || pool.amp === null || typeof pool.amp === "string")
    && (pool.w0 === undefined || pool.w0 === null || typeof pool.w0 === "string");
}

/**
 * Infer non-constant STON.fi pool curves only when metadata proves their presence.
 * Absence of amp/w0 is not proof of constant-product; that requires a verified router/version lookup.
 */
export function inferStonPoolCurve(raw: StonPoolRecord): PoolCurve {
  const hasAmp = raw.amp !== undefined && raw.amp !== null;
  const hasWeight = raw.w0 !== undefined && raw.w0 !== null;
  if (hasAmp && hasWeight) return "weighted_stable_swap";
  if (hasAmp) return "stable_swap";
  if (hasWeight) return "weighted_constant_product";
  return "unknown";
}

/**
 * Convert the on-chain STON.fi fee ratio (denominator 10,000) to a fraction.
 * Use only when the API field is confirmed to expose the raw LP fee component.
 */
export function stonContractLpFeeToFraction(rawLpFee: string): number {
  const value = Number(rawLpFee);
  if (!Number.isInteger(value) || value < 0 || value > 100) {
    throw new Error("STON.fi LP fee ratio must be an integer from 0 to 100");
  }
  return value / 10_000;
}

/** Fetch raw pool metadata from the official STON.fi REST API. */
export async function fetchStonPools(fetcher: typeof fetch = fetch): Promise<StonPoolRecord[]> {
  const response = await fetcher("https://api.ston.fi/v1/pools", {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`STON.fi API returned HTTP ${response.status}`);
  const body: unknown = await response.json();
  if (!body || typeof body !== "object" || !Array.isArray((body as Record<string, unknown>).pool_list)) {
    throw new Error("STON.fi response does not match expected pool_list schema");
  }
  return (body as { pool_list: unknown[] }).pool_list.filter(isStonPoolRecord)
    .filter((pool) => pool.is_locked !== true);
}

/**
 * Convert only when the caller supplies a verified lp_fee unit conversion.
 * STON.fi's fee field must not be guessed as a decimal or percent.
 */
export function normalizeStonPool(
  raw: StonPoolRecord,
  feeRateResolver: (rawLpFee: string) => number | null,
  poolCurveResolver: (raw: StonPoolRecord) => PoolCurve,
  observedAt: string,
): PoolSnapshot {
  const tvlUsd = Number(raw.lp_total_supply_usd);
  const volume24hUsd = Number(raw.volume_24h_usd);
  const feeRate = feeRateResolver(raw.lp_fee);
  const poolCurve = poolCurveResolver(raw);
  if (!["constant_product", "stable_swap", "weighted_stable_swap", "weighted_constant_product", "concentrated", "unknown"].includes(poolCurve)) throw new Error("STON.fi pool curve could not be verified");
  if (!Number.isFinite(Date.parse(observedAt))) throw new Error("A verified provider observation timestamp is required");
  if (!Number.isFinite(tvlUsd) || tvlUsd <= 0) throw new Error("STON.fi pool has no valid USD TVL");
  if (!Number.isFinite(volume24hUsd) || volume24hUsd < 0) throw new Error("STON.fi pool has no valid 24h USD volume");
  if (feeRate === null || !Number.isFinite(feeRate) || feeRate < 0 || feeRate > 0.1) {
    throw new Error("STON.fi LP fee cannot be safely normalized; verify fee units first");
  }
  return {
    poolId: raw.address,
    dex: "stonfi",
    poolCurve,
    token0: raw.token0_address,
    token1: raw.token1_address,
    tvlUsd,
    volume24hUsd,
    feeRate,
    observedAt,
    source: "https://api.ston.fi/v1/pools",
  };
}
