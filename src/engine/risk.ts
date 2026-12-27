import type { PoolSnapshot } from "../domain/types.js";

export interface RiskAssessment { score: number; warnings: string[]; confidence: "low" | "medium" | "high" }

export function assessPoolRisk(pool: PoolSnapshot): RiskAssessment {
  let score = 0;
  const warnings: string[] = [];
  const ageMs = Date.now() - Date.parse(pool.observedAt);
  if (!Number.isFinite(ageMs) || ageMs < -60_000) { score += 30; warnings.push("Invalid observation timestamp"); }
  else if (ageMs > 15 * 60_000) { score += 25; warnings.push("Snapshot is older than 15 minutes"); }
  else if (ageMs > 5 * 60_000) { score += 10; warnings.push("Snapshot is older than 5 minutes"); }

  if (!Number.isFinite(pool.tvlUsd) || pool.tvlUsd <= 0) { score += 40; warnings.push("Invalid TVL"); }
  else if (pool.tvlUsd < 10_000) { score += 30; warnings.push("Very low TVL; exit liquidity may be limited"); }
  else if (pool.tvlUsd < 50_000) { score += 15; warnings.push("Low TVL"); }

  if (!Number.isFinite(pool.volume24hUsd) || pool.volume24hUsd < 0) { score += 30; warnings.push("Invalid 24h volume"); }
  else if (pool.volume24hUsd < 1_000) { score += 20; warnings.push("Very low 24h volume"); }

  if (pool.volatility30d === undefined) { score += 15; warnings.push("30d volatility unavailable"); }
  else if (!Number.isFinite(pool.volatility30d) || pool.volatility30d < 0) { score += 25; warnings.push("Invalid volatility input"); }
  else if (pool.volatility30d > 100) { score += 25; warnings.push("Extremely high reported volatility"); }
  if (pool.dex === "unknown") { score += 10; warnings.push("DEX source is not verified"); }
  if (pool.poolCurve === "unknown") { score += 20; warnings.push("Pool curve is not verified"); }

  score = Math.min(100, score);
  const confidence = score >= 60 ? "low" : score >= 30 ? "medium" : "high";
  return { score, warnings, confidence };
}
