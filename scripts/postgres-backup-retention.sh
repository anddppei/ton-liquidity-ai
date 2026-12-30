#!/usr/bin/env bash
set -Eeuo pipefail

# Safe PostgreSQL backup retention. Dry-run unless APPLY=1 is explicit.
: "${PGDATABASE:?PGDATABASE is required}"
: "${BACKUP_DIR:?BACKUP_DIR must point to an approved backup directory}"
BACKUP_KEEP_COUNT="${BACKUP_KEEP_COUNT:-7}"
APPLY="${APPLY:-0}"

if [[ ! "$PGDATABASE" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]]; then
  echo "PGDATABASE contains characters unsafe for backup filename matching" >&2
  exit 2
fi
if [[ ! "$BACKUP_KEEP_COUNT" =~ ^[1-9][0-9]{0,5}$ ]] || (( BACKUP_KEEP_COUNT > 100000 )); then
  echo "BACKUP_KEEP_COUNT must be a positive integer no greater than 100000" >&2
  exit 2
fi
if [[ "$APPLY" != "0" && "$APPLY" != "1" ]]; then
  echo "APPLY must be 0 (dry-run) or 1" >&2
  exit 2
fi
command -v sha256sum >/dev/null 2>&1 || { echo "sha256sum is required" >&2; exit 127; }
if [[ ! -d "$BACKUP_DIR" || -L "$BACKUP_DIR" ]]; then
  echo "BACKUP_DIR must be a real directory, not a symlink" >&2
  exit 1
fi

shopt -s nullglob
backups=("$BACKUP_DIR"/ton-liquidity-"$PGDATABASE"-????????T??????Z.dump)
complete=()
for dump in "${backups[@]}"; do
  name="$(basename -- "$dump")"
  prefix="ton-liquidity-${PGDATABASE}-"
  stamp="${name#"$prefix"}"
  stamp="${stamp%.dump}"
  if [[ "$name" != "$prefix"* || ! "$stamp" =~ ^[0-9]{8}T[0-9]{6}Z$ ]]; then
    printf "Skipping non-canonical backup filename: %s\n" "$dump" >&2
    continue
  fi
  sum="${dump}.sha256"
  if [[ ! -f "$dump" || -L "$dump" || ! -s "$dump" ]]; then
    printf 'Skipping unsafe or empty backup artifact: %s\n' "$dump" >&2
    continue
  fi
  if [[ ! -f "$sum" || -L "$sum" || ! -s "$sum" ]]; then
    printf 'Skipping backup without a regular checksum sidecar: %s\n' "$dump" >&2
    continue
  fi
  if ! (cd -- "$BACKUP_DIR" && sha256sum --check --status "$(basename -- "$sum")"); then
    printf 'Skipping backup with an invalid checksum: %s\n' "$dump" >&2
    continue
  fi
  complete+=("$dump")
done

count=${#complete[@]}
if (( count <= BACKUP_KEEP_COUNT )); then
  printf 'Retention: %d complete backup(s), keeping %d; nothing to remove.\n' "$count" "$BACKUP_KEEP_COUNT"
  exit 0
fi

remove_count=$((count - BACKUP_KEEP_COUNT))
for ((i = 0; i < remove_count; i++)); do
  dump="${complete[$i]}"
  sum="${dump}.sha256"
  # Re-check immediately before removal; never follow symlinks or remove
  # artifacts that changed after the initial scan.
  if [[ ! -f "$dump" || -L "$dump" || ! -f "$sum" || -L "$sum" ]]; then
    printf 'Refusing changed or unsafe artifact; manual review required: %s\n' "$dump" >&2
    exit 1
  fi
  if ! (cd -- "$BACKUP_DIR" && sha256sum --check --status "$(basename -- "$sum")"); then
    printf 'Refusing backup whose checksum changed during retention: %s\n' "$dump" >&2
    exit 1
  fi
  if [[ "$APPLY" == "1" ]]; then
    rm -- "$dump" "$sum"
    printf 'Removed expired backup pair: %s\n' "$dump"
  else
    printf 'Would remove expired backup pair: %s\n' "$dump"
  fi
done
if [[ "$APPLY" == "1" ]]; then
  printf 'Retention applied: removed %d old backup pair(s); kept %d.\n' "$remove_count" "$BACKUP_KEEP_COUNT"
else
  printf 'Dry-run only: %d old backup pair(s) would be removed. Set APPLY=1 to apply.\n' "$remove_count"
fi
