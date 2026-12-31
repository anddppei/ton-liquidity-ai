import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer as createNetServer } from "node:net";
import { PostgresStonV1StateRepository } from "../dist/adapters/stonfi-v1-state-postgres-repository.js";
import { PostgresSnapshotAcceptanceStore } from "../dist/adapters/postgres-snapshot-store.js";
import { PostgresPaperLedger } from "../dist/adapters/postgres-paper-ledger.js";
import { initializePersistence } from "../dist/server/persistence.js";
import { acquireStonV1RuntimeLock } from "../dist/server/stonfi-v1-runtime.js";

const databaseUrl = process.env.DATABASE_URL;
const Pool = databaseUrl ? (await import("pg")).Pool : undefined;

function state(seqno, second, rootByte) {
  return {
    dex: "stonfi",
    version: "v1",
    poolAddress: process.env.TEST_POOL_ADDRESS,
    observedAt: `2026-12-27T13:00:${String(second).padStart(2, "0")}.000Z`,
    source: "https://toncenter.com/api/v2",
    masterchainAnchor: { seqno, rootHash: rootByte.repeat(64) },
    reserve0Raw: "1000",
    reserve1Raw: "2000",
    token0WalletAddress: "wallet-0",
    token1WalletAddress: "wallet-1",
    lpFeeRaw: "20",
    protocolFeeRaw: "5",
    referralFeeRaw: "3",
    lpFeeRate: 0.002,
    protocolFeeAddress: "protocol-wallet",
    collectedProtocolFee0Raw: "0",
    collectedProtocolFee1Raw: "0",
    token0WalletAudit: {
      walletAddress: "wallet-0",
      ownerAddress: process.env.TEST_POOL_ADDRESS,
      jettonMasterAddress: "master-0",
      balanceRaw: "1000",
    },
    token1WalletAudit: {
      walletAddress: "wallet-1",
      ownerAddress: process.env.TEST_POOL_ADDRESS,
      jettonMasterAddress: "master-1",
      balanceRaw: "2000",
    },
    token0BalanceReconciliation: {
      status: "matched",
      reserveRaw: "1000",
      collectedProtocolFeeRaw: "0",
      expectedWalletBalanceRaw: "1000",
      observedWalletBalanceRaw: "1000",
    },
    token1BalanceReconciliation: {
      status: "matched",
      reserveRaw: "2000",
      collectedProtocolFeeRaw: "0",
      expectedWalletBalanceRaw: "2000",
      observedWalletBalanceRaw: "2000",
    },
  };
}

test("PostgreSQL adapter integration: locking, idempotency, rollback and restart", {
  skip: !databaseUrl || !Pool,
}, async () => {
  const poolAddress = process.env.TEST_POOL_ADDRESS;
  assert.ok(poolAddress, "TEST_POOL_ADDRESS must be set");
  const pool = new Pool({ connectionString: databaseUrl, max: 6 });
  const schema = await readFile(new URL("../docs/postgres-stonfi-v1-state-schema.sql", import.meta.url), "utf8");
  const first = new PostgresStonV1StateRepository(pool, { poolAddress, historyLimit: 2 });
  const second = new PostgresStonV1StateRepository(pool, { poolAddress, historyLimit: 2 });
  let formerLock;
  let currentLock;
  const triggerName = "stonfi_v1_test_reject_head";
  const functionName = "stonfi_v1_test_reject_head_fn";

  try {
    await pool.query(schema);
    await pool.query("DELETE FROM stonfi_v1_state_heads WHERE pool_address = $1", [poolAddress]);
    await pool.query("DELETE FROM stonfi_v1_state_history WHERE pool_address = $1", [poolAddress]);

    const firstState = state(100, 0, "a");
    await Promise.all([first.append(firstState), second.append(structuredClone(firstState))]);
    const countAfterRetry = await pool.query(
      "SELECT count(*)::int AS count FROM stonfi_v1_state_history WHERE pool_address = $1 AND masterchain_seqno = 100",
      [poolAddress],
    );
    assert.equal(countAfterRetry.rows[0].count, 1, "concurrent exact retries must create one immutable row");

    await second.append(state(101, 1, "b"));
    const conflicting = state(100, 2, "a");
    await assert.rejects(first.append(conflicting), /conflicting STON.fi V1 observation/);

    // Independent repository instances race to publish different roots at one seqno.
    // The transaction advisory lock must allow exactly one immutable winner.
    const competing = await Promise.allSettled([
      first.append(state(102, 2, "c")),
      second.append(state(102, 2, "d")),
    ]);
    assert.equal(competing.filter((result) => result.status === "fulfilled").length, 1);
    const rejectedCompetition = competing.find((result) => result.status === "rejected");
    assert.ok(rejectedCompetition && rejectedCompetition.status === "rejected");
    assert.match(String(rejectedCompetition.reason), /conflicting STON.fi V1 observation/);
    const competingRows = await pool.query(
      "SELECT count(*)::int AS count FROM stonfi_v1_state_history WHERE pool_address = $1 AND masterchain_seqno = 102",
      [poolAddress],
    );
    assert.equal(competingRows.rows[0].count, 1, "a competing seqno race must persist exactly one winner");
    await assert.rejects(first.append(state(99, 3, "e")), /masterchain seqno regressed/);

    await pool.query(`
      CREATE OR REPLACE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.pool_address = TG_ARGV[0] AND NEW.masterchain_seqno = 103 THEN
          RAISE EXCEPTION 'integration test forced head write failure';
        END IF;
        RETURN NEW;
      END;
      $$;
    `);
    await pool.query(`CREATE TRIGGER ${triggerName} BEFORE INSERT OR UPDATE ON stonfi_v1_state_heads
      FOR EACH ROW EXECUTE FUNCTION ${functionName}(\$tag$${poolAddress}$tag$)`);

    await assert.rejects(first.append(state(103, 4, "f")), /integration test forced head write failure/);
    const rolledBack = await pool.query(
      "SELECT count(*)::int AS count FROM stonfi_v1_state_history WHERE pool_address = $1 AND masterchain_seqno = 103",
      [poolAddress],
    );
    assert.equal(rolledBack.rows[0].count, 0, "history insert must roll back when head update fails");

    await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON stonfi_v1_state_heads`);
    await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);

    const restarted = new PostgresStonV1StateRepository(pool, { poolAddress, historyLimit: 2 });
    assert.equal((await restarted.latest())?.masterchainAnchor.seqno, 102);
    assert.deepEqual(
      (await restarted.list()).map((item) => item.masterchainAnchor.seqno),
      [101, 102],
    );
    await restarted.close();

    const lockPool = {
      connect: async () => {
        const client = await pool.connect();
        return {
          query: async (sql, values) => {
            const result = await client.query(sql, values);
            return { rows: result.rows, rowCount: result.rowCount };
          },
          release: (error) => client.release(error),
        };
      },
    };
    formerLock = await acquireStonV1RuntimeLock(lockPool, poolAddress);
    await assert.rejects(
      acquireStonV1RuntimeLock(lockPool, poolAddress),
      /already active for this pool/,
      "a second process must not acquire the same pool lock",
    );
    const formerFencedObserver = new PostgresStonV1StateRepository(pool, {
      poolAddress, historyLimit: 2, fencingToken: formerLock.fencingToken,
    });
    await formerFencedObserver.append(state(103, 5, "9"));
    await formerLock.release();

    currentLock = await acquireStonV1RuntimeLock(lockPool, poolAddress);
    assert.equal(BigInt(currentLock.fencingToken), BigInt(formerLock.fencingToken) + 1n);
    const currentFencedObserver = new PostgresStonV1StateRepository(pool, {
      poolAddress, historyLimit: 2, fencingToken: currentLock.fencingToken,
    });
    await assert.rejects(
      formerFencedObserver.append(state(104, 6, "8")),
      /fencing token is stale or unavailable/,
    );
    await currentFencedObserver.append(state(104, 6, "8"));
    assert.deepEqual(
      (await currentFencedObserver.list()).map((item) => item.masterchainAnchor.seqno),
      [103, 104],
      "a former observer must not write after a newer fencing token is issued",
    );
    await Promise.all([formerFencedObserver.close(), currentFencedObserver.close()]);
  } finally {
    await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON stonfi_v1_state_heads`).catch(() => undefined);
    await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`).catch(() => undefined);
    await newLockPromise?.catch(() => undefined);
    await currentLock?.release().catch(() => undefined);
    await formerLock?.release().catch(() => undefined);
    await oldWriter?.close().catch(() => undefined);
    await Promise.all([first.close(), second.close()]);
    await pool.query("DELETE FROM stonfi_v1_observer_fences WHERE pool_address = $1", [poolAddress]).catch(() => undefined);
    await pool.query("DELETE FROM stonfi_v1_state_heads WHERE pool_address = $1", [poolAddress]).catch(() => undefined);
    await pool.query("DELETE FROM stonfi_v1_state_history WHERE pool_address = $1", [poolAddress]).catch(() => undefined);
    await pool.end();
  }
});


test("PostgreSQL snapshot store: atomic freshness, global capacity and bounded history", {
  skip: !databaseUrl || !Pool,
}, async () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const schema = await readFile(new URL("../docs/postgres-snapshot-schema.sql", import.meta.url), "utf8");
  const poolId = "ci-generic-snapshot-retention-pool";
  const overflowPoolId = "ci-generic-snapshot-overflow-pool";
  const racePoolIds = ["ci-generic-snapshot-race-a", "ci-generic-snapshot-race-b"];
  const store = new PostgresSnapshotAcceptanceStore(pool, 2);
  const snapshot = (observedAt, id = poolId) => ({
    poolId: id, dex: "stonfi", poolCurve: "constant_product",
    token0: "TON", token1: "USDT", tvlUsd: 1000, volume24hUsd: 500,
    feeRate: 0.002, observedAt, source: "https://toncenter.com/api/v2",
  });
  try {
    await pool.query(schema);
    await pool.query("DELETE FROM pool_snapshot_heads WHERE pool_id = ANY($1::text[])", [[poolId, overflowPoolId, ...racePoolIds]]);
    await pool.query("DELETE FROM pool_snapshot_history WHERE pool_id = ANY($1::text[])", [[poolId, overflowPoolId, ...racePoolIds]]);
    assert.deepEqual(await store.accept(snapshot("2026-12-27T13:00:00.000Z"), 1), { accepted: true });
    assert.deepEqual(await store.accept(snapshot("2026-12-27T13:01:00.000Z"), 1), { accepted: true });
    assert.deepEqual(await store.accept(snapshot("2026-12-27T13:02:00.000Z"), 1), { accepted: true });
    assert.deepEqual(await store.accept(snapshot("2026-12-27T13:01:00.000Z"), 1), { accepted: false, reason: "stale" });
    assert.deepEqual(await store.accept(snapshot("2026-12-27T13:00:00.000Z", overflowPoolId), 1), { accepted: false, reason: "capacity" });
    const retained = await pool.query(
      "SELECT observed_at::text AS observed_at FROM pool_snapshot_history WHERE pool_id = $1 ORDER BY observed_at",
      [poolId],
    );
    assert.equal(retained.rows.length, 2, "snapshot history must respect the configured retention window");
    assert.match(retained.rows[0].observed_at, /13:01:00/);
    const head = await pool.query(
      "SELECT observed_at::text AS observed_at FROM pool_snapshot_heads WHERE pool_id = $1",
      [poolId],
    );
    assert.match(head.rows[0].observed_at, /13:02:00/);
    assert.equal(await store.countPools(), 1, "pool count must reflect committed heads only");
    const latestSnapshots = await store.listLatest();
    assert.equal(latestSnapshots.length, 1, "latest snapshot query must return one row per pool");
    assert.equal(latestSnapshots[0].poolId, poolId);
    assert.equal(latestSnapshots[0].observedAt, "2026-12-27T13:02:00.000Z");
    assert.equal(latestSnapshots[0].tvlUsd, 1000);

    // Concurrent first observations for two pools must respect the single remaining global slot.
    const raceResults = await Promise.all(racePoolIds.map((id, index) =>
      store.accept(snapshot("2026-12-27T13:0" + (3 + index) + ":00.000Z", id), 2)
    ));
    assert.equal(raceResults.filter((result) => result.accepted).length, 1);
    assert.equal(raceResults.filter((result) => !result.accepted && result.reason === "capacity").length, 1);
  } finally {
    await pool.query("DELETE FROM pool_snapshot_heads WHERE pool_id = ANY($1::text[])", [[poolId, overflowPoolId, ...racePoolIds]]).catch(() => undefined);
    await pool.query("DELETE FROM pool_snapshot_history WHERE pool_id = ANY($1::text[])", [[poolId, overflowPoolId, ...racePoolIds]]).catch(() => undefined);
    await pool.end();
  }
});


test("PostgreSQL paper ledger: durable upserts, validation and ordered open positions", {
  skip: !databaseUrl || !Pool,
}, async () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 3 });
  const schema = await readFile(new URL("../docs/postgres-persistence-schema.sql", import.meta.url), "utf8");
  const ids = ["ci-paper-ledger-a", "ci-paper-ledger-b"];
  const ledger = new PostgresPaperLedger(pool);
  const position = (id, openedAt, overrides = {}) => ({
    id, poolId: "ci-paper-ledger-pool", openedAt,
    entryValueUsd: 100, currentValueUsd: 105, feesEarnedUsd: 2,
    rewardsEarnedUsd: 1, estimatedExitCostUsd: 0.5, status: "open",
    ...overrides,
  });

  try {
    await pool.query(schema);
    await pool.query("DELETE FROM paper_positions WHERE id = ANY($1::text[])", [ids]);
    await ledger.save(position(ids[1], "2026-12-28T12:01:00.000Z"));
    await ledger.save(position(ids[0], "2026-12-28T12:00:00.000Z"));
    const opened = await ledger.listOpen();
    assert.deepEqual(opened.map((item) => item.id), [ids[0], ids[1]]);
    assert.equal(opened[0].currentValueUsd, 105);
    // A fresh adapter instance must observe the committed records.
    const restartedLedger = new PostgresPaperLedger(pool);
    assert.deepEqual((await restartedLedger.listOpen()).map((item) => item.id), [ids[0], ids[1]]);

    await ledger.save(position(ids[0], "2026-12-28T12:00:00.000Z", {
      currentValueUsd: 111, feesEarnedUsd: 3,
    }));
    const updated = await ledger.listOpen();
    assert.equal(updated.length, 2, "upsert must not create duplicate paper positions");
    assert.equal(updated[0].currentValueUsd, 111);
    assert.equal(updated[0].feesEarnedUsd, 3);

    await ledger.save(position(ids[0], "2026-12-28T12:00:00.000Z", { status: "closed" }));
    const remaining = await ledger.listOpen();
    assert.deepEqual(remaining.map((item) => item.id), [ids[1]]);

    await assert.rejects(
      ledger.save(position("ci-paper-ledger-invalid", "2026-12-28T12:00:00.000Z", { currentValueUsd: -1 })),
      /finite and non-negative/,
    );
    const invalidCount = await pool.query(
      "SELECT count(*)::int AS count FROM paper_positions WHERE id = $1",
      ["ci-paper-ledger-invalid"],
    );
    assert.equal(invalidCount.rows[0].count, 0, "invalid paper positions must not be persisted");
  } finally {
    await pool.query("DELETE FROM paper_positions WHERE id = ANY($1::text[])", [ids]).catch(() => undefined);
    await pool.end();
  }
});


test("HTTP persistence bootstrap: PostgreSQL schema verification, durable stores and runtime reinitialization", {
  skip: !databaseUrl || !Pool,
}, async () => {
  const admin = new Pool({ connectionString: databaseUrl, max: 4 });
  const schema = await readFile(new URL("../docs/postgres-persistence-schema.sql", import.meta.url), "utf8");
  const poolId = "ci-http-persistence-bootstrap-pool";
  const positionId = "ci-http-persistence-bootstrap-position";
  const snapshot = {
    poolId, dex: "stonfi", poolCurve: "constant_product",
    token0: "TON", token1: "USDT", tvlUsd: 2500, volume24hUsd: 1250,
    feeRate: 0.002, observedAt: "2026-12-29T12:00:00.000Z",
    source: "https://toncenter.com/api/v2",
  };
  const position = {
    id: positionId, poolId, openedAt: "2026-12-29T12:00:00.000Z",
    entryValueUsd: 100, currentValueUsd: 101, feesEarnedUsd: 1,
    rewardsEarnedUsd: 0, estimatedExitCostUsd: 0.25, status: "open",
  };
  let runtime;
  try {
    await admin.query(schema);
    await admin.query("DELETE FROM pool_snapshot_heads WHERE pool_id = $1", [poolId]);
    await admin.query("DELETE FROM pool_snapshot_history WHERE pool_id = $1", [poolId]);
    await admin.query("DELETE FROM paper_positions WHERE id = $1", [positionId]);

    const createPool = (connectionString) => new Pool({ connectionString, max: 3 });
    runtime = await initializePersistence({ nodeEnv: "production", databaseUrl, createPool });
    assert.equal(runtime.status.kind, "postgres");
    await runtime.checkHealth();
    assert.deepEqual(await runtime.snapshots.accept(snapshot, 10), { accepted: true });
    await runtime.ledger.save(position);
    assert.equal(await runtime.countSnapshots(), 1);
    assert.deepEqual((await runtime.listSnapshots()).map((item) => item.poolId), [poolId]);
    assert.deepEqual((await runtime.ledger.listOpen()).map((item) => item.id), [positionId]);

    await runtime.close();
    runtime = await initializePersistence({ nodeEnv: "production", databaseUrl, createPool });
    await runtime.checkHealth();
    assert.equal(await runtime.countSnapshots(), 1, "new runtime must restore the committed snapshot head");
    assert.deepEqual((await runtime.listSnapshots()).map((item) => item.poolId), [poolId]);
    assert.deepEqual((await runtime.ledger.listOpen()).map((item) => item.id), [positionId]);
  } finally {
    if (runtime) await runtime.close().catch(() => undefined);
    await admin.query("DELETE FROM pool_snapshot_heads WHERE pool_id = $1", [poolId]).catch(() => undefined);
    await admin.query("DELETE FROM pool_snapshot_history WHERE pool_id = $1", [poolId]).catch(() => undefined);
    await admin.query("DELETE FROM paper_positions WHERE id = $1", [positionId]).catch(() => undefined);
    await admin.end();
  }
});


test("HTTP server process restart restores PostgreSQL snapshots and remains paper-only", {
  skip: !databaseUrl || !Pool,
}, async () => {
  const admin = new Pool({ connectionString: databaseUrl, max: 4 });
  const schema = await readFile(new URL("../docs/postgres-persistence-schema.sql", import.meta.url), "utf8");
  const poolId = "ci-http-process-restart-pool";
  const positionId = "ci-http-process-restart-position";
  const token = "ci-only-ingestion-token-with-32-plus-characters";
  const snapshot = {
    poolId, dex: "stonfi", poolCurve: "constant_product",
    token0: "TON", token1: "USDT", tvlUsd: 2500, volume24hUsd: 1250,
    feeRate: 0.002, observedAt: "2026-12-29T12:00:00.000Z",
    source: "https://toncenter.com/api/v2",
  };
  let child;
  let port;
  const waitForExit = (processRef) => new Promise((resolve) => {
    if (processRef.exitCode !== null || processRef.signalCode !== null) {
      return resolve({ code: processRef.exitCode, signal: processRef.signalCode });
    }
    processRef.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const withTimeout = (promise, timeoutMs, message) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
  const start = async () => {
    const processRef = spawn(process.execPath, ["dist/server.js"], {
      env: {
        ...process.env, NODE_ENV: "production", PORT: String(port),
        DATABASE_URL: databaseUrl, INGEST_API_TOKEN: token, TRADING_MODE: "paper",
        CORS_ORIGIN: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let logs = "";
    processRef.stdout.on("data", (chunk) => { logs += chunk.toString(); });
    processRef.stderr.on("data", (chunk) => { logs += chunk.toString(); });
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (processRef.exitCode !== null || processRef.signalCode !== null) {
        throw new Error(`HTTP server exited during startup (code=${processRef.exitCode}, signal=${processRef.signalCode}): ${logs}`);
      }
      try {
        const response = await fetch(`http://127.0.0.1:${port}/ready`);
        if (response.status === 200) return processRef;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    processRef.kill("SIGKILL");
    throw new Error(`HTTP server did not become ready: ${logs}`);
  };
  try {
    await admin.query(schema);
    await admin.query("DELETE FROM pool_snapshot_heads WHERE pool_id = $1", [poolId]);
    await admin.query("DELETE FROM pool_snapshot_history WHERE pool_id = $1", [poolId]);
    await admin.query("DELETE FROM paper_positions WHERE id = $1", [positionId]);
    const ledger = new PostgresPaperLedger(admin);
    await ledger.save({
      id: positionId, poolId, openedAt: "2026-12-29T11:00:00.000Z",
      entryValueUsd: 100, currentValueUsd: 104, feesEarnedUsd: 3,
      rewardsEarnedUsd: 1, estimatedExitCostUsd: 0.5, status: "open",
    });
    const reservation = createNetServer();
    await new Promise((resolve, reject) => reservation.once("error", reject).listen(0, "127.0.0.1", resolve));
    const address = reservation.address();
    assert.ok(address && typeof address !== "string");
    port = address.port;
    await new Promise((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));

    child = await start();
    const ingest = await fetch(`http://127.0.0.1:${port}/api/pools/snapshot`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(snapshot),
    });
    assert.equal(ingest.status, 202, await ingest.text());
    const beforeRestart = await (await fetch(`http://127.0.0.1:${port}/api/dashboard`)).json();
    assert.equal(beforeRestart.poolsTracked, 1);
    assert.equal(beforeRestart.executionEnabled, false);
    assert.deepEqual(beforeRestart.openPaperPositions.map((item) => item.id), [positionId]);

    child.kill("SIGTERM");
    const firstExit = await withTimeout(
      waitForExit(child),
      10_000,
      "HTTP server did not stop gracefully",
    );
    assert.deepEqual(firstExit, { code: 0, signal: null });
    child = await start();

    const ready = await fetch(`http://127.0.0.1:${port}/ready`);
    assert.equal(ready.status, 200);
    const afterRestart = await (await fetch(`http://127.0.0.1:${port}/api/dashboard`)).json();
    assert.equal(afterRestart.poolsTracked, 1);
    assert.deepEqual(afterRestart.assessments.map((item) => item.poolId), [poolId]);
    assert.equal(afterRestart.executionEnabled, false);
    assert.equal(afterRestart.mode, "paper");
    assert.deepEqual(afterRestart.openPaperPositions.map((item) => item.id), [positionId]);
    assert.equal(afterRestart.openPaperPositions[0].currentValueUsd, 104);

    // A committed PostgreSQL state must remain recoverable even when the API process cannot run shutdown hooks.
    child.kill("SIGKILL");
    const crashExit = await withTimeout(
      waitForExit(child),
      5_000,
      "HTTP server did not terminate after SIGKILL",
    );
    assert.deepEqual(crashExit, { code: null, signal: "SIGKILL" });

    child = await start();
    const afterCrash = await (await fetch(`http://127.0.0.1:${port}/api/dashboard`)).json();
    assert.equal(afterCrash.poolsTracked, 1, "snapshot must survive abrupt process termination");
    assert.deepEqual(afterCrash.assessments.map((item) => item.poolId), [poolId]);
    assert.equal(afterCrash.executionEnabled, false);
    assert.equal(afterCrash.mode, "paper");
    assert.deepEqual(afterCrash.openPaperPositions.map((item) => item.id), [positionId]);
    assert.equal(afterCrash.openPaperPositions[0].currentValueUsd, 104);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await withTimeout(waitForExit(child), 3_000, "HTTP server cleanup timed out").catch(() => undefined);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
    await admin.query("DELETE FROM pool_snapshot_heads WHERE pool_id = $1", [poolId]).catch(() => undefined);
    await admin.query("DELETE FROM pool_snapshot_history WHERE pool_id = $1", [poolId]).catch(() => undefined);
    await admin.query("DELETE FROM paper_positions WHERE id = $1", [positionId]).catch(() => undefined);
    await admin.end();
  }
});


test("PostgreSQL reserve diagnostics: idempotency and retention independent durability", {
  skip: !databaseUrl || !Pool,
}, async () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 3 });
  const poolAddress = `${process.env.TEST_POOL_ADDRESS}-diagnostics`;
  const repository = new PostgresStonV1StateRepository(pool, { poolAddress, historyLimit: 1 });
  const schema = await readFile(new URL("../docs/postgres-stonfi-v1-state-schema.sql", import.meta.url), "utf8");
  const withPool = (seqno, second, rootByte) => {
    const value = state(seqno, second, rootByte);
    value.poolAddress = poolAddress;
    value.token0WalletAudit.ownerAddress = poolAddress;
    value.token1WalletAudit.ownerAddress = poolAddress;
    return value;
  };
  try {
    await pool.query(schema);
    await pool.query("DELETE FROM stonfi_v1_reserve_diagnostics WHERE pool_address = $1", [poolAddress]);
    await pool.query("DELETE FROM stonfi_v1_state_heads WHERE pool_address = $1", [poolAddress]);
    await pool.query("DELETE FROM stonfi_v1_state_history WHERE pool_address = $1", [poolAddress]);
    await repository.append(withPool(100, 0, "a"));
    await repository.append(withPool(101, 1, "b"));
    const diagnostic = {
      eventId: `${poolAddress}:100:101`, status: "threshold_exceeded", thresholdBps: 100,
      previousSeqno: 100, currentSeqno: 101, elapsedMs: 5000,
      reserve0DeltaRaw: "-20", reserve1DeltaRaw: "30",
      reserve0ChangeBps: 200, reserve1ChangeBps: 150, tradingAction: "none",
    };
    assert.equal(await repository.recordReserveDiagnostic(diagnostic), "inserted");
    assert.equal(await repository.recordReserveDiagnostic(structuredClone(diagnostic)), "existing");
    await assert.rejects(repository.recordReserveDiagnostic({ ...diagnostic, reserve0DeltaRaw: "-21" }), /conflicting STON.fi V1 reserve diagnostic/);
    await repository.append(withPool(102, 2, "c"));
    const retainedStates = await repository.list();
    assert.deepEqual(retainedStates.map((item) => item.masterchainAnchor.seqno), [102]);
    const retainedDiagnostic = await pool.query(
      "SELECT diagnostic FROM stonfi_v1_reserve_diagnostics WHERE pool_address = $1 AND event_id = $2",
      [poolAddress, diagnostic.eventId],
    );
    assert.equal(retainedDiagnostic.rows.length, 1, "diagnostics must outlive pruned state snapshots");
    assert.deepEqual(retainedDiagnostic.rows[0].diagnostic, diagnostic);
    assert.deepEqual(await repository.listReserveDiagnostics(10), [diagnostic]);
  } finally {
    await repository.close();
    await pool.query("DELETE FROM stonfi_v1_reserve_diagnostics WHERE pool_address = $1", [poolAddress]).catch(() => undefined);
    await pool.query("DELETE FROM stonfi_v1_state_heads WHERE pool_address = $1", [poolAddress]).catch(() => undefined);
    await pool.query("DELETE FROM stonfi_v1_state_history WHERE pool_address = $1", [poolAddress]).catch(() => undefined);
    await pool.end();
  }
});

test("PostgreSQL reserve diagnostic reconciliation backfills retained transitions", {
  skip: !databaseUrl || !Pool,
}, async () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 3 });
  const poolAddress = `${process.env.TEST_POOL_ADDRESS}-diagnostic-reconcile`;
  const repository = new PostgresStonV1StateRepository(pool, { poolAddress, historyLimit: 2 });
  const schema = await readFile(new URL("../docs/postgres-stonfi-v1-state-schema.sql", import.meta.url), "utf8");
  const withPool = (seqno, second, rootByte) => {
    const value = state(seqno, second, rootByte);
    value.poolAddress = poolAddress;
    value.token0WalletAudit.ownerAddress = poolAddress;
    value.token1WalletAudit.ownerAddress = poolAddress;
    return value;
  };
  try {
    await pool.query(schema);
    await pool.query("DELETE FROM stonfi_v1_reserve_diagnostics WHERE pool_address = $1", [poolAddress]);
    await pool.query("DELETE FROM stonfi_v1_state_heads WHERE pool_address = $1", [poolAddress]);
    await pool.query("DELETE FROM stonfi_v1_state_history WHERE pool_address = $1", [poolAddress]);
    await repository.append(withPool(100, 0, "a"));
    await repository.append(withPool(101, 1, "b"));
    await repository.append(withPool(102, 2, "c"));
    assert.deepEqual(await repository.reconcileReserveDiagnostics(10_000), {
      transitionsChecked: 1, inserted: 1, existing: 0,
    });
    assert.deepEqual(await repository.reconcileReserveDiagnostics(10_000), {
      transitionsChecked: 1, inserted: 0, existing: 1,
    });
    assert.deepEqual((await repository.listReserveDiagnostics()).map((item) => item.eventId), [
      `${poolAddress}:101:102`,
    ]);
  } finally {
    await repository.close();
    await pool.query("DELETE FROM stonfi_v1_reserve_diagnostics WHERE pool_address = $1", [poolAddress]).catch(() => undefined);
    await pool.query("DELETE FROM stonfi_v1_state_heads WHERE pool_address = $1", [poolAddress]).catch(() => undefined);
    await pool.query("DELETE FROM stonfi_v1_state_history WHERE pool_address = $1", [poolAddress]).catch(() => undefined);
    await pool.end();
  }
});

test("PostgreSQL fencing allocation waits for an in-flight old-token write", {
  skip: !databaseUrl || !Pool,
}, async () => {
  const poolAddress = process.env.TEST_POOL_ADDRESS;
  assert.ok(poolAddress, "TEST_POOL_ADDRESS must be set");
  const pool = new Pool({ connectionString: databaseUrl, max: 8 });
  const gateKey = `stonfi-v1-fence-gate:${poolAddress}`;
  const triggerName = "stonfi_v1_fence_gate_trigger";
  const functionName = "stonfi_v1_fence_gate_fn";
  let gateClient;
  let formerLock;
  let currentLock;
  let oldWriter;
  let newLockPromise;
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  try {
    await pool.query(await readFile(new URL("../docs/postgres-stonfi-v1-state-schema.sql", import.meta.url), "utf8"));
    await pool.query("DELETE FROM stonfi_v1_state_heads WHERE pool_address = $1", [poolAddress]);
    await pool.query("DELETE FROM stonfi_v1_state_history WHERE pool_address = $1", [poolAddress]);
    await pool.query("DELETE FROM stonfi_v1_observer_fences WHERE pool_address = $1", [poolAddress]);

    // Seed token 1 exactly as the runtime does, while holding the session lock.
    const lockPool = {
      connect: async () => {
        const client = await pool.connect();
        return {
          query: async (sql, values) => {
            const result = await client.query(sql, values);
            return { rows: result.rows, rowCount: result.rowCount };
          },
          release: (error) => client.release(error),
        };
      },
    };
    formerLock = await acquireStonV1RuntimeLock(lockPool, poolAddress);
    oldWriter = new PostgresStonV1StateRepository(pool, {
      poolAddress,
      historyLimit: 4,
      fencingToken: formerLock.fencingToken,
    });

    gateClient = await pool.connect();
    await gateClient.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [gateKey]);
    await pool.query(`
      CREATE OR REPLACE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.pool_address = TG_ARGV[0] AND NEW.masterchain_seqno = 200 THEN
          PERFORM pg_advisory_xact_lock(hashtextextended(TG_ARGV[1], 0));
        END IF;
        RETURN NEW;
      END;
      $$;
    `);
    await pool.query(`CREATE TRIGGER ${triggerName} BEFORE INSERT ON stonfi_v1_state_history
      FOR EACH ROW EXECUTE FUNCTION ${functionName}(\$tag$${poolAddress}$tag$, \$tag$${gateKey}$tag$)`);

    // The trigger blocks after the writer has acquired FOR SHARE on token 1.
    const oldWrite = oldWriter.append(state(200, 20, "a"));
    const deadline = Date.now() + 5_000;
    let triggerBlocked = false;
    while (Date.now() < deadline) {
      const activity = await pool.query(
        "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND query LIKE 'INSERT INTO stonfi_v1_state_history%' AND wait_event_type = 'Lock'",
      );
      if (activity.rows[0].count > 0) {
        triggerBlocked = true;
        break;
      }
      await delay(20);
    }
    assert.equal(triggerBlocked, true, "old write must reach the gated insert after checking its fencing token");

    // Simulate loss of the old lock session while its independent write transaction is still active.
    await formerLock.release();
    let allocationSettled = false;
    newLockPromise = acquireStonV1RuntimeLock(lockPool, poolAddress).then((lock) => {
      currentLock = lock;
      allocationSettled = true;
      return lock;
    }, (error) => {
      allocationSettled = true;
      throw error;
    });
    await delay(100);
    assert.equal(
      allocationSettled,
      false,
      "new fencing-token allocation must wait for the old transaction's FOR SHARE lock",
    );

    await gateClient.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [gateKey]);
    gateClient.release();
    gateClient = undefined;
    await oldWrite;
    currentLock = await newLockPromise;

    assert.equal(
      BigInt(currentLock.fencingToken),
      BigInt(formerLock.fencingToken) + 1n,
      "new token is issued only after the old-token transaction has completed",
    );
    await assert.rejects(
      oldWriter.append(state(201, 21, "b")),
      /fencing token is stale or unavailable/,
    );
    const currentWriter = new PostgresStonV1StateRepository(pool, {
      poolAddress,
      historyLimit: 4,
      fencingToken: currentLock.fencingToken,
    });
    await currentWriter.append(state(201, 21, "b"));
    assert.deepEqual(
      (await currentWriter.list()).map((item) => item.masterchainAnchor.seqno),
      [200, 201],
    );
    await currentWriter.close();
    await oldWriter.close();
  } finally {
    if (gateClient) {
      await gateClient.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [gateKey]).catch(() => undefined);
      gateClient.release();
    }
    await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON stonfi_v1_state_history`).catch(() => undefined);
    await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`).catch(() => undefined);
    await newLockPromise?.catch(() => undefined);
    await currentLock?.release().catch(() => undefined);
    await formerLock?.release().catch(() => undefined);
    await oldWriter?.close().catch(() => undefined);
    await pool.query("DELETE FROM stonfi_v1_state_heads WHERE pool_address = $1", [poolAddress]).catch(() => undefined);
    await pool.query("DELETE FROM stonfi_v1_state_history WHERE pool_address = $1", [poolAddress]).catch(() => undefined);
    await pool.query("DELETE FROM stonfi_v1_observer_fences WHERE pool_address = $1", [poolAddress]).catch(() => undefined);
    await pool.end();
  }
});
