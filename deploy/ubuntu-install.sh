#!/usr/bin/env bash
set -Eeuo pipefail

# Script cài đặt an toàn & chạy lại được (idempotent) trên Ubuntu 22.04/24.04 x86_64.
# Mọi tiến trình game/proxy/tunnel chạy dưới user 'minecraft', không chạy dưới root.
# Không ghi đè dữ liệu world khi chạy lại script.

BDS_VERSION="1.26.65.1"
BDS_URL="https://www.minecraft.net/bedrockdedicatedserver/bin-linux/bedrock-server-${BDS_VERSION}.zip"
BDS_SHA256="4443e58064f5fa96f3464ab46c20cd89b631f7117e4c94d327f48c4eb64f9969"
WATERDOG_URL="https://github.com/WaterdogPE/WaterdogPE/releases/download/latest/Waterdog.jar"
REPO_URL="https://github.com/storage-KR01/Minecraft-server-vanilla-bedrock.git"
REPO_BRANCH="version-26.65"

SERVICE_USER="${MC_USER:-minecraft}"
BASE_DIR="${MC_BASE_DIR:-/opt/minecraft-bedrock}"
REPO_DIR="${BASE_DIR}/repo"
SERVER_DIR="${BASE_DIR}/server"
WATERDOG_DIR="${BASE_DIR}/waterdog"
BACKUP_DIR="${BASE_DIR}/backups"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Vui lòng chạy bằng sudo: sudo bash $0" >&2
  exit 1
fi

echo "[1/7] Cài đặt gói hệ thống và Java CA truststore..."
apt-get update
apt-get install -y git curl unzip tmux openjdk-17-jre-headless ca-certificates ca-certificates-java gpg ufw python3-venv python3-yaml util-linux
update-ca-certificates -f

echo "[2/7] Tạo user dịch vụ '${SERVICE_USER}'..."
if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "/home/${SERVICE_USER}" --shell /bin/bash "$SERVICE_USER"
fi

mkdir -p "$BASE_DIR" "$SERVER_DIR" "$WATERDOG_DIR" "$BACKUP_DIR"
chown -R "${SERVICE_USER}:${SERVICE_USER}" "$BASE_DIR"

echo "[3/7] Clone hoặc cập nhật repo nhánh ${REPO_BRANCH}..."
if [[ ! -d "$REPO_DIR/.git" ]]; then
  sudo -u "$SERVICE_USER" git clone --branch "$REPO_BRANCH" --single-branch "$REPO_URL" "$REPO_DIR"
else
  sudo -u "$SERVICE_USER" git -C "$REPO_DIR" fetch origin "$REPO_BRANCH"
  sudo -u "$SERVICE_USER" git -C "$REPO_DIR" checkout "$REPO_BRANCH"
  sudo -u "$SERVICE_USER" git -C "$REPO_DIR" pull --ff-only origin "$REPO_BRANCH"
fi

echo "[4/7] Tải và kiểm tra SHA-256 cho BDS ${BDS_VERSION}..."
ZIP_PATH="${BASE_DIR}/bedrock-server-${BDS_VERSION}.zip"
if [[ ! -s "$ZIP_PATH" ]]; then
  sudo -u "$SERVICE_USER" curl -fSL -A "Mozilla/5.0" "$BDS_URL" -o "${ZIP_PATH}.part"
  mv "${ZIP_PATH}.part" "$ZIP_PATH"
  chown "${SERVICE_USER}:${SERVICE_USER}" "$ZIP_PATH"
fi
echo "${BDS_SHA256}  ${ZIP_PATH}" | sha256sum --check --status

if [[ ! -f "${SERVER_DIR}/.initialized" ]] && [[ ! -d "${SERVER_DIR}/worlds" ]]; then
  sudo -u "$SERVICE_USER" unzip -qo "$ZIP_PATH" -d "$SERVER_DIR"
  for f in server.properties allowlist.json permissions.json endstone.toml packetlimitconfig.json; do
    [[ -f "${REPO_DIR}/${f}" ]] && sudo -u "$SERVICE_USER" cp -a "${REPO_DIR}/${f}" "${SERVER_DIR}/${f}"
  done
  for d in worlds behavior_packs resource_packs plugins config definitions data; do
    [[ -d "${REPO_DIR}/${d}" ]] && sudo -u "$SERVICE_USER" cp -a "${REPO_DIR}/${d}" "${SERVER_DIR}/"
  done
  chmod u+x "${SERVER_DIR}/bedrock_server"
  sudo -u "$SERVICE_USER" touch "${SERVER_DIR}/.initialized"
else
  echo "Đã phát hiện dữ liệu server/worlds hiện có — giữ nguyên không ghi đè."
fi

echo "[5/7] Cấu hình BDS backend trên 127.0.0.1:19142..."
PROPS="${SERVER_DIR}/server.properties"
set_prop() {
  local key="$1" val="$2"
  if grep -qE "^${key}=" "$PROPS"; then
    sed -i -E "s|^${key}=.*|${key}=${val}|" "$PROPS"
  else
    printf '%s=%s\n' "$key" "$val" >> "$PROPS"
  fi
}
set_prop "transport" "nethernet"
set_prop "server-ip" "127.0.0.1"
set_prop "server-port" "19142"
set_prop "server-portv6" "19143"
set_prop "server-udp-ports" "19142"
set_prop "enable-lan-visibility" "false"
set_prop "max-players" "10"
set_prop "view-distance" "6"
set_prop "tick-distance" "4"
set_prop "allow-list" "true"
# Giữ online-mode=true mặc định; chỉ chuyển thành false sau khi WaterdogPE (online_mode=true) và UFW đã khóa cổng 19142.

echo "[6/7] Tải WaterdogPE, cấu hình mẫu và cài playit agent..."
if [[ ! -s "${WATERDOG_DIR}/Waterdog.jar" ]]; then
  sudo -u "$SERVICE_USER" curl -fSL "$WATERDOG_URL" -o "${WATERDOG_DIR}/Waterdog.jar"
fi
if [[ ! -f "${WATERDOG_DIR}/config.yml" ]] && [[ -f "${REPO_DIR}/deploy/waterdog-config.example.yml" ]]; then
  sudo -u "$SERVICE_USER" cp "${REPO_DIR}/deploy/waterdog-config.example.yml" "${WATERDOG_DIR}/config.yml"
fi
chmod +x "${REPO_DIR}/deploy/check-waterdog-ready.sh" "${REPO_DIR}/deploy/bedrock-ctl.sh"

if ! command -v playit >/dev/null 2>&1; then
  curl -SsL https://playit-cloud.github.io/ppa/key.gpg | gpg --dearmor -o /etc/apt/trusted.gpg.d/playit.gpg
  echo "deb [signed-by=/etc/apt/trusted.gpg.d/playit.gpg] https://playit-cloud.github.io/ppa/data ./" > /etc/apt/sources.list.d/playit-cloud.list
  apt-get update && apt-get install -y playit
fi

echo "[7/7] Cài đặt systemd units & firewall tối thiểu..."
cp "${REPO_DIR}/deploy/systemd/"*.socket "${REPO_DIR}/deploy/systemd/"*.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable minecraft-bds.socket >/dev/null 2>&1 || true

ufw allow 22/tcp >/dev/null || true
ufw deny 19142/tcp >/dev/null || true
ufw deny 19142/udp >/dev/null || true

echo "Hoàn tất cài đặt tại ${BASE_DIR}. Xem deploy/README.md để liên kết playit và bật dịch vụ."
