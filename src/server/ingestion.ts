/** Prevent delayed or replayed provider responses from rolling back a pool's latest state. */
export function isNewerSnapshot(candidateObservedAt: string, currentObservedAt: string | undefined): boolean {
  const candidateMs = Date.parse(candidateObservedAt);
  if (!Number.isFinite(candidateMs)) return false;
  if (currentObservedAt === undefined) return true;
  const currentMs = Date.parse(currentObservedAt);
  return Number.isFinite(currentMs) && candidateMs > currentMs;
}
