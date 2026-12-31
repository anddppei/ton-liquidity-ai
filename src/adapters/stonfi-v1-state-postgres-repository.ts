import { isDeepStrictEqual } from "node:util";
import { diagnoseStonV1ReserveChange, type StonV1ReserveChangeDiagnostic } from "./stonfi-v1-reserve-anomaly.js";
import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";
import {
  validateStonV1StateSnapshot,
  validateStonV1StateTransition,
  type StonV1StateTransition,
} from "./stonfi-v1-state-sequence.js";
import type { StonV1StateRepository } from "./stonfi-v1-state-repository.js";

/** Minimal node-postgres-compatible surface; the application owns the shared pool lifecycle. */
export interface StonV1SqlClient {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: T[]; rowCount: number | null }>;
  /** Pass an error to evict a client whose transaction state is uncertain. */
  release(error?: Error): void;
}

export interface StonV1SqlPool {
  connect(): Promise<StonV1SqlClient>;
}

export interface PostgresStonV1StateRepositoryOptions {
  poolAddress: string;
  historyLimit?: number;
  /** Monotonic observer ownership token issued while holding the session advisory lock. */
  fencingToken?: string;
  /** Reject construction without a fencing token for production observer instances. */
  requireFencingToken?: boolean;
}

function cloneState(state: StonV1VerifiedPoolState): StonV1VerifiedPoolState {
  return JSON.parse(JSON.stringify(state)) as StonV1VerifiedPoolState;
}

function decodeState(value: unknown): StonV1VerifiedPoolState {
  const decoded = typeof value === "string" ? JSON.parse(value) as unknown : value;
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
    throw new Error("STON.fi V1 PostgreSQL row contains an invalid state payload");
  }
  const state = cloneState(decoded as StonV1VerifiedPoolState);
  validateStonV1StateSnapshot(state);
  return state;
}

/**
 * Durable, single-pool PostgreSQL repository.
 *
 * Every write obtains a transaction-scoped advisory lock for the configured
 * pool, validates against the committed head, inserts immutable history,
 * updates the head and prunes old rows in one transaction. The caller owns the
 * pg Pool; close() only closes this repository instance.
 *
 * PostgreSQL durability depends on the deployment's WAL/storage configuration.
 * This persists provider-reported state; it is not a TON state-proof verifier.
 */


function validateReserveDiagnostic(value: unknown, poolAddress: string): StonV1ReserveChangeDiagnostic {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("invalid STON.fi V1 reserve diagnostic");
  }
  const diagnostic = value as StonV1ReserveChangeDiagnostic;
  if (diagnostic.eventId !== `${poolAddress}:${diagnostic.previousSeqno}:${diagnostic.currentSeqno}`
    || !Number.isSafeInteger(diagnostic.previousSeqno) || diagnostic.previousSeqno < 0
    || !Number.isSafeInteger(diagnostic.currentSeqno) || diagnostic.currentSeqno <= diagnostic.previousSeqno
    || !Number.isSafeInteger(diagnostic.thresholdBps) || diagnostic.thresholdBps < 1 || diagnostic.thresholdBps > 10_000
    || !Number.isSafeInteger(diagnostic.elapsedMs) || diagnostic.elapsedMs < 0
    || !Number.isSafeInteger(diagnostic.reserve0ChangeBps) || diagnostic.reserve0ChangeBps < 0
    || !Number.isSafeInteger(diagnostic.reserve1ChangeBps) || diagnostic.reserve1ChangeBps < 0
    || typeof diagnostic.reserve0DeltaRaw !== "string" || !/^-?(?:0|[1-9][0-9]*)$/.test(diagnostic.reserve0DeltaRaw)
    || typeof diagnostic.reserve1DeltaRaw !== "string" || !/^-?(?:0|[1-9][0-9]*)$/.test(diagnostic.reserve1DeltaRaw)
    || diagnostic.tradingAction !== "none"
    || !["within_threshold", "threshold_exceeded"].includes(diagnostic.status)) {
    throw new TypeError("invalid STON.fi V1 reserve diagnostic");
  }
  return JSON.parse(JSON.stringify(diagnostic)) as StonV1ReserveChangeDiagnostic;
}

export class PostgresStonV1StateRepository implements StonV1StateRepository {
  private readonly poolAddress: string;
  private readonly historyLimit: number;
  private readonly fencingToken: string | undefined;
  private pending: Promise<void> = Promise.resolve();
  private closing = false;
  private closed = false;
  private closePromise: Promise<void> | undefined;

  constructor(
    private readonly pool: StonV1SqlPool,
    options: PostgresStonV1StateRepositoryOptions,
  ) {
    if (!options.poolAddress.trim()) throw new RangeError("poolAddress must not be empty");
    if (!Number.isSafeInteger(options.historyLimit ?? 288) || (options.historyLimit ?? 288) < 1) {
      throw new RangeError("historyLimit must be a positive safe integer");
    }
    this.poolAddress = options.poolAddress;
    this.historyLimit = options.historyLimit ?? 288;
    if (options.fencingToken !== undefined
      && (!/^[1-9][0-9]*$/.test(options.fencingToken)
        || BigInt(options.fencingToken) > 9_223_372_036_854_775_807n)) {
      throw new RangeError("fencingToken must be a positive PostgreSQL bigint string");
    }
    if (options.requireFencingToken === true && options.fencingToken === undefined) {
      throw new Error("STON.fi V1 observer repository requires a fencing token");
    }
    this.fencingToken = options.fencingToken;
  }

  private async assertFencingToken(client: StonV1SqlClient): Promise<void> {
    if (this.fencingToken === undefined) return;
    const result = await client.query<{ fencing_token: string }>(
      "SELECT fencing_token::text AS fencing_token FROM stonfi_v1_observer_fences WHERE pool_address = $1 FOR SHARE",
      [this.poolAddress],
    );
    if (result.rows.length !== 1 || result.rows[0]?.fencing_token !== this.fencingToken) {
      throw new Error("STON.fi V1 observer fencing token is stale or unavailable");
    }
  }

  append(input: StonV1VerifiedPoolState): Promise<StonV1StateTransition | undefined> {
    if (this.closing || this.closed) return Promise.reject(new Error("STON.fi V1 PostgreSQL repository is closing or closed"));
    let state: StonV1VerifiedPoolState;
    try {
      state = cloneState(input);
      validateStonV1StateSnapshot(state);
      if (state.poolAddress !== this.poolAddress) {
        throw new Error("STON.fi V1 state pool address does not match repository scope");
      }
    } catch (error) {
      return Promise.reject(error);
    }

    const operation = this.pending.then(async () => {
      if (this.closed) throw new Error("STON.fi V1 PostgreSQL repository is closed");
      const client = await this.pool.connect();
      let inTransaction = false;
      let releaseError: Error | undefined;
      try {
        await client.query("BEGIN");
        inTransaction = true;
        // A namespaced hash lock serializes writers for this pool across processes.
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [`stonfi-v1:${this.poolAddress}`],
        );
        await this.assertFencingToken(client);
        // Retry-safe idempotency: an exact replay of an already committed
        // seqno is acknowledged without inserting or advancing the head. A
        // different payload at that seqno is a hard conflict, never an overwrite.
        const existing = await client.query<{ state: unknown }>(
          "SELECT state FROM stonfi_v1_state_history WHERE pool_address = $1 AND masterchain_seqno = $2",
          [this.poolAddress, state.masterchainAnchor.seqno],
        );
        if (existing.rows[0]) {
          const existingState = decodeState(existing.rows[0].state);
          if (isDeepStrictEqual(existingState, state)) {
            // End the read-only retry transaction before releasing its client.
            await client.query("COMMIT");
            inTransaction = false;
            return undefined;
          }
          throw new Error("conflicting STON.fi V1 observation for existing masterchain seqno");
        }

        const head = await client.query<{ state: unknown }>(
          "SELECT state FROM stonfi_v1_state_history WHERE pool_address = $1 ORDER BY masterchain_seqno DESC LIMIT 1",
          [this.poolAddress],
        );
        const previous = head.rows[0] ? decodeState(head.rows[0].state) : undefined;
        const transition = previous
          ? validateStonV1StateTransition(previous, state)
          : (validateStonV1StateSnapshot(state), undefined);

        await client.query(
          "INSERT INTO stonfi_v1_state_history (pool_address, masterchain_seqno, root_hash, observed_at, state) VALUES ($1, $2, $3, $4::timestamptz, $5::jsonb)",
          [
            this.poolAddress,
            state.masterchainAnchor.seqno,
            state.masterchainAnchor.rootHash,
            state.observedAt,
            JSON.stringify(state),
          ],
        );
        await client.query(
          "INSERT INTO stonfi_v1_state_heads (pool_address, masterchain_seqno) VALUES ($1, $2) ON CONFLICT (pool_address) DO UPDATE SET masterchain_seqno = EXCLUDED.masterchain_seqno, updated_at = clock_timestamp()",
          [this.poolAddress, state.masterchainAnchor.seqno],
        );
        await client.query(
          "DELETE FROM stonfi_v1_state_history WHERE pool_address = $1 AND masterchain_seqno NOT IN (SELECT masterchain_seqno FROM stonfi_v1_state_history WHERE pool_address = $1 ORDER BY masterchain_seqno DESC LIMIT $2)",
          [this.poolAddress, this.historyLimit],
        );
        await client.query("COMMIT");
        inTransaction = false;
        return transition;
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
            throw new AggregateError(
              [error, rollbackError],
              "STON.fi V1 PostgreSQL operation failed and rollback also failed",
            );
          }
        }
        throw error;
      } finally {
        client.release(releaseError);
      }
    });
    this.pending = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async latest(): Promise<StonV1VerifiedPoolState | undefined> {
    await this.pending;
    if (this.closed) throw new Error("STON.fi V1 PostgreSQL repository is closed");
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ state: unknown }>(
        "SELECT h.state FROM stonfi_v1_state_heads AS head JOIN stonfi_v1_state_history AS h ON h.pool_address = head.pool_address AND h.masterchain_seqno = head.masterchain_seqno WHERE head.pool_address = $1",
        [this.poolAddress],
      );
      return result.rows[0] ? decodeState(result.rows[0].state) : undefined;
    } finally {
      client.release();
    }
  }

  async list(): Promise<StonV1VerifiedPoolState[]> {
    await this.pending;
    if (this.closed) throw new Error("STON.fi V1 PostgreSQL repository is closed");
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ state: unknown }>(
        "SELECT state FROM stonfi_v1_state_history WHERE pool_address = $1 ORDER BY masterchain_seqno ASC",
        [this.poolAddress],
      );
      return result.rows.map((row) => decodeState(row.state));
    } finally {
      client.release();
    }
  }



  /**
   * Persists an advisory reserve diagnostic idempotently. This is a separate
   * transaction from append(); a crash between the two can be repaired by
   * replaying the retained observation window.
   */
  recordReserveDiagnostic(diagnostic: StonV1ReserveChangeDiagnostic): Promise<"inserted" | "existing"> {
    if (this.closing || this.closed) return Promise.reject(new Error("STON.fi V1 PostgreSQL repository is closing or closed"));
    let stable: StonV1ReserveChangeDiagnostic;
    try { stable = validateReserveDiagnostic(diagnostic, this.poolAddress); }
    catch (error) { return Promise.reject(error); }
    const operation = this.pending.then(async () => {
      if (this.closed) throw new Error("STON.fi V1 PostgreSQL repository is closed");
      const client = await this.pool.connect();
      let inTransaction = false;
      let releaseError: Error | undefined;
      try {
        await client.query("BEGIN");
        inTransaction = true;
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`stonfi-v1:${this.poolAddress}`]);
        await this.assertFencingToken(client);
        const existing = await client.query<{ diagnostic: unknown }>(
          "SELECT diagnostic FROM stonfi_v1_reserve_diagnostics WHERE pool_address = $1 AND event_id = $2",
          [this.poolAddress, stable.eventId],
        );
        if (existing.rows[0]) {
          const value = typeof existing.rows[0].diagnostic === "string"
            ? JSON.parse(existing.rows[0].diagnostic) as unknown
            : existing.rows[0].diagnostic;
          if (!isDeepStrictEqual(value, stable)) {
            throw new Error("conflicting STON.fi V1 reserve diagnostic for existing event id");
          }
          await client.query("COMMIT");
          inTransaction = false;
          return "existing" as const;
        }
        await client.query(
          "INSERT INTO stonfi_v1_reserve_diagnostics (pool_address, event_id, previous_seqno, current_seqno, recorded_at, status, diagnostic) VALUES ($1, $2, $3, $4, clock_timestamp(), $5, $6::jsonb)",
          [this.poolAddress, stable.eventId, stable.previousSeqno, stable.currentSeqno, stable.status, JSON.stringify(stable)],
        );
        await client.query("COMMIT");
        inTransaction = false;
        return "inserted" as const;
      } catch (error) {
        if (inTransaction) {
          try { await client.query("ROLLBACK"); }
          catch (rollbackError) {
            releaseError = rollbackError instanceof Error ? rollbackError : new Error("PostgreSQL rollback failed");
            throw new AggregateError([error, rollbackError], "STON.fi V1 diagnostic persistence failed and rollback also failed");
          }
        }
        throw error;
      } finally {
        client.release(releaseError);
      }
    });
    this.pending = operation.then(() => undefined, () => undefined);
    return operation;
  }



  async listReserveDiagnostics(limit = 100): Promise<StonV1ReserveChangeDiagnostic[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
      throw new RangeError("diagnostic limit must be an integer from 1 to 1000");
    }
    await this.pending;
    if (this.closed) throw new Error("STON.fi V1 PostgreSQL repository is closed");
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ diagnostic: unknown }>(
        "SELECT diagnostic FROM stonfi_v1_reserve_diagnostics WHERE pool_address = $1 ORDER BY current_seqno DESC LIMIT $2",
        [this.poolAddress, limit],
      );
      return result.rows.map((row) => {
        const value = typeof row.diagnostic === "string" ? JSON.parse(row.diagnostic) as unknown : row.diagnostic;
        return validateReserveDiagnostic(value, this.poolAddress);
      });
    } finally {
      client.release();
    }
  }



  /**
   * Rebuilds missing advisory diagnostics from the currently retained state
   * window. Repeated calls are safe because event writes are idempotent.
   * This cannot recover transitions already removed by state-history retention.
   */
  async reconcileReserveDiagnostics(thresholdBps: number): Promise<{
    transitionsChecked: number;
    inserted: number;
    existing: number;
  }> {
    if (!Number.isSafeInteger(thresholdBps) || thresholdBps < 1 || thresholdBps > 10_000) {
      throw new RangeError("thresholdBps must be an integer from 1 to 10000");
    }
    const states = await this.list();
    let inserted = 0;
    let existing = 0;
    for (let index = 1; index < states.length; index += 1) {
      const diagnostic = diagnoseStonV1ReserveChange({
        previous: states[index - 1]!,
        current: states[index]!,
        maxReserveChangeBps: thresholdBps,
      });
      const result = await this.recordReserveDiagnostic(diagnostic);
      if (result === "inserted") inserted += 1;
      else existing += 1;
    }
    return { transitionsChecked: Math.max(0, states.length - 1), inserted, existing };
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.closePromise = (async () => {
      await this.pending;
      this.closed = true;
    })();
    return this.closePromise;
  }
}
