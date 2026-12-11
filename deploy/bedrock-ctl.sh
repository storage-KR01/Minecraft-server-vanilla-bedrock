#!/usr/bin/env bash
set -Eeuo pipefail

# Quản lý dịch vụ BDS + WaterdogPE + playit thông qua systemd, kèm backup & restore an toàn.
# Không chạy trùng hai BDS trên cùng world; không xóa ngay world hiện tại khi restore.

BASE_DIR="${MC_BASE_DIR:-/opt/minecraft-bedrock}"
SERVER_DIR="${BASE_DIR}/server"
BACKUP_DIR="${BASE_DIR}/backups"
LOCK_FILE="${SERVER_DIR}/.bds.lock"
SERVICE_USER="${MC_USER:-minecraft}"
CMD="${1:-status}"

say() { printf '[bedrock-ctl] %s\n' "$*"; }
fail() { printf '[bedrock-ctl] ERROR: %s\n' "$*" >&2; exit 1; }

ensure_bds_stopped() {
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet minecraft-bds.service 2>/dev/null; then
    fail "minecraft-bds.service đang chạy — hãy dừng sạch bằng '$0 stop' trước."
  fi
  if pgrep -x bedrock_server >/dev/null 2>&1; then
    fail "Tiến trình bedrock_server vẫn đang chạy — hãy dừng sạch trước khi thao tác world."
  fi
  if [[ -e "$LOCK_FILE" ]] && command -v flock >/dev/null 2>&1; then
    if ! (exec 9>"$LOCK_FILE"; flock -n 9); then
      fail "Tệp khóa $LOCK_FILE đang bị tiến trình khác giữ."
    fi
  fi
}

backup_world() {
  ensure_bds_stopped
  [[ -d "${SERVER_DIR}/worlds" ]] || fail "Không tìm thấy thư mục ${SERVER_DIR}/worlds để sao lưu."
  mkdir -p "$BACKUP_DIR"
  local ts archive
  ts="$(date -u +%Y%m%dT%H%M%SZ)"
  archive="${BACKUP_DIR}/bedrock-worlds-${ts}.tar.gz"
  tar -czf "$archive" -C "$SERVER_DIR" worlds
  sha256sum "$archive" > "${archive}.sha256"
  # Kiểm tra tính toàn vẹn ngay sau khi nén
  sha256sum --check --status "${archive}.sha256" || fail "Kiểm tra SHA-256 thất bại sau khi tạo backup."
  tar -tzf "$archive" >/dev/null || fail "Tệp backup không đọc được bằng tar."
  say "Đã tạo và xác minh bản sao lưu nhất quán: $archive"
}

restore_world() {
  local archive="${1:-}"
  [[ -n "$archive" ]] || fail "Thiếu đường dẫn tệp backup. Cách dùng: $0 restore <file.tar.gz>"
  [[ -f "$archive" ]] || fail "Không tìm thấy tệp backup: $archive"
  local sha_file="${archive}.sha256"
  [[ -f "$sha_file" ]] || fail "Thiếu tệp checksum ${sha_file} — từ chối khôi phục khi chưa xác minh SHA-256."

  ensure_bds_stopped

  say "Đang xác minh SHA-256 và cấu trúc tệp backup..."
  sha256sum --check --status "$sha_file" || fail "Checksum SHA-256 không khớp: $archive"

  local listing
  listing="$(tar -tzf "$archive")" || fail "Không thể đọc danh sách tệp trong $archive"
  if printf '%s\n' "$listing" | grep -qE '(^/|\.\./|^\.\.$)'; then
    fail "Phát hiện đường dẫn không an toàn trong archive."
  fi
  if ! printf '%s\n' "$listing" | grep -qE '^worlds(/|$)'; then
    fail "Archive không chứa thư mục gốc 'worlds/'."
  fi

  local ts prev_dir tmp_dir
  ts="$(date -u +%Y%m%dT%H%M%SZ)"
  prev_dir="${SERVER_DIR}/worlds.pre-restore-${ts}"
  tmp_dir="$(mktemp -d "${SERVER_DIR}/.restore.XXXXXX")"
  trap 'rm -rf "$tmp_dir"' RETURN

  tar -xzf "$archive" -C "$tmp_dir" || fail "Giải nén backup vào thư mục tạm thất bại."
  [[ -d "${tmp_dir}/worlds" ]] || fail "Không tìm thấy thư mục worlds/ sau khi giải nén."

  if [[ -d "${SERVER_DIR}/worlds" ]]; then
    mv "${SERVER_DIR}/worlds" "$prev_dir"
    say "Đã đổi tên world hiện tại thành: $prev_dir"
  fi

  if ! mv "${tmp_dir}/worlds" "${SERVER_DIR}/worlds"; then
    if [[ -d "$prev_dir" ]] && [[ ! -d "${SERVER_DIR}/worlds" ]]; then
      mv "$prev_dir" "${SERVER_DIR}/worlds"
      say "Khôi phục lại world cũ từ $prev_dir sau khi chuyển tệp thất bại."
    fi
    fail "Không thể đưa thư mục worlds mới vào ${SERVER_DIR}/worlds."
  fi

  if [[ "$(id -u)" -eq 0 ]] && id -u "$SERVICE_USER" >/dev/null 2>&1; then
    chown -R "${SERVICE_USER}:${SERVICE_USER}" "${SERVER_DIR}/worlds"
  fi
  say "Khôi phục thành công. Bản world trước đó được giữ lại tại: $prev_dir"
}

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
    backup_world
    ;;
  restore)
    restore_world "${2:-}"
    ;;
  *)
    printf 'Usage: %s {start|stop|restart|status|logs [unit]|backup|restore <file.tar.gz>}\n' "$0" >&2
    exit 2
    ;;
esac
