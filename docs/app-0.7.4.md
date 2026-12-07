# Monika 0.7.4: Báo lỗi tự gửi kèm thông tin máy

Thay đổi so với 0.7.3 (`docs/app-0.7.3.md`). Giao thức xem `docs/api-contract.md` mục v7. **Deploy Worker trước, rồi mới phát app/dán template** (app 0.7.4 gửi thêm `x`; Worker cũ bỏ qua tham số lạ nên vẫn chạy, chỉ thiếu thông tin máy).

**App**
- Menu Tùy chọn mục 8 đổi tên **Báo lỗi / góp ý**; trang chi tiết game vẫn có nút "Báo lỗi / góp ý game này".
- Form: loại mặc định **Báo lỗi**; thêm dòng **Máy (tự gửi kèm)** (nền tảng, màn hình, phiên bản) để người dùng thấy máy mình nhận diện ra sao.
- Khi gửi, app tự kèm chi tiết máy: `microedition.platform/configuration/profiles/locale`, màn hình, số màu, bộ nhớ trống/tổng, cảm ứng, các công tắc toàn màn hình/lọc màn hình/phím số, chế độ chữ, nguồn dữ liệu, lỗi mạng gần nhất. Không thu số điện thoại, IMEI hay vị trí.
- Mã lỗi mới `wait` (vừa gửi, đợi một phút), `junk` (nội dung vô nghĩa).

**Web (template)**: nút cam "Báo lỗi (tự gửi kèm thông tin máy)" ở chân trang; trang form `/fb` chọn sẵn Báo lỗi và tự điền độ phân giải nếu có JavaScript. Opera Mini: Worker đọc tên máy thật từ `X-OperaMini-Phone(-UA)`.

**Chống spam**: ô bẫy, phép tính ký HMAC dùng một lần (3 giây..30 phút), RL_FB 3/phút/IP, 5..400 ký tự, **giãn cách 60 giây/máy (mới)**, chặn nội dung vô nghĩa (mới), trần 8 tin/ngày/máy, 300 tin/ngày toàn site, chống trùng 24 giờ, từ 2 liên kết bị bỏ. Từ chối không ghi D1.

Thử: `node cloudflare/test/feedback.test.mjs` (đạt, gồm test nhận diện máy và cooldown). App biên dịch bằng `tools/build.sh` (JAR 78.143 byte, ngân sách 153.600). Chưa thử emulator/máy thật cho form mới.
