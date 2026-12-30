# PostgreSQL backup and restore runbook

## Scope and safety

This runbook describes an operator-controlled logical backup for the generic HTTP persistence database: `pool_snapshot_history`, `pool_snapshot_heads`, and `paper_positions`. It is not an automated backup service. The application remains paper/research only; recovery does not enable wallet signing or real transaction execution.

Use a dedicated database role with only the permissions required for backup/restore. Do not put database passwords in shell history, command-line arguments, repository files, CI logs, or chat. Prefer a protected `.pgpass` file (mode `0600`) or hosting-provider secret injection. Keep backups outside the database host and restrict access to the backup location.

## Pre-backup checks

1. Confirm the target database and environment; never use production as a restore-test target.
2. Use PostgreSQL client tools compatible with the server, preferably the same major version.
3. Confirm temporary space and an approved encrypted off-host destination.
4. Record database identity, server version, UTC backup time, operator/change reference, and retention expiry. Do not record credentials.

## Create a custom-format logical backup

Use the guarded repository script after installing compatible PostgreSQL client tools. Set `PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE`, and `BACKUP_DIR` in the protected operator environment and configure `.pgpass` securely:

```sh
bash scripts/postgres-backup.sh
```

The script uses a restrictive umask, refuses a symlink backup directory and existing timestamped artifacts, writes to temporary files, verifies that the dump is non-empty and readable by `pg_restore --list`, calculates a portable SHA-256 sidecar, and publishes the dump before the checksum completion marker. Consumers should ignore any dump that has no matching `.dump.sha256` sidecar. The script does not encrypt, upload, schedule, or apply retention to backups; those remain hosting/operations responsibilities.

Upload the dump, checksum, and table-of-contents record to approved off-host storage using the organization's authenticated transfer mechanism. Enable encryption at rest and in transit; if client-side encryption is required, use the approved KMS/key-management workflow. Never store encryption keys beside the backup. Verify the uploaded checksum and access policy. Apply an approved retention policy and test expiry controls.

## Restore drill into an isolated database

Provision an empty isolated PostgreSQL database on a compatible major version. Set protected `PGHOST`, `PGPORT`, `PGUSER`, and `PGDATABASE` values for the restore target. Retrieve and, where applicable, decrypt the backup through the approved access path. Verify integrity before restore:

```sh
sha256sum --check "${DUMP_FILE}.sha256"
pg_restore --list "$DUMP_FILE"
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$PGDATABASE" "$DUMP_FILE"
```

Run read-only checks against the restored database:

```sql
SELECT count(*) AS snapshot_history_rows FROM pool_snapshot_history;
SELECT count(*) AS snapshot_head_rows FROM pool_snapshot_heads;
SELECT count(*) AS paper_position_rows FROM paper_positions;
SELECT count(*) AS orphan_heads
FROM pool_snapshot_heads h
LEFT JOIN pool_snapshot_history s
  ON s.pool_id = h.pool_id AND s.observed_at = h.observed_at
WHERE s.pool_id IS NULL;
```

Expected `orphan_heads` is zero. Compare row counts and selected records against the source/backup manifest where available. Start a non-production application instance pointed only at the restored database and verify startup schema checks, `/ready`, dashboard reads, and paper-position reads. Keep it isolated from production users and providers.

## Recovery and operational controls

- Define and approve RPO/RTO targets before production use; this repository does not define them.
- Automate scheduled backups only after selecting encrypted off-host storage, a least-privilege identity, retention policy, alerting, and failure handling.
- Monitor last successful backup time, backup age, size, checksum/upload status, and restore-drill age. Alert on missed or stale backups and failed restores.
- Perform recurring restore drills into isolated databases and record duration, validation results, operator, and corrective actions.
- Configure and test the database provider's WAL/archive/PITR facility separately. A `pg_dump` logical backup alone does not provide point-in-time recovery.
- For database-host or managed-service failure, follow the provider's failover/recovery procedure; this runbook does not configure replication or failover.
- Protect backup objects and keys with separate access controls, audit access, and test key recovery. A backup that cannot be decrypted is not usable.
- Before a production restore, obtain required change approval, stop or isolate writers, select the correct recovery point, preserve the failed environment for investigation, and verify application compatibility before reopening traffic.

## Current verification boundary

CI #627 passed `scripts/postgres-backup-restore.test.mjs` against ephemeral PostgreSQL 16. The automated test creates a custom-format dump, inspects it, restores it into a separate database, and checks representative snapshot/head and paper-position records. It does not exercise encryption, remote storage, scheduling, retention, production credentials, PITR, host failure, managed failover, or a production restore drill. Do not describe those controls as deployed until configured and independently verified.
