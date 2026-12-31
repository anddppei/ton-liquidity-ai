import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";

export interface StonV1StateTransition {
  status: "accepted";
  poolAddress: string;
  source: string;
  previousSeqno: number;
  currentSeqno: number;
  seqnoDelta: number;
  elapsedMs: number;
  reserve0DeltaRaw: string;
  reserve1DeltaRaw: string;
  token0Master: string;
  token1Master: string;
}

function fail(message: string): never {
  throw new Error(`STON.fi V1 state rejected: ${message}`);
}

function canonicalSource(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { return fail("source must be a valid HTTPS URL"); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password
    || url.search || url.hash) {
    return fail("source must be a credential-free HTTPS URL without query or fragment");
  }
  return url.href;
}

function canonicalHash(value: string, name: string): string {
  if (/^[0-9a-fA-F]{64}$/.test(value)) return value.toLowerCase();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) return fail(`${name} must encode exactly 32 bytes`);
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== value) {
    return fail(`${name} is not canonical base64`);
  }
  return bytes.toString("hex");
}

function validateExecutionBlock(value: unknown, label: string): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(`${label} execution block is not an object`);
  }
  const block = value as Record<string, unknown>;
  if (!Number.isSafeInteger(block.workchain)
    || (block.workchain as number) < -(2 ** 31)
    || (block.workchain as number) > (2 ** 31) - 1) {
    fail(`${label} execution block workchain is invalid`);
  }
  if (typeof block.shard !== "string" || !/^(?:0|-?[1-9]\d*)$/.test(block.shard)) {
    fail(`${label} execution block shard is invalid`);
  }
  const shard = BigInt(block.shard);
  if (shard < -(1n << 63n) || shard > (1n << 63n) - 1n) {
    fail(`${label} execution block shard is outside the signed 64-bit range`);
  }
  if (!Number.isSafeInteger(block.seqno) || (block.seqno as number) < 0) {
    fail(`${label} execution block seqno is invalid`);
  }
  if (typeof block.rootHash !== "string") {
    fail(`${label} execution block root hash is missing`);
  }
  if (typeof block.fileHash !== "string") {
    fail(`${label} execution block file hash is missing`);
  }
  canonicalHash(block.rootHash, `${label} execution block root hash`);
  canonicalHash(block.fileHash, `${label} execution block file hash`);
}

const MAX_RAW_AMOUNT = (1n << 256n) - 1n;

function parseAtomic(value: string, name: string, allowZero: boolean): bigint {
  const pattern = allowZero ? /^(0|[1-9]\d*)$/ : /^[1-9]\d*$/;
  if (typeof value !== "string" || value.length > 78 || !pattern.test(value)) {
    return fail(`${name} must be a bounded ${allowZero ? "non-negative" : "positive"} atomic integer`);
  }
  const parsed = BigInt(value);
  if (parsed > MAX_RAW_AMOUNT) return fail(`${name} exceeds the 256-bit raw amount limit`);
  return parsed;
}

function atomic(value: string, name: string): bigint {
  return parseAtomic(value, name, false);
}

function observationTime(value: string, name: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return fail(`${name} must be a timezone-qualified ISO timestamp`);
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
    || offsetHour > 23 || offsetMinute > 59) {
    return fail(`${name} has an out-of-range date/time component`);
  }
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  calendar.setUTCHours(hour, minute, second, Number((fraction ?? "").slice(0, 3).padEnd(3, "0")));
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1
    || calendar.getUTCDate() !== day || calendar.getUTCHours() !== hour
    || calendar.getUTCMinutes() !== minute || calendar.getUTCSeconds() !== second) {
    return fail(`${name} has an invalid calendar date/time`);
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return fail(`${name} is invalid`);
  return parsed;
}

function nonNegativeAtomic(value: string, name: string): bigint {
  return parseAtomic(value, name, true);
}

/** Validates one wallet-reconciled V1 snapshot, including its raw accounting fields. */
export function validateStonV1StateSnapshot(
  state: StonV1VerifiedPoolState,
  label = "snapshot",
): void {
  if (!state || typeof state !== "object") fail(`${label} is not an object`);
  if (state.dex !== "stonfi" || state.version !== "v1") fail(`${label} is not STON.fi V1`);
  if (typeof state.poolAddress !== "string" || !state.poolAddress.trim()) fail(`${label} pool address is empty`);
  canonicalSource(state.source);
  observationTime(state.observedAt, `${label} observedAt`);
  if (typeof state.protocolFeeAddress !== "string" || !state.protocolFeeAddress.trim()) {
    fail(`${label} protocol fee address is empty`);
  }
  const feeValues = [
    ["lpFeeRaw", state.lpFeeRaw],
    ["protocolFeeRaw", state.protocolFeeRaw],
    ["referralFeeRaw", state.referralFeeRaw],
  ] as const;
  for (const [name, raw] of feeValues) {
    const fee = nonNegativeAtomic(raw, `${label} ${name}`);
    if (fee > 10_000n) fail(`${label} ${name} exceeds the 10,000 fee divider`);
  }
  const expectedLpFeeRate = Number(BigInt(state.lpFeeRaw)) / 10_000;
  if (!Number.isFinite(state.lpFeeRate) || state.lpFeeRate !== expectedLpFeeRate) {
    fail(`${label} lpFeeRate does not match lpFeeRaw`);
  }
  nonNegativeAtomic(state.collectedProtocolFee0Raw, `${label} collectedProtocolFee0Raw`);
  nonNegativeAtomic(state.collectedProtocolFee1Raw, `${label} collectedProtocolFee1Raw`);
  if (!state.token0BalanceReconciliation || !state.token1BalanceReconciliation
    || state.token0BalanceReconciliation.status !== "matched"
    || state.token1BalanceReconciliation.status !== "matched") {
    fail(`${label} token-wallet balances are not reconciled`);
  }
  if (!state.token0WalletAudit || !state.token1WalletAudit) fail(`${label} is missing token-wallet audit data`);
  if (state.token0WalletAddress === state.token1WalletAddress
    || state.token0WalletAudit.jettonMasterAddress === state.token1WalletAudit.jettonMasterAddress) {
    fail(`${label} token wallets and token masters must be distinct`);
  }
  for (const [index, audit, walletAddress, reserveRaw, collectedRaw, reconciliation] of [
    [0, state.token0WalletAudit, state.token0WalletAddress, state.reserve0Raw, state.collectedProtocolFee0Raw, state.token0BalanceReconciliation],
    [1, state.token1WalletAudit, state.token1WalletAddress, state.reserve1Raw, state.collectedProtocolFee1Raw, state.token1BalanceReconciliation],
  ] as const) {
    if (audit.walletAddress !== walletAddress || audit.ownerAddress !== state.poolAddress
      || typeof audit.jettonMasterAddress !== "string" || !audit.jettonMasterAddress.trim()) {
      fail(`${label} token${index} wallet audit identity does not match the pool state`);
    }
    const reserve = atomic(reserveRaw, `${label} reserve${index}Raw`);
    const collected = nonNegativeAtomic(collectedRaw, `${label} token${index} collected protocol fee`);
    const balance = nonNegativeAtomic(audit.balanceRaw, `${label} token${index} wallet balance`);
    const expected = reserve + collected;
    if (balance !== expected || reconciliation.reserveRaw !== reserve.toString()
      || reconciliation.collectedProtocolFeeRaw !== collected.toString()
      || reconciliation.expectedWalletBalanceRaw !== expected.toString()
      || reconciliation.observedWalletBalanceRaw !== balance.toString()) {
      fail(`${label} token${index} wallet balance reconciliation is inconsistent`);
    }
  }
  const anchor = state.masterchainAnchor;
  if (!anchor || !Number.isSafeInteger(anchor.seqno) || anchor.seqno < 0) {
    fail(`${label} masterchain seqno is invalid`);
  }
  canonicalHash(anchor.rootHash, `${label} masterchain root hash`);
  if (state.executionBlock !== undefined) {
    validateExecutionBlock(state.executionBlock, label);
  }
  atomic(state.reserve0Raw, `${label} reserve0Raw`);
  atomic(state.reserve1Raw, `${label} reserve1Raw`);
}

/**
 * Validates a strictly forward sequence for the same pool, source and token order.
 * Seqno gaps are reported, not rejected. This is not a canonical-chain proof.
 */
export function validateStonV1StateTransition(
  previous: StonV1VerifiedPoolState,
  current: StonV1VerifiedPoolState,
): StonV1StateTransition {
  validateStonV1StateSnapshot(previous, "previous");
  validateStonV1StateSnapshot(current, "current");
  if (previous.poolAddress !== current.poolAddress) fail("pool address changed");
  if (canonicalSource(previous.source) !== canonicalSource(current.source)) fail("provider source changed");
  const previousToken0 = previous.token0WalletAudit.jettonMasterAddress;
  const previousToken1 = previous.token1WalletAudit.jettonMasterAddress;
  const currentToken0 = current.token0WalletAudit.jettonMasterAddress;
  const currentToken1 = current.token1WalletAudit.jettonMasterAddress;
  if (previousToken0 !== currentToken0 || previousToken1 !== currentToken1) {
    fail("token master identity or token order changed");
  }
  if (previous.token0WalletAddress !== current.token0WalletAddress
    || previous.token1WalletAddress !== current.token1WalletAddress) {
    fail("token-wallet identity changed");
  }
  const previousSeqno = previous.masterchainAnchor.seqno;
  const currentSeqno = current.masterchainAnchor.seqno;
  const previousRoot = canonicalHash(previous.masterchainAnchor.rootHash, "previous root hash");
  const currentRoot = canonicalHash(current.masterchainAnchor.rootHash, "current root hash");
  if (currentSeqno < previousSeqno) fail("masterchain seqno regressed");
  if (currentSeqno === previousSeqno) {
    if (currentRoot !== previousRoot) fail("conflicting masterchain roots share the same seqno");
    fail("duplicate masterchain snapshot");
  }
  const previousTime = observationTime(previous.observedAt, "previous observedAt");
  const currentTime = observationTime(current.observedAt, "current observedAt");
  if (currentTime <= previousTime) fail("observation timestamp is not strictly increasing");
  return {
    status: "accepted",
    poolAddress: current.poolAddress,
    source: canonicalSource(current.source),
    previousSeqno,
    currentSeqno,
    seqnoDelta: currentSeqno - previousSeqno,
    elapsedMs: currentTime - previousTime,
    reserve0DeltaRaw: (atomic(current.reserve0Raw, "current reserve0Raw")
      - atomic(previous.reserve0Raw, "previous reserve0Raw")).toString(),
    reserve1DeltaRaw: (atomic(current.reserve1Raw, "current reserve1Raw")
      - atomic(previous.reserve1Raw, "previous reserve1Raw")).toString(),
    token0Master: currentToken0,
    token1Master: currentToken1,
  };
}
