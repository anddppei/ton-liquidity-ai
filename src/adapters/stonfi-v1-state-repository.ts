import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";
import type { StonV1StateTransition } from "./stonfi-v1-state-sequence.js";
import type { StonV1ReserveChangeDiagnostic } from "./stonfi-v1-reserve-anomaly.js";

/**
 * Async persistence boundary for one STON.fi V1 pool's verified observations.
 *
 * Contract:
 * - append snapshots caller-owned input at invocation time, then validates the
 *   first snapshot or forward transition from the latest committed state.
 * - rejected writes must not change durable or visible history and must not
 *   poison later accepted writes in the same repository instance.
 * - a successful append is durable before it becomes visible to readers.
 * - concurrent appends are serialized in invocation order for this repository.
 * - latest and list return defensive copies, never mutable storage references.
 * - list is bounded by the implementation's configured retention and returns
 *   retained observations in chronological ascending order (oldest first).
 * - close is idempotent, drains accepted writes, and prevents later appends.
 *
 * Implementations must scope one repository to one pool address. Remote
 * implementations must lock per pool and atomically commit history and head.
 * Reads are asynchronous so remote databases do not need a synchronous cache API.
 */
export interface StonV1StateRepository {
  append(state: StonV1VerifiedPoolState): Promise<StonV1StateTransition | undefined>;
  /** Optional durable, idempotent diagnostic sink; implementations may omit it. */
  recordReserveDiagnostic?(diagnostic: StonV1ReserveChangeDiagnostic): Promise<"inserted" | "existing">;
  listReserveDiagnostics?(limit?: number): Promise<StonV1ReserveChangeDiagnostic[]>;
  reconcileReserveDiagnostics?(thresholdBps: number): Promise<{ transitionsChecked: number; inserted: number; existing: number }>;
  latest(): Promise<StonV1VerifiedPoolState | undefined>;
  list(): Promise<StonV1VerifiedPoolState[]>;
  close(): Promise<void>;
}
