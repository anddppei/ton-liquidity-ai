-- PostgreSQL schema proposal for durable generic pool snapshots.
-- Apply only when a persistent PostgreSQL service has been provisioned.
-- The application must validate PoolSnapshot before opening this transaction.

CREATE TABLE IF NOT EXISTS pool_snapshot_history (
  pool_id text NOT NULL CHECK (length(pool_id) BETWEEN 1 AND 256),
  observed_at timestamptz NOT NULL,
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  inserted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pool_snapshot_history_pk PRIMARY KEY (pool_id, observed_at),
  CONSTRAINT pool_snapshot_history_payload_pool_id
    CHECK (snapshot ->> 'poolId' = pool_id)
);

CREATE INDEX IF NOT EXISTS pool_snapshot_history_recent_idx
  ON pool_snapshot_history (pool_id, observed_at DESC);

CREATE TABLE IF NOT EXISTS pool_snapshot_heads (
  pool_id text PRIMARY KEY CHECK (length(pool_id) BETWEEN 1 AND 256),
  observed_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pool_snapshot_heads_history_fk
    FOREIGN KEY (pool_id, observed_at)
    REFERENCES pool_snapshot_history (pool_id, observed_at)
    ON DELETE RESTRICT
);

-- Transaction contract for a future PostgreSQL SnapshotAcceptanceStore:
--
-- BEGIN;
-- 1. Acquire a transaction-scoped advisory lock for global pool capacity.
-- 2. Acquire a second transaction-scoped advisory lock derived from pool_id.
--    Always acquire locks in this order to avoid lock-order deadlocks.
-- 3. Read pool_snapshot_heads for pool_id. If observed_at >= candidate timestamp,
--    ROLLBACK and return { accepted:false, reason:'stale' }.
-- 4. If there is no head, count pool_snapshot_heads while holding the capacity
--    lock. If count >= maxSnapshots, ROLLBACK and return capacity.
-- 5. INSERT the immutable history row. A duplicate (pool_id, observed_at)
--    must be treated as stale/conflict, never overwritten.
-- 6. INSERT/UPDATE the head to the candidate timestamp. The per-pool lock makes
--    the read/compare/write sequence serializable for this pool.
-- COMMIT;
--
-- History retention must delete only rows older than the configured per-pool
-- retention window and must never delete the row referenced by pool_snapshot_heads.
-- Keep retention in a separate maintenance transaction; do not prune during
-- ingestion before the new head is committed.
--
-- This schema stores provider claims. It does not authenticate a source, prove
-- TON state, guarantee provider canonicality, or make APR/price data trustworthy.
