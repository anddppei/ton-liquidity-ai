-- PostgreSQL schema used by src/adapters/stonfi-v1-state-postgres-repository.ts.
-- Apply once through the deployment's migration process before enabling this adapter.
-- Application validation remains authoritative; SQL constraints are defense in depth.

-- Monotonic fencing tokens prevent a former observer from committing after
-- a replacement observer has acquired the session advisory lock.
CREATE TABLE IF NOT EXISTS stonfi_v1_observer_fences (
  pool_address text PRIMARY KEY CHECK (length(pool_address) BETWEEN 1 AND 256),
  fencing_token bigint NOT NULL CHECK (fencing_token > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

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
-- IMPORTANT: the current repository performs retention with DELETE FROM
-- stonfi_v1_state_history, so its runtime role also needs DELETE on history.
-- This means table grants alone cannot make history immutable or prevent a
-- credential holder from bypassing the repository's fencing checks. Do not
-- describe this deployment as database-enforced fencing or immutable history.
--
-- Minimum direct-table privileges for the current implementation are:
--   history:     SELECT, INSERT, DELETE (DELETE is used only for retention)
--   heads:       SELECT, INSERT, UPDATE
--   fences:      SELECT, INSERT, UPDATE
--   diagnostics: SELECT, INSERT
-- Avoid granting UPDATE on history or UPDATE/DELETE on diagnostics. Restrict
-- runtime credentials and network access. For a stronger DB security boundary,
-- move writes/retention/fence allocation behind carefully reviewed
-- SECURITY DEFINER functions owned by a non-login schema role, then revoke
-- direct table DML from the runtime role. That migration is not implemented
-- by this schema file.
--
-- Retention is performed by the repository transaction while holding the
-- per-pool advisory lock. list() returns retained rows oldest-first.
--
-- While holding the session advisory lock, each observer increments the
-- fencing token in a short transaction and retains the returned bigint as text.
-- Every state/diagnostic write transaction takes FOR SHARE on this row and
-- compares its token before modifying data. The row lock serializes token
-- advancement with in-flight writes: an old token cannot commit after a newer
-- token has been issued. Do not reset or delete fencing rows during routine
-- cleanup; doing so could allow token reuse.

-- This stores provider-reported claims. It does not authenticate RPC providers,
-- prove TON state, establish masterchain finality, or handle reorg ancestry.


-- Idempotent advisory reserve-change diagnostics. These records are independent
-- of bounded state-history retention and therefore survive observation pruning.
CREATE TABLE IF NOT EXISTS stonfi_v1_reserve_diagnostics (
  pool_address text NOT NULL CHECK (length(pool_address) BETWEEN 1 AND 256),
  event_id text NOT NULL CHECK (length(event_id) BETWEEN 1 AND 512),
  previous_seqno bigint NOT NULL CHECK (previous_seqno >= 0),
  current_seqno bigint NOT NULL CHECK (current_seqno > previous_seqno),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status text NOT NULL CHECK (status IN ('within_threshold', 'threshold_exceeded')),
  diagnostic jsonb NOT NULL CHECK (jsonb_typeof(diagnostic) = 'object'),
  CONSTRAINT stonfi_v1_reserve_diagnostics_pk PRIMARY KEY (pool_address, event_id),
  CONSTRAINT stonfi_v1_reserve_diagnostics_transition_uq UNIQUE (pool_address, previous_seqno, current_seqno),
  CONSTRAINT stonfi_v1_reserve_diagnostics_payload_identity CHECK ((
    event_id = pool_address || ':' || previous_seqno::text || ':' || current_seqno::text
    AND diagnostic ->> 'eventId' = event_id
    AND (diagnostic ->> 'previousSeqno')::bigint = previous_seqno
    AND (diagnostic ->> 'currentSeqno')::bigint = current_seqno
    AND diagnostic ->> 'status' = status
    AND diagnostic ->> 'tradingAction' = 'none'
  ) IS TRUE)
);

CREATE INDEX IF NOT EXISTS stonfi_v1_reserve_diagnostics_recent_idx
  ON stonfi_v1_reserve_diagnostics (pool_address, current_seqno DESC);

-- Runtime role may SELECT/INSERT diagnostics; do not grant UPDATE/DELETE.
-- Diagnostics are advisory and separate from state append transactions. If a
-- process exits after state COMMIT but before diagnostic COMMIT, replay the
-- retained state window to backfill missing event IDs idempotently.