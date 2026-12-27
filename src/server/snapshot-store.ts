import type { PoolSnapshot } from "../domain/types.js";
import { isNewerSnapshot } from "./ingestion.js";

export interface SnapshotStore {
  readonly size: number;
  get(poolId: string): PoolSnapshot | undefined;
  list(): PoolSnapshot[];
  set(poolId: string, snapshot: PoolSnapshot): void;
}

export class InMemorySnapshotStore implements SnapshotStore {
  private readonly snapshots = new Map<string, PoolSnapshot>();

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

  set(poolId: string, snapshot: PoolSnapshot): void {
    this.snapshots.set(poolId, { ...snapshot });
  }
}

export type SnapshotAcceptance =
  | { accepted: true }
  | { accepted: false; reason: "capacity" | "stale" };

/** Applies freshness and capacity rules before mutating the store. */
export function acceptSnapshot(
  snapshot: PoolSnapshot,
  store: SnapshotStore,
  maxSnapshots: number,
): SnapshotAcceptance {
  if (!store.get(snapshot.poolId) && store.size >= maxSnapshots) {
    return { accepted: false, reason: "capacity" };
  }
  const previous = store.get(snapshot.poolId);
  if (!isNewerSnapshot(snapshot.observedAt, previous?.observedAt)) {
    return { accepted: false, reason: "stale" };
  }
  store.set(snapshot.poolId, snapshot);
  return { accepted: true };
}
