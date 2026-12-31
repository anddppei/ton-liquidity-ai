import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";
import { validateStonV1StateSnapshot, validateStonV1StateTransition } from "./stonfi-v1-state-sequence.js";
import type { StonV1StateRepository } from "./stonfi-v1-state-repository.js";

export type StonV1ObservationHealthStatus =
  | "no_data"
  | "fresh_contiguous"
  | "fresh_with_gaps"
  | "stale"
  | "invalid_data"
  | "unavailable";

function strictObservationTime(value: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return undefined;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fraction, , , offsetHourText, offsetMinuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const offsetHour = Number(offsetHourText ?? 0);
  const offsetMinute = Number(offsetMinuteText ?? 0);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59
    || offsetHour > 23 || offsetMinute > 59) return undefined;
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  calendar.setUTCHours(hour, minute, second, Number((fraction ?? "").slice(0, 3).padEnd(3, "0")));
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1
    || calendar.getUTCDate() !== day || calendar.getUTCHours() !== hour
    || calendar.getUTCMinutes() !== minute || calendar.getUTCSeconds() !== second) return undefined;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

function isSafeHttpsSource(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:"
      && Boolean(url.hostname)
      && !url.username
      && !url.password
      && !url.search
      && !url.hash;
  } catch {
    return false;
  }
}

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

  let states: StonV1VerifiedPoolState[];
  try {
    states = await input.repository.list();
  } catch {
    // Storage outages/corruption must not escape the health assessor as an
    // apparently healthy result or leak provider/database error details.
    return {
      historySize: 0,
      maxAgeMs: input.maxAgeMs,
      coverage: "retained_window_only",
      status: "unavailable",
      latestSeqno: null,
      latestObservedAt: null,
      ageMs: null,
      gapsDetected: 0,
      skippedMasterchainBlocks: 0,
    };
  }
  const retainedStates = Array.isArray(states) ? states : [];
  const base = {
    historySize: retainedStates.length,
    maxAgeMs: input.maxAgeMs,
    coverage: "retained_window_only" as const,
  };
  if (!Array.isArray(states)) {
    return {
      ...base,
      status: "invalid_data",
      latestSeqno: null,
      latestObservedAt: null,
      ageMs: null,
      gapsDetected: 0,
      skippedMasterchainBlocks: 0,
    };
  }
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
    let observedAtMs: number | undefined;
    let snapshotInvalid = false;
    try {
      validateStonV1StateSnapshot(state, "health observation");
      if (previous !== undefined) validateStonV1StateTransition(previous, state);
      observedAtMs = strictObservationTime(state.observedAt);
    } catch {
      snapshotInvalid = true;
    }
    if (snapshotInvalid
      || observedAtMs === undefined
      || !Number.isSafeInteger(state.masterchainAnchor?.seqno)
      || state.masterchainAnchor.seqno < 0
      || !state.poolAddress
      || !isSafeHttpsSource(state.source)
      || (previous !== undefined && (
        state.poolAddress !== previous.poolAddress
        || state.dex !== previous.dex
        || state.version !== previous.version
        || state.source !== previous.source
        || observedAtMs <= (strictObservationTime(previous.observedAt) ?? Number.POSITIVE_INFINITY)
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
  const latestTime = strictObservationTime(latest.observedAt)!;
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
