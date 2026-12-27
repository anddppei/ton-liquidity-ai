-- Durable, pool-scoped STON.fi V1 verified observation history.
-- Apply only after provisioning PostgreSQL with durable storage/WAL settings.
-- The application must run validateStonV1StateSnapshot/Transition before insert.

CREATE TABLE IF NOT EXISTS stonfi_v1_state_history (
  pool_address text NOT NULL CHECK (length(pool_address) BETWEEN 1 AND 256),
  masterchain_seqno bigint NOT NULL CHECK (masterchain_seqno >= 0),
  root_hash text NOT NULL CHECK (
    root_hash ~ '^[0-9A-Fa-f]{64}$'
    OR root_hash ~ '^[A-Za-z0-9+/]{43}=$'
  ),
  observed_at timestamptz NOT NULL,
  state jsonb NOT NULL CHECK (jsonb_typeof(state) = 'object'),
  inserted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT stonfi_v1_state_history_pk PRIMARY KEY (pool_address, masterchain_seqno),
  CONSTRAINT stonfi_v1_state_history_payload_identity CHECK (
    state ->> 'dex' = 'stonfi'
    AND state ->> 'version' = 'v1'
    AND state ->> 'poolAddress' = pool_address
    AND (state #>> '{masterchainAnchor,seqno}')::numeric = masterchain_seqno
    AND state #>> '{masterchainAnchor,rootHash}' = root_hash
    AND (state ->> 'observedAt')::timestamptz = observed_at
  )
);

CREATE INDEX IF NOT EXISTS stonfi_v1_state_history_recent_idx
  ON stonfi_v1_state_history (pool_address, masterchain_seqno DESC);

CREATE TABLE IF NOT EXISTS stonfi_v1_state_heads (
  pool_address text PRIMARY KEY CHECK (length(pool_address) BETWEEN 1 AND 256),
  masterchain_seqno bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT stonfi_v1_state_heads_history_fk
    FOREIGN KEY (pool_address, masterchain_seqno)
    REFERENCES stonfi_v1_state_history (pool_address, masterchain_seqno)
    ON DELETE RESTRICT
);

-- PostgresStonV1StateRepository transaction contract:
-- BEGIN; acquire pg_advisory_xact_lock(hashtextextended('stonfi-v1:' || pool, 0));
-- read latest committed state; validate strictly increasing seqno/time and
-- stable source/token identity; insert immutable history; upsert head; prune
-- all but newest N rows; COMMIT. Any error rolls back all three mutations.
-- The per-pool lock is cross-process. Hash collisions only over-serialize.
--
-- This stores provider-reported getter observations and consistency metadata.
-- It does not authenticate the RPC provider, prove TON state/canonicality,
-- establish finality, or make price/volume/APR data trustworthy.
