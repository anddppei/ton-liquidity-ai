import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

const execFileAsync = promisify(execFile);
const databaseUrl = process.env.DATABASE_URL;
const Pool = databaseUrl ? (await import("pg")).Pool : undefined;

test("PostgreSQL custom-format backup restores schema and committed research records", {
  skip: !databaseUrl || !Pool,
}, async () => {
  const sourceName = `ton_liq_backup_src_${process.pid}`;
  const targetName = `ton_liq_backup_dst_${process.pid}`;
  const parsed = new URL(databaseUrl);
  assert.ok(["localhost", "127.0.0.1"].includes(parsed.hostname), "CI backup test expects a loopback PostgreSQL service");
  const port = parsed.port || "5432";
  const user = decodeURIComponent(parsed.username);
  const password = decodeURIComponent(parsed.password);
  const admin = new Pool({ connectionString: databaseUrl, max: 2 });
  const tempDir = await mkdtemp(join(tmpdir(), "ton-liquidity-pg-backup-"));
  const backupPath = join(tempDir, "research.dump");
  const sourceUrl = new URL(databaseUrl);
  sourceUrl.pathname = `/${sourceName}`;
  const targetUrl = new URL(databaseUrl);
  targetUrl.pathname = `/${targetName}`;
  const docker = async (args) => {
    await execFileAsync("docker", [
      "run", "--rm", "--network", "host",
      "--mount", `type=bind,src=${tempDir},dst=/backup`,
      "-e", `PGHOST=127.0.0.1`,
      "-e", `PGPORT=${port}`,
      "-e", `PGUSER=${user}`,
      "-e", `PGPASSWORD=${password}`,
      "postgres:16", ...args,
    ], { maxBuffer: 8 * 1024 * 1024 });
  };
  const dropDatabase = async (name) => {
    await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [name]);
    await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
  };

  try {
    await dropDatabase(sourceName);
    await dropDatabase(targetName);
    await admin.query(`CREATE DATABASE "${sourceName}"`);
    await admin.query(`CREATE DATABASE "${targetName}"`);
    const source = new Pool({ connectionString: sourceUrl.toString(), max: 2 });
    try {
      const schema = await readFile(new URL("../docs/postgres-persistence-schema.sql", import.meta.url), "utf8");
      await source.query(schema);
      await source.query(
        "INSERT INTO pool_snapshot_history (pool_id, observed_at, snapshot) VALUES ($1, $2, $3::jsonb)",
        ["backup-restore-pool", "2026-12-30T12:00:00.000Z", JSON.stringify({
          poolId: "backup-restore-pool", dex: "stonfi", poolCurve: "constant_product",
          token0: "TON", token1: "USDT", tvlUsd: 5000, volume24hUsd: 2500,
          feeRate: 0.002, observedAt: "2026-12-30T12:00:00.000Z",
          source: "https://toncenter.com/api/v2",
        })],
      );
      await source.query(
        "INSERT INTO pool_snapshot_heads (pool_id, observed_at) VALUES ($1, $2)",
        ["backup-restore-pool", "2026-12-30T12:00:00.000Z"],
      );
      await source.query(
        "INSERT INTO paper_positions (id, pool_id, opened_at, entry_value_usd, current_value_usd, fees_earned_usd, rewards_earned_usd, estimated_exit_cost_usd, status) VALUES ($1, $2, $3, 100, 104, 3, 1, 0.5, $4)",
        ["backup-restore-position", "backup-restore-pool", "2026-12-30T11:00:00.000Z", "open"],
      );
    } finally {
      await source.end();
    }

    await docker(["pg_dump", "--format=custom", "--no-owner", "--no-privileges",
      "--dbname", sourceName, "--file", "/backup/research.dump"]);
    const { stdout } = await execFileAsync("docker", [
      "run", "--rm", "--network", "host",
      "--mount", `type=bind,src=${tempDir},dst=/backup`,
      "-e", `PGHOST=127.0.0.1`, "-e", `PGPORT=${port}`,
      "-e", `PGUSER=${user}`, "-e", `PGPASSWORD=${password}`,
      "postgres:16", "pg_restore", "--list", "/backup/research.dump",
    ], { maxBuffer: 8 * 1024 * 1024 });
    assert.match(stdout, /pool_snapshot_history/);
    assert.match(stdout, /paper_positions/);
    await docker(["pg_restore", "--exit-on-error", "--no-owner", "--no-privileges",
      "--dbname", targetName, "/backup/research.dump"]);

    const restored = new Pool({ connectionString: targetUrl.toString(), max: 2 });
    try {
      const snapshot = await restored.query(
        "SELECT h.pool_id, h.observed_at, h.snapshot, head.pool_id AS head_pool_id FROM pool_snapshot_history h JOIN pool_snapshot_heads head USING (pool_id, observed_at) WHERE h.pool_id = $1",
        ["backup-restore-pool"],
      );
      assert.equal(snapshot.rows.length, 1, "restored snapshot and head must remain linked");
      assert.equal(snapshot.rows[0].snapshot.tvlUsd, 5000);
      const positions = await restored.query(
        "SELECT id, pool_id, current_value_usd::text AS current_value_usd, status FROM paper_positions WHERE id = $1",
        ["backup-restore-position"],
      );
      assert.deepEqual(positions.rows, [{
        id: "backup-restore-position", pool_id: "backup-restore-pool",
        current_value_usd: "104.000000000000", status: "open",
      }]);
    } finally {
      await restored.end();
    }
  } finally {
    await dropDatabase(sourceName).catch(() => undefined);
    await dropDatabase(targetName).catch(() => undefined);
    await admin.end();
    await rm(tempDir, { recursive: true, force: true });
  }
});
