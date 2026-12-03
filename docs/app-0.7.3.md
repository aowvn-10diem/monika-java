# Monika 0.7.3: phần ủng hộ nổi bật hơn (app + web)

Thay đổi so với 0.7.2 (`docs/app-0.7.2.md`). Không đổi giao thức, không đổi Worker. JAR 77.377 byte (ngân sách 153.600).

**App**
- `DonateCanvas`: tiêu đề cỡ lớn; thẻ ngân hàng viền cam có dải cam ghi **NGÂN HÀNG TIMO** (in hoa, chữ lớn) và số tài khoản cỡ lớn; câu hướng dẫn rút gọn, QR để sau thẻ. Chữ tự hạ cỡ khi màn hẹp (fit theo bề rộng).
- Menu Tùy chọn có thêm mục **Ủng hộ Monika <3** (mục 9; "Cập nhật" dời xuống mục 10). Mở từ menu không tính vào mốc nhắc sau lượt tải.

**Web (template Blogspot)**
- Thẻ ngân hàng dùng chung cho popup và khối Ủng hộ ở cột bên: dải cam **NGÂN HÀNG TIMO**, số tài khoản 24px đậm, nút Sao chép nằm trong thẻ.
- Khối Ủng hộ cột bên có khung cam, tiêu đề "Ủng hộ Monika <3". Popup: thẻ ngân hàng lên trước QR.
- Giữ ràng buộc máy cũ: không biến CSS, không flex/grid trong phần mặc định, mọi gradient có màu nền đặt trước.

Thử: `node tools/test_donate_web.js` (1280, 360, 320x240: OK). App chụp bằng MicroEmulator 240x320, 320x240, 176x208. Chưa thử máy thật.
