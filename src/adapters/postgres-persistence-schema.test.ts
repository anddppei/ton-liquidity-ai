import test from "node:test";
import assert from "node:assert/strict";
import { verifyPostgresPersistenceSchema } from "./postgres-persistence-schema.js";
import type { PgClientLike, PgPoolLike, PgQueryResult } from "./postgres-snapshot-store.js";

class SchemaPool implements PgPoolLike {
  constructor(private readonly rows: Array<{ table_name: string; column_name: string }>) {}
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
    assert.deepEqual(values, [["pool_snapshot_history", "pool_snapshot_heads", "paper_positions"]]);
    return { rows: this.rows as Row[], rowCount: this.rows.length };
  }
}

function completeColumns(): Array<{ table_name: string; column_name: string }> {
  const columns: Record<string, string[]> = {
    pool_snapshot_history: ["pool_id", "observed_at", "snapshot", "inserted_at"],
    pool_snapshot_heads: ["pool_id", "observed_at", "updated_at"],
    paper_positions: [
      "id", "pool_id", "opened_at", "entry_value_usd", "current_value_usd",
      "fees_earned_usd", "rewards_earned_usd", "estimated_exit_cost_usd", "status", "updated_at",
    ],
  };
  return Object.entries(columns).flatMap(([table_name, names]) => names.map((column_name) => ({ table_name, column_name })));
}

test("accepts a complete generic persistence schema", async () => {
  await assert.doesNotReject(verifyPostgresPersistenceSchema(new SchemaPool(completeColumns())));
});

test("fails closed and names missing persistence columns", async () => {
  const rows = completeColumns().filter((row) => !(row.table_name === "paper_positions" && row.column_name === "status"));
  await assert.rejects(
    verifyPostgresPersistenceSchema(new SchemaPool(rows)),
    /paper_positions\.status/,
  );
});

test("fails closed when the database has no required schema", async () => {
  await assert.rejects(verifyPostgresPersistenceSchema(new SchemaPool([])), /pool_snapshot_history\.pool_id/);
});
