#!/usr/bin/env bash
set -Eeuo pipefail

# Quản lý dịch vụ BDS + WaterdogPE + playit thông qua systemd (hoặc backup nhất quán).
# Chống chạy trùng hai BDS trên cùng world và không dùng SIGKILL khi dừng bình thường.

BASE_DIR="${MC_BASE_DIR:-/opt/minecraft-bedrock}"
SERVER_DIR="${BASE_DIR}/server"
BACKUP_DIR="${BASE_DIR}/backups"
CMD="${1:-status}"

say() { printf '[bedrock-ctl] %s\n' "$*"; }
fail() { printf '[bedrock-ctl] ERROR: %s\n' "$*" >&2; exit 1; }

case "$CMD" in
  start)
    sudo systemctl start minecraft-bds.socket minecraft-bds.service waterdogpe.service playit.service
    ;;
  stop)
    sudo systemctl stop playit.service waterdogpe.service minecraft-bds.service
    ;;
  restart)
    sudo systemctl stop playit.service waterdogpe.service minecraft-bds.service
    sudo systemctl start minecraft-bds.socket minecraft-bds.service waterdogpe.service playit.service
    ;;
  status)
    systemctl status minecraft-bds.service waterdogpe.service playit.service --no-pager || true
    ;;
  logs)
    UNIT="${2:-minecraft-bds.service}"
    journalctl -u "$UNIT" -n 80 --no-pager
    ;;
  backup)
    if systemctl is-active --quiet minecraft-bds.service || pgrep -x bedrock_server >/dev/null 2>&1; then
      fail "BDS đang chạy — hãy dừng sạch bằng '$0 stop' trước khi sao lưu LevelDB."
    fi
    mkdir -p "$BACKUP_DIR"
    ts="$(date -u +%Y%m%dT%H%M%SZ)"
    archive="${BACKUP_DIR}/bedrock-worlds-${ts}.tar.gz"
    tar -czf "$archive" -C "$SERVER_DIR" worlds
    sha256sum "$archive" > "${archive}.sha256"
    say "Đã tạo bản sao lưu nhất quán: $archive"
    ;;
  *)
    printf 'Usage: %s {start|stop|restart|status|logs [unit]|backup}\n' "$0" >&2
    exit 2
    ;;
esac
