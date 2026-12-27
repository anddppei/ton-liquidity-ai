import type { PoolSnapshot } from "../domain/types.js";

export type FreshnessStatus = "no_data" | "fresh" | "stale" | "mixed";
export interface SnapshotFreshness {
  status: FreshnessStatus;
  tracked: number;
  fresh: number;
  stale: number;
  newestObservedAt: string | null;
  oldestObservedAt: string | null;
}

/** Summarize observation age at request time; invalid/future timestamps are stale. */
export function summarizeSnapshotFreshness(
  snapshots: readonly PoolSnapshot[],
  nowMs = Date.now(),
  staleAfterMs = 5 * 60_000,
): SnapshotFreshness {
  if (snapshots.length === 0) {
    return { status: "no_data", tracked: 0, fresh: 0, stale: 0, newestObservedAt: null, oldestObservedAt: null };
  }
  const ordered = snapshots.map((snapshot) => ({
    observedAt: snapshot.observedAt,
    timestamp: Date.parse(snapshot.observedAt),
  }));
  const validTimes = ordered.filter((item) => Number.isFinite(item.timestamp));
  const fresh = ordered.filter((item) =>
    Number.isFinite(item.timestamp) && item.timestamp <= nowMs && nowMs - item.timestamp <= staleAfterMs,
  ).length;
  const stale = snapshots.length - fresh;
  const newest = validTimes.reduce<number | null>((value, item) =>
    value === null || item.timestamp > value ? item.timestamp : value, null);
  const oldest = validTimes.reduce<number | null>((value, item) =>
    value === null || item.timestamp < value ? item.timestamp : value, null);
  return {
    status: fresh === snapshots.length ? "fresh" : fresh === 0 ? "stale" : "mixed",
    tracked: snapshots.length,
    fresh,
    stale,
    newestObservedAt: newest === null ? null : new Date(newest).toISOString(),
    oldestObservedAt: oldest === null ? null : new Date(oldest).toISOString(),
  };
}
