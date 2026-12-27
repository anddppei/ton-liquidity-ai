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

/**
 * Validates that two independently wallet-reconciled STON.fi V1 observations
 * form a strictly forward sequence for the same pool, source and token order.
 *
 * A masterchain seqno gap is reported, not rejected: a pool need not change in
 * every masterchain block. This is a consistency check, not a proof of
 * canonical chain history, provider honesty, or absence of a TON reorg.
 */
export function validateStonV1StateTransition(
  previous: StonV1VerifiedPoolState,
  current: StonV1VerifiedPoolState,
): StonV1StateTransition {
  function fail(message: string): never {
    throw new Error(`STON.fi V1 state transition rejected: ${message}`);
  }
  function canonicalSource(value: string): string {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return fail("source must be a valid HTTPS URL");
    }
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) {
      return fail("source must be a credential-free HTTPS URL");
    }
    return url.href;
  }
  function hash(value: string, name: string): string {
    if (/^[0-9a-fA-F]{64}$/.test(value)) return value.toLowerCase();
    if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) {
      return fail(`${name} must encode exactly 32 bytes`);
    }
    const bytes = Buffer.from(value, "base64");
    if (bytes.length !== 32 || bytes.toString("base64") !== value) {
      return fail(`${name} is not canonical base64`);
    }
    return bytes.toString("hex");
  }
  function atomic(value: string, name: string): bigint {
    if (!/^[1-9]\d*$/.test(value)) return fail(`${name} must be a positive atomic integer`);
    return BigInt(value);
  }
  function observationTime(value: string, name: string): number {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
      return fail(`${name} must be a timezone-qualified ISO timestamp`);
    }
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return fail(`${name} is invalid`);
    return parsed;
  }

  for (const [name, state] of [["previous", previous], ["current", current]] as const) {
    if (state.dex !== "stonfi" || state.version !== "v1") fail(`${name} is not STON.fi V1`);
    if (state.token0BalanceReconciliation?.status !== "matched"
      || state.token1BalanceReconciliation?.status !== "matched") {
      fail(`${name} token-wallet balances are not reconciled`);
    }
    if (!state.token0WalletAudit || !state.token1WalletAudit) {
      fail(`${name} is missing token-wallet audit data`);
    }
    if (state.token0WalletAddress === state.token1WalletAddress
      || state.token0WalletAudit.jettonMasterAddress === state.token1WalletAudit.jettonMasterAddress) {
      fail(`${name} token wallets and token masters must be distinct`);
    }
    for (const [index, audit, walletAddress, reserveRaw, collectedRaw, reconciliation] of [
      [0, state.token0WalletAudit, state.token0WalletAddress, state.reserve0Raw, state.collectedProtocolFee0Raw, state.token0BalanceReconciliation],
      [1, state.token1WalletAudit, state.token1WalletAddress, state.reserve1Raw, state.collectedProtocolFee1Raw, state.token1BalanceReconciliation],
    ] as const) {
      if (audit.walletAddress !== walletAddress || audit.ownerAddress !== state.poolAddress
        || !audit.jettonMasterAddress.trim()) {
        fail(`${name} token${index} wallet audit identity does not match the pool state`);
      }
      const reserve = atomic(reserveRaw, `${name} reserve${index}Raw`);
      if (!/^(0|[1-9]\\d*)$/.test(collectedRaw) || !/^(0|[1-9]\\d*)$/.test(audit.balanceRaw)) {
        fail(`${name} token${index} wallet accounting contains a malformed atomic amount`);
      }
      const collected = BigInt(collectedRaw);
      const balance = BigInt(audit.balanceRaw);
      const expected = reserve + collected;
      if (balance !== expected || reconciliation.reserveRaw !== reserve.toString()
        || reconciliation.collectedProtocolFeeRaw !== collected.toString()
        || reconciliation.expectedWalletBalanceRaw !== expected.toString()
        || reconciliation.observedWalletBalanceRaw !== balance.toString()) {
        fail(`${name} token${index} wallet balance reconciliation is inconsistent`);
      }
    }
    const anchor = state.masterchainAnchor;
    if (!Number.isSafeInteger(anchor.seqno) || anchor.seqno < 0) {
      fail(`${name} masterchain seqno is invalid`);
    }
    hash(anchor.rootHash, `${name} masterchain root hash`);
    atomic(state.reserve0Raw, `${name} reserve0Raw`);
    atomic(state.reserve1Raw, `${name} reserve1Raw`);
  }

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
    fail("pool token-wallet identity changed");
  }

  const previousSeqno = previous.masterchainAnchor.seqno;
  const currentSeqno = current.masterchainAnchor.seqno;
  const previousRoot = hash(previous.masterchainAnchor.rootHash, "previous root hash");
  const currentRoot = hash(current.masterchainAnchor.rootHash, "current root hash");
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
