#!/usr/bin/env bash
set -Eeuo pipefail

BASE_DIR="${MC_BASE_DIR:-/opt/minecraft-bedrock}"
SERVER_DIR="${BASE_DIR}/server"
WATERDOG_DIR="${BASE_DIR}/waterdog"
BACKUP_DIR="${BASE_DIR}/backups"
BDS_SESSION="${MC_BDS_TMUX:-mc-bds}"
WD_SESSION="${MC_WD_TMUX:-mc-waterdog}"
CMD="${1:-status}"

say() { printf '[bedrock-ctl] %s\n' "$*"; }
fail() { printf '[bedrock-ctl] ERROR: %s\n' "$*" >&2; exit 1; }

start_all() {
  if tmux has-session -t "$BDS_SESSION" 2>/dev/null; then
    say "BDS đã chạy trong tmux '$BDS_SESSION' (tránh chạy chồng trên cùng world)."
  else
    tmux new-session -d -s "$BDS_SESSION" -c "$SERVER_DIR" 'LD_LIBRARY_PATH=. ./bedrock_server'
    say "Đã khởi động BDS trong tmux '$BDS_SESSION'."
  fi

  if tmux has-session -t "$WD_SESSION" 2>/dev/null; then
    say "WaterdogPE đã chạy trong tmux '$WD_SESSION'."
  else
    tmux new-session -d -s "$WD_SESSION" -c "$WATERDOG_DIR" 'java -Xms256M -Xmx1G -jar Waterdog.jar'
    say "Đã khởi động WaterdogPE trong tmux '$WD_SESSION'."
  fi
}

stop_all() {
  if tmux has-session -t "$WD_SESSION" 2>/dev/null; then
    tmux send-keys -t "$WD_SESSION" 'end' Enter
    say "Đã gửi lệnh 'end' tới WaterdogPE."
  fi
  if tmux has-session -t "$BDS_SESSION" 2>/dev/null; then
    tmux send-keys -t "$BDS_SESSION" 'stop' Enter
    say "Đã gửi lệnh 'stop' tới BDS."
  fi
  for _ in $(seq 1 20); do
    if ! tmux has-session -t "$BDS_SESSION" 2>/dev/null && ! tmux has-session -t "$WD_SESSION" 2>/dev/null; then
      say "Cả BDS và WaterdogPE đã dừng sạch."
      return 0
    fi
    sleep 1
  done
  say "Cảnh báo: một tiến trình vẫn đang dừng, kiểm tra bằng '$0 status'."
}

status_all() {
  for s in "$BDS_SESSION" "$WD_SESSION"; do
    if tmux has-session -t "$s" 2>/dev/null; then
      say "=== tmux $s (ACTIVE) ==="
      tmux capture-pane -p -S -15 -t "$s"
    else
      say "=== tmux $s (STOPPED) ==="
    fi
  done
}

backup_world() {
  if tmux has-session -t "$BDS_SESSION" 2>/dev/null; then
    fail "Hãy dừng BDS trước khi sao lưu LevelDB ($0 stop)."
  fi
  mkdir -p "$BACKUP_DIR"
  local ts archive
  ts="$(date -u +%Y%m%dT%H%M%SZ)"
  archive="${BACKUP_DIR}/bedrock-worlds-${ts}.tar.gz"
  tar -czf "$archive" -C "$SERVER_DIR" worlds
  sha256sum "$archive" > "${archive}.sha256"
  say "Đã tạo bản sao lưu nhất quán: $archive"
}

case "$CMD" in
  start) start_all ;;
  stop) stop_all ;;
  restart) stop_all; start_all ;;
  status) status_all ;;
  logs)
    TARGET="${2:-$BDS_SESSION}"
    tmux has-session -t "$TARGET" 2>/dev/null || fail "Không có phiên tmux '$TARGET'."
    tmux capture-pane -p -S -100 -t "$TARGET"
    ;;
  backup) backup_world ;;
  *) printf 'Usage: %s {start|stop|restart|status|logs [session]|backup}\n' "$0" >&2; exit 2 ;;
esac
