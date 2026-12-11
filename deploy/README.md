# Hướng dẫn triển khai Minecraft Bedrock 1.26.65.1 trên Ubuntu VM

Kiến trúc: `Minecraft Client 26.65 -> playit.gg -> WaterdogPE (:19132) -> BDS Backend (127.0.0.1:19142)`

## 1. Cài đặt trên Ubuntu 22.04 / 24.04 x86_64

```bash
sudo bash deploy/ubuntu-install.sh
sudo cp deploy/systemd/*.service /etc/systemd/system/
sudo systemctl daemon-reload
```

## 2. Tạo Tunnel trên playit.gg

1. Đăng nhập https://playit.gg/account/tunnels và chạy `sudo -u minecraft playit` để liên kết agent.
2. Tạo tunnel loại **Minecraft Bedrock (NetherNet)** (không chọn *Minecraft Bedrock* thường).
3. Mở **Configuration help → WaterdogPE**, đối chiếu với `deploy/waterdog-config.example.yml` để cập nhật `/opt/minecraft-bedrock/waterdog/config.yml` (dán phần `nethernet` và token riêng; **không commit token lên GitHub**).
4. **Nếu tài khoản miễn phí không có loại tunnel NetherNet**: tạo 1 **UDP tunnel miễn phí** trên playit trỏ về `127.0.0.1:19134` (`nethernet.webrtc_port`), kết hợp **Warden NXS** (`https://panel.warden.cloud/` với `endpoint: https://agent.warden.cloud`) — người chơi kết nối qua hostname của Warden ở cổng `443`.

## 3. Xác thực Xbox & Cô lập Backend (`127.0.0.1:19142`)

- BDS backend đã cấu hình `server-ip=127.0.0.1` và `server-port=19142`, đồng thời UFW chặn cổng `19142/tcp` và `19142/udp` từ bên ngoài.
- WaterdogPE bật `online_mode: true`, `upstream_encryption: true`, `use_login_extras: true`.
- Chỉ đặt `online-mode=false` trong `/opt/minecraft-bedrock/server/server.properties` **sau khi** đã kiểm tra UFW chặn `19142` và WaterdogPE đã bật `online_mode: true`.
- Với `allow-list=true` trên BDS, kiểm tra lại `allowlist.json` khi dùng `use_login_extras: true` (nếu cần quản lý linh hoạt, có thể dùng plugin `allowlist-manager` qua Endstone).

## 4. Khởi động, Dừng & Xem Log

```bash
sudo systemctl enable --now minecraft-bds waterdogpe playit
sudo systemctl status minecraft-bds waterdogpe playit
journalctl -u waterdogpe -f
sudo -u minecraft tmux attach -t mc-bds
```

## 5. Backup & Restore World nhất quán

Luôn dừng BDS sạch trước khi nén thư mục `worlds` (không copy trực tiếp LevelDB khi BDS đang ghi):

```bash
sudo systemctl stop waterdogpe minecraft-bds
sudo -u minecraft bash /opt/minecraft-bedrock/repo/deploy/bedrock-ctl.sh backup
sudo systemctl start minecraft-bds waterdogpe
```

Khôi phục: dừng cả hai service, giải nén `tar -xzf bedrock-worlds-*.tar.gz -C /opt/minecraft-bedrock/server`, kiểm tra quyền `chown -R minecraft:minecraft /opt/minecraft-bedrock/server/worlds` rồi khởi động lại.

## 6. Endstone & Plugin (Tùy chọn nâng cao)

- `requirements.txt` dùng `endstone==0.11.16` (hỗ trợ BDS `1.26.65`).
- `plugins/endstone_endweave-0.6.0-cp312-abi3-manylinux_2_28_x86_64.whl` yêu cầu **Python 3.12+** (Ubuntu 24.04 mặc định có Python 3.12).
- `plugins/endstone_chunkize-1.1.0+verified.1-py3-none-any.whl` và `plugins/endstone_tianyan.so` sẵn sàng dùng cùng Endstone khi chạy qua venv Python 3.12.

## 7. Xử lý lỗi thường gặp

- **`InvalidAlgorithmParameterException: the trustAnchors parameter must be non-empty` (Java)**: cài `ca-certificates-java` và chạy `sudo update-ca-certificates -f`.
- **WaterdogPE `Send failed, errno=101` khi STUN**: máy chủ không có outbound UDP/IPv4 công khai (ví dụ chạy trong sandbox bị cô lập mạng); cần triển khai trên Ubuntu VM có Internet.
- **Client 26.65 không vào được qua RakNet**: client Bedrock từ `26.60+` đã bỏ RakNet, bắt buộc dùng `NetherNet`.
