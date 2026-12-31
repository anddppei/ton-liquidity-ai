import { validateStonV1StateTransition } from "./stonfi-v1-state-sequence.js";
import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";

export interface StonV1ReserveChangeDiagnostic {
  status: "within_threshold" | "threshold_exceeded";
  thresholdBps: number;
  previousSeqno: number;
  currentSeqno: number;
  elapsedMs: number;
  reserve0DeltaRaw: string;
  reserve1DeltaRaw: string;
  /** Floored integer for display; threshold decisions use exact BigInt ratios. */
  reserve0ChangeBps: number;
  /** Floored integer for display; threshold decisions use exact BigInt ratios. */
  reserve1ChangeBps: number;
  /** Diagnostic only: a large change may be a legitimate swap or liquidity event. */
  tradingAction: "none";
}

function absolute(value: bigint): bigint {
  return value < 0n ? -value : value;
}

/**
 * Compares two already verified STON.fi V1 observations using exact atomic
 * arithmetic. The caller supplies the alert threshold; this module never
 * treats a large reserve move as corrupt data or as a trading signal.
 */
export function diagnoseStonV1ReserveChange(input: {
  previous: StonV1VerifiedPoolState;
  current: StonV1VerifiedPoolState;
  maxReserveChangeBps: number;
}): StonV1ReserveChangeDiagnostic {
  if (!Number.isSafeInteger(input.maxReserveChangeBps)
    || input.maxReserveChangeBps < 1 || input.maxReserveChangeBps > 10_000) {
    throw new RangeError("maxReserveChangeBps must be an integer from 1 to 10000");
  }
  const transition = validateStonV1StateTransition(input.previous, input.current);
  const previous0 = BigInt(input.previous.reserve0Raw);
  const previous1 = BigInt(input.previous.reserve1Raw);
  const delta0 = BigInt(transition.reserve0DeltaRaw);
  const delta1 = BigInt(transition.reserve1DeltaRaw);
  const scale = 10_000n;
  const threshold = BigInt(input.maxReserveChangeBps);
  const exceeds0 = absolute(delta0) * scale > previous0 * threshold;
  const exceeds1 = absolute(delta1) * scale > previous1 * threshold;
  return {
    status: exceeds0 || exceeds1 ? "threshold_exceeded" : "within_threshold",
    thresholdBps: input.maxReserveChangeBps,
    previousSeqno: transition.previousSeqno,
    currentSeqno: transition.currentSeqno,
    elapsedMs: transition.elapsedMs,
    reserve0DeltaRaw: transition.reserve0DeltaRaw,
    reserve1DeltaRaw: transition.reserve1DeltaRaw,
    reserve0ChangeBps: Number(absolute(delta0) * scale / previous0),
    reserve1ChangeBps: Number(absolute(delta1) * scale / previous1),
    tradingAction: "none",
  };
}
