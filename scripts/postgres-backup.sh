#!/usr/bin/env bash
set -Eeuo pipefail

# Operator-run logical backup. Credentials must come from libpq's protected
# environment/.pgpass mechanism; never pass passwords on this command line.
: "${PGHOST:?PGHOST is required}"
: "${PGUSER:?PGUSER is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${BACKUP_DIR:?BACKUP_DIR must point to an approved backup directory}"

command -v pg_dump >/dev/null 2>&1 || { echo "pg_dump is required" >&2; exit 127; }
command -v pg_restore >/dev/null 2>&1 || { echo "pg_restore is required" >&2; exit 127; }
command -v sha256sum >/dev/null 2>&1 || { echo "sha256sum is required" >&2; exit 127; }

umask 077
mkdir -p -- "$BACKUP_DIR"
if [[ ! -d "$BACKUP_DIR" || -L "$BACKUP_DIR" ]]; then
  echo "BACKUP_DIR must be a real directory, not a symlink" >&2
  exit 1
fi

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
base="ton-liquidity-${PGDATABASE}-${stamp}"
final_dump="$BACKUP_DIR/${base}.dump"
final_sum="$BACKUP_DIR/${base}.dump.sha256"
tmp_dump="$BACKUP_DIR/.${base}.dump.partial.$$"
tmp_sum="$BACKUP_DIR/.${base}.dump.sha256.partial.$$"
dump_published=0
sum_published=0
cleanup() {
  rm -f -- "$tmp_dump" "$tmp_sum"
  if [[ "$dump_published" == "1" && "$sum_published" == "0" ]]; then
    rm -f -- "$final_dump"
  fi
}
trap cleanup EXIT

if [[ -e "$final_dump" || -e "$final_sum" ]]; then
  echo "Refusing to overwrite an existing backup artifact" >&2
  exit 1
fi

pg_dump --format=custom --no-owner --no-privileges --file="$tmp_dump"
test -s "$tmp_dump"
pg_restore --list "$tmp_dump" >/dev/null
digest="$(sha256sum -- "$tmp_dump" | awk '{print $1}')"
printf '%s  %s' "$digest" "$(basename -- "$final_dump")" > "$tmp_sum"
printf '\n' >> "$tmp_sum"
test -s "$tmp_sum"

# Publish with same-directory hard links: ln fails rather than overwriting an
# artifact created concurrently. The checksum sidecar is the completion marker.
ln -- "$tmp_dump" "$final_dump"
dump_published=1
rm -- "$tmp_dump"
ln -- "$tmp_sum" "$final_sum"
sum_published=1
rm -- "$tmp_sum"
trap - EXIT
printf 'Backup created: %s\nChecksum: %s\n' "$final_dump" "$final_sum"
