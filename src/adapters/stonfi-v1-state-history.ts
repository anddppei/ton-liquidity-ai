import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";
import {
  validateStonV1StateSnapshot,
  validateStonV1StateTransition,
  type StonV1StateTransition,
} from "./stonfi-v1-state-sequence.js";

function cloneState(state: StonV1VerifiedPoolState): StonV1VerifiedPoolState {
  return {
    ...state,
    masterchainAnchor: { ...state.masterchainAnchor },
    ...(state.executionBlock ? { executionBlock: { ...state.executionBlock } } : {}),
    token0WalletAudit: {
      ...state.token0WalletAudit,
      ...(state.token0WalletAudit.executionBlock
        ? { executionBlock: { ...state.token0WalletAudit.executionBlock } } : {}),
    },
    token1WalletAudit: {
      ...state.token1WalletAudit,
      ...(state.token1WalletAudit.executionBlock
        ? { executionBlock: { ...state.token1WalletAudit.executionBlock } } : {}),
    },
    token0BalanceReconciliation: { ...state.token0BalanceReconciliation },
    token1BalanceReconciliation: { ...state.token1BalanceReconciliation },
  };
}

/**
 * Bounded, process-local history for verified STON.fi V1 observations.
 * Each append is validated against the latest retained state before mutation.
 * This is not durable storage and is not a cryptographic chain verifier.
 */
export class StonV1StateHistory {
  private readonly states: StonV1VerifiedPoolState[] = [];

  constructor(private readonly maxEntries = 288) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError("maxEntries must be a positive safe integer");
    }
  }

  get size(): number {
    return this.states.length;
  }

  latest(): StonV1VerifiedPoolState | undefined {
    const state = this.states.at(-1);
    return state ? cloneState(state) : undefined;
  }

  list(): StonV1VerifiedPoolState[] {
    return this.states.map(cloneState);
  }

  append(state: StonV1VerifiedPoolState): StonV1StateTransition | undefined {
    const previous = this.states.at(-1);
    const transition = previous
      ? validateStonV1StateTransition(previous, state)
      : (validateStonV1StateSnapshot(state), undefined);
    const stored = cloneState(state);
    this.states.push(stored);
    if (this.states.length > this.maxEntries) this.states.shift();
    return transition;
  }
}
