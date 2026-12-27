#!/usr/bin/env bash
# One-time setup: runs auto-backup.sh every day at 03:00 (server time) via cron.
set -euo pipefail
APP_DIR="${1:-/opt/ptero-js}"
BACKUP_DIR="${2:-/root/ptero-backups}"
chmod +x "$APP_DIR/scripts/auto-backup.sh"
LINE="0 3 * * * $APP_DIR/scripts/auto-backup.sh $APP_DIR $BACKUP_DIR 7 >> /var/log/ptero-backup.log 2>&1"
( crontab -l 2>/dev/null | grep -v 'auto-backup.sh' ; echo "$LINE" ) | crontab -
echo "Auto backup enabled: daily 03:00, keeping last 7, saved in $BACKUP_DIR"
echo "Running first backup now..."
"$APP_DIR/scripts/auto-backup.sh" "$APP_DIR" "$BACKUP_DIR" 7
