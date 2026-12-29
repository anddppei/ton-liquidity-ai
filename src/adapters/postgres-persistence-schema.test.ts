import test from "node:test";
import assert from "node:assert/strict";
import { verifyPostgresPersistenceSchema } from "./postgres-persistence-schema.js";
import type { PgClientLike, PgPoolLike, PgQueryResult } from "./postgres-snapshot-store.js";

type TestColumn = { table_name: string; column_name: string; udt_name: string };
class SchemaPool implements PgPoolLike {
  constructor(private readonly rows: TestColumn[]) {}
  async connect(): Promise<PgClientLike> {
    return {
      query: async <Row = Record<string, unknown>>(): Promise<PgQueryResult<Row>> => {
        throw new Error("client query must not be called by schema verification");
      },
      release: () => undefined,
    };
  }
  async query<Row = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<PgQueryResult<Row>> {
    assert.match(sql, /information_schema\.columns/);
    assert.match(sql, /udt_name/);
    assert.deepEqual(values, [["pool_snapshot_history", "pool_snapshot_heads", "paper_positions"]]);
    return { rows: this.rows as Row[], rowCount: this.rows.length };
  }
}

function completeColumns(): TestColumn[] {
  const columns: Record<string, Record<string, string>> = {
    pool_snapshot_history: { pool_id: "text", observed_at: "timestamptz", snapshot: "jsonb", inserted_at: "timestamptz" },
    pool_snapshot_heads: { pool_id: "text", observed_at: "timestamptz", updated_at: "timestamptz" },
    paper_positions: {
      id: "text", pool_id: "text", opened_at: "timestamptz", entry_value_usd: "numeric",
      current_value_usd: "numeric", fees_earned_usd: "numeric", rewards_earned_usd: "numeric",
      estimated_exit_cost_usd: "numeric", status: "text", updated_at: "timestamptz",
    },
  };
  return Object.entries(columns).flatMap(([table_name, names]) =>
    Object.entries(names).map(([column_name, udt_name]) => ({ table_name, column_name, udt_name })),
  );
}

test("accepts a complete generic persistence schema with expected native types", async () => {
  await assert.doesNotReject(verifyPostgresPersistenceSchema(new SchemaPool(completeColumns())));
});

test("fails closed and names missing persistence columns", async () => {
  const rows = completeColumns().filter((row) => !(row.table_name === "paper_positions" && row.column_name === "status"));
  await assert.rejects(verifyPostgresPersistenceSchema(new SchemaPool(rows)), /missing: paper_positions\.status/);
});

test("fails closed when a required column has an incompatible native type", async () => {
  const rows = completeColumns().map((row) => row.table_name === "pool_snapshot_history" && row.column_name === "snapshot"
    ? { ...row, udt_name: "text" } : row);
  await assert.rejects(
    verifyPostgresPersistenceSchema(new SchemaPool(rows)),
    /pool_snapshot_history\.snapshot \(expected jsonb, found text\)/,
  );
});

test("fails closed when the database has no required schema", async () => {
  await assert.rejects(verifyPostgresPersistenceSchema(new SchemaPool([])), /missing: pool_snapshot_history\.pool_id/);
});
