-- Durable generic HTTP snapshot and paper-ledger storage.
-- Apply through a controlled migration before enabling these adapters.
CREATE TABLE IF NOT EXISTS pool_snapshot_history (
  pool_id text NOT NULL CHECK (length(pool_id) BETWEEN 1 AND 256),
  observed_at timestamptz NOT NULL,
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  inserted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (pool_id, observed_at),
  CHECK (snapshot ->> 'poolId' = pool_id)
);
CREATE INDEX IF NOT EXISTS pool_snapshot_history_recent_idx
  ON pool_snapshot_history (pool_id, observed_at DESC);
CREATE TABLE IF NOT EXISTS pool_snapshot_heads (
  pool_id text PRIMARY KEY CHECK (length(pool_id) BETWEEN 1 AND 256),
  observed_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (pool_id, observed_at)
    REFERENCES pool_snapshot_history (pool_id, observed_at) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS paper_positions (
  id text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 256),
  pool_id text NOT NULL CHECK (length(pool_id) BETWEEN 1 AND 256),
  opened_at timestamptz NOT NULL,
  entry_value_usd numeric(38, 12) NOT NULL CHECK (entry_value_usd >= 0),
  current_value_usd numeric(38, 12) NOT NULL CHECK (current_value_usd >= 0),
  fees_earned_usd numeric(38, 12) NOT NULL CHECK (fees_earned_usd >= 0),
  rewards_earned_usd numeric(38, 12) NOT NULL CHECK (rewards_earned_usd >= 0),
  estimated_exit_cost_usd numeric(38, 12) NOT NULL CHECK (estimated_exit_cost_usd >= 0),
  status text NOT NULL CHECK (status IN ('open', 'closed')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS paper_positions_opened_idx
  ON paper_positions (opened_at, id) WHERE status = 'open';
