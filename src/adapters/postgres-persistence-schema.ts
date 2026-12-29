import type { PgPoolLike } from "./postgres-snapshot-store.js";

interface ColumnRow { table_name: string; column_name: string; udt_name: string }

const REQUIRED_COLUMNS: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  pool_snapshot_history: { pool_id: "text", observed_at: "timestamptz", snapshot: "jsonb", inserted_at: "timestamptz" },
  pool_snapshot_heads: { pool_id: "text", observed_at: "timestamptz", updated_at: "timestamptz" },
  paper_positions: {
    id: "text", pool_id: "text", opened_at: "timestamptz", entry_value_usd: "numeric",
    current_value_usd: "numeric", fees_earned_usd: "numeric", rewards_earned_usd: "numeric",
    estimated_exit_cost_usd: "numeric", status: "text", updated_at: "timestamptz",
  },
});

/**
 * Verifies the already-applied generic persistence schema without changing it.
 * Checks PostgreSQL native column types as well as names: a same-named column
 * with an incompatible type must never be treated as production-ready.
 */
export async function verifyPostgresPersistenceSchema(pool: PgPoolLike): Promise<void> {
  const result = await pool.query<ColumnRow>(
    `SELECT table_name, column_name, udt_name
     FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = ANY($1::text[])`,
    [Object.keys(REQUIRED_COLUMNS)],
  );
  const actual = new Map<string, Map<string, string>>();
  for (const row of result.rows) {
    const columns = actual.get(row.table_name) ?? new Map<string, string>();
    columns.set(row.column_name, row.udt_name);
    actual.set(row.table_name, columns);
  }
  const missing: string[] = [];
  const incompatible: string[] = [];
  for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
    for (const [column, expectedType] of Object.entries(columns)) {
      const actualType = actual.get(table)?.get(column);
      if (actualType === undefined) missing.push(`${table}.${column}`);
      else if (actualType !== expectedType) incompatible.push(`${table}.${column} (expected ${expectedType}, found ${actualType})`);
    }
  }
  if (missing.length > 0 || incompatible.length > 0) {
    const details = [
      ...(missing.length ? [`missing: ${missing.join(", ")}`] : []),
      ...(incompatible.length ? [`incompatible types: ${incompatible.join(", ")}`] : []),
    ];
    throw new Error(`PostgreSQL persistence schema is incompatible: ${details.join("; ")}`);
  }
}
