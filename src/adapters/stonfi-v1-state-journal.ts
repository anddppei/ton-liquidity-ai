import { createHash, randomUUID } from "node:crypto";
import { open, mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { TextDecoder } from "node:util";
import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";
import {
  validateStonV1StateSnapshot,
  validateStonV1StateTransition,
  type StonV1StateTransition,
} from "./stonfi-v1-state-sequence.js";
import { StonV1StateHistory } from "./stonfi-v1-state-history.js";
import type { StonV1StateRepository } from "./stonfi-v1-state-repository.js";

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

export interface StonV1StateJournalDiagnostics {
  status: "open" | "closing" | "closed" | "faulted";
  historySize: number;
  journalBytes: number;
  maxJournalBytes: number;
  remainingJournalBytes: number;
  latestSeqno: number | null;
}

const GENESIS_HASH = "0".repeat(64);
const DEFAULT_MAX_JOURNAL_BYTES = 64 * 1024 * 1024;

function cloneState(state: StonV1VerifiedPoolState): StonV1VerifiedPoolState {
  return JSON.parse(JSON.stringify(state)) as StonV1VerifiedPoolState;
}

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
export class FileStonV1StateJournal implements StonV1StateRepository {
  private readonly history: StonV1StateHistory;
  private readonly filePath: string;
  private readonly lockPath: string;
  private readonly maxJournalBytes: number;
  private lastHash = GENESIS_HASH;
  private bytes = 0;
  private lockHandle: Awaited<ReturnType<typeof open>> | undefined;
  private pending: Promise<void> = Promise.resolve();
  private closed = false;
  private closing = false;
  private faulted = false;
  private closePromise: Promise<void> | undefined;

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
    if (typeof filePath !== "string" || !filePath.trim()) {
      throw new RangeError("journal path must not be empty");
    }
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

  /** Non-sensitive operational counters; does not expose paths, URLs, or state payloads. */
  get diagnostics(): StonV1StateJournalDiagnostics {
    const latest = this.history.latest();
    const status = this.faulted
      ? "faulted"
      : this.closed
        ? "closed"
        : this.closing
          ? "closing"
          : "open";
    return {
      status,
      historySize: this.history.size,
      journalBytes: this.bytes,
      maxJournalBytes: this.maxJournalBytes,
      remainingJournalBytes: Math.max(0, this.maxJournalBytes - this.bytes),
      latestSeqno: latest?.masterchainAnchor.seqno ?? null,
    };
  }

  async latest(): Promise<StonV1VerifiedPoolState | undefined> {
    return this.history.latest();
  }

  async list(): Promise<StonV1VerifiedPoolState[]> {
    return this.history.list();
  }

  append(state: StonV1VerifiedPoolState): Promise<StonV1StateTransition | undefined> {
    if (this.closing || this.closed) {
      return Promise.reject(new Error("STON.fi V1 journal is closing or closed"));
    }
    if (this.faulted) {
      return Promise.reject(new Error("STON.fi V1 journal is faulted; reopen and verify it before writing"));
    }

    // Snapshot caller-owned input before queueing so mutation after append() cannot
    // change the state that is validated, hashed, or eventually persisted.
    let stableState: StonV1VerifiedPoolState;
    try {
      stableState = cloneState(state);
    } catch {
      return Promise.reject(new TypeError("STON.fi V1 state must be JSON-serializable"));
    }

    const operation = this.pending.then(async () => {
      if (this.closed) throw new Error("STON.fi V1 journal is closed");
      if (this.faulted) throw new Error("STON.fi V1 journal is faulted; reopen and verify it before writing");
      const previous = this.history.latest();
      if (previous) validateStonV1StateTransition(previous, stableState);
      else validateStonV1StateSnapshot(stableState);

      const nextHash = digest(this.lastHash, stableState);
      const record: JournalRecord = {
        version: 1,
        previousHash: this.lastHash,
        state: stableState,
        hash: nextHash,
      };
      const line = `${JSON.stringify(record)}\n`;
      const lineBytes = Buffer.byteLength(line, "utf8");
      if (this.bytes + lineBytes > this.maxJournalBytes) {
        throw new Error("STON.fi V1 journal capacity reached; rotate/archive it before accepting more states");
      }

      let handle: Awaited<ReturnType<typeof open>> | undefined;
      try {
        handle = await open(this.filePath, "a", 0o600);
        await handle.writeFile(line, "utf8");
        await handle.sync();
        await handle.close();
        handle = undefined;
      } catch (error) {
        this.faulted = true;
        if (handle) await handle.close().catch(() => undefined);
        throw new Error("STON.fi V1 journal write/sync failed; instance is faulted and must be reopened for recovery", {
          cause: error,
        });
      }

      // Mutation follows durable append only. The same validated state is passed
      // to history; this step cannot observe caller-side changes.
      const transition = this.history.append(stableState);
      this.lastHash = nextHash;
      this.bytes += lineBytes;
      return transition;
    });
    this.pending = operation.then(() => undefined, () => undefined);
    return operation;
  }

  /**
   * Atomically compacts the journal to its currently retained, validated window.
   * The replacement is fully written and fsynced before rename; the parent
   * directory is fsynced before in-memory chain metadata is advanced. A failure
   * during/after replacement faults this instance so recovery must replay disk.
   *
   * Compaction intentionally starts a new hash-chain genesis at the oldest
   * retained state. It preserves current bounded history, not pruned history.
   */
  compact(): Promise<{ recordsWritten: number; bytesWritten: number }> {
    if (this.closing || this.closed) {
      return Promise.reject(new Error("STON.fi V1 journal is closing or closed"));
    }
    if (this.faulted) {
      return Promise.reject(new Error("STON.fi V1 journal is faulted; reopen and verify it before compacting"));
    }

    const operation = this.pending.then(async () => {
      if (this.closed || this.closing) throw new Error("STON.fi V1 journal is closing or closed");
      if (this.faulted) throw new Error("STON.fi V1 journal is faulted; reopen and verify it before compacting");

      const retained = this.history.list();
      let previousHash = GENESIS_HASH;
      const lines: string[] = [];
      for (const state of retained) {
        const previous = lines.length > 0 ? retained[lines.length - 1] : undefined;
        if (previous) validateStonV1StateTransition(previous, state);
        else validateStonV1StateSnapshot(state);
        const hash = digest(previousHash, state);
        lines.push(JSON.stringify({ version: 1, previousHash, state, hash } satisfies JournalRecord));
        previousHash = hash;
      }
      const payload = lines.length > 0 ? `${lines.join("\n")}\n` : "";
      const nextBytes = Buffer.byteLength(payload, "utf8");
      if (nextBytes > this.maxJournalBytes) {
        throw new Error("STON.fi V1 compacted journal exceeds configured maximum size");
      }

      const temporaryPath = `${this.filePath}.compact-${process.pid}-${randomUUID()}`;
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      let replaced = false;
      try {
        handle = await open(temporaryPath, "wx", 0o600);
        await handle.writeFile(payload, "utf8");
        await handle.sync();
        await handle.close();
        handle = undefined;
        await rename(temporaryPath, this.filePath);
        replaced = true;
        const directoryHandle = await open(dirname(this.filePath), "r");
        try {
          await directoryHandle.sync();
        } finally {
          await directoryHandle.close();
        }
        this.lastHash = previousHash;
        this.bytes = nextBytes;
        return { recordsWritten: retained.length, bytesWritten: nextBytes };
      } catch (error) {
        if (handle) await handle.close().catch(() => undefined);
        await rm(temporaryPath, { force: true }).catch(() => undefined);
        if (replaced) this.faulted = true;
        throw new Error(
          replaced
            ? "STON.fi V1 journal compaction durability is uncertain; instance is faulted and must be reopened"
            : "STON.fi V1 journal compaction failed before replacement; original journal remains authoritative",
          { cause: error },
        );
      }
    });
    this.pending = operation.then(() => undefined, () => undefined);
    return operation;
  }

  /**
   * Atomically compacts the append-only file to the currently retained,
   * already-validated history window. A fresh hash chain is written to a
   * same-directory temporary file, fsynced, atomically renamed, then the
   * directory entry is fsynced. Any uncertain filesystem failure faults this
   * instance; reopen and verify before further writes.
   */
  compact(): Promise<void> {
    if (this.closing || this.closed) {
      return Promise.reject(new Error("STON.fi V1 journal is closing or closed"));
    }
    if (this.faulted) {
      return Promise.reject(new Error("STON.fi V1 journal is faulted; reopen and verify it before compacting"));
    }

    const operation = this.pending.then(async () => {
      if (this.closing || this.closed) throw new Error("STON.fi V1 journal is closing or closed");
      if (this.faulted) throw new Error("STON.fi V1 journal is faulted; reopen and verify it before compacting");

      const retained = this.history.list();
      let previousHash = GENESIS_HASH;
      const lines: string[] = [];
      for (const state of retained) {
        const hash = digest(previousHash, state);
        const record: JournalRecord = { version: 1, previousHash, state, hash };
        lines.push(JSON.stringify(record));
        previousHash = hash;
      }
      const content = lines.length > 0 ? `${lines.join("\\n")}\\n` : "";
      const nextBytes = Buffer.byteLength(content, "utf8");
      if (nextBytes > this.maxJournalBytes) {
        throw new Error("Retained STON.fi V1 history exceeds configured journal capacity");
      }

      const temporaryPath = `${this.filePath}.compact-${process.pid}-${randomUUID()}`;
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      let renamed = false;
      try {
        handle = await open(temporaryPath, "wx", 0o600);
        await handle.writeFile(content, "utf8");
        await handle.sync();
        await handle.close();
        handle = undefined;
        await rename(temporaryPath, this.filePath);
        renamed = true;

        // Persist the directory entry update on POSIX filesystems. On platforms
        // that cannot open directories for fsync, treat durability as uncertain.
        const directory = await open(dirname(this.filePath), "r");
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }

        this.lastHash = previousHash;
        this.bytes = nextBytes;
      } catch (error) {
        this.faulted = true;
        if (handle) await handle.close().catch(() => undefined);
        if (!renamed) await rm(temporaryPath, { force: true }).catch(() => undefined);
        throw new Error("STON.fi V1 journal compaction failed; instance is faulted and must be reopened for recovery", {
          cause: error,
        });
      }
    });
    this.pending = operation.then(() => undefined, () => undefined);
    return operation;
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.closePromise = (async () => {
      await this.pending;
      this.closed = true;
      await this.releaseLock();
    })();
    return this.closePromise;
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

    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    } catch {
      throw new Error("STON.fi V1 journal contains invalid UTF-8; refusing recovery");
    }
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
