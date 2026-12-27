import type { PoolSnapshot } from "../domain/types.js";
import { isNewerSnapshot } from "./ingestion.js";

export interface SnapshotStore {
  readonly size: number;
  get(poolId: string): PoolSnapshot | undefined;
  list(): PoolSnapshot[];
  history(poolId: string, limit?: number): PoolSnapshot[];
  set(poolId: string, snapshot: PoolSnapshot): void;
}

/** Bounded process-local history for research; it is not durable storage. */
export class InMemorySnapshotStore implements SnapshotStore {
  private readonly snapshots = new Map<string, PoolSnapshot>();
  private readonly histories = new Map<string, PoolSnapshot[]>();

  constructor(private readonly maxHistoryPerPool = 288) {
    if (!Number.isSafeInteger(maxHistoryPerPool) || maxHistoryPerPool < 1) {
      throw new Error("maxHistoryPerPool must be a positive safe integer");
    }
  }

  get size(): number {
    return this.snapshots.size;
  }

  get(poolId: string): PoolSnapshot | undefined {
    const snapshot = this.snapshots.get(poolId);
    return snapshot ? { ...snapshot } : undefined;
  }

  list(): PoolSnapshot[] {
    return [...this.snapshots.values()].map((snapshot) => ({ ...snapshot }));
  }

  history(poolId: string, limit?: number): PoolSnapshot[] {
    const entries = this.histories.get(poolId) ?? [];
    const boundedLimit = limit === undefined
      ? entries.length
      : Number.isFinite(limit) ? Math.max(0, Math.min(entries.length, Math.floor(limit))) : 0;
    return entries.slice(entries.length - boundedLimit).map((snapshot) => ({ ...snapshot }));
  }

  set(poolId: string, snapshot: PoolSnapshot): void {
    if (poolId !== snapshot.poolId) {
      throw new TypeError("Snapshot store key must match snapshot.poolId");
    }
    const stored = { ...snapshot };
    this.snapshots.set(poolId, stored);
    const history = this.histories.get(poolId) ?? [];
    history.push({ ...stored });
    if (history.length > this.maxHistoryPerPool) history.splice(0, history.length - this.maxHistoryPerPool);
    this.histories.set(poolId, history);
  }
}

export type SnapshotAcceptance =
  | { accepted: true }
  | { accepted: false; reason: "capacity" | "stale" };

/** Applies configuration, freshness, and capacity rules before mutating the store. */
export function acceptSnapshot(
  snapshot: PoolSnapshot,
  store: SnapshotStore,
  maxSnapshots: number,
): SnapshotAcceptance {
  if (!Number.isSafeInteger(maxSnapshots) || maxSnapshots < 1) {
    throw new RangeError("maxSnapshots must be a positive safe integer");
  }
  const previous = store.get(snapshot.poolId);
  if (!isNewerSnapshot(snapshot.observedAt, previous?.observedAt)) {
    return { accepted: false, reason: "stale" };
  }
  if (!previous && store.size >= maxSnapshots) {
    return { accepted: false, reason: "capacity" };
  }
  store.set(snapshot.poolId, snapshot);
  return { accepted: true };
}
