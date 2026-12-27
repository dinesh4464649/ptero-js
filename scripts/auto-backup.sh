#!/usr/bin/env bash
# Daily backup of the whole panel data: database, secrets, .env, all servers/worlds, playit config.
# Usage: auto-backup.sh [APP_DIR] [BACKUP_DIR] [KEEP]
set -euo pipefail

APP_DIR="${1:-/opt/ptero-js}"
BACKUP_DIR="${2:-/root/ptero-backups}"
KEEP="${3:-7}"

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$BACKUP_DIR/ptero-$STAMP.tar.gz"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Consistent copy of the SQLite database (the live file can be mid-write)
EXTRA=()
if command -v sqlite3 >/dev/null 2>&1 && [ -f "$APP_DIR/storage/database.sqlite" ]; then
    sqlite3 "$APP_DIR/storage/database.sqlite" ".backup '$TMP/database.sqlite'"
    EXTRA=(-C "$TMP" database.sqlite)
fi

# Skip if the disk is almost full (less than 1 GB free)
FREE_KB="$(df -Pk "$BACKUP_DIR" | awk 'NR==2{print $4}')"
if [ "${FREE_KB:-0}" -lt 1048576 ]; then
    echo "[$(date)] Not enough free disk space, backup skipped" >&2
    exit 1
fi

tar -czf "$OUT" \
    --exclude='storage/backups' \
    --exclude='storage/logs' \
    --exclude='storage/database.sqlite-wal' \
    --exclude='storage/database.sqlite-shm' \
    $( [ ${#EXTRA[@]} -gt 0 ] && echo "--exclude=storage/database.sqlite" ) \
    -C "$APP_DIR" storage $( [ -f "$APP_DIR/.env" ] && echo .env ) \
    "${EXTRA[@]}"

# Keep only the newest $KEEP backups
ls -1t "$BACKUP_DIR"/ptero-*.tar.gz 2>/dev/null | tail -n +"$((KEEP + 1))" | xargs -r rm -f

echo "[$(date)] Backup done: $OUT ($(du -h "$OUT" | cut -f1))"
