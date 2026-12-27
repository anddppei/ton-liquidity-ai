import type { PoolSnapshot } from "../domain/types.js";

const POOL_CURVES = ["constant_product", "stable_swap", "weighted_stable_swap", "weighted_constant_product", "concentrated", "unknown"] as const;
const DEX_IDS = ["stonfi", "dedust", "tonco", "unknown"] as const;

export function isNonEmptyString(value: unknown, maxLength = 256): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength
    && !/[\\u0000-\\u001f\\u007f]/.test(value);
}

export function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function isIsoTimestamp(value: string): boolean {
  return /^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,9})?(?:Z|[+-]\\d{2}:\\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value));
}

export function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.length > 0
      && url.username.length === 0 && url.password.length === 0;
  } catch {
    return false;
  }
}

/** Strict boundary validation for untrusted DEX/provider ingestion. */
export function isSnapshot(v: unknown, nowMs = Date.now()): v is PoolSnapshot {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const p = v as Record<string, unknown>;
  if (!isNonEmptyString(p.poolId) || !isNonEmptyString(p.token0, 128) || !isNonEmptyString(p.token1, 128)) return false;
  if (p.token0 === p.token1) return false;
  if (!(POOL_CURVES as readonly unknown[]).includes(p.poolCurve)) return false;
  if (!(DEX_IDS as readonly unknown[]).includes(p.dex)) return false;
  if (!isFiniteNonNegative(p.tvlUsd) || p.tvlUsd === 0 || !isFiniteNonNegative(p.volume24hUsd)) return false;
  if (typeof p.feeRate !== "number" || !Number.isFinite(p.feeRate) || p.feeRate < 0 || p.feeRate > 0.1) return false;
  if (p.rewardApr !== undefined && !isFiniteNonNegative(p.rewardApr)) return false;
  if (p.aprReported !== undefined && !isFiniteNonNegative(p.aprReported)) return false;
  if (p.volatility30d !== undefined && !isFiniteNonNegative(p.volatility30d)) return false;
  if (!isNonEmptyString(p.observedAt, 64) || !isIsoTimestamp(p.observedAt)) return false;
  if (Date.parse(p.observedAt) > nowMs + 60_000) return false;
  if (!isNonEmptyString(p.source, 512) || !isHttpsUrl(p.source)) return false;
  return true;
}
