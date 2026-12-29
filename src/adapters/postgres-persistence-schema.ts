import type { PgPoolLike } from "./postgres-snapshot-store.js";

interface ColumnRow { table_name: string; column_name: string }

const REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  pool_snapshot_history: ["pool_id", "observed_at", "snapshot", "inserted_at"],
  pool_snapshot_heads: ["pool_id", "observed_at", "updated_at"],
  paper_positions: [
    "id", "pool_id", "opened_at", "entry_value_usd", "current_value_usd",
    "fees_earned_usd", "rewards_earned_usd", "estimated_exit_cost_usd", "status", "updated_at",
  ],
});

/**
 * Verifies the already-applied generic persistence schema without changing it.
 * Call during startup before exposing readiness; never treats a reachable DB
 * with missing tables/columns as production-ready.
 */
export async function verifyPostgresPersistenceSchema(pool: PgPoolLike): Promise<void> {
  const result = await pool.query<ColumnRow>(
    `SELECT table_name, column_name
     FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = ANY($1::text[])`,
    [Object.keys(REQUIRED_COLUMNS)],
  );
  const actual = new Map<string, Set<string>>();
  for (const row of result.rows) {
    const columns = actual.get(row.table_name) ?? new Set<string>();
    columns.add(row.column_name);
    actual.set(row.table_name, columns);
  }
  const missing = Object.entries(REQUIRED_COLUMNS).flatMap(([table, columns]) =>
    columns.filter((column) => !actual.get(table)?.has(column)).map((column) => `${table}.${column}`),
  );
  if (missing.length > 0) {
    throw new Error(`PostgreSQL persistence schema is incomplete: ${missing.join(", ")}`);
  }
}
