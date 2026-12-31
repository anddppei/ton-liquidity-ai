import { MemoryPaperLedger } from "../paper/ledger.js";
import type { PaperLedger } from "../paper/ledger.js";
import { PostgresPaperLedger } from "../adapters/postgres-paper-ledger.js";
import { verifyPostgresPersistenceHealth } from "../adapters/postgres-persistence-health.js";
import { PostgresSnapshotAcceptanceStore, type PgPoolLike } from "../adapters/postgres-snapshot-store.js";
import { InMemorySnapshotStore, type SnapshotAcceptanceStore } from "./snapshot-store.js";
import type { PersistenceStatus } from "./readiness.js";
import type { PoolSnapshot } from "../domain/types.js";
import type { StonV1SqlPool } from "../adapters/stonfi-v1-state-postgres-repository.js";

export interface ClosablePgPoolLike extends PgPoolLike {
  end(): Promise<void>;
}

export interface PersistenceRuntime {
  snapshots: SnapshotAcceptanceStore;
  ledger: PaperLedger;
  status: PersistenceStatus;
  /** Shared PostgreSQL connection pool for optional STON.fi observation runtime. */
  stonV1SqlPool?: StonV1SqlPool;
  countSnapshots(): Promise<number>;
  listSnapshots(): Promise<PoolSnapshot[]>;
  checkHealth(): Promise<void>;
  close(): Promise<void>;
}

export interface PersistenceOptions {
  nodeEnv: string | undefined;
  databaseUrl: string | undefined;
  createPool?: (connectionString: string) => ClosablePgPoolLike;
}

/**
 * Creates process-local stores for research or verified PostgreSQL stores for
 * durable operation. Production never falls back to memory. Schema changes
 * are deliberately external: startup only verifies and never migrates.
 */
export async function initializePersistence(options: PersistenceOptions): Promise<PersistenceRuntime> {
  const { nodeEnv, databaseUrl, createPool } = options;
  if (!databaseUrl) {
    if (nodeEnv === "production") {
      throw new Error("Production requires DATABASE_URL; process-local persistence is not permitted");
    }
    const snapshots = new InMemorySnapshotStore();
    return {
      snapshots,
      ledger: new MemoryPaperLedger(),
      status: { kind: "process_memory", durable: false, restartSafe: false },
      countSnapshots: async () => snapshots.size,
      listSnapshots: async () => snapshots.list(),
      checkHealth: async () => undefined,
      close: async () => undefined,
    };
  }
  if (!createPool) throw new Error("A PostgreSQL pool factory is required when DATABASE_URL is configured");

  const pool = createPool(databaseUrl);
  try {
    await verifyPostgresPersistenceHealth(pool);
    const snapshots = new PostgresSnapshotAcceptanceStore(pool);
    return {
      snapshots,
      ledger: new PostgresPaperLedger(pool),
      status: { kind: "postgres", durable: true, restartSafe: true },
      stonV1SqlPool: {
        connect: async () => {
          const client = await pool.connect();
          return {
            query: async <Row extends Record<string, unknown> = Record<string, unknown>>(sql: string, values?: unknown[]) => {
              const result = await client.query<Row>(sql, values);
              return { rows: result.rows, rowCount: result.rowCount ?? null };
            },
            release: (error?: Error) => client.release(error),
          };
        },
      },
      countSnapshots: () => snapshots.countPools(),
      listSnapshots: () => snapshots.listLatest(),
      // Recheck both connectivity and schema compatibility on every readiness probe.
      // A database that remains reachable after an incompatible schema change is not ready.
      checkHealth: () => verifyPostgresPersistenceHealth(pool),
      close: () => pool.end(),
    };
  } catch (error) {
    try {
      await pool.end();
    } catch {
      // Preserve the original connection/schema error for startup diagnostics.
    }
    throw error;
  }
}
