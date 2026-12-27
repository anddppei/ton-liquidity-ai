import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";
import type { StonV1StateTransition } from "./stonfi-v1-state-sequence.js";

/**
 * Async persistence boundary for one STON.fi V1 pool's verified observations.
 * Implementations must preserve append order and validate a new state against
 * the latest committed state before making it visible. Reads are asynchronous
 * so remote databases do not need a synchronous cache-shaped API.
 */
export interface StonV1StateRepository {
  append(state: StonV1VerifiedPoolState): Promise<StonV1StateTransition | undefined>;
  latest(): Promise<StonV1VerifiedPoolState | undefined>;
  list(): Promise<StonV1VerifiedPoolState[]>;
  close(): Promise<void>;
}
