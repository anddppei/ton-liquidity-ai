import type { PoolSnapshot } from "../domain/types.js";

const POOL_CURVES = ["constant_product", "stable_swap", "weighted_stable_swap", "weighted_constant_product", "concentrated", "unknown"] as const;
const DEX_IDS = ["stonfi", "dedust", "tonco", "unknown"] as const;

export function isNonEmptyString(value: unknown, maxLength = 256): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength
    && !/[\x00-\x1f\x7f]/.test(value);
}

export function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function isIsoTimestamp(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , zone] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText);
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return false;
  const monthEnd = new Date(0);
  monthEnd.setUTCFullYear(year, month, 0);
  monthEnd.setUTCHours(0, 0, 0, 0);
  const daysInMonth = monthEnd.getUTCDate();
  if (day > daysInMonth) return false;
  if (zone !== undefined && zone !== "Z") {
    const offsetHour = Number(zone.slice(1, 3));
    const offsetMinute = Number(zone.slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) return false;
  }
  return Number.isFinite(Date.parse(value));
}

export function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.length > 0
      && url.username.length === 0 && url.password.length === 0
      && url.search.length === 0 && url.hash.length === 0;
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
