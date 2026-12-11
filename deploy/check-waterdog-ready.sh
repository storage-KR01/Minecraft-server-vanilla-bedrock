#!/usr/bin/env bash
set -Eeuo pipefail

CFG="${1:-/opt/minecraft-bedrock/waterdog/config.yml}"
if [[ ! -s "$CFG" ]]; then
  echo "Thiếu $CFG — hãy copy từ deploy/waterdog-config.example.yml và cấu hình tunnel trước." >&2
  exit 78
fi

python3 - "$CFG" << 'EOF'
import sys, yaml
with open(sys.argv[1], "r", encoding="utf-8") as f:
    data = yaml.safe_load(f) or {}

neth = data.get("nethernet") or {}
sig = neth.get("signaling") or {}
mode = sig.get("mode", "builtin")
nxs = sig.get("nxs") or {}
token = str(nxs.get("token") or "").strip()
endpoint = str(nxs.get("endpoint") or "").strip()

if mode in ("nxs", "hybrid"):
    if not endpoint.startswith("https://"):
        print("nethernet.signaling.nxs.endpoint chưa được cấu hình hợp lệ (https://...).", file=sys.stderr)
        sys.exit(78)
    if not token and "warden.cloud" not in endpoint:
        print("nethernet.signaling.nxs.token đang trống — hãy dán token từ playit.gg trước khi bật service.", file=sys.stderr)
        sys.exit(78)

if not data.get("online_mode", False):
    print("Cảnh báo bảo mật: online_mode phải được bật (true) trên WaterdogPE.", file=sys.stderr)
    sys.exit(78)
EOF
