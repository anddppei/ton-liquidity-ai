/** Prevent delayed or replayed provider responses from rolling back a pool's latest state. */
export function isNewerSnapshot(candidateObservedAt: string, currentObservedAt: string | undefined): boolean {
  if (currentObservedAt === undefined) return true;
  const candidateMs = Date.parse(candidateObservedAt);
  const currentMs = Date.parse(currentObservedAt);
  return Number.isFinite(candidateMs) && Number.isFinite(currentMs) && candidateMs > currentMs;
}
