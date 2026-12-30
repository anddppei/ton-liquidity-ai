import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

const execFileAsync = promisify(execFile);
const script = new URL("./postgres-backup-retention.sh", import.meta.url);
const names = ["20261228T000000Z", "20261229T000000Z", "20261230T000000Z"];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "ton-liquidity-backup-retention-"));
  const backupDir = join(root, "backups");
  await mkdir(backupDir);
  const dumps = [];
  for (const stamp of names) {
    const dump = join(backupDir, `ton-liquidity-test_db-${stamp}.dump`);
    await writeFile(dump, `archive ${stamp}\n`);
    const { stdout } = await execFileAsync("sha256sum", ["--", dump]);
    const digest = stdout.split(/\s+/)[0];
    await writeFile(`${dump}.sha256`, `${digest}  ${basename(dump)}\n`);
    dumps.push(dump);
  }
  const env = { ...process.env, PGDATABASE: 'test_db', BACKUP_DIR: backupDir, BACKUP_KEEP_COUNT: '2' };
  return { root, backupDir, dumps, env };
}

test("retention defaults to dry-run and leaves all backup files untouched", async () => {
  const f = await fixture();
  try {
    const result = await execFileAsync("bash", [script.pathname], { env: f.env });
    assert.match(result.stdout, /Dry-run only: 1 old backup pair/);
    assert.equal((await readdir(f.backupDir)).length, 6);
    assert.equal(await readFile(f.dumps[0], 'utf8'), 'archive 20261228T000000Z\n');
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("retention apply removes only oldest valid pairs and keeps newest configured count", async () => {
  const f = await fixture();
  try {
    const env = { ...f.env, APPLY: "1" };
    const result = await execFileAsync("bash", [script.pathname], { env });
    assert.match(result.stdout, /removed 1 old backup pair/);
    assert.deepEqual((await readdir(f.backupDir)).sort(), [
      "ton-liquidity-test_db-20261229T000000Z.dump",
      "ton-liquidity-test_db-20261229T000000Z.dump.sha256",
      "ton-liquidity-test_db-20261230T000000Z.dump",
      "ton-liquidity-test_db-20261230T000000Z.dump.sha256"
    ]);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("retention preserves unrelated files and incomplete or symlinked backup artifacts", async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.backupDir, "keep-me.txt"), "unrelated");
    await rm(`${f.dumps[0]}.sha256`);
    const target = join(f.backupDir, "external.sha256");
    await writeFile(target, "not a backup sidecar\n");
    await rm(`${f.dumps[1]}.sha256`);
    await symlink(target, `${f.dumps[1]}.sha256`);
    await writeFile(f.dumps[2], "tampered archive\\n");
    const env = { ...f.env, BACKUP_KEEP_COUNT: "1", APPLY: "1" };
    const result = await execFileAsync("bash", [script.pathname], { env });
    assert.match(result.stderr, /Skipping backup without a regular checksum sidecar/);
    assert.match(result.stderr, /Skipping backup with an invalid checksum/);
    assert.equal(await readFile(join(f.backupDir, 'keep-me.txt'), 'utf8'), 'unrelated');
    assert.equal(await readFile(f.dumps[0], 'utf8'), 'archive 20261228T000000Z\n');
    assert.equal(await readFile(f.dumps[1], 'utf8'), 'archive 20261229T000000Z\n');
    assert.equal(await readFile(`${f.dumps[2]}.sha256`, 'utf8').then(x => x.length > 0), true);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("retention rejects unsafe keep counts and apply values", async () => {
  const f = await fixture();
  try {
    await assert.rejects(execFileAsync("bash", [script.pathname], { env: { ...f.env, BACKUP_KEEP_COUNT: "0" } }), /BACKUP_KEEP_COUNT must be a positive integer/);
    await assert.rejects(execFileAsync("bash", [script.pathname], { env: { ...f.env, APPLY: "yes" } }), /APPLY must be 0/);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});
