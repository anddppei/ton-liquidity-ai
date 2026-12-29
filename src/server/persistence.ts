import { MemoryPaperLedger } from "../paper/ledger.js";
import type { PaperLedger } from "../paper/ledger.js";
import { PostgresPaperLedger } from "../adapters/postgres-paper-ledger.js";
import { verifyPostgresPersistenceSchema } from "../adapters/postgres-persistence-schema.js";
import { PostgresSnapshotAcceptanceStore, type PgPoolLike } from "../adapters/postgres-snapshot-store.js";
import { InMemorySnapshotStore, type SnapshotAcceptanceStore } from "./snapshot-store.js";
import type { PersistenceStatus } from "./readiness.js";

export interface ClosablePgPoolLike extends PgPoolLike {
  end(): Promise<void>;
}

export interface PersistenceRuntime {
  snapshots: SnapshotAcceptanceStore & {
    readonly size?: number;
    list?(): unknown[];
    listLatest?(): Promise<unknown[]>;
    countPools?(): Promise<number>;
  };
  ledger: PaperLedger;
  status: PersistenceStatus;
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
    return {
      snapshots: new InMemorySnapshotStore(),
      ledger: new MemoryPaperLedger(),
      status: { kind: "process_memory", durable: false, restartSafe: false },
      close: async () => undefined,
    };
  }
  if (!createPool) throw new Error("A PostgreSQL pool factory is required when DATABASE_URL is configured");

  const pool = createPool(databaseUrl);
  try {
    await pool.query("SELECT 1");
    await verifyPostgresPersistenceSchema(pool);
    return {
      snapshots: new PostgresSnapshotAcceptanceStore(pool),
      ledger: new PostgresPaperLedger(pool),
      status: { kind: "postgres", durable: true, restartSafe: true },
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
