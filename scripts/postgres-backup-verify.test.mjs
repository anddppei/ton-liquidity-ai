import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

const execFileAsync = promisify(execFile);
const script = new URL("./postgres-backup-verify.sh", import.meta.url);

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "ton-liquidity-backup-verify-"));
  const backupDir = join(root, "backups");
  await mkdir(backupDir);
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const dump = join(backupDir, `ton-liquidity-test_db-${stamp}.dump`);
  await writeFile(dump, "verified postgres archive\n");
  const { stdout } = await execFileAsync("sha256sum", ["--", dump]);
  const digest = stdout.split(/\s+/)[0];
  const sum = `${dump}.sha256`;
  await writeFile(sum, `${digest}  ${basename(dump)}\n`);
  const env = { ...process.env, PGDATABASE: "test_db", BACKUP_DIR: backupDir, MAX_BACKUP_AGE_SECONDS: "3600" };
  return { root, backupDir, dump, sum, env };
}

test("backup verifier accepts the newest fresh backup with a valid checksum", async () => {
  const f = await fixture();
  try {
    const result = await execFileAsync("bash", [script.pathname], { env: f.env });
    assert.match(result.stdout, /Backup verified:/);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("backup verifier rejects a missing checksum sidecar", async () => {
  const f = await fixture();
  try {
    await rm(f.sum);
    await assert.rejects(execFileAsync("bash", [script.pathname], { env: f.env }), /missing its checksum sidecar/);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("backup verifier rejects a stale backup", async () => {
  const f = await fixture();
  try {
    const old = new Date(Date.now() - 7200 * 1000);
    await utimes(f.dump, old, old);
    await assert.rejects(execFileAsync("bash", [script.pathname], { env: f.env }), /backup is stale/);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("backup verifier rejects checksum tampering", async () => {
  const f = await fixture();
  try {
    await writeFile(f.dump, "tampered archive\n");
    await assert.rejects(execFileAsync("bash", [script.pathname], { env: f.env }), /Checksum sidecar content is invalid/);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});
test("backup verifier rejects a future-dated backup", async () => {
  const f = await fixture();
  try {
    const future = new Date(Date.now() + 7200 * 1000);
    await utimes(f.dump, future, future);
    await assert.rejects(execFileAsync("bash", [script.pathname], { env: f.env }), /modification time is in the future/);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("backup verifier rejects a symlink checksum sidecar", async () => {
  const f = await fixture();
  try {
    const realSidecar = join(f.backupDir, "real.sha256");
    await writeFile(realSidecar, await readFile(f.sum));
    await rm(f.sum);
    await (await import("node:fs/promises")).symlink(realSidecar, f.sum);
    await assert.rejects(execFileAsync("bash", [script.pathname], { env: f.env }), /missing its checksum sidecar/);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("backup verifier rejects an unsafe age threshold", async () => {
  const f = await fixture();
  try {
    const env = { ...f.env, MAX_BACKUP_AGE_SECONDS: "999999999999999999999999" };
    await assert.rejects(execFileAsync("bash", [script.pathname], { env }), /MAX_BACKUP_AGE_SECONDS must be a positive integer/);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});
