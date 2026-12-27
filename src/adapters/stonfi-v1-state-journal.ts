import { createHash } from "node:crypto";
import { open, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";
import {
  validateStonV1StateSnapshot,
  validateStonV1StateTransition,
  type StonV1StateTransition,
} from "./stonfi-v1-state-sequence.js";
import { StonV1StateHistory } from "./stonfi-v1-state-history.js";

interface JournalRecord {
  version: 1;
  previousHash: string;
  state: StonV1VerifiedPoolState;
  hash: string;
}

export interface StonV1StateJournalOptions {
  historyLimit?: number;
  maxJournalBytes?: number;
}

const GENESIS_HASH = "0".repeat(64);
const DEFAULT_MAX_JOURNAL_BYTES = 64 * 1024 * 1024;

function digest(previousHash: string, state: StonV1VerifiedPoolState): string {
  return createHash("sha256")
    .update(previousHash)
    .update("\n")
    .update(JSON.stringify(state))
    .digest("hex");
}

function isRecord(value: unknown): value is JournalRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record.version === 1
    && typeof record.previousHash === "string"
    && /^[0-9a-f]{64}$/.test(record.previousHash)
    && typeof record.hash === "string"
    && /^[0-9a-f]{64}$/.test(record.hash)
    && !!record.state && typeof record.state === "object" && !Array.isArray(record.state);
}

/**
 * Single-writer, append-only local journal with fsync and a SHA-256 hash chain.
 * The lock is held for the lifetime of the instance. A stale lock after a crash
 * requires operator verification before manual removal. This is not a cloud DB,
 * a cryptographic TON proof, or protection against an attacker rewriting the file.
 */
export class FileStonV1StateJournal {
  private readonly history: StonV1StateHistory;
  private readonly filePath: string;
  private readonly lockPath: string;
  private readonly maxJournalBytes: number;
  private lastHash = GENESIS_HASH;
  private bytes = 0;
  private lockHandle: Awaited<ReturnType<typeof open>> | undefined;
  private pending: Promise<void> = Promise.resolve();
  private closed = false;

  private constructor(filePath: string, options: StonV1StateJournalOptions) {
    this.filePath = resolve(filePath);
    this.lockPath = `${this.filePath}.lock`;
    this.history = new StonV1StateHistory(options.historyLimit ?? 288);
    this.maxJournalBytes = options.maxJournalBytes ?? DEFAULT_MAX_JOURNAL_BYTES;
    if (!Number.isSafeInteger(this.maxJournalBytes) || this.maxJournalBytes < 1) {
      throw new RangeError("maxJournalBytes must be a positive safe integer");
    }
  }

  static async open(
    filePath: string,
    options: StonV1StateJournalOptions = {},
  ): Promise<FileStonV1StateJournal> {
    if (!filePath.trim()) throw new RangeError("journal path must not be empty");
    const journal = new FileStonV1StateJournal(filePath, options);
    await mkdir(dirname(journal.filePath), { recursive: true });
    try {
      journal.lockHandle = await open(journal.lockPath, "wx", 0o600);
      await journal.lockHandle.writeFile(JSON.stringify({
        pid: process.pid,
        openedAt: new Date().toISOString(),
      }));
      await journal.lockHandle.sync();
      await journal.load();
      return journal;
    } catch (error) {
      await journal.releaseLock();
      throw error;
    }
  }

  get size(): number {
    return this.history.size;
  }

  latest(): StonV1VerifiedPoolState | undefined {
    return this.history.latest();
  }

  list(): StonV1VerifiedPoolState[] {
    return this.history.list();
  }

  append(state: StonV1VerifiedPoolState): Promise<StonV1StateTransition | undefined> {
    const operation = this.pending.then(async () => {
      if (this.closed) throw new Error("STON.fi V1 journal is closed");
      const previous = this.history.latest();
      if (previous) validateStonV1StateTransition(previous, state);
      else validateStonV1StateSnapshot(state);
      const stored = JSON.parse(JSON.stringify(state)) as StonV1VerifiedPoolState;
      const nextHash = digest(this.lastHash, stored);
      const record: JournalRecord = {
        version: 1,
        previousHash: this.lastHash,
        state: stored,
        hash: nextHash,
      };
      const line = `${JSON.stringify(record)}\n`;
      const lineBytes = Buffer.byteLength(line, "utf8");
      if (this.bytes + lineBytes > this.maxJournalBytes) {
        throw new Error("STON.fi V1 journal capacity reached; rotate/archive it before accepting more states");
      }
      const handle = await open(this.filePath, "a", 0o600);
      try {
        await handle.writeFile(line, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      const transition = this.history.append(stored);
      this.lastHash = nextHash;
      this.bytes += lineBytes;
      return transition;
    });
    this.pending = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async close(): Promise<void> {
    await this.pending;
    if (this.closed) return;
    this.closed = true;
    await this.releaseLock();
  }

  private async load(): Promise<void> {
    let raw: Buffer;
    try {
      raw = await readFile(this.filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (raw.byteLength > this.maxJournalBytes) {
      throw new Error("STON.fi V1 journal exceeds configured maximum size");
    }
    this.bytes = raw.byteLength;
    if (raw.byteLength === 0) return;
    const text = raw.toString("utf8");
    if (!text.endsWith("\n")) {
      throw new Error("STON.fi V1 journal has a truncated final record; refusing recovery");
    }
    const lines = text.slice(0, -1).split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      if (!line) throw new Error(`STON.fi V1 journal contains an empty record at line ${index + 1}`);
      let parsed: unknown;
      try { parsed = JSON.parse(line); } catch {
        throw new Error(`STON.fi V1 journal contains invalid JSON at line ${index + 1}`);
      }
      if (!isRecord(parsed)) throw new Error(`STON.fi V1 journal record schema is invalid at line ${index + 1}`);
      if (parsed.previousHash !== this.lastHash) {
        throw new Error(`STON.fi V1 journal hash chain is broken at line ${index + 1}`);
      }
      if (digest(parsed.previousHash, parsed.state) !== parsed.hash) {
        throw new Error(`STON.fi V1 journal checksum mismatch at line ${index + 1}`);
      }
      try {
        const previous = this.history.latest();
        if (previous) validateStonV1StateTransition(previous, parsed.state);
        else validateStonV1StateSnapshot(parsed.state);
        this.history.append(parsed.state);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "invalid state";
        throw new Error(`STON.fi V1 journal state rejected at line ${index + 1}: ${reason}`);
      }
      this.lastHash = parsed.hash;
    }
  }

  private async releaseLock(): Promise<void> {
    if (this.lockHandle) {
      await this.lockHandle.close().catch(() => undefined);
      this.lockHandle = undefined;
      await rm(this.lockPath, { force: true });
    }
  }
}
