-- PostgreSQL schema proposal for durable, verified STON.fi V1 pool-state observations.
-- This is a proposal only; no PostgreSQL driver or runtime adapter is configured.
-- Validate each incoming StonV1VerifiedPoolState with the application validator first.

CREATE TABLE IF NOT EXISTS ston_v1_pool_state_history (
  pool_address text NOT NULL CHECK (length(pool_address) BETWEEN 1 AND 256),
  masterchain_seqno bigint NOT NULL CHECK (masterchain_seqno >= 0),
  masterchain_root_hash text NOT NULL CHECK (length(masterchain_root_hash) BETWEEN 1 AND 128),
  observed_at timestamptz NOT NULL,
  state jsonb NOT NULL CHECK (jsonb_typeof(state) = 'object'),
  inserted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT ston_v1_pool_state_history_pk
    PRIMARY KEY (pool_address, masterchain_seqno),
  CONSTRAINT ston_v1_pool_state_history_payload_identity CHECK ((
    state ->> 'dex' = 'stonfi'
    AND state ->> 'version' = 'v1'
    AND state ->> 'poolAddress' = pool_address
    AND (state #>> '{masterchainAnchor,seqno}')::bigint = masterchain_seqno
    AND state #>> '{masterchainAnchor,rootHash}' = masterchain_root_hash
    AND (state ->> 'observedAt')::timestamptz = observed_at
  ) IS TRUE)
);

CREATE INDEX IF NOT EXISTS ston_v1_pool_state_history_recent_idx
  ON ston_v1_pool_state_history (pool_address, masterchain_seqno DESC);

CREATE TABLE IF NOT EXISTS ston_v1_pool_state_heads (
  pool_address text PRIMARY KEY CHECK (length(pool_address) BETWEEN 1 AND 256),
  masterchain_seqno bigint NOT NULL CHECK (masterchain_seqno >= 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT ston_v1_pool_state_heads_history_fk
    FOREIGN KEY (pool_address, masterchain_seqno)
    REFERENCES ston_v1_pool_state_history (pool_address, masterchain_seqno)
    ON DELETE RESTRICT
);

-- Transaction contract for a future StonV1StateRepository implementation.
--
-- BEGIN;
-- 1. Acquire pg_advisory_xact_lock(hashtextextended(pool_address, 0)).
--    Every writer for this pool must use the same lock derivation.
-- 2. Read the current head joined to its history row.
-- 3. If a head exists, validate the candidate against that committed state:
--    same pool/source/token-wallet identity, strictly increasing masterchain
--    seqno, and strictly increasing observation time. The application must
--    run validateStonV1StateTransition; SQL constraints are only a final guard.
-- 4. If no head exists, run validateStonV1StateSnapshot.
-- 5. INSERT the immutable history row. The (pool_address, seqno) primary key
--    rejects duplicate seqnos, including conflicting roots at the same seqno.
-- 6. INSERT the head or UPDATE it to the new seqno in this same transaction.
-- 7. COMMIT. Never expose a history row without its corresponding head update.
--
-- A repository instance should be scoped to one configured pool address.
-- list() should read newest-first with a configured bounded retention limit,
-- then return chronological order to match the in-memory/file implementations.
-- Retention is separate maintenance: never delete the row referenced by the
-- head; delete older rows only after verifying they are outside the retention
-- window. Restrict application roles from UPDATE/DELETE on history rows.
--
-- This schema stores provider-returned claims. It does not authenticate RPC
-- providers, prove TON state, establish masterchain finality, or handle reorgs.
-- The current sequence validator requires forward observations and does not
-- implement canonical-chain ancestry verification.
