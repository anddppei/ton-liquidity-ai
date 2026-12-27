import { isIsoTimestamp } from "./validation.js";

/** Prevent delayed, malformed, or replayed provider responses from rolling back a pool. */
export function isNewerSnapshot(candidateObservedAt: string, currentObservedAt: string | undefined): boolean {
  if (!isIsoTimestamp(candidateObservedAt)) return false;
  const candidateMs = Date.parse(candidateObservedAt);
  if (!Number.isFinite(candidateMs)) return false;
  if (currentObservedAt === undefined) return true;
  if (!isIsoTimestamp(currentObservedAt)) return false;
  const currentMs = Date.parse(currentObservedAt);
  return Number.isFinite(currentMs) && candidateMs > currentMs;
}
