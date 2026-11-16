#!/usr/bin/env bash
# Put a backup made by scripts/db-backup.sh back into the database.
#   scripts/db-restore.sh ~/panopticon-backups/panopticon-20261116-181500.dump
# WARNING: this replaces the current tables and their data with the ones from the file.
set -euo pipefail
cd "$(dirname "$0")/.."

file="${1:?usage: scripts/db-restore.sh <backup file>}"
[ -f "$file" ] || { echo "No such file: $file" >&2; exit 1; }

read -r -p "Replace the current database with $file? Type yes: " answer
[ "$answer" = "yes" ] || { echo "Cancelled."; exit 1; }

# Stop the server so nothing writes while the tables are being replaced.
docker compose stop server

# --clean --if-exists: drop each table before recreating it from the file.
# --single-transaction: all or nothing; if anything fails, the database is left as it was.
docker compose exec -T db sh -c \
  'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner --single-transaction' < "$file"

docker compose start server
echo "Restored from $file. The server is running again."
