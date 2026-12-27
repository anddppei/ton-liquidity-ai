/**
 * Strict boundary for Jetton metadata supplied by an explicitly trusted
 * registry/resolver. This module does not fetch arbitrary on-chain URIs,
 * decode TEP-64 cells, or cryptographically authenticate metadata.
 */

export interface JettonMetadataCandidate {
  masterAddress: string;
  resolverId: string;
  name: string;
  symbol: string;
  decimals: number;
  observedAt: string;
}

export interface JettonMetadataPolicy {
  expectedMasterAddress: string;
  trustedResolverIds: readonly string[];
  nowMs: number;
  maxAgeMs: number;
}

export interface AssessedJettonMetadata {
  status: "ready";
  masterAddress: string;
  resolverId: string;
  name: string;
  symbol: string;
  decimals: number;
  observedAt: string;
}

/** Accept only timezone-qualified ISO timestamps with a valid calendar date. */
function parseObservedAt(value: string): number {
  if (typeof value !== "string"
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new RangeError("Jetton metadata observedAt must be a timezone-qualified ISO timestamp");
  }
  const datePart = value.slice(0, 10).split("-").map(Number);
  const [year, month, day] = datePart;
  const calendar = new Date(Date.UTC(year!, month! - 1, day!));
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month! - 1
    || calendar.getUTCDate() !== day) {
    throw new RangeError("Jetton metadata observedAt must contain a valid calendar date");
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    throw new RangeError("Jetton metadata observedAt must be a valid timestamp");
  }
  return timestamp;
}

function boundedText(name: string, value: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength
    || value !== value.trim() || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new RangeError(`Jetton metadata ${name} must be trimmed, non-empty text of at most ${maxLength} characters`);
  }
  return value;
}

/**
 * Validates metadata identity, provenance allowlist, shape and freshness.
 * A ready result means "accepted from configured resolver", not trustless
 * on-chain verification. The resolver must independently verify TEP-64 data.
 */
export function assessJettonMetadata(
  candidate: JettonMetadataCandidate,
  policy: JettonMetadataPolicy,
): AssessedJettonMetadata {
  const expectedMaster = boundedText("expected master address", policy.expectedMasterAddress, 256);
  const masterAddress = boundedText("master address", candidate.masterAddress, 256);
  if (masterAddress !== expectedMaster) {
    throw new Error("Jetton metadata master address does not match the expected token master");
  }
  const resolverId = boundedText("resolverId", candidate.resolverId, 128);
  if (!Array.isArray(policy.trustedResolverIds) || !policy.trustedResolverIds.includes(resolverId)) {
    throw new Error("Jetton metadata resolver is not trusted by policy");
  }
  const name = boundedText("name", candidate.name, 128);
  const symbol = boundedText("symbol", candidate.symbol, 32);
  if (!Number.isInteger(candidate.decimals) || candidate.decimals < 0 || candidate.decimals > 30) {
    throw new RangeError("Jetton metadata decimals must be an integer from 0 to 30");
  }
  if (!Number.isFinite(policy.nowMs) || !Number.isSafeInteger(policy.maxAgeMs) || policy.maxAgeMs <= 0) {
    throw new RangeError("Jetton metadata freshness policy is invalid");
  }
  const observedAtMs = parseObservedAt(candidate.observedAt);
  const ageMs = policy.nowMs - observedAtMs;
  if (ageMs < 0 || ageMs > policy.maxAgeMs) {
    throw new Error("Jetton metadata is future-dated or stale");
  }
  return {
    status: "ready",
    masterAddress,
    resolverId,
    name,
    symbol,
    decimals: candidate.decimals,
    observedAt: new Date(observedAtMs).toISOString(),
  };
}

/**
 * Exact base-10 conversion for raw atomic amounts. Never uses Number/float,
 * rounds, or silently truncates precision.
 */
export function jettonAtomicToDecimal(raw: string, decimals: number): string {
  if (!/^(0|[1-9]\d*)$/.test(raw)) {
    throw new RangeError("Jetton atomic amount must be a non-negative integer string");
  }
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 30) {
    throw new RangeError("Jetton decimals must be an integer from 0 to 30");
  }
  const value = BigInt(raw);
  if (value >= (1n << 256n)) {
    throw new RangeError("Jetton atomic amount exceeds the supported 256-bit unsigned range");
  }
  if (decimals === 0) return value.toString();
  const digits = value.toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, -decimals);
  const fraction = digits.slice(-decimals).replace(/0+$/, "");
  return fraction.length === 0 ? whole : `${whole}.${fraction}`;
}
