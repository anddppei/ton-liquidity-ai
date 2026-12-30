#!/usr/bin/env bash
set -Eeuo pipefail

# Verify the newest completed operator backup and enforce a maximum age.
: "${PGDATABASE:?PGDATABASE is required}"
: "${BACKUP_DIR:?BACKUP_DIR must point to an approved backup directory}"
MAX_BACKUP_AGE_SECONDS="${MAX_BACKUP_AGE_SECONDS:-86400}"
if [[ ! "$MAX_BACKUP_AGE_SECONDS" =~ ^[1-9][0-9]{0,9}$ ]] || (( MAX_BACKUP_AGE_SECONDS > 2147483647 )); then
  echo "MAX_BACKUP_AGE_SECONDS must be a positive integer no greater than 2147483647" >&2
  exit 2
fi
command -v sha256sum >/dev/null 2>&1 || { echo "sha256sum is required" >&2; exit 127; }
command -v stat >/dev/null 2>&1 || { echo "stat is required" >&2; exit 127; }
command -v date >/dev/null 2>&1 || { echo "date is required" >&2; exit 127; }
if [[ ! -d "$BACKUP_DIR" || -L "$BACKUP_DIR" ]]; then
  echo "BACKUP_DIR must be a real directory, not a symlink" >&2
  exit 1
fi

shopt -s nullglob
backups=("$BACKUP_DIR"/ton-liquidity-"$PGDATABASE"-????????T??????Z.dump)
if (( ${#backups[@]} == 0 )); then
  echo "No PostgreSQL backups found for database: $PGDATABASE" >&2
  exit 1
fi

# UTC timestamp filenames sort chronologically; inspect the newest artifact.
dump="${backups[${#backups[@]}-1]}"
sum="${dump}.sha256"
if [[ ! -f "$dump" || -L "$dump" || ! -s "$dump" ]]; then
  echo "Newest backup is not a non-empty regular file" >&2
  exit 1
fi
if [[ ! -f "$sum" || -L "$sum" || ! -s "$sum" ]]; then
  echo "Newest backup is missing its checksum sidecar" >&2
  exit 1
fi

expected_digest="$(sha256sum -- "$dump" | awk '{print $1}')"
expected_line="${expected_digest}  $(basename -- "$dump")"
IFS= read -r actual_line < "$sum" || { echo "Checksum sidecar has no complete line" >&2; exit 1; }
if [[ "$actual_line" != "$expected_line" || "$(wc -l < "$sum")" -ne 1 ]]; then
  echo "Checksum sidecar content is invalid" >&2
  exit 1
fi
if [[ "$(tail -c 1 -- "$sum" | wc -l)" -ne 1 ]]; then
  echo "Checksum sidecar must end with a newline" >&2
  exit 1
fi
if ! (cd -- "$(dirname -- "$dump")" && sha256sum --check --status "$(basename -- "$sum")"); then
  echo "Backup checksum verification failed" >&2
  exit 1
fi

now="$(date -u +%s)"
modified="$(stat -c %Y -- "$dump")"
age=$((now - modified))
if (( age < 0 )); then
  echo "Backup modification time is in the future" >&2
  exit 1
fi
if (( age > MAX_BACKUP_AGE_SECONDS )); then
  echo "Newest PostgreSQL backup is stale: ${age}s old (limit ${MAX_BACKUP_AGE_SECONDS}s)" >&2
  exit 1
fi
printf 'Backup verified: %s (age %ss)\n' "$dump" "$age"
