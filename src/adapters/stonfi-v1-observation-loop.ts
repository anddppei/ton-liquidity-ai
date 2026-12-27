import {
  readVerifiedStonV1PoolState,
  type StonV1PoolStateProvider,
} from "./stonfi-v1-pool-state.js";
import type { StonV1StateRepository } from "./stonfi-v1-state-repository.js";
import type { StonV1StateTransition } from "./stonfi-v1-state-sequence.js";

export type StonV1ObservationResult =
  | {
      accepted: true;
      transition: StonV1StateTransition | undefined;
      masterchainSeqno: number;
      observedAt: string;
      sequenceGap: boolean;
      skippedMasterchainBlocks: number;
    }
  | {
      accepted: false;
      stage: "read" | "persist";
      reason: string;
    };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown STON.fi V1 observation failure";
}

/**
 * Performs one read-verify-persist cycle for a single configured STON.fi V1
 * pool. It never turns a provider or repository error into an accepted state.
 *
 * The repository must be scoped to this same pool. A preflight latest() check
 * detects accidental cross-pool wiring; append remains the atomic authority
 * for ordering and transition validation under concurrent calls.
 *
 * This is a one-shot orchestration primitive, not a scheduler, live market-data
 * feed, TON state-proof verifier, or trading authorization. Seqno gaps are
 * accepted by the repository contract but surfaced explicitly to callers.
 */
export async function observeStonV1PoolOnce(input: {
  provider: StonV1PoolStateProvider;
  repository: StonV1StateRepository;
  poolAddress: string;
  expectedToken0Master: string;
  expectedToken1Master: string;
  now?: () => number;
}): Promise<StonV1ObservationResult> {
  let state;
  try {
    state = await readVerifiedStonV1PoolState({
      provider: input.provider,
      poolAddress: input.poolAddress,
      expectedToken0Master: input.expectedToken0Master,
      expectedToken1Master: input.expectedToken1Master,
      ...(input.now ? { now: input.now } : {}),
    });
  } catch (error) {
    return { accepted: false, stage: "read", reason: errorMessage(error) };
  }

  try {
    const latest = await input.repository.latest();
    const normalize = input.provider.normalizeAddress ?? ((address: string) => address);
    if (normalize(state.poolAddress) !== normalize(input.poolAddress)) {
      throw new Error("Verified STON.fi V1 state pool does not match the configured pool");
    }
    if (latest && normalize(latest.poolAddress) !== normalize(state.poolAddress)) {
      throw new Error("STON.fi V1 repository contains a different pool; refusing cross-pool append");
    }

    const transition = await input.repository.append(state);
    const seqnoDelta = transition?.seqnoDelta ?? 1;
    return {
      accepted: true,
      transition,
      masterchainSeqno: state.masterchainAnchor.seqno,
      observedAt: state.observedAt,
      sequenceGap: seqnoDelta > 1,
      skippedMasterchainBlocks: Math.max(0, seqnoDelta - 1),
    };
  } catch (error) {
    return { accepted: false, stage: "persist", reason: errorMessage(error) };
  }
}
