import type { PoolSnapshot } from "../domain/types.js";
import { isNewerSnapshot } from "./ingestion.js";

export type SnapshotAcceptance =
  | { accepted: true }
  | { accepted: false; reason: "capacity" | "stale" };

export interface SnapshotAcceptanceStore {
  /** Implement freshness, capacity, and persistence in one transaction. */
  accept(snapshot: PoolSnapshot, maxSnapshots: number): Promise<SnapshotAcceptance>;
}

function cloneSnapshot(snapshot: PoolSnapshot): PoolSnapshot {
  return { ...snapshot };
}

/**
 * Bounded process-local history for research; it is not durable storage.
 * accept() is asynchronous at the interface boundary; this in-memory implementation mutates synchronously before resolving. A persistent adapter
 * must implement the same contract inside a database transaction.
 */
export class InMemorySnapshotStore implements SnapshotAcceptanceStore {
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
    return snapshot ? cloneSnapshot(snapshot) : undefined;
  }

  list(): PoolSnapshot[] {
    return [...this.snapshots.values()].map(cloneSnapshot);
  }

  history(poolId: string, limit?: number): PoolSnapshot[] {
    const entries = this.histories.get(poolId) ?? [];
    const boundedLimit = limit === undefined
      ? entries.length
      : Number.isFinite(limit) ? Math.max(0, Math.min(entries.length, Math.floor(limit))) : 0;
    return entries.slice(entries.length - boundedLimit).map(cloneSnapshot);
  }

  async accept(snapshot: PoolSnapshot, maxSnapshots: number): Promise<SnapshotAcceptance> {
    if (!Number.isSafeInteger(maxSnapshots) || maxSnapshots < 1) {
      throw new RangeError("maxSnapshots must be a positive safe integer");
    }
    const previous = this.snapshots.get(snapshot.poolId);
    if (!isNewerSnapshot(snapshot.observedAt, previous?.observedAt)) {
      return { accepted: false, reason: "stale" };
    }
    if (!previous && this.snapshots.size >= maxSnapshots) {
      return { accepted: false, reason: "capacity" };
    }
    this.storeNewerSnapshot(snapshot.poolId, snapshot);
    return { accepted: true };
  }

  set(poolId: string, snapshot: PoolSnapshot): void {
    if (poolId !== snapshot.poolId) {
      throw new TypeError("Snapshot store key must match snapshot.poolId");
    }
    const previous = this.snapshots.get(poolId);
    if (!isNewerSnapshot(snapshot.observedAt, previous?.observedAt)) {
      throw new Error("Snapshot store only accepts strictly newer observations");
    }
    this.storeNewerSnapshot(poolId, snapshot);
  }

  private storeNewerSnapshot(poolId: string, snapshot: PoolSnapshot): void {
    const stored = cloneSnapshot(snapshot);
    this.snapshots.set(poolId, stored);
    const history = this.histories.get(poolId) ?? [];
    history.push(cloneSnapshot(stored));
    if (history.length > this.maxHistoryPerPool) {
      history.splice(0, history.length - this.maxHistoryPerPool);
    }
    this.histories.set(poolId, history);
  }
}

/** Backwards-compatible helper; implementations perform the operation atomically. */
export function acceptSnapshot(
  snapshot: PoolSnapshot,
  store: SnapshotAcceptanceStore,
  maxSnapshots: number,
): Promise<SnapshotAcceptance> {
  return store.accept(snapshot, maxSnapshots);
}
