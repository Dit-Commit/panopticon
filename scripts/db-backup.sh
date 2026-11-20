#!/usr/bin/env bash
# Save a copy of the Panopticon database to a file.
#   scripts/db-backup.sh                          -> ~/panopticon-backups/panopticon-<date-time>.dump
#   scripts/db-backup.sh /some/folder             -> /some/folder/panopticon-<date-time>.dump
#   scripts/db-backup.sh [folder] --keep-days 90  -> also delete this folder's dumps older than 90 days
# Needs the stack running (docker compose up). Restore with scripts/db-restore.sh <file>.
# Backups go outside the repo on purpose: they hold employee names and must never be committed.
#
# GDPR issue #14: a dump holds the same personal data as the database, so
#   - it is readable by its owner only (folder 0700, file 0600);
#   - --keep-days deletes older dumps after a successful backup, so events the server's
#     retention deleted (90 days) don't live on in old dumps. Off unless given, so nobody's
#     backups disappear by surprise; without it the script says how many dumps are older
#     than 90 days;
#   - encryption at rest is the host's job: keep the folder on an encrypted disk.
set -euo pipefail
cd "$(dirname "$0")/.."

out_dir="$HOME/panopticon-backups"
keep_days=""
while [ $# -gt 0 ]; do
  case "$1" in
    --keep-days)
      [ $# -ge 2 ] || { echo "--keep-days needs a number of days" >&2; exit 2; }
      keep_days="$2"; shift 2 ;;
    --keep-days=*) keep_days="${1#*=}"; shift ;;
    -*) echo "unknown option $1" >&2; exit 2 ;;
    *) out_dir="$1"; shift ;;
  esac
done
if [ -n "$keep_days" ] && ! [[ "$keep_days" =~ ^[1-9][0-9]*$ ]]; then
  echo "--keep-days must be a whole number of days, at least 1" >&2
  exit 2
fi

# Owner-only from here on: the folder and every file this script creates.
umask 077
mkdir -p "$out_dir"
chmod 700 "$out_dir"
file="$out_dir/panopticon-$(date +%Y%m%d-%H%M%S).dump"

# A failed dump must not leave a half-written file that looks like a backup.
trap 'rm -f "$file"' ERR

# pg_dump runs inside the db container, so nothing needs installing on this machine.
# -Fc = Postgres's compressed "custom" format, which pg_restore understands.
# The $POSTGRES_* variables are expanded inside the container (single quotes), so this
# follows whatever user and database name the container was started with.
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$file"
[ -s "$file" ] || { echo "backup is empty; nothing kept" >&2; rm -f "$file"; exit 1; }
trap - ERR

echo "Backup written: $file ($(du -h "$file" | cut -f1))"

# Only this script's own dumps, only in this folder (not subfolders), never the one just written.
if [ -n "$keep_days" ]; then
  old=$(find "$out_dir" -maxdepth 1 -type f -name 'panopticon-*.dump' ! -path "$file" -mtime +"$keep_days" -print -delete | wc -l)
  echo "Deleted $old dump(s) older than $keep_days days from $out_dir"
else
  old=$(find "$out_dir" -maxdepth 1 -type f -name 'panopticon-*.dump' -mtime +90 | wc -l)
  if [ "$old" -gt 0 ]; then
    echo "Note: $old dump(s) in $out_dir are older than 90 days and still hold data the server has" \
         "already deleted. Run with --keep-days 90 to remove them."
  fi
fi
