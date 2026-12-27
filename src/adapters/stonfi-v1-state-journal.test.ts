import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStonV1StateJournal } from "./stonfi-v1-state-journal.js";
import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";

function state(seqno: number, second: number, rootByte: string): StonV1VerifiedPoolState {
  return {
    dex: "stonfi", version: "v1", poolAddress: "pool-address",
    observedAt: `2026-12-27T13:00:${String(second).padStart(2, "0")}.000Z`,
    source: "https://toncenter.com/api/v2",
    masterchainAnchor: { seqno, rootHash: rootByte.repeat(64) },
    reserve0Raw: "1000", reserve1Raw: "2000",
    token0WalletAddress: "wallet-0", token1WalletAddress: "wallet-1",
    lpFeeRaw: "20", protocolFeeRaw: "5", referralFeeRaw: "3", lpFeeRate: 0.002,
    protocolFeeAddress: "protocol-wallet",
    collectedProtocolFee0Raw: "0", collectedProtocolFee1Raw: "0",
    token0WalletAudit: {
      walletAddress: "wallet-0", ownerAddress: "pool-address",
      jettonMasterAddress: "master-0", balanceRaw: "1000",
    },
    token1WalletAudit: {
      walletAddress: "wallet-1", ownerAddress: "pool-address",
      jettonMasterAddress: "master-1", balanceRaw: "2000",
    },
    token0BalanceReconciliation: {
      status: "matched", reserveRaw: "1000", collectedProtocolFeeRaw: "0",
      expectedWalletBalanceRaw: "1000", observedWalletBalanceRaw: "1000",
    },
    token1BalanceReconciliation: {
      status: "matched", reserveRaw: "2000", collectedProtocolFeeRaw: "0",
      expectedWalletBalanceRaw: "2000", observedWalletBalanceRaw: "2000",
    },
  };
}

async function fixture(t: { after(fn: () => void | Promise<void>): void }) {
  const directory = await mkdtemp(join(tmpdir(), "ston-v1-journal-"));
  const path = join(directory, "history.jsonl");
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, path };
}

test("persists, fsyncs and restores validated history after restart", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path, { historyLimit: 2 });
  await journal.append(state(100, 0, "a"));
  await journal.append(state(101, 1, "b"));
  await journal.append(state(102, 2, "c"));
  assert.equal(journal.size, 2);
  assert.equal((await journal.latest())?.masterchainAnchor.seqno, 102);
  await journal.close();

  const restored = await FileStonV1StateJournal.open(path, { historyLimit: 2 });
  assert.equal(restored.size, 2);
  assert.deepEqual((await restored.list()).map((entry) => entry.masterchainAnchor.seqno), [101, 102]);
  await restored.close();
});

test("latest and list return defensive copies including nested audit data", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path);
  await journal.append(state(100, 0, "a"));

  const latest = await journal.latest();
  assert.ok(latest);
  latest.masterchainAnchor.seqno = 999;
  latest.token0WalletAudit.balanceRaw = "999999";

  const listed = await journal.list();
  listed[0]!.masterchainAnchor.rootHash = "tampered";
  listed[0]!.token1BalanceReconciliation.observedWalletBalanceRaw = "1";

  const reread = await journal.latest();
  assert.equal(reread?.masterchainAnchor.seqno, 100);
  assert.equal(reread?.token0WalletAudit.balanceRaw, "1000");
  assert.equal(reread?.masterchainAnchor.rootHash, "a".repeat(64));
  assert.equal(reread?.token1BalanceReconciliation.observedWalletBalanceRaw, "2000");
  await journal.close();
});

test("rejects a modified record when its hash-chain checksum no longer matches", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path);
  await journal.append(state(100, 0, "a"));
  await journal.close();
  const raw = await readFile(path, "utf8");
  const changed = raw.replace('"reserve0Raw":"1000"', '"reserve0Raw":"1001"');
  assert.notEqual(changed, raw);
  await writeFile(path, changed);
  await assert.rejects(FileStonV1StateJournal.open(path), /checksum mismatch/);
});

test("fails closed on a truncated final record", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path);
  await journal.append(state(100, 0, "a"));
  await journal.close();
  await writeFile(path, (await readFile(path, "utf8")).trimEnd());
  await assert.rejects(FileStonV1StateJournal.open(path), /truncated final record/);
});

test("rejected append leaves both durable bytes and in-memory history unchanged", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path);
  await journal.append(state(100, 0, "a"));
  const before = await readFile(path, "utf8");
  await assert.rejects(journal.append(state(100, 1, "a")), /duplicate masterchain snapshot/);
  assert.equal(await readFile(path, "utf8"), before);
  assert.equal(journal.size, 1);
  await journal.close();
});

test("a rejected queued append does not poison later valid writes", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path);
  await journal.append(state(100, 0, "a"));

  const rejected = journal.append(state(100, 1, "a"));
  const accepted = journal.append(state(101, 1, "b"));
  await assert.rejects(rejected, /duplicate masterchain snapshot/);
  const transition = await accepted;

  assert.equal(transition?.previousSeqno, 100);
  assert.equal(transition?.currentSeqno, 101);
  assert.equal((await journal.latest())?.masterchainAnchor.seqno, 101);
  await journal.close();
});

test("serializes concurrent appends in call order", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path);
  const results = await Promise.all([
    journal.append(state(100, 0, "a")),
    journal.append(state(101, 1, "b")),
    journal.append(state(102, 2, "c")),
  ]);
  assert.equal(results[0], undefined);
  assert.equal(results[1]?.seqnoDelta, 1);
  assert.equal(results[2]?.seqnoDelta, 1);
  assert.equal((await journal.latest())?.masterchainAnchor.seqno, 102);
  await journal.close();
});

test("enforces a single writer lock and releases it on close", async (t) => {
  const { path } = await fixture(t);
  const first = await FileStonV1StateJournal.open(path);
  await assert.rejects(FileStonV1StateJournal.open(path), (error: unknown) =>
    (error as NodeJS.ErrnoException).code === "EEXIST");
  await first.close();
  const second = await FileStonV1StateJournal.open(path);
  await second.close();
});

test("rejects invalid limits and journal capacity without mutating state", async (t) => {
  const { path } = await fixture(t);
  await assert.rejects(FileStonV1StateJournal.open(path, { maxJournalBytes: 0 }), /positive safe integer/);
  const journal = await FileStonV1StateJournal.open(path, { maxJournalBytes: 20 });
  await assert.rejects(journal.append(state(100, 0, "a")), /capacity reached/);
  assert.equal(journal.size, 0);
  await journal.close();
});

test("snapshots caller input before the queued append can observe later mutation", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path);
  const input = state(100, 0, "a");
  const pending = journal.append(input);
  input.reserve0Raw = "9999";
  await pending;
  assert.equal((await journal.latest())?.reserve0Raw, "1000");
  await journal.close();
});

test("close rejects new appends while draining operations already accepted", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path);
  const accepted = journal.append(state(100, 0, "a"));
  const closing = journal.close();
  assert.equal(journal.close(), closing, "repeated close calls must share one shutdown operation");
  await assert.rejects(journal.append(state(101, 1, "b")), /closing or closed/);
  await accepted;
  await closing;
  assert.equal(journal.size, 1);
  await assert.rejects(journal.append(state(101, 1, "b")), /closing or closed/);
});

test("write failure faults the instance and prevents further mutation", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path);
  await journal.append(state(100, 0, "a"));
  await rm(path);
  const { mkdir } = await import("node:fs/promises");
  await mkdir(path);
  await assert.rejects(journal.append(state(101, 1, "b")), /write\/sync failed/);
  await assert.rejects(journal.append(state(102, 2, "c")), /journal is faulted/);
  assert.equal(journal.size, 1);
  await journal.close();
});

test("rejects invalid UTF-8 rather than decoding replacement characters", async (t) => {
  const { path } = await fixture(t);
  await writeFile(path, Buffer.from([0xff, 0xfe, 0xfd]));
  await assert.rejects(FileStonV1StateJournal.open(path), /invalid UTF-8/);
});

test("failed recovery releases the writer lock so a repaired journal can reopen", async (t) => {
  const { path } = await fixture(t);
  await writeFile(path, Buffer.from([0xff, 0xfe, 0xfd]));
  await assert.rejects(FileStonV1StateJournal.open(path), /invalid UTF-8/);

  // A failed startup must not strand the exclusive lock.
  await writeFile(path, "");
  const recovered = await FileStonV1StateJournal.open(path);
  await recovered.append(state(100, 0, "a"));
  assert.equal((await recovered.latest())?.masterchainAnchor.seqno, 100);
  await recovered.close();
});



test("reports non-sensitive journal health and capacity before and after recovery", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path, { maxJournalBytes: 10_000 });
  assert.deepEqual(journal.diagnostics, {
    status: "open",
    historySize: 0,
    journalBytes: 0,
    maxJournalBytes: 10_000,
    remainingJournalBytes: 10_000,
    latestSeqno: null,
  });

  await journal.append(state(100, 0, "a"));
  const afterAppend = journal.diagnostics;
  assert.equal(afterAppend.status, "open");
  assert.equal(afterAppend.historySize, 1);
  assert.equal(afterAppend.latestSeqno, 100);
  assert.ok(afterAppend.journalBytes > 0);
  assert.equal(afterAppend.remainingJournalBytes, 10_000 - afterAppend.journalBytes);
  assert.equal("filePath" in afterAppend, false);
  assert.equal("source" in afterAppend, false);

  await journal.close();
  assert.equal(journal.diagnostics.status, "closed");

  const recovered = await FileStonV1StateJournal.open(path, { maxJournalBytes: 10_000 });
  assert.equal(recovered.diagnostics.status, "open");
  assert.equal(recovered.diagnostics.latestSeqno, 100);
  assert.equal(recovered.diagnostics.historySize, 1);
  assert.equal(recovered.diagnostics.journalBytes, afterAppend.journalBytes);
  await recovered.close();
});


test("atomically compacts to the retained window and reopens with a valid new hash chain", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path, { historyLimit: 2 });
  await journal.append(state(100, 0, "a"));
  await journal.append(state(101, 1, "b"));
  await journal.append(state(102, 2, "c"));
  const beforeBytes = journal.diagnostics.journalBytes;

  const compacted = await journal.compact();
  assert.equal(compacted.recordsWritten, 2);
  assert.equal(compacted.bytesWritten, journal.diagnostics.journalBytes);
  assert.ok(compacted.bytesWritten < beforeBytes);
  assert.deepEqual((await journal.list()).map((entry) => entry.masterchainAnchor.seqno), [101, 102]);
  await journal.close();

  const reopened = await FileStonV1StateJournal.open(path, { historyLimit: 2 });
  assert.deepEqual((await reopened.list()).map((entry) => entry.masterchainAnchor.seqno), [101, 102]);
  await reopened.append(state(103, 3, "d"));
  assert.equal((await reopened.latest())?.masterchainAnchor.seqno, 103);
  await reopened.close();
});

test("serializes compaction with appends accepted before and after it", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path, { historyLimit: 3 });
  const first = journal.append(state(100, 0, "a"));
  const compact = journal.compact();
  const second = journal.append(state(101, 1, "b"));
  await first;
  const compacted = await compact;
  await second;
  assert.equal(compacted.recordsWritten, 1);
  assert.deepEqual((await journal.list()).map((entry) => entry.masterchainAnchor.seqno), [100, 101]);
  await journal.close();

  const reopened = await FileStonV1StateJournal.open(path, { historyLimit: 3 });
  assert.deepEqual((await reopened.list()).map((entry) => entry.masterchainAnchor.seqno), [100, 101]);
  await reopened.close();
});


test("compacting an empty journal keeps a valid empty genesis", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path);
  assert.deepEqual(await journal.compact(), { recordsWritten: 0, bytesWritten: 0 });
  assert.equal(journal.diagnostics.journalBytes, 0);
  await journal.close();
  const reopened = await FileStonV1StateJournal.open(path);
  assert.equal(reopened.size, 0);
  assert.equal(reopened.diagnostics.journalBytes, 0);
  await reopened.close();
});


test("compacts atomically to the retained window and restores a valid new hash chain", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path, { historyLimit: 2 });
  await journal.append(state(100, 0, "a"));
  await journal.append(state(101, 1, "b"));
  await journal.append(state(102, 2, "c"));
  const before = journal.diagnostics.journalBytes;

  await journal.compact();
  const after = journal.diagnostics.journalBytes;
  assert.ok(after > 0);
  assert.ok(after < before);
  assert.equal(journal.diagnostics.historySize, 2);
  assert.equal(journal.diagnostics.latestSeqno, 102);
  await journal.close();

  const restored = await FileStonV1StateJournal.open(path, { historyLimit: 2 });
  assert.deepEqual((await restored.list()).map((entry) => entry.masterchainAnchor.seqno), [101, 102]);
  const transition = await restored.append(state(103, 3, "d"));
  assert.equal(transition?.previousSeqno, 102);
  assert.equal((await restored.latest())?.masterchainAnchor.seqno, 103);
  await restored.close();
});

test("serializes compaction after already accepted appends", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path, { historyLimit: 2 });
  const first = journal.append(state(100, 0, "a"));
  const second = journal.append(state(101, 1, "b"));
  const compacting = journal.compact();
  await Promise.all([first, second, compacting]);
  assert.equal(journal.diagnostics.historySize, 2);
  assert.equal(journal.diagnostics.latestSeqno, 101);
  await journal.close();

  const restored = await FileStonV1StateJournal.open(path, { historyLimit: 2 });
  assert.deepEqual((await restored.list()).map((entry) => entry.masterchainAnchor.seqno), [100, 101]);
  await restored.close();
});

test("compaction rejects after shutdown begins", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path);
  const closing = journal.close();
  await assert.rejects(journal.compact(), /closing or closed/);
  await closing;
});


test("close drains compaction accepted before shutdown", async (t) => {
  const { path } = await fixture(t);
  const journal = await FileStonV1StateJournal.open(path, { historyLimit: 2 });
  await journal.append(state(100, 0, "a"));
  await journal.append(state(101, 1, "b"));
  const compacting = journal.compact();
  const closing = journal.close();
  assert.equal((await compacting).recordsWritten, 2);
  await closing;
  const reopened = await FileStonV1StateJournal.open(path, { historyLimit: 2 });
  assert.deepEqual((await reopened.list()).map((entry) => entry.masterchainAnchor.seqno), [100, 101]);
  await reopened.close();
});
