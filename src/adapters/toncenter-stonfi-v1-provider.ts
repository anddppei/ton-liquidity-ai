import { Address, beginCell, Cell } from "@ton/core";
import type {
  StonV1ExecutionBlock,
  StonV1MasterchainAnchor,
  StonV1PinnedRead,
  StonV1LpMinterData,
  StonV1LpWalletData,
  StonV1LiquidityAmounts,
} from "./stonfi-v1-read-provider.js";
import type { StonV1PoolStateProvider } from "./stonfi-v1-pool-state.js";

type LegacyStackEntry = [string, string];

interface TonCenterBlockId {
  workchain: number;
  shard: string;
  seqno: number;
  root_hash: string;
  file_hash: string;
}

interface TonCenterRunResult {
  exit_code: number;
  stack: LegacyStackEntry[];
  block_id: TonCenterBlockId;
}

interface TonCenterOptions {
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  fetchImpl?: typeof fetch;
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`TON Center ${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

function canonicalHash(value: unknown, name: string): string {
  if (typeof value !== "string") throw new Error(`TON Center ${name} is missing`);
  if (/^[0-9a-fA-F]{64}$/.test(value)) return value.toLowerCase();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    throw new Error(`TON Center ${name} must encode exactly 32 bytes`);
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== value) {
    throw new Error(`TON Center ${name} is not canonical base64`);
  }
  return bytes.toString("hex");
}

function parseBlockId(value: unknown): StonV1ExecutionBlock {
  const block = record(value, "execution block_id");
  if (!Number.isSafeInteger(block.workchain)
    || (block.workchain as number) < -(2 ** 31)
    || (block.workchain as number) > (2 ** 31) - 1
    || typeof block.shard !== "string"
    || !/^(?:0|-?[1-9]\d*)$/.test(block.shard)
    || !Number.isSafeInteger(block.seqno)
    || (block.seqno as number) < 0) {
    throw new Error("TON Center execution block identifier is malformed");
  }
  const shard = BigInt(block.shard);
  if (shard < -(1n << 63n) || shard > (1n << 63n) - 1n) {
    throw new Error("TON Center execution block shard is outside the signed 64-bit range");
  }
  return {
    workchain: block.workchain as number,
    shard: block.shard,
    seqno: block.seqno as number,
    rootHash: canonicalHash(block.root_hash, "execution root_hash"),
    fileHash: canonicalHash(block.file_hash, "execution file_hash"),
  };
}

function parseInteger(value: string, name: string): string {
  if (!/^(?:0x[0-9a-f]+|\d+)$/i.test(value)) {
    throw new Error(`TON Center stack ${name} is not an integer`);
  }
  // TVM integers are signed 257-bit values. Bound text before BigInt parsing.
  const digits = /^0x/i.test(value) ? value.length - 2 : value.length;
  if (digits > 78) throw new Error(`TON Center stack ${name} exceeds the TVM integer range`);
  const parsed = BigInt(value);
  if (parsed < 0n || parsed >= (1n << 256n)) {
    throw new Error(`TON Center stack ${name} exceeds the non-negative TVM integer range`);
  }
  return parsed.toString();
}

function stack(result: TonCenterRunResult, expectedLength: number): LegacyStackEntry[] {
  if (!Array.isArray(result.stack) || result.stack.length !== expectedLength) {
    throw new Error(`TON Center getter returned an unexpected stack length (expected ${expectedLength})`);
  }
  return result.stack;
}

function readNumber(entry: LegacyStackEntry | undefined, name: string): string {
  if (!entry || entry[0] !== "num" || typeof entry[1] !== "string") {
    throw new Error(`TON Center getter stack entry ${name} must be num`);
  }
  return parseInteger(entry[1], name);
}

function readAddress(entry: LegacyStackEntry | undefined, name: string): string {
  if (!entry || entry[0] !== "slice" || typeof entry[1] !== "string") {
    throw new Error(`TON Center getter stack entry ${name} must be slice`);
  }
  const cells = Cell.fromBoc(Buffer.from(entry[1], "base64"));
  if (cells.length !== 1) throw new Error(`TON Center getter stack entry ${name} must contain one BOC cell`);
  const slice = cells[0]!.beginParse();
  const address = slice.loadAddress();
  if (address === null || slice.remainingBits !== 0 || slice.remainingRefs !== 0) {
    throw new Error(`TON Center getter stack entry ${name} is not a single address slice`);
  }
  return address.toRawString();
}

function encodeAddressSlice(value: string): string {
  return beginCell().storeAddress(Address.parse(value)).endCell().toBoc().toString("base64");
}

function executionBlockFromResult(result: TonCenterRunResult): StonV1ExecutionBlock {
  return parseBlockId(result.block_id);
}

/**
 * Read-only TON Center API v2 provider for STON.fi V1. Every getter is sent
 * with the same requested masterchain seqno. TON Center's response block_id
 * is retained separately because it may identify the execution shard block.
 */
export function createTonCenterStonV1ReadProvider(
  options: TonCenterOptions = {},
): StonV1PoolStateProvider {
  const configuredBaseUrl = options.baseUrl ?? "https://toncenter.com/api/v2";
  let url: URL;
  try {
    url = new URL(configuredBaseUrl);
  } catch {
    throw new RangeError("TON Center baseUrl must be a valid absolute HTTPS URL");
  }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password
    || url.search || url.hash) {
    throw new RangeError("TON Center baseUrl must be an HTTPS URL without credentials, query, or fragment");
  }
  // Use the parsed URL, not the unchecked input string: URL parsing canonicalizes
  // dot segments and host syntax before any credential-bearing request is sent.
  const baseUrl = url.toString().replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 10_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) {
    throw new RangeError("timeoutMs must be a safe integer between 100 and 120000");
  }
  if (options.apiKey !== undefined && options.apiKey.trim().length === 0) {
    throw new RangeError("apiKey must not be empty when provided");
  }
  if (options.apiKey !== undefined && /[\u0000-\u001f\u007f]/.test(options.apiKey)) {
    throw new RangeError("apiKey must not contain control characters");
  }
  const maxResponseBytes = options.maxResponseBytes ?? 1_048_576;
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1_024 || maxResponseBytes > 16_777_216) {
    throw new RangeError("maxResponseBytes must be a safe integer between 1024 and 16777216");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const anchors = new Map<number, StonV1MasterchainAnchor>();

  function anchorFor(seqno: number): StonV1MasterchainAnchor {
    const anchor = anchors.get(seqno);
    if (!anchor) throw new Error("TON Center getter requested without a captured masterchain anchor");
    return { ...anchor };
  }

  async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    let rejectTimeout!: (reason: Error) => void;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      rejectTimeout = reject;
    });
    const timeout = setTimeout(() => {
      controller.abort();
      rejectTimeout(new Error(`TON Center ${path} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    try {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (options.apiKey) headers["X-API-Key"] = options.apiKey;
      const response = await Promise.race([fetchImpl(`${baseUrl}/${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: "error",
      }), timeoutPromise]);
      const contentType = response.headers.get("content-type");
      const mediaType = contentType?.split(";", 1)[0]?.trim().toLowerCase();
      if (!mediaType || !(mediaType === "application/json" || /^application\/[a-z0-9!#\$&^_.+~-]+\+json$/.test(mediaType))) {
        await response.body?.cancel();
        throw new Error("TON Center response content-type must be application/json or application/*+json");
      }
      const declaredLength = response.headers.get("content-length");
      if (declaredLength !== null) {
        if (!/^\d+$/.test(declaredLength) || Number(declaredLength) > maxResponseBytes) {
          await response.body?.cancel();
          throw new Error(`TON Center response exceeds the ${maxResponseBytes}-byte limit`);
        }
      }
      if (!response.body) throw new Error("TON Center response body is empty");
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      try {
        while (true) {
          const { done, value } = await Promise.race([reader.read(), timeoutPromise]);
          if (done) break;
          totalBytes += value.byteLength;
          if (totalBytes > maxResponseBytes) {
            await reader.cancel();
            throw new Error(`TON Center response exceeds the ${maxResponseBytes}-byte limit`);
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const bytes = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      let payload: unknown;
      try {
        const jsonText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        payload = JSON.parse(jsonText) as unknown;
      } catch {
        throw new Error("TON Center returned invalid UTF-8 JSON");
      }
      const envelope = record(payload, "response");
      if (!response.ok || envelope.ok !== true) {
        const code = typeof envelope.code === "number" && Number.isSafeInteger(envelope.code)
          ? envelope.code
          : response.status;
        // Upstream error strings may echo request URLs, headers, or credentials.
        // Keep only numeric status metadata; never persist or surface provider text.
        throw new Error(`TON Center ${path} failed (HTTP ${response.status}, code ${code})`);
      }
      return record(envelope.result, `${path} result`);
    } catch (error) {
      if (controller.signal.aborted) throw new Error(`TON Center ${path} timed out after ${timeoutMs}ms`);
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function runGetMethod(
    address: string,
    method: string,
    inputStack: LegacyStackEntry[],
    atMasterchainSeqno: number,
  ): Promise<{ result: TonCenterRunResult; executionBlock: StonV1ExecutionBlock }> {
    if (!Number.isSafeInteger(atMasterchainSeqno) || atMasterchainSeqno < 0) {
      throw new RangeError("atMasterchainSeqno must be a non-negative safe integer");
    }
    const normalizedAddress = Address.parse(address).toRawString();
    const raw = await post("runGetMethod", {
      address: normalizedAddress,
      method,
      stack: inputStack,
      seqno: atMasterchainSeqno,
    });
    if (!Number.isSafeInteger(raw.exit_code) || raw.exit_code !== 0) {
      throw new Error(`TON Center getter ${method} exited with code ${String(raw.exit_code)}`);
    }
    const result = raw as unknown as TonCenterRunResult;
    const executionBlock = executionBlockFromResult(result);
    return { result, executionBlock };
  }

  function pinned<T>(
    value: T,
    anchor: StonV1MasterchainAnchor,
    executionBlock: StonV1ExecutionBlock,
  ): StonV1PinnedRead<T> {
    return { anchor: { ...anchor }, value, executionBlock };
  }

  return {
    source: baseUrl,
    normalizeAddress: (value) => Address.parse(value).toRawString(),
    async getMasterchainAnchor() {
      const raw = await post("getMasterchainInfo", {});
      const last = record(raw.last, "masterchain last block");
      if (!Number.isSafeInteger(last.seqno) || (last.seqno as number) < 0) {
        throw new Error("TON Center masterchain seqno is invalid");
      }
      const anchor = {
        seqno: last.seqno as number,
        rootHash: canonicalHash(last.root_hash, "masterchain root_hash"),
      };
      const existing = anchors.get(anchor.seqno);
      if (existing && existing.rootHash !== anchor.rootHash) {
        throw new Error("TON Center returned conflicting masterchain roots for the same seqno");
      }
      anchors.delete(anchor.seqno);
      anchors.set(anchor.seqno, anchor);
      while (anchors.size > 16) {
        const oldestSeqno = anchors.keys().next().value;
        if (oldestSeqno === undefined) break;
        anchors.delete(oldestSeqno);
      }
      return { ...anchor };
    },
    async getLpWalletAddress(poolAddress, ownerAddress, seqno) {
      const { result, executionBlock } = await runGetMethod(
        poolAddress,
        "get_wallet_address",
        [["slice", encodeAddressSlice(ownerAddress)]],
        seqno,
      );
      const entries = stack(result, 1);
      const value = readAddress(entries[0], "wallet address");
      return pinned(value, anchorFor(seqno), executionBlock);
    },
    async getLpMinterData(poolAddress, seqno) {
      const { result, executionBlock } = await runGetMethod(poolAddress, "get_jetton_data", [], seqno);
      const entries = stack(result, 5);
      const value: StonV1LpMinterData = { totalSupplyRaw: readNumber(entries[0], "total supply") };
      return pinned(value, anchorFor(seqno), executionBlock);
    },
    async getLpWalletData(lpWalletAddress, seqno) {
      const { result, executionBlock } = await runGetMethod(lpWalletAddress, "get_wallet_data", [], seqno);
      const entries = stack(result, 4);
      const value: StonV1LpWalletData = {
        balanceRaw: readNumber(entries[0], "wallet balance"),
        ownerAddress: readAddress(entries[1], "wallet owner"),
        jettonMasterAddress: readAddress(entries[2], "wallet jetton master"),
        walletAddress: Address.parse(lpWalletAddress).toRawString(),
      };
      return pinned(value, anchorFor(seqno), executionBlock);
    },
    async getExpectedLiquidity(poolAddress, lpTokenAmountRaw, seqno) {
      if (typeof lpTokenAmountRaw !== "string"
        || lpTokenAmountRaw.length > 78
        || !/^(0|[1-9]\d*)$/.test(lpTokenAmountRaw)) {
        throw new RangeError("lpTokenAmountRaw must be a bounded non-negative atomic integer string");
      }
      if (BigInt(lpTokenAmountRaw) >= (1n << 256n)) {
        throw new RangeError("lpTokenAmountRaw exceeds the 256-bit raw amount limit");
      }
      const { result, executionBlock } = await runGetMethod(
        poolAddress,
        "get_expected_liquidity",
        [["num", lpTokenAmountRaw]],
        seqno,
      );
      const entries = stack(result, 2);
      const value: StonV1LiquidityAmounts = {
        amount0Raw: readNumber(entries[0], "expected token0 amount"),
        amount1Raw: readNumber(entries[1], "expected token1 amount"),
      };
      return pinned(value, anchorFor(seqno), executionBlock);
    },
    async getPoolData(poolAddress, seqno) {
      const { result, executionBlock } = await runGetMethod(poolAddress, "get_pool_data", [], seqno);
      const entries = stack(result, 10);
      const value = {
        reserve0Raw: readNumber(entries[0], "reserve0"),
        reserve1Raw: readNumber(entries[1], "reserve1"),
        token0WalletAddress: readAddress(entries[2], "token0 wallet"),
        token1WalletAddress: readAddress(entries[3], "token1 wallet"),
        lpFeeRaw: readNumber(entries[4], "LP fee"),
        protocolFeeRaw: readNumber(entries[5], "protocol fee"),
        referralFeeRaw: readNumber(entries[6], "referral fee"),
        protocolFeeAddress: readAddress(entries[7], "protocol fee address"),
        collectedProtocolFee0Raw: readNumber(entries[8], "collected token0 protocol fee"),
        collectedProtocolFee1Raw: readNumber(entries[9], "collected token1 protocol fee"),
      };
      return pinned(value, anchorFor(seqno), executionBlock);
    },
  };
}
