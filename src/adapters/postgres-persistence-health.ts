import type { PgPoolLike } from "./postgres-snapshot-store.js";
import { verifyPostgresPersistenceSchema } from "./postgres-persistence-schema.js";

interface ProbeRow { ready: number }

/**
 * Performs a live, read-only database probe and validates the persistence schema.
 * Call during startup and from readiness checks; never infer health from DATABASE_URL alone.
 * Throws on either connection/query failure or schema incompatibility.
 */
export async function verifyPostgresPersistenceHealth(pool: PgPoolLike): Promise<void> {
  const probe = await pool.query<ProbeRow>("SELECT 1 AS ready");
  if (probe.rows.length !== 1 || Number(probe.rows[0]?.ready) !== 1) {
    throw new Error("PostgreSQL health probe returned an unexpected result");
  }
  await verifyPostgresPersistenceSchema(pool);
}
