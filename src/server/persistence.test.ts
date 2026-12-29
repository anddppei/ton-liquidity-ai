import test from "node:test";
import assert from "node:assert/strict";
import { initializePersistence, type ClosablePgPoolLike } from "./persistence.js";
import type { PgClientLike, PgQueryResult } from "../adapters/postgres-snapshot-store.js";

type Column = { table_name: string; column_name: string; udt_name: string };
function completeSchema(): Column[] {
  const schema: Record<string, Record<string, string>> = {
    pool_snapshot_history: { pool_id: "text", observed_at: "timestamptz", snapshot: "jsonb", inserted_at: "timestamptz" },
    pool_snapshot_heads: { pool_id: "text", observed_at: "timestamptz", updated_at: "timestamptz" },
    paper_positions: {
      id: "text", pool_id: "text", opened_at: "timestamptz", entry_value_usd: "numeric",
      current_value_usd: "numeric", fees_earned_usd: "numeric", rewards_earned_usd: "numeric",
      estimated_exit_cost_usd: "numeric", status: "text", updated_at: "timestamptz",
    },
  };
  return Object.entries(schema).flatMap(([table_name, columns]) =>
    Object.entries(columns).map(([column_name, udt_name]) => ({ table_name, column_name, udt_name })),
  );
}

class FakePool implements ClosablePgPoolLike {
  closed = false;
  failConnection: boolean;
  constructor(public columns: Column[], failConnection = false) {
    this.failConnection = failConnection;
  }
  async query<Row = Record<string, unknown>>(sql: string): Promise<PgQueryResult<Row>> {
    if (this.failConnection) throw new Error("database unavailable");
    if (sql.includes("SELECT 1 AS ready")) {
      return { rows: [{ ready: 1 }] as unknown as Row[], rowCount: 1 };
    }
    if (sql.includes("information_schema.columns")) {
      return { rows: this.columns as unknown as Row[], rowCount: this.columns.length };
    }
    throw new Error("unexpected bootstrap query");
  }
  async connect(): Promise<PgClientLike> {
    return {
      query: async <Row = Record<string, unknown>>(): Promise<PgQueryResult<Row>> => {
        throw new Error("connection client is not used during bootstrap");
      },
      release: () => undefined,
    };
  }
  async end(): Promise<void> { this.closed = true; }
}

test("production refuses to start without DATABASE_URL instead of falling back to memory", async () => {
  await assert.rejects(
    initializePersistence({ nodeEnv: "production", databaseUrl: undefined }),
    /Production requires DATABASE_URL/,
  );
});

test("development can explicitly use process-local research stores", async () => {
  const runtime = await initializePersistence({ nodeEnv: "development", databaseUrl: undefined });
  assert.deepEqual(runtime.status, { kind: "process_memory", durable: false, restartSafe: false });
  await runtime.close();
});

test("PostgreSQL bootstrap checks connectivity and schema before exposing durable stores", async () => {
  const pool = new FakePool(completeSchema());
  const runtime = await initializePersistence({
    nodeEnv: "production", databaseUrl: "postgres://test.invalid/db", createPool: () => pool,
  });
  assert.deepEqual(runtime.status, { kind: "postgres", durable: true, restartSafe: true });
  assert.equal(pool.closed, false);
  await runtime.close();
  assert.equal(pool.closed, true);
});

test("PostgreSQL bootstrap closes the pool and fails closed on schema mismatch", async () => {
  const pool = new FakePool([]);
  await assert.rejects(initializePersistence({
    nodeEnv: "production", databaseUrl: "postgres://test.invalid/db", createPool: () => pool,
  }), /PostgreSQL persistence schema is incompatible/);
  assert.equal(pool.closed, true);
});

test("PostgreSQL bootstrap closes the pool when the database is unreachable", async () => {
  const pool = new FakePool(completeSchema(), true);
  await assert.rejects(initializePersistence({
    nodeEnv: "production", databaseUrl: "postgres://test.invalid/db", createPool: () => pool,
  }), /database unavailable/);
  assert.equal(pool.closed, true);
});
test("live readiness probe fails when PostgreSQL becomes unavailable after startup", async () => {
  const pool = new FakePool(completeSchema());
  const runtime = await initializePersistence({
    nodeEnv: "production", databaseUrl: "postgres://test.invalid/db", createPool: () => pool,
  });
  pool.failConnection = true;
  await assert.rejects(runtime.checkHealth(), /database unavailable/);
  await runtime.close();
});

test("live readiness probe fails when the persistence schema drifts after startup", async () => {
  const pool = new FakePool(completeSchema());
  const runtime = await initializePersistence({
    nodeEnv: "production", databaseUrl: "postgres://test.invalid/db", createPool: () => pool,
  });
  pool.columns = [];
  await assert.rejects(runtime.checkHealth(), /PostgreSQL persistence schema is incompatible/);
  await runtime.close();
});
