# Triển khai Minecraft Bedrock 1.26.65.1 trên Ubuntu VM

Kiến trúc: `Minecraft Client 26.65 -> playit.gg -> WaterdogPE (:19132) -> BDS Backend (127.0.0.1:19142)`

## 1. Cài đặt trên Ubuntu 22.04 / 24.04 x86_64

```bash
git clone --branch version-26.65 --single-branch https://github.com/storage-KR01/Minecraft-server-vanilla-bedrock.git
cd Minecraft-server-vanilla-bedrock
sudo bash deploy/ubuntu-install.sh
```

Script tự động tạo user `minecraft`, cài đặt vào `/opt/minecraft-bedrock`, cài `openjdk-17-jre-headless` + `ca-certificates-java`, cài `playit`, thiết lập BDS ở `127.0.0.1:19142`, khóa cổng `19142` trên UFW và cài đặt các `systemd` unit. Chạy lại script sẽ **không** ghi đè thư mục `worlds/`.

## 2. Liên kết playit.gg & Tạo Tunnel

```bash
sudo -u minecraft playit
```

1. Mở đường dẫn xác nhận do `playit` in ra để liên kết Ubuntu VM với tài khoản https://playit.gg/account/tunnels.
2. Tạo tunnel loại **Minecraft Bedrock (NetherNet)** (không chọn *Minecraft Bedrock* thường).
3. Mở **Configuration help → WaterdogPE**, dán token và các mục cấu hình vào `/opt/minecraft-bedrock/waterdog/config.yml` (theo đúng schema `config_version: 3` trong `deploy/waterdog-config.example.yml`).
   - Lưu ý: `Waterdog.jar` phiên bản mới dùng `listener.transport`, `nethernet.webrtc_port` và `nethernet.signaling.mode / advertise_addresses / nxs.endpoint / nxs.token` (không dùng các khóa cũ như `nethernet.enabled`, `nethernet.udp_port`, `nethernet.signaling_mode`).
   - **Nếu tài khoản miễn phí không có loại tunnel NetherNet**: tạo 1 **UDP tunnel miễn phí** trên playit trỏ về `127.0.0.1:19134` (`nethernet.webrtc_port`), kết hợp **Warden NXS** (`https://panel.warden.cloud/` với `endpoint: https://agent.warden.cloud`).

## 3. Xác thực Xbox & Cô lập Backend

- BDS backend chạy tại `127.0.0.1:19142` (`server-ip=127.0.0.1`, `enable-lan-visibility=false`) và bị UFW chặn truy cập từ bên ngoài (`ufw deny 19142/tcp && ufw deny 19142/udp`).
- WaterdogPE giữ `online_mode: true`, `upstream_encryption: true`, `use_login_extras: true`.
- Sau khi xác nhận WaterdogPE hoạt động và cổng `19142` đã bị khóa hoàn toàn, mới chuyển `online-mode=false` trong `/opt/minecraft-bedrock/server/server.properties` để proxy thực hiện xác thực Xbox.

## 4. Khởi động, Kiểm tra & Xem Log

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

## 6. Backup & Rollback khi thất bại

```bash
# Backup nhất quán (dừng BDS sạch trước khi nén LevelDB)
bash /opt/minecraft-bedrock/repo/deploy/bedrock-ctl.sh stop
sudo -u minecraft bash /opt/minecraft-bedrock/repo/deploy/bedrock-ctl.sh backup
bash /opt/minecraft-bedrock/repo/deploy/bedrock-ctl.sh start

# Rollback world từ bản backup
bash /opt/minecraft-bedrock/repo/deploy/bedrock-ctl.sh stop
sudo rm -rf /opt/minecraft-bedrock/server/worlds
sudo -u minecraft tar -xzf /opt/minecraft-bedrock/backups/bedrock-worlds-<TIMESTAMP>.tar.gz -C /opt/minecraft-bedrock/server
bash /opt/minecraft-bedrock/repo/deploy/bedrock-ctl.sh start
```
