# Triển khai Minecraft Bedrock 1.26.65.1 trên Ubuntu 24.04 VM

Kiến trúc: `Minecraft Client 26.65 -> playit.gg -> WaterdogPE (:19132) -> BDS Backend (127.0.0.1:19142)`

## 1. Cài đặt trên Ubuntu 24.04 x86_64

```bash
git clone --branch version-26.65 --single-branch https://github.com/storage-KR01/Minecraft-server-vanilla-bedrock.git
cd Minecraft-server-vanilla-bedrock
sudo bash deploy/ubuntu-install.sh
```

Script tạo user `minecraft`, cài đặt vào `/opt/minecraft-bedrock`, cài `openjdk-17-jre-headless` + `ca-certificates-java`, cài `playit`, thiết lập BDS ở `127.0.0.1:19142`, khóa cổng `19142` trên UFW và cài đặt các `systemd` unit (`minecraft-bds.socket`, `minecraft-bds.service`, `waterdogpe.service`, `playit.service`). Chạy lại script sẽ **không** ghi đè thư mục `worlds/`.

## 2. Liên kết playit.gg & Cấu hình WaterdogPE

```bash
sudo -u minecraft playit
```

1. Mở đường dẫn xác nhận do `playit` in ra để liên kết Ubuntu VM với tài khoản https://playit.gg/account/tunnels.
2. Tạo tunnel loại **Minecraft Bedrock (NetherNet)** (không chọn *Minecraft Bedrock* thường).
3. Mở **Configuration help → WaterdogPE**, điền `endpoint`, `token` và các mục theo mẫu `deploy/waterdog-config.example.yml` vào `/opt/minecraft-bedrock/waterdog/config.yml` (**không commit token lên GitHub**).
   - Nếu `config.yml` chưa có `endpoint`/`token`, `waterdogpe.service` sẽ thoát với mã `78` (`RestartPreventExitStatus=78`) thay vì crash-loop.
   - **Nếu tài khoản miễn phí không có loại tunnel NetherNet**: tạo 1 **UDP tunnel miễn phí** trên playit trỏ về `127.0.0.1:19134` (`nethernet.webrtc_port`), kết hợp **Warden NXS** (`https://panel.warden.cloud/` với `endpoint: https://agent.warden.cloud`).

## 3. Xác thực Xbox & Cô lập Backend

- BDS backend chạy tại `127.0.0.1:19142` (`server-ip=127.0.0.1`, `enable-lan-visibility=false`) và bị UFW chặn truy cập từ bên ngoài (`ufw deny 19142/tcp && ufw deny 19142/udp`).
- WaterdogPE giữ `online_mode: true`, `upstream_encryption: true`, `use_login_extras: true`.
- Chỉ chuyển `online-mode=false` trong `/opt/minecraft-bedrock/server/server.properties` **sau khi** đã xác nhận `waterdogpe.service` hoạt động và cổng `19142` đã bị khóa.

## 4. Khởi động, Dừng & Kiểm tra Service

```bash
sudo systemctl enable --now minecraft-bds.socket minecraft-bds.service waterdogpe.service playit.service
sudo systemctl status minecraft-bds.service waterdogpe.service playit.service --no-pager
journalctl -u minecraft-bds.service -n 50 --no-pager
journalctl -u waterdogpe.service -n 50 --no-pager
journalctl -u playit.service -n 50 --no-pager
```

## 5. Kết nối từ Điện thoại (Minecraft Bedrock 26.65)

- Nếu dùng **playit NetherNet tunnel**: vào **Play → Servers → Add Server**, nhập địa chỉ `<ten-tunnel>.tun.ply.gg` và cổng **`19132`**.
- Nếu dùng **Playit UDP + Warden NXS**: nhập hostname từ Warden (`*.wdn.gg`) và cổng **`443`**.

## 6. Backup & Restore an toàn

`bedrock-ctl.sh` kiểm tra BDS đã dừng hoàn toàn trước khi sao lưu/khôi phục, xác minh `SHA-256` + cấu trúc archive trước khi giải nén, và đổi tên thư mục `worlds` hiện tại thành `worlds.pre-restore-<TIMESTAMP>` thay vì xóa ngay (tự động hoàn tác nếu giải nén/di chuyển lỗi):

```bash
# Backup nhất quán
bash /opt/minecraft-bedrock/repo/deploy/bedrock-ctl.sh stop
sudo -u minecraft bash /opt/minecraft-bedrock/repo/deploy/bedrock-ctl.sh backup
bash /opt/minecraft-bedrock/repo/deploy/bedrock-ctl.sh start

# Restore có kiểm tra SHA-256 và giữ bản cũ để rollback
bash /opt/minecraft-bedrock/repo/deploy/bedrock-ctl.sh stop
sudo bash /opt/minecraft-bedrock/repo/deploy/bedrock-ctl.sh restore /opt/minecraft-bedrock/backups/bedrock-worlds-<TIMESTAMP>.tar.gz
bash /opt/minecraft-bedrock/repo/deploy/bedrock-ctl.sh start
```
