import assert from "node:assert/strict";
import test from "node:test";
import { acquireStonV1RuntimeLock, readStonV1RuntimeConfig } from "./stonfi-v1-runtime.js";
import type { StonV1SqlPool } from "../adapters/stonfi-v1-state-postgres-repository.js";

test("STON.fi observation runtime is disabled by default", () => {
  assert.equal(readStonV1RuntimeConfig({}), null);
  assert.equal(readStonV1RuntimeConfig({ STONFI_V1_ENABLED: "false" }), null);
});

test("STON.fi observation runtime parses explicit bounded configuration", () => {
  const config = readStonV1RuntimeConfig({
    STONFI_V1_ENABLED: "true",
    STONFI_V1_POOL_ADDRESS: " pool ",
    STONFI_V1_TOKEN0_MASTER: "token0",
    STONFI_V1_TOKEN1_MASTER: "token1",
    STONFI_V1_POLL_INTERVAL_MS: "15000",
    STONFI_V1_MAX_AGE_MS: "60000",
    STONFI_V1_HISTORY_LIMIT: "500",
    STONFI_V1_RESERVE_CHANGE_THRESHOLD_BPS: "250",
    TONCENTER_API_KEY: "test-key",
  });
  assert.deepEqual(config, {
    enabled: true, poolAddress: "pool", token0Master: "token0", token1Master: "token1",
    intervalMs: 15000, maxAgeMs: 60000, historyLimit: 500,
    reserveChangeThresholdBps: 250, tonCenterApiKey: "test-key",
  });
});

test("STON.fi observation runtime rejects partial and malformed configuration", () => {
  assert.throws(() => readStonV1RuntimeConfig({ STONFI_V1_ENABLED: "yes" }), /must be true or false/);
  assert.throws(() => readStonV1RuntimeConfig({ STONFI_V1_ENABLED: "true" }), /requires pool address/);
  assert.throws(() => readStonV1RuntimeConfig({
    STONFI_V1_ENABLED: "true", STONFI_V1_POOL_ADDRESS: "pool",
    STONFI_V1_TOKEN0_MASTER: "same", STONFI_V1_TOKEN1_MASTER: "same",
  }), /must be distinct/);
  assert.throws(() => readStonV1RuntimeConfig({
    STONFI_V1_ENABLED: "true", STONFI_V1_POOL_ADDRESS: "pool",
    STONFI_V1_TOKEN0_MASTER: "a", STONFI_V1_TOKEN1_MASTER: "b",
    STONFI_V1_POLL_INTERVAL_MS: "0",
  }), /positive integer/);
  assert.throws(() => readStonV1RuntimeConfig({
    STONFI_V1_ENABLED: "true", STONFI_V1_POOL_ADDRESS: "pool",
    STONFI_V1_TOKEN0_MASTER: "a", STONFI_V1_TOKEN1_MASTER: "b",
    STONFI_V1_RESERVE_CHANGE_THRESHOLD_BPS: "",
  }), /must not be empty/);
});

test("STON.fi runtime holds and releases a session advisory lock exactly once", async () => {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  let releases = 0;
  const pool: StonV1SqlPool = {
    connect: async () => ({
      query: async <Row extends Record<string, unknown> = Record<string, unknown>>(sql: string, values?: unknown[]) => {
        calls.push(values === undefined ? { sql } : { sql, values });
        const rows = sql.includes("pg_try_advisory_lock")
          ? [{ acquired: true, backend_pid: 123 }]
          : sql.includes("RETURNING fencing_token")
            ? [{ fencing_token: "7" }]
            : sql.includes("pg_backend_pid")
              ? [{ backend_pid: 123 }]
              : sql.includes("pg_advisory_unlock")
                ? [{ released: true }]
                : [];
        return { rows: rows as unknown as Row[], rowCount: 1 };
      },
      release: () => { releases += 1; },
    }),
  };
  const lock = await acquireStonV1RuntimeLock(pool, "pool-address");
  assert.equal(releases, 0, "the dedicated client must remain checked out while the lock is held");
  await lock.assertHeld();
  await Promise.all([lock.release(), lock.release()]);
  assert.equal(lock.fencingToken, "7");
  assert.equal(calls.length, 6);
  assert.match(calls[0]!.sql, /pg_try_advisory_lock/);
  assert.equal(calls[1]!.sql, "BEGIN");
  assert.match(calls[2]!.sql, /stonfi_v1_observer_fences/);
  assert.equal(calls[3]!.sql, "COMMIT");
  assert.match(calls[4]!.sql, /pg_backend_pid/);
  assert.match(calls[5]!.sql, /pg_advisory_unlock/);
  assert.deepEqual(calls[0]!.values, ["pool-address"]);
  assert.deepEqual(calls[2]!.values, ["pool-address"]);
  assert.deepEqual(calls[5]!.values, ["pool-address"]);
  assert.equal(releases, 1);
});

test("STON.fi runtime refuses a second observer without retaining its database client", async () => {
  let releases = 0;
  const pool: StonV1SqlPool = {
    connect: async () => ({
      query: async <Row extends Record<string, unknown> = Record<string, unknown>>() => ({
        rows: [{ acquired: false, backend_pid: 456 }] as unknown as Row[],
        rowCount: 1,
      }),
      release: () => { releases += 1; },
    }),
  };
  await assert.rejects(
    acquireStonV1RuntimeLock(pool, "pool-address"),
    /already active for this pool/,
  );
  assert.equal(releases, 1);
});

test("STON.fi runtime fails closed and releases the client when advisory locking fails", async () => {
  let releases = 0;
  const pool: StonV1SqlPool = {
    connect: async () => ({
      query: async () => { throw new Error("postgres://user:secret@db/private"); },
      release: () => { releases += 1; },
    }),
  };
  await assert.rejects(
    acquireStonV1RuntimeLock(pool, "pool-address"),
    (error: unknown) => error instanceof Error
      && error.message === "STON.fi V1 PostgreSQL observer lock could not be acquired"
      && !error.message.includes("secret"),
  );
  assert.equal(releases, 1);
});

test("STON.fi runtime detects loss or replacement of its advisory-lock session", async () => {
  let checks = 0;
  let releases = 0;
  const pool: StonV1SqlPool = {
    connect: async () => ({
      query: async <Row extends Record<string, unknown> = Record<string, unknown>>(sql: string) => {
        if (sql.includes("pg_try_advisory_lock")) {
          return { rows: [{ acquired: true, backend_pid: 123 }] as unknown as Row[], rowCount: 1 };
        }
        if (sql.includes("RETURNING fencing_token")) {
          return { rows: [{ fencing_token: "8" }] as unknown as Row[], rowCount: 1 };
        }
        if (sql === "BEGIN" || sql === "COMMIT") {
          return { rows: [], rowCount: null };
        }
        if (sql.includes("pg_advisory_unlock")) {
          return { rows: [{ released: false }] as unknown as Row[], rowCount: 1 };
        }
        checks += 1;
        return { rows: [{ backend_pid: 999 }] as unknown as Row[], rowCount: 1 };
      },
      release: () => { releases += 1; },
    }),
  };
  const lock = await acquireStonV1RuntimeLock(pool, "pool-address");
  await assert.rejects(lock.assertHeld(), /database lock is no longer available/);
  assert.equal(checks, 1);
  await assert.rejects(lock.release(), /lock release failed/);
  assert.equal(releases, 1);
});
