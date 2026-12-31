import test from "node:test";
import assert from "node:assert/strict";
import {
  PostgresStonV1StateRepository,
  type StonV1SqlClient,
  type StonV1SqlPool,
} from "./stonfi-v1-state-postgres-repository.js";
import type { StonV1VerifiedPoolState } from "./stonfi-v1-pool-state.js";
import type { StonV1ReserveChangeDiagnostic } from "./stonfi-v1-reserve-anomaly.js";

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
    token0WalletAudit: { walletAddress: "wallet-0", ownerAddress: "pool-address", jettonMasterAddress: "master-0", balanceRaw: "1000" },
    token1WalletAudit: { walletAddress: "wallet-1", ownerAddress: "pool-address", jettonMasterAddress: "master-1", balanceRaw: "2000" },
    token0BalanceReconciliation: { status: "matched", reserveRaw: "1000", collectedProtocolFeeRaw: "0", expectedWalletBalanceRaw: "1000", observedWalletBalanceRaw: "1000" },
    token1BalanceReconciliation: { status: "matched", reserveRaw: "2000", collectedProtocolFeeRaw: "0", expectedWalletBalanceRaw: "2000", observedWalletBalanceRaw: "2000" },
  };
}

class MemoryPgPool implements StonV1SqlPool {
  rows: StonV1VerifiedPoolState[] = [];
  diagnostics: StonV1ReserveChangeDiagnostic[] = [];
  head: number | undefined;
  failHeadWrite = false;
  failRollback = false;
  fencingToken = "1";
  releasedWithError: Error[] = [];
  activeTransactions = 0;
  lockAcquisitions = 0;
  private lockTail: Promise<void> = Promise.resolve();

  async connect(): Promise<StonV1SqlClient> {
    let backup: { rows: StonV1VerifiedPoolState[]; diagnostics: StonV1ReserveChangeDiagnostic[]; head: number | undefined } | undefined;
    let unlock: (() => void) | undefined;
    return {
      release: (error?: Error) => {
        if (error) this.releasedWithError.push(error);
      },
      query: async <T extends Record<string, unknown>>(sql: string, values: unknown[] = []) => {
        if (sql === "BEGIN") {
          this.activeTransactions += 1;
          backup = { rows: structuredClone(this.rows), diagnostics: structuredClone(this.diagnostics), head: this.head };
          return { rows: [], rowCount: null };
        }
        if (sql === "COMMIT") {
          this.activeTransactions -= 1;
          backup = undefined;
          unlock?.();
          unlock = undefined;
          return { rows: [], rowCount: null };
        }
        if (sql === "ROLLBACK") {
          if (this.failRollback) throw new Error("simulated rollback failure");
          this.activeTransactions -= 1;
          if (backup) { this.rows = backup.rows; this.diagnostics = backup.diagnostics; this.head = backup.head; }
          backup = undefined;
          unlock?.();
          unlock = undefined;
          return { rows: [], rowCount: null };
        }
        if (sql.startsWith("SELECT pg_advisory_xact_lock")) {
          const previous = this.lockTail;
          let release!: () => void;
          this.lockTail = new Promise<void>((resolve) => { release = resolve; });
          await previous;
          unlock = release;
          this.lockAcquisitions += 1;
          return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith("SELECT fencing_token::text")) {
          return { rows: [{ fencing_token: this.fencingToken }] as unknown as T[], rowCount: 1 };
        }
        if (sql.startsWith("SELECT state FROM stonfi_v1_state_history") && sql.includes("masterchain_seqno = $2")) {
          const item = this.rows.find((row) => row.poolAddress === values[0] && row.masterchainAnchor.seqno === Number(values[1]));
          return { rows: item ? [{ state: item }] as unknown as T[] : [], rowCount: item ? 1 : 0 };
        }
        if (sql.startsWith("SELECT state FROM stonfi_v1_state_history") && sql.includes("ORDER BY masterchain_seqno ASC")) {
          const rows = this.rows.filter((item) => item.poolAddress === values[0]).sort((a, b) => a.masterchainAnchor.seqno - b.masterchainAnchor.seqno);
          return { rows: rows.map((item) => ({ state: item })) as unknown as T[], rowCount: rows.length };
        }
        if (sql.startsWith("SELECT state FROM stonfi_v1_state_history")) {
          const rows = this.rows.filter((item) => item.poolAddress === values[0]).sort((a, b) => b.masterchainAnchor.seqno - a.masterchainAnchor.seqno);
          return { rows: rows[0] ? [{ state: rows[0] }] as unknown as T[] : [], rowCount: rows.length ? 1 : 0 };
        }
        if (sql.startsWith("SELECT diagnostic FROM stonfi_v1_reserve_diagnostics") && sql.includes("event_id = $2")) {
          const item = this.diagnostics.find((row) => row.eventId === values[1] && row.eventId.startsWith(`${String(values[0])}:`));
          return { rows: item ? [{ diagnostic: item }] as unknown as T[] : [], rowCount: item ? 1 : 0 };
        }
        if (sql.startsWith("SELECT diagnostic FROM stonfi_v1_reserve_diagnostics")) {
          const rows = this.diagnostics.filter((row) => row.eventId.startsWith(`${String(values[0])}:`))
            .sort((a, b) => b.currentSeqno - a.currentSeqno).slice(0, Number(values[1]));
          return { rows: rows.map((item) => ({ diagnostic: item })) as unknown as T[], rowCount: rows.length };
        }
        if (sql.startsWith("INSERT INTO stonfi_v1_reserve_diagnostics")) {
          const item = JSON.parse(String(values[5])) as StonV1ReserveChangeDiagnostic;
          if (this.diagnostics.some((row) => row.eventId === item.eventId)) throw new Error("duplicate diagnostic");
          this.diagnostics.push(item);
          return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith("INSERT INTO stonfi_v1_state_history")) {
          const item = JSON.parse(String(values[4])) as StonV1VerifiedPoolState;
          if (this.rows.some((row) => row.masterchainAnchor.seqno === item.masterchainAnchor.seqno)) throw new Error("duplicate key");
          this.rows.push(item);
          return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith("INSERT INTO stonfi_v1_state_heads")) {
          if (this.failHeadWrite) throw new Error("simulated head failure");
          this.head = Number(values[1]);
          return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith("DELETE FROM stonfi_v1_state_history")) {
          const poolRows = this.rows.filter((item) => item.poolAddress === values[0]).sort((a, b) => b.masterchainAnchor.seqno - a.masterchainAnchor.seqno);
          const keep = new Set(poolRows.slice(0, Number(values[1])).map((item) => item.masterchainAnchor.seqno));
          this.rows = this.rows.filter((item) => item.poolAddress !== values[0] || keep.has(item.masterchainAnchor.seqno));
          return { rows: [], rowCount: null };
        }
        if (sql.startsWith("SELECT h.state FROM stonfi_v1_state_heads")) {
          const item = this.rows.find((row) => row.poolAddress === values[0] && row.masterchainAnchor.seqno === this.head);
          return { rows: item ? [{ state: item }] as unknown as T[] : [], rowCount: item ? 1 : 0 };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      },
    };
  }
}

test("fencing token rejects a former observer after a newer token is issued", async () => {
  const pool = new MemoryPgPool();
  pool.fencingToken = "41";
  const former = new PostgresStonV1StateRepository(pool, {
    poolAddress: "pool-address", fencingToken: "41",
  });
  const current = new PostgresStonV1StateRepository(pool, {
    poolAddress: "pool-address", fencingToken: "42",
  });

  await former.append(state(100, 0, "a"));
  pool.fencingToken = "42";
  await assert.rejects(
    former.append(state(101, 1, "b")),
    /fencing token is stale or unavailable/,
  );
  assert.deepEqual(pool.rows.map((item) => item.masterchainAnchor.seqno), [100]);

  await current.append(state(101, 1, "b"));
  assert.deepEqual(pool.rows.map((item) => item.masterchainAnchor.seqno), [100, 101]);
  await Promise.all([former.close(), current.close()]);
});

test("production observer repository cannot be constructed without fencing", () => {
  const pool = new MemoryPgPool();
  assert.throws(
    () => new PostgresStonV1StateRepository(pool, {
      poolAddress: "pool-address",
      requireFencingToken: true,
    }),
    /requires a fencing token/,
  );
  assert.doesNotThrow(() => new PostgresStonV1StateRepository(pool, {
    poolAddress: "pool-address",
    fencingToken: "7",
    requireFencingToken: true,
  }));
});

test("repository validates fencing token as a positive PostgreSQL bigint", () => {
  const pool = new MemoryPgPool();
  assert.throws(
    () => new PostgresStonV1StateRepository(pool, { poolAddress: "pool-address", fencingToken: "0" }),
    /positive PostgreSQL bigint/,
  );
  assert.throws(
    () => new PostgresStonV1StateRepository(pool, { poolAddress: "pool-address", fencingToken: "9223372036854775808" }),
    /positive PostgreSQL bigint/,
  );
});

test("commits validated state, updates head, and returns defensive retained history", async () => {
  const pool = new MemoryPgPool();
  const repository = new PostgresStonV1StateRepository(pool, { poolAddress: "pool-address", historyLimit: 2 });
  await repository.append(state(100, 0, "a"));
  const transition = await repository.append(state(101, 1, "b"));
  await repository.append(state(102, 2, "c"));
  assert.equal(transition?.seqnoDelta, 1);
  assert.equal(pool.head, 102);
  assert.deepEqual((await repository.list()).map((item) => item.masterchainAnchor.seqno), [101, 102]);
  const latest = await repository.latest();
  assert.equal(latest?.masterchainAnchor.seqno, 102);
  if (latest) latest.masterchainAnchor.seqno = 999;
  assert.equal((await repository.latest())?.masterchainAnchor.seqno, 102);
  await repository.close();
});

test("rolls back history and head together when a transaction step fails", async () => {
  const pool = new MemoryPgPool();
  const repository = new PostgresStonV1StateRepository(pool, { poolAddress: "pool-address" });
  pool.failHeadWrite = true;
  await assert.rejects(repository.append(state(100, 0, "a")), /simulated head failure/);
  assert.equal(pool.rows.length, 0);
  assert.equal(pool.head, undefined);
  pool.failHeadWrite = false;
  await repository.append(state(100, 0, "a"));
  assert.equal(pool.rows.length, 1);
  await repository.close();
});

test("rejects conflicting seqno payloads, foreign pool, and writes after close", async () => {
  const pool = new MemoryPgPool();
  const repository = new PostgresStonV1StateRepository(pool, { poolAddress: "pool-address" });
  await repository.append(state(100, 0, "a"));
  await assert.rejects(repository.append(state(100, 1, "a")), /conflicting STON.fi V1 observation/);
  const foreign = state(101, 1, "b");
  foreign.poolAddress = "other-pool";
  foreign.token0WalletAudit.ownerAddress = "other-pool";
  foreign.token1WalletAudit.ownerAddress = "other-pool";
  await assert.rejects(repository.append(foreign), /does not match repository scope/);
  assert.equal(pool.rows.length, 1);
  await repository.close();
  await assert.rejects(repository.append(state(101, 1, "b")), /closing or closed/);
});


test("treats an exact retry as idempotent and rejects a conflicting payload at the same seqno", async () => {
  const pool = new MemoryPgPool();
  const repository = new PostgresStonV1StateRepository(pool, { poolAddress: "pool-address" });
  const first = state(100, 0, "a");
  await repository.append(first);
  await repository.append(structuredClone(first));
  assert.equal(pool.activeTransactions, 0, "idempotent retry must commit its read-only transaction");
  assert.equal(pool.rows.length, 1);
  assert.equal(pool.head, 100);

  const conflict = structuredClone(first);
  conflict.reserve0Raw = "1001";
  conflict.token0WalletAudit.balanceRaw = "1001";
  conflict.token0BalanceReconciliation.reserveRaw = "1001";
  conflict.token0BalanceReconciliation.expectedWalletBalanceRaw = "1001";
  conflict.token0BalanceReconciliation.observedWalletBalanceRaw = "1001";
  await assert.rejects(repository.append(conflict), /conflicting STON.fi V1 observation/);
  assert.equal(pool.rows.length, 1);
  assert.equal(pool.head, 100);
  await repository.close();
});


test("serializes writes across independent repository instances with the transaction advisory lock", async () => {
  const pool = new MemoryPgPool();
  const first = new PostgresStonV1StateRepository(pool, { poolAddress: "pool-address" });
  const second = new PostgresStonV1StateRepository(pool, { poolAddress: "pool-address" });

  await Promise.all([
    first.append(state(100, 0, "a")),
    second.append(state(101, 1, "b")),
  ]);

  assert.equal(pool.lockAcquisitions, 2, "each independent writer must acquire the database lock");
  assert.deepEqual(pool.rows.map((item) => item.masterchainAnchor.seqno), [100, 101]);
  assert.equal(pool.head, 101);
  assert.equal(pool.activeTransactions, 0);
  await Promise.all([first.close(), second.close()]);
});

test("evicts a client when rollback fails and transaction state is uncertain", async () => {
  const pool = new MemoryPgPool();
  const repository = new PostgresStonV1StateRepository(pool, { poolAddress: "pool-address" });
  pool.failHeadWrite = true;
  pool.failRollback = true;
  await assert.rejects(
    repository.append(state(100, 0, "a")),
    (error: unknown) => error instanceof AggregateError
      && error.message.includes("rollback also failed"),
  );
  assert.equal(pool.releasedWithError.length, 1);
  assert.match(pool.releasedWithError[0]?.message ?? "", /simulated rollback failure/);
  await repository.close();
});


test("persists reserve diagnostics idempotently and rejects conflicting event reuse", async () => {
  const pool = new MemoryPgPool();
  const repository = new PostgresStonV1StateRepository(pool, { poolAddress: "pool-address" });
  const diagnostic: StonV1ReserveChangeDiagnostic = {
    eventId: "pool-address:100:101", status: "threshold_exceeded", thresholdBps: 100,
    previousSeqno: 100, currentSeqno: 101, elapsedMs: 5000,
    reserve0DeltaRaw: "-20", reserve1DeltaRaw: "30",
    reserve0ChangeBps: 200, reserve1ChangeBps: 150, tradingAction: "none",
  };
  assert.equal(await repository.recordReserveDiagnostic(diagnostic), "inserted");
  assert.equal(await repository.recordReserveDiagnostic(structuredClone(diagnostic)), "existing");
  assert.equal(pool.diagnostics.length, 1);
  const conflict = { ...diagnostic, reserve0DeltaRaw: "-21" };
  await assert.rejects(repository.recordReserveDiagnostic(conflict), /conflicting STON.fi V1 reserve diagnostic/);
  assert.equal(pool.diagnostics.length, 1);
  await repository.close();
});

test("rejects malformed or foreign-pool reserve diagnostic before database access", async () => {
  const pool = new MemoryPgPool();
  const repository = new PostgresStonV1StateRepository(pool, { poolAddress: "pool-address" });
  const invalid = {
    eventId: "other-pool:100:101", status: "threshold_exceeded", thresholdBps: 100,
    previousSeqno: 100, currentSeqno: 101, elapsedMs: 5000,
    reserve0DeltaRaw: "-20", reserve1DeltaRaw: "30",
    reserve0ChangeBps: 200, reserve1ChangeBps: 150, tradingAction: "none",
  } as StonV1ReserveChangeDiagnostic;
  await assert.rejects(repository.recordReserveDiagnostic(invalid), /invalid STON.fi V1 reserve diagnostic/);
  assert.equal(pool.lockAcquisitions, 0);
  assert.equal(pool.diagnostics.length, 0);
  await repository.close();
});

test("lists reserve diagnostics newest-first with a bounded validated limit", async () => {
  const pool = new MemoryPgPool();
  const repository = new PostgresStonV1StateRepository(pool, { poolAddress: "pool-address" });
  const diagnostic = (previousSeqno: number): StonV1ReserveChangeDiagnostic => ({
    eventId: `pool-address:${previousSeqno}:${previousSeqno + 1}`,
    status: "within_threshold", thresholdBps: 100, previousSeqno, currentSeqno: previousSeqno + 1,
    elapsedMs: 1000, reserve0DeltaRaw: "1", reserve1DeltaRaw: "-1",
    reserve0ChangeBps: 1, reserve1ChangeBps: 1, tradingAction: "none",
  });
  await repository.recordReserveDiagnostic(diagnostic(10));
  await repository.recordReserveDiagnostic(diagnostic(11));
  assert.deepEqual((await repository.listReserveDiagnostics(1)).map((item) => item.currentSeqno), [12]);
  assert.deepEqual((await repository.listReserveDiagnostics()).map((item) => item.currentSeqno), [12, 11]);
  await assert.rejects(repository.listReserveDiagnostics(0), /limit must be an integer/);
  await assert.rejects(repository.listReserveDiagnostics(1001), /limit must be an integer/);
  await repository.close();
});

test("reconciles missing reserve diagnostics from retained history idempotently", async () => {
  const pool = new MemoryPgPool();
  const repository = new PostgresStonV1StateRepository(pool, { poolAddress: "pool-address", historyLimit: 3 });
  await repository.append(state(100, 0, "a"));
  await repository.append(state(101, 1, "b"));
  await repository.append(state(102, 2, "c"));
  assert.deepEqual(await repository.reconcileReserveDiagnostics(10_000), {
    transitionsChecked: 2, inserted: 2, existing: 0,
  });
  assert.deepEqual(await repository.reconcileReserveDiagnostics(10_000), {
    transitionsChecked: 2, inserted: 0, existing: 2,
  });
  assert.deepEqual((await repository.listReserveDiagnostics()).map((item) => item.eventId), [
    "pool-address:101:102", "pool-address:100:101",
  ]);
  await assert.rejects(repository.reconcileReserveDiagnostics(0), /thresholdBps must be an integer/);
  await repository.close();
});

test("reconciliation reports no transitions for a single retained observation", async () => {
  const pool = new MemoryPgPool();
  const repository = new PostgresStonV1StateRepository(pool, { poolAddress: "pool-address" });
  await repository.append(state(100, 0, "a"));
  assert.deepEqual(await repository.reconcileReserveDiagnostics(100), {
    transitionsChecked: 0, inserted: 0, existing: 0,
  });
  assert.deepEqual(await repository.listReserveDiagnostics(), []);
  await repository.close();
});