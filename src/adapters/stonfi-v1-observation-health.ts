import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";
import type { StonV1StateRepository } from "./stonfi-v1-state-repository.js";

export type StonV1ObservationHealthStatus =
  | "no_data"
  | "fresh_contiguous"
  | "fresh_with_gaps"
  | "stale"
  | "invalid_data";

export interface StonV1ObservationHealth {
  status: StonV1ObservationHealthStatus;
  historySize: number;
  latestSeqno: number | null;
  latestObservedAt: string | null;
  ageMs: number | null;
  maxAgeMs: number;
  gapsDetected: number;
  skippedMasterchainBlocks: number;
  /** list() is retention-bounded; this report never claims lifetime completeness. */
  coverage: "retained_window_only";
}

/**
 * Classifies the repository's retained observation window for monitoring.
 * It checks chronology and age, but does not infer missing shard blocks,
 * prove TON finality, or authorize trading. The repository list contract
 * supplies oldest-first defensive copies.
 */
export async function assessStonV1ObservationHealth(input: {
  repository: StonV1StateRepository;
  nowMs: number;
  maxAgeMs: number;
}): Promise<StonV1ObservationHealth> {
  if (!Number.isFinite(input.nowMs)) {
    throw new RangeError("nowMs must be finite");
  }
  if (!Number.isSafeInteger(input.maxAgeMs) || input.maxAgeMs < 1) {
    throw new RangeError("maxAgeMs must be a positive safe integer");
  }

  const states = await input.repository.list();
  const base = {
    historySize: states.length,
    maxAgeMs: input.maxAgeMs,
    coverage: "retained_window_only" as const,
  };
  if (states.length === 0) {
    return {
      ...base,
      status: "no_data",
      latestSeqno: null,
      latestObservedAt: null,
      ageMs: null,
      gapsDetected: 0,
      skippedMasterchainBlocks: 0,
    };
  }

  let gapsDetected = 0;
  let skippedMasterchainBlocks = 0;
  let previous: StonV1VerifiedPoolState | undefined;
  for (const state of states) {
    const observedAtMs = Date.parse(state.observedAt);
    if (!Number.isFinite(observedAtMs)
      || !Number.isSafeInteger(state.masterchainAnchor?.seqno)
      || state.masterchainAnchor.seqno < 0
      || (previous !== undefined && (
        state.poolAddress !== previous.poolAddress
        || observedAtMs <= Date.parse(previous.observedAt)
        || state.masterchainAnchor.seqno <= previous.masterchainAnchor.seqno
      ))) {
      return {
        ...base,
        status: "invalid_data",
        latestSeqno: null,
        latestObservedAt: null,
        ageMs: null,
        gapsDetected,
        skippedMasterchainBlocks,
      };
    }
    if (previous) {
      const delta = state.masterchainAnchor.seqno - previous.masterchainAnchor.seqno;
      if (delta > 1) {
        gapsDetected += 1;
        skippedMasterchainBlocks += delta - 1;
      }
    }
    previous = state;
  }

  const latest = states[states.length - 1]!;
  const latestTime = Date.parse(latest.observedAt);
  const ageMs = input.nowMs - latestTime;
  if (ageMs < 0) {
    return {
      ...base,
      status: "invalid_data",
      latestSeqno: latest.masterchainAnchor.seqno,
      latestObservedAt: latest.observedAt,
      ageMs,
      gapsDetected,
      skippedMasterchainBlocks,
    };
  }
  return {
    ...base,
    status: ageMs > input.maxAgeMs
      ? "stale"
      : gapsDetected > 0
        ? "fresh_with_gaps"
        : "fresh_contiguous",
    latestSeqno: latest.masterchainAnchor.seqno,
    latestObservedAt: latest.observedAt,
    ageMs,
    gapsDetected,
    skippedMasterchainBlocks,
  };
}
