import {
  readVerifiedStonV1PoolState,
  type StonV1PoolStateProvider,
} from "./stonfi-v1-pool-state.js";
import type { StonV1StateRepository } from "./stonfi-v1-state-repository.js";
import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";
import { diagnoseStonV1ReserveChange, type StonV1ReserveChangeDiagnostic } from "./stonfi-v1-reserve-anomaly.js";
import type { StonV1StateTransition } from "./stonfi-v1-state-sequence.js";

export type StonV1ObservationResult =
  | {
      accepted: true;
      transition: StonV1StateTransition | undefined;
      masterchainSeqno: number;
      observedAt: string;
      sequenceGap: boolean;
      seqnoDelta: number | null;
      skippedMasterchainBlocks: number | null;
      elapsedMs: number | null;
      reserveDiagnostic: StonV1ReserveChangeDiagnostic | null;
      reserveDiagnosticPersistence: "not_requested" | "not_supported" | "persisted" | "failed";
    }
  | {
      accepted: false;
      stage: "read" | "identity" | "persist" | "configuration";
      code: "provider_read_failed" | "pool_identity_mismatch" | "repository_write_failed" | "invalid_reserve_threshold";
    };

/**
 * Performs one read-verify-persist cycle for a single configured STON.fi V1
 * pool. Failure results deliberately expose stable codes rather than provider
 * exception messages, which can contain credential-bearing request URLs.
 *
 * The repository must be scoped to this same pool. Its append implementation
 * remains responsible for first-snapshot and forward-sequence validation.
 * This function is a one-shot orchestration primitive, not a scheduler, live
 * market-data feed, TON state-proof verifier, or trading authorization.
 */
export async function observeStonV1PoolOnce(input: {
  provider: StonV1PoolStateProvider;
  repository: StonV1StateRepository;
  poolAddress: string;
  expectedToken0Master: string;
  expectedToken1Master: string;
  now?: () => number;
  /** Optional explicit diagnostic threshold; omitted means no reserve alert is computed. */
  reserveChangeThresholdBps?: number;
  /** Optional final safety gate immediately before the durable state append. */
  beforeCommit?: () => Promise<void>;
}): Promise<StonV1ObservationResult> {
  if (input.reserveChangeThresholdBps !== undefined
    && (!Number.isSafeInteger(input.reserveChangeThresholdBps)
      || input.reserveChangeThresholdBps < 1 || input.reserveChangeThresholdBps > 10_000)) {
    return { accepted: false, stage: "configuration", code: "invalid_reserve_threshold" };
  }
  let state;
  try {
    state = await readVerifiedStonV1PoolState({
      provider: input.provider,
      poolAddress: input.poolAddress,
      expectedToken0Master: input.expectedToken0Master,
      expectedToken1Master: input.expectedToken1Master,
      ...(input.now ? { now: input.now } : {}),
    });
  } catch {
    return { accepted: false, stage: "read", code: "provider_read_failed" };
  }

  let latest: StonV1VerifiedPoolState | undefined;
  try {
    latest = await input.repository.latest();
    if (latest && latest.poolAddress !== state.poolAddress) {
      return { accepted: false, stage: "identity", code: "pool_identity_mismatch" };
    }
  } catch {
    return { accepted: false, stage: "persist", code: "repository_write_failed" };
  }

  try {
    await input.beforeCommit?.();
    const transition = await input.repository.append(state);
    let reserveDiagnostic: StonV1ReserveChangeDiagnostic | null = null;
    let reserveDiagnosticPersistence: "not_requested" | "not_supported" | "persisted" | "failed" = "not_requested";
    if (transition !== undefined && latest !== undefined
      && latest.masterchainAnchor.seqno === transition.previousSeqno
      && input.reserveChangeThresholdBps !== undefined) {
      try {
        reserveDiagnostic = diagnoseStonV1ReserveChange({
          previous: latest,
          current: state,
          maxReserveChangeBps: input.reserveChangeThresholdBps,
        });
      } catch {
        // Diagnostics are advisory: they must never turn a committed append into a reported write failure.
        reserveDiagnostic = null;
      }
    }
    if (reserveDiagnostic) {
      if (!input.repository.recordReserveDiagnostic) {
        reserveDiagnosticPersistence = "not_supported";
      } else {
        try {
          await input.repository.recordReserveDiagnostic(reserveDiagnostic);
          reserveDiagnosticPersistence = "persisted";
        } catch {
          // State append is already committed; persistence failure is reported separately.
          reserveDiagnosticPersistence = "failed";
        }
      }
    }
    return {
      accepted: true,
      transition,
      masterchainSeqno: state.masterchainAnchor.seqno,
      observedAt: state.observedAt,
      sequenceGap: transition !== undefined && transition.seqnoDelta > 1,
      seqnoDelta: transition?.seqnoDelta ?? null,
      skippedMasterchainBlocks: transition ? Math.max(0, transition.seqnoDelta - 1) : null,
      elapsedMs: transition?.elapsedMs ?? null,
      reserveDiagnostic,
      reserveDiagnosticPersistence,
    };
  } catch {
    return { accepted: false, stage: "persist", code: "repository_write_failed" };
  }
}
