import {
  readVerifiedStonV1PoolState,
  type StonV1PoolStateProvider,
  type StonV1VerifiedPoolState,
} from "./stonfi-v1-pool-state.js";
import type { StonV1StateRepository } from "./stonfi-v1-state-repository.js";
import type { StonV1StateTransition } from "./stonfi-v1-state-sequence.js";

export interface CollectAndPersistStonV1PoolStateInput {
  provider: StonV1PoolStateProvider;
  poolAddress: string;
  expectedToken0Master: string;
  expectedToken1Master: string;
  repository: StonV1StateRepository;
  /** Optional deterministic clock for tests; defaults to Date.now(). */
  now?: () => number;
}

export interface CollectAndPersistStonV1PoolStateResult {
  state: StonV1VerifiedPoolState;
  /** Undefined only for the first accepted snapshot in an empty repository. */
  transition: StonV1StateTransition | undefined;
}

/**
 * One-shot read/verify/persist boundary for STON.fi V1.
 *
 * It reads the pool and both token wallets at one pinned masterchain anchor,
 * validates wallet ownership/master identity and reserve accounting, then
 * appends the verified observation to the supplied repository. Persistence
 * errors propagate. This function does not schedule polling, retry providers,
 * value the pool in USD, or create a trading signal.
 */
export async function collectAndPersistStonV1PoolState(
  input: CollectAndPersistStonV1PoolStateInput,
): Promise<CollectAndPersistStonV1PoolStateResult> {
  const state = await readVerifiedStonV1PoolState({
    provider: input.provider,
    poolAddress: input.poolAddress,
    expectedToken0Master: input.expectedToken0Master,
    expectedToken1Master: input.expectedToken1Master,
    ...(input.now ? { now: input.now } : {}),
  });

  const latest = await input.repository.latest();
  if (latest && latest.poolAddress !== state.poolAddress) {
    throw new Error("STON.fi V1 repository is already bound to a different pool");
  }

  const transition = await input.repository.append(state);
  return { state, transition };
}
