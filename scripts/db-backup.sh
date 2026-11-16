#!/usr/bin/env bash
# Save a copy of the Panopticon database to a file.
#   scripts/db-backup.sh                    -> ~/panopticon-backups/panopticon-<date-time>.dump
#   scripts/db-backup.sh /some/folder       -> /some/folder/panopticon-<date-time>.dump
# Needs the stack running (docker compose up). Restore with scripts/db-restore.sh <file>.
# Backups go outside the repo on purpose: they hold employee names and must never be committed.
set -euo pipefail
cd "$(dirname "$0")/.."

out_dir="${1:-$HOME/panopticon-backups}"
mkdir -p "$out_dir"
file="$out_dir/panopticon-$(date +%Y%m%d-%H%M%S).dump"

# pg_dump runs inside the db container, so nothing needs installing on this machine.
# -Fc = Postgres's compressed "custom" format, which pg_restore understands.
# The $POSTGRES_* variables are expanded inside the container (single quotes), so this
# follows whatever user and database name the container was started with.
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$file"

echo "Backup written: $file ($(du -h "$file" | cut -f1))"
