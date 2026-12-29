import test from "node:test";
import assert from "node:assert/strict";
import { verifyPostgresPersistenceHealth } from "./postgres-persistence-health.js";
import type { PgClientLike, PgPoolLike, PgQueryResult } from "./postgres-snapshot-store.js";

type Column = { table_name: string; column_name: string; udt_name: string };
class HealthPool implements PgPoolLike {
  calls = 0;
  constructor(private readonly columns: Column[], private readonly failProbe = false) {}
  async connect(): Promise<PgClientLike> { throw new Error("connect should not be needed for read-only health verification"); }
  async query<Row = Record<string, unknown>>(sql: string): Promise<PgQueryResult<Row>> {
    this.calls += 1;
    if (sql.includes("SELECT 1 AS ready")) {
      if (this.failProbe) throw new Error("database unavailable");
      return { rows: [{ ready: 1 }] as Row[], rowCount: 1 };
    }
    assert.match(sql, /information_schema\.columns/);
    return { rows: this.columns as Row[], rowCount: this.columns.length };
  }
}

function completeColumns(): Column[] {
  const schema: Record<string, Record<string, string>> = {
    pool_snapshot_history: { pool_id: "text", observed_at: "timestamptz", snapshot: "jsonb", inserted_at: "timestamptz" },
    pool_snapshot_heads: { pool_id: "text", observed_at: "timestamptz", updated_at: "timestamptz" },
    paper_positions: { id: "text", pool_id: "text", opened_at: "timestamptz", entry_value_usd: "numeric", current_value_usd: "numeric", fees_earned_usd: "numeric", rewards_earned_usd: "numeric", estimated_exit_cost_usd: "numeric", status: "text", updated_at: "timestamptz" },
  };
  return Object.entries(schema).flatMap(([table_name, columns]) => Object.entries(columns).map(([column_name, udt_name]) => ({ table_name, column_name, udt_name })));
}

test("live health verification probes the database and verifies schema", async () => {
  const pool = new HealthPool(completeColumns());
  await assert.doesNotReject(verifyPostgresPersistenceHealth(pool));
  assert.equal(pool.calls, 2);
});

test("database connectivity failure prevents persistence health", async () => {
  const pool = new HealthPool(completeColumns(), true);
  await assert.rejects(verifyPostgresPersistenceHealth(pool), /database unavailable/);
  assert.equal(pool.calls, 1);
});

test("schema incompatibility prevents persistence health", async () => {
  const columns = completeColumns().filter((column) => column.table_name !== "paper_positions");
  const pool = new HealthPool(columns);
  await assert.rejects(verifyPostgresPersistenceHealth(pool), /missing: paper_positions\.id/);
  assert.equal(pool.calls, 2);
});
