import test from "node:test";
import assert from "node:assert/strict";
import {
  PostgresSnapshotAcceptanceStore,
  type PgClientLike,
  type PgPoolLike,
  type PgQueryResult,
} from "./postgres-snapshot-store.js";
import type { PoolSnapshot } from "../domain/types.js";

const candidate: PoolSnapshot = {
  poolId: "pool-1",
  dex: "stonfi",
  poolCurve: "constant_product",
  token0: "TON",
  token1: "USDT",
  tvlUsd: 10_000,
  volume24hUsd: 2_000,
  feeRate: 0.002,
  observedAt: "2026-12-28T12:00:00.000Z",
  source: "https://toncenter.com/api/v2",
};

class FailingRollbackPool implements PgPoolLike {
  releasedWith: Array<Error | boolean | undefined> = [];
  async query<Row = Record<string, unknown>>(): Promise<PgQueryResult<Row>> {
    return { rows: [] as Row[], rowCount: 0 };
  }
  async connect(): Promise<PgClientLike> {
    return {
      release: (error?: Error | boolean) => { this.releasedWith.push(error); },
      query: async <Row = Record<string, unknown>>(sql: string): Promise<PgQueryResult<Row>> => {
        if (sql === "ROLLBACK") throw new Error("rollback connection lost");
        if (sql.startsWith("SELECT count(*)")) {
          return { rows: [{ count: "0" }] as unknown as Row[], rowCount: 1 };
        }
        if (sql.startsWith("INSERT INTO pool_snapshot_heads")) {
          throw new Error("head write failed");
        }
        return { rows: [] as Row[], rowCount: 0 };
      },
    };
  }
}

test("evicts a PostgreSQL client when rollback fails", async () => {
  const pool = new FailingRollbackPool();
  const store = new PostgresSnapshotAcceptanceStore(pool, 2);
  await assert.rejects(store.accept(candidate, 10), /head write failed/);
  assert.equal(pool.releasedWith.length, 1);
  assert.ok(pool.releasedWith[0] instanceof Error);
  assert.match((pool.releasedWith[0] as Error).message, /rollback connection lost/);
});

test("rejects invalid PostgreSQL snapshot retention limits", () => {
  const pool = new FailingRollbackPool();
  assert.throws(() => new PostgresSnapshotAcceptanceStore(pool, 0), /historyLimitPerPool/);
  assert.throws(() => new PostgresSnapshotAcceptanceStore(pool, Number.NaN), /historyLimitPerPool/);
});
test("rejects invalid snapshots at the persistence boundary before opening a transaction", async () => {
  const pool = new FailingRollbackPool();
  const store = new PostgresSnapshotAcceptanceStore(pool, 2);
  await assert.rejects(
    store.accept({ ...candidate, source: "https://provider.example/api?api_key=secret" }, 10),
    /valid normalized pool snapshot/,
  );
  await assert.rejects(
    store.accept({ ...candidate, tvlUsd: Number.NaN }, 10),
    /valid normalized pool snapshot/,
  );
});

class PersistedSnapshotPool implements PgPoolLike {
  constructor(private readonly rows: Array<{ pool_id: string; snapshot: PoolSnapshot }>) {}
  async connect(): Promise<PgClientLike> { throw new Error("not used"); }
  async query<Row = Record<string, unknown>>(): Promise<PgQueryResult<Row>> {
    return { rows: structuredClone(this.rows) as Row[], rowCount: this.rows.length };
  }
}

test("validates persisted snapshots and their head identity before exposing dashboard data", async () => {
  const valid = { pool_id: candidate.poolId, snapshot: structuredClone(candidate) };
  const store = new PostgresSnapshotAcceptanceStore(new PersistedSnapshotPool([valid]));
  assert.deepEqual(await store.listLatest(), [candidate]);

  const malformed = structuredClone(candidate);
  malformed.source = "https://provider.example/api?api_key=secret";
  const malformedStore = new PostgresSnapshotAcceptanceStore(new PersistedSnapshotPool([
    { pool_id: candidate.poolId, snapshot: malformed },
  ]));
  await assert.rejects(malformedStore.listLatest(), /invalid or mismatched persisted pool snapshot/);

  const mismatchedStore = new PostgresSnapshotAcceptanceStore(new PersistedSnapshotPool([
    { pool_id: "different-pool", snapshot: structuredClone(candidate) },
  ]));
  await assert.rejects(mismatchedStore.listLatest(), /invalid or mismatched persisted pool snapshot/);
});
