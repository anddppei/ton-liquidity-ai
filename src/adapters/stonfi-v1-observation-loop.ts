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
 * The repository must be scoped to this same pool. The latest committed state is checked before append to catch accidental cross-pool wiring. Its append implementation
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
    if (latest && latest.poolAddress !== state.poolAddress) {
      return {
        accepted: false,
        stage: "persist",
        reason: "Repository already contains observations for a different pool address",
      };
    }
    const transition = await input.repository.append(state);
    return {
      accepted: true,
      transition,
      masterchainSeqno: state.masterchainAnchor.seqno,
      observedAt: state.observedAt,
    };
  } catch (error) {
    return { accepted: false, stage: "persist", reason: errorMessage(error) };
  }
}
