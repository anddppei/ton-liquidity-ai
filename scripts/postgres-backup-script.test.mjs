import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

const execFileAsync = promisify(execFile);
const script = new URL("./postgres-backup.sh", import.meta.url);

test("PostgreSQL backup script publishes a verified dump and portable checksum", async () => {
  const root = await mkdtemp(join(tmpdir(), "ton-liquidity-backup-script-"));
  const bin = join(root, "bin");
  const backupDir = join(root, "backups");
  await mkdir(bin);
  await mkdir(backupDir);
  const pgDump = join(bin, "pg_dump");
  const pgRestore = join(bin, "pg_restore");
  await writeFile(pgDump, '#!/usr/bin/env bash\nset -euo pipefail\nwhile (($#)); do if [[ "$1" == "--file="* ]]; then out="${1#--file=}"; printf "test postgres archive\\n" > "$out"; exit 0; fi; shift; done\necho "missing --file" >&2; exit 2\n');
  await writeFile(pgRestore, '#!/usr/bin/env bash\nset -euo pipefail\n[[ "$1" == "--list" && -s "$2" ]] || exit 3\necho "archive contents"\n');
  await chmod(pgDump, 0o755);
  await chmod(pgRestore, 0o755);
  try {
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, PGHOST: "127.0.0.1", PGUSER: "test", PGDATABASE: "test_db", BACKUP_DIR: backupDir };
    const result = await execFileAsync("bash", [script.pathname], { env });
    assert.match(result.stdout, /Backup created:/);
    const files = await readdir(backupDir);
    assert.equal(files.length, 2);
    const dumpName = files.find((name) => name.endsWith(".dump"));
    const checksumName = files.find((name) => name.endsWith(".dump.sha256"));
    assert.ok(dumpName);
    assert.ok(checksumName);
    const checksum = await readFile(join(backupDir, checksumName), "utf8");
    assert.ok(checksum.endsWith("\n"), "checksum sidecar must end with a real newline");
    assert.equal(checksum.trim().slice(66), dumpName);
    assert.match(checksum.trim().slice(0, 64), /^[a-f0-9]{64}$/);
    await execFileAsync("sha256sum", ["--check", checksumName], { cwd: backupDir });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("PostgreSQL backup script fails closed when pg_dump fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "ton-liquidity-backup-failure-"));
  const bin = join(root, "bin");
  const backupDir = join(root, "backups");
  await mkdir(bin);
  await mkdir(backupDir);
  const pgDump = join(bin, "pg_dump");
  const pgRestore = join(bin, "pg_restore");
  await writeFile(pgDump, '#!/usr/bin/env bash\necho "dump failed" >&2\nexit 9\n');
  await writeFile(pgRestore, '#!/usr/bin/env bash\nexit 0\n');
  await chmod(pgDump, 0o755);
  await chmod(pgRestore, 0o755);
  try {
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, PGHOST: "127.0.0.1", PGUSER: "test", PGDATABASE: "test_db", BACKUP_DIR: backupDir };
    await assert.rejects(execFileAsync("bash", [script.pathname], { env }));
    assert.deepEqual(await readdir(backupDir), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("PostgreSQL backup script removes an unpublished dump when archive inspection fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "ton-liquidity-backup-inspection-failure-"));
  const bin = join(root, "bin");
  const backupDir = join(root, "backups");
  await mkdir(bin);
  await mkdir(backupDir);
  const pgDump = join(bin, "pg_dump");
  const pgRestore = join(bin, "pg_restore");
  await writeFile(pgDump, '#!/usr/bin/env bash\\nset -euo pipefail\\nwhile (($#)); do if [[ "$1" == "--file="* ]]; then out="${1#--file=}"; printf "archive\\n" > "$out"; exit 0; fi; shift; done\\nexit 2\\n');
  await writeFile(pgRestore, '#!/usr/bin/env bash\\necho "invalid archive" >&2\\nexit 4\\n');
  await chmod(pgDump, 0o755);
  await chmod(pgRestore, 0o755);
  try {
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, PGHOST: "127.0.0.1", PGUSER: "test", PGDATABASE: "test_db", BACKUP_DIR: backupDir };
    await assert.rejects(execFileAsync("bash", [script.pathname], { env }));
    assert.deepEqual(await readdir(backupDir), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("PostgreSQL backup script refuses to overwrite a timestamp collision", async () => {
  const root = await mkdtemp(join(tmpdir(), "ton-liquidity-backup-collision-"));
  const bin = join(root, "bin");
  const backupDir = join(root, "backups");
  await mkdir(bin);
  await mkdir(backupDir);
  const date = join(bin, "date");
  const pgDump = join(bin, "pg_dump");
  const pgRestore = join(bin, "pg_restore");
  const existingName = "ton-liquidity-test_db-20261231T000000Z.dump";
  const existingPath = join(backupDir, existingName);
  await writeFile(date, '#!/usr/bin/env bash\\nprintf "20261231T000000Z\\n"\\n');
  await writeFile(pgDump, '#!/usr/bin/env bash\\nexit 99\\n');
  await writeFile(pgRestore, '#!/usr/bin/env bash\\nexit 99\\n');
  await writeFile(existingPath, "preserve this backup\\n");
  await chmod(date, 0o755);
  await chmod(pgDump, 0o755);
  await chmod(pgRestore, 0o755);
  try {
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, PGHOST: "127.0.0.1", PGUSER: "test", PGDATABASE: "test_db", BACKUP_DIR: backupDir };
    await assert.rejects(execFileAsync("bash", [script.pathname], { env }));
    assert.equal(await readFile(existingPath, "utf8"), "preserve this backup\\n");
    assert.deepEqual(await readdir(backupDir), [existingName]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
