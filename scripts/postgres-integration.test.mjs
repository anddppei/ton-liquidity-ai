import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PostgresStonV1StateRepository } from "../dist/adapters/stonfi-v1-state-postgres-repository.js";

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

    await pool.query(`
      CREATE OR REPLACE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.pool_address = TG_ARGV[0] AND NEW.masterchain_seqno = 102 THEN
          RAISE EXCEPTION 'integration test forced head write failure';
        END IF;
        RETURN NEW;
      END;
      $$;
    `);
    await pool.query(`CREATE TRIGGER ${triggerName} BEFORE INSERT OR UPDATE ON stonfi_v1_state_heads
      FOR EACH ROW EXECUTE FUNCTION ${functionName}(\$tag$${poolAddress}$tag$)`);

    await assert.rejects(first.append(state(102, 2, "c")), /integration test forced head write failure/);
    const rolledBack = await pool.query(
      "SELECT count(*)::int AS count FROM stonfi_v1_state_history WHERE pool_address = $1 AND masterchain_seqno = 102",
      [poolAddress],
    );
    assert.equal(rolledBack.rows[0].count, 0, "history insert must roll back when head update fails");

    await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON stonfi_v1_state_heads`);
    await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);

    const restarted = new PostgresStonV1StateRepository(pool, { poolAddress, historyLimit: 2 });
    assert.equal((await restarted.latest())?.masterchainAnchor.seqno, 101);
    assert.deepEqual(
      (await restarted.list()).map((item) => item.masterchainAnchor.seqno),
      [100, 101],
    );
    await restarted.close();
  } finally {
    await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON stonfi_v1_state_heads`).catch(() => undefined);
    await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`).catch(() => undefined);
    await Promise.all([first.close(), second.close()]);
    await pool.query("DELETE FROM stonfi_v1_state_heads WHERE pool_address = $1", [poolAddress]).catch(() => undefined);
    await pool.query("DELETE FROM stonfi_v1_state_history WHERE pool_address = $1", [poolAddress]).catch(() => undefined);
    await pool.end();
  }
});
