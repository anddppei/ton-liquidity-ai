import type { PoolSnapshot } from "../domain/types.js";
import { isNewerSnapshot } from "../server/ingestion.js";
import { isSnapshot } from "../server/validation.js";
import type { SnapshotAcceptance, SnapshotAcceptanceStore } from "../server/snapshot-store.js";

/** Minimal pg-compatible surface; keeps the core independent of a driver package. */
export interface PgQueryResult<Row> { rows: Row[]; rowCount?: number | null }
export interface PgClientLike {
  query<Row = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<PgQueryResult<Row>>;
  /** Pass an error to evict a client whose transaction state is uncertain. */
  release(error?: Error | boolean): void;
}
export interface PgPoolLike {
  connect(): Promise<PgClientLike>;
  query<Row = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<PgQueryResult<Row>>;
}
interface HeadRow { observed_at: Date | string }
interface CountRow { count: string }
interface SnapshotRow { pool_id: string; snapshot: PoolSnapshot }

/**
 * Transactional acceptance store. Database schema: docs/postgres-snapshot-schema.sql.
 * The two advisory locks are always acquired in global-then-pool order.
 */
export class PostgresSnapshotAcceptanceStore implements SnapshotAcceptanceStore {
  constructor(
    private readonly pool: PgPoolLike,
    private readonly historyLimitPerPool = 288,
  ) {
    if (!Number.isSafeInteger(historyLimitPerPool) || historyLimitPerPool < 1) {
      throw new RangeError("historyLimitPerPool must be a positive safe integer");
    }
  }

  /** Number of pools with a committed current head. */
  async countPools(): Promise<number> {
    const result = await this.pool.query<CountRow>(
      "SELECT count(*)::text AS count FROM pool_snapshot_heads",
    );
    const count = Number(result.rows[0]?.count ?? "0");
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error("PostgreSQL returned an invalid snapshot pool count");
    }
    return count;
  }

  /** Current accepted snapshot per pool, ordered by pool ID for stable dashboards. */
  async listLatest(): Promise<PoolSnapshot[]> {
    const result = await this.pool.query<SnapshotRow>(
      `SELECT head.pool_id, history.snapshot
       FROM pool_snapshot_heads AS head
       JOIN pool_snapshot_history AS history
         ON history.pool_id = head.pool_id AND history.observed_at = head.observed_at
       ORDER BY head.pool_id`,
    );
    return result.rows.map(({ pool_id, snapshot }) => {
      if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)
        || !isSnapshot(snapshot) || snapshot.poolId !== pool_id) {
        // Treat database corruption or an inconsistent head/history join as a hard failure.
        throw new Error("PostgreSQL returned an invalid or mismatched persisted pool snapshot");
      }
      return { ...snapshot };
    });
  }
  async accept(snapshot: PoolSnapshot, maxSnapshots: number): Promise<SnapshotAcceptance> {
    // Keep this persistence boundary safe even when called outside HTTP ingestion.
    if (!isSnapshot(snapshot)) {
      throw new TypeError("PostgreSQL snapshot acceptance requires a valid normalized pool snapshot");
    }
    if (!Number.isSafeInteger(maxSnapshots) || maxSnapshots < 1) {
      throw new RangeError("maxSnapshots must be a positive safe integer");
    }
    const observedMs = Date.parse(snapshot.observedAt);
    if (!Number.isFinite(observedMs)) throw new TypeError("Snapshot observedAt must be a valid timestamp");
    const client = await this.pool.connect();
    let inTransaction = false;
    let releaseError: Error | undefined;
    try {
      await client.query("BEGIN");
      inTransaction = true;
      // Serializes capacity checks across different pools.
      await client.query("SELECT pg_advisory_xact_lock($1, $2)", [741_203, 1]);
      // Serializes freshness and head updates for this pool.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, $2))", [snapshot.poolId, 741_203]);
      const head = await client.query<HeadRow>(
        "SELECT observed_at FROM pool_snapshot_heads WHERE pool_id = $1 FOR UPDATE",
        [snapshot.poolId],
      );
      const previous = head.rows[0]?.observed_at;
      const previousIso = previous instanceof Date ? previous.toISOString() : previous ? new Date(previous).toISOString() : undefined;
      if (!isNewerSnapshot(snapshot.observedAt, previousIso)) {
        await client.query("ROLLBACK");
        inTransaction = false;
        return { accepted: false, reason: "stale" };
      }
      if (!head.rows[0]) {
        const count = await client.query<CountRow>("SELECT count(*)::text AS count FROM pool_snapshot_heads");
        if (Number(count.rows[0]?.count ?? "0") >= maxSnapshots) {
          await client.query("ROLLBACK");
          inTransaction = false;
          return { accepted: false, reason: "capacity" };
        }
      }
      await client.query(
        "INSERT INTO pool_snapshot_history (pool_id, observed_at, snapshot) VALUES ($1, $2::timestamptz, $3::jsonb)",
        [snapshot.poolId, snapshot.observedAt, JSON.stringify(snapshot)],
      );
      await client.query(
        `INSERT INTO pool_snapshot_heads (pool_id, observed_at, updated_at)
         VALUES ($1, $2::timestamptz, clock_timestamp())
         ON CONFLICT (pool_id) DO UPDATE
         SET observed_at = EXCLUDED.observed_at, updated_at = clock_timestamp()`,
        [snapshot.poolId, snapshot.observedAt],
      );
      // Keep a bounded audit window per pool. The just-written head is newest
      // and remains protected by the head foreign key; pruning is atomic with
      // the acceptance so retention cannot lag indefinitely after ingestion.
      await client.query(
        "DELETE FROM pool_snapshot_history WHERE pool_id = $1 AND observed_at NOT IN (SELECT observed_at FROM pool_snapshot_history WHERE pool_id = $1 ORDER BY observed_at DESC LIMIT $2)",
        [snapshot.poolId, this.historyLimitPerPool],
      );
      await client.query("COMMIT");
      inTransaction = false;
      return { accepted: true };
    } catch (error) {
      if (inTransaction) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          // A client with uncertain transaction state must not return to the
          // shared pool as healthy. node-postgres destroys it on release(err).
          releaseError = rollbackError instanceof Error
            ? rollbackError
            : new Error("PostgreSQL rollback failed");
        }
      }
      throw error;
    } finally {
      client.release(releaseError);
    }
  }
}
