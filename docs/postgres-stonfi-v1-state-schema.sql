-- PostgreSQL schema used by src/adapters/stonfi-v1-state-postgres-repository.ts.
-- Apply once through the deployment's migration process before enabling this adapter.
-- Application validation remains authoritative; SQL constraints are defense in depth.

CREATE TABLE IF NOT EXISTS stonfi_v1_state_history (
  pool_address text NOT NULL CHECK (length(pool_address) BETWEEN 1 AND 256),
  masterchain_seqno bigint NOT NULL CHECK (masterchain_seqno >= 0),
  root_hash text NOT NULL CHECK (
    root_hash ~ '^[0-9a-fA-F]{64}$'
    OR root_hash ~ '^[A-Za-z0-9+/]{43}=$'
  ),
  observed_at timestamptz NOT NULL,
  state jsonb NOT NULL CHECK (jsonb_typeof(state) = 'object'),
  inserted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT stonfi_v1_state_history_pk
    PRIMARY KEY (pool_address, masterchain_seqno),
  CONSTRAINT stonfi_v1_state_history_payload_identity CHECK ((
    state ->> 'dex' = 'stonfi'
    AND state ->> 'version' = 'v1'
    AND state ->> 'poolAddress' = pool_address
    AND (state #>> '{masterchainAnchor,seqno}')::bigint = masterchain_seqno
    AND state #>> '{masterchainAnchor,rootHash}' = root_hash
    AND (state ->> 'observedAt')::timestamptz = observed_at
  ) IS TRUE)
);

CREATE INDEX IF NOT EXISTS stonfi_v1_state_history_recent_idx
  ON stonfi_v1_state_history (pool_address, masterchain_seqno DESC);

CREATE TABLE IF NOT EXISTS stonfi_v1_state_heads (
  pool_address text PRIMARY KEY CHECK (length(pool_address) BETWEEN 1 AND 256),
  masterchain_seqno bigint NOT NULL CHECK (masterchain_seqno >= 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT stonfi_v1_state_heads_history_fk
    FOREIGN KEY (pool_address, masterchain_seqno)
    REFERENCES stonfi_v1_state_history (pool_address, masterchain_seqno)
    ON DELETE RESTRICT
);

-- Every writer for a pool must use the same transaction-scoped lock:
-- SELECT pg_advisory_xact_lock(hashtextextended('stonfi-v1:' || pool_address, 0));
--
-- Repository transaction order:
-- 1. BEGIN and acquire the advisory lock.
-- 2. Look up (pool_address, masterchain_seqno). An exact payload replay is
--    idempotent; a different payload at the same seqno is a conflict.
-- 3. Read the newest committed state and validate the forward transition.
-- 4. INSERT immutable history, then UPSERT the head, then prune rows outside
--    the configured newest-N retention window, all in the same transaction.
-- 5. COMMIT. The head row is protected by its foreign key from being pruned.
--
-- Grant the runtime role SELECT/INSERT on history and SELECT/INSERT/UPDATE on
-- heads. Do not grant UPDATE/DELETE on history to the application role.
-- Retention is performed by the repository transaction while holding the
-- per-pool advisory lock. list() returns retained rows oldest-first.
--
-- This stores provider-reported claims. It does not authenticate RPC providers,
-- prove TON state, establish masterchain finality, or handle reorg ancestry.
