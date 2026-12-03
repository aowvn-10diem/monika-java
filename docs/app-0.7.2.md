# Monika 0.7.2: cache ảnh trên máy (RMS)

Thay đổi so với 0.7.1 (`docs/app-0.7.1.md`). Không đổi giao thức. JAR 77.044 byte (ngân sách 153.600).

- Ảnh minh họa, icon, banner tải về một lần được lưu vào RMS (`ImgStore.java`, kho `mimx` mục lục + `mimd` nội dung). Lần mở app sau, và khi cuộn lại ô đã bị giải phóng khỏi RAM, ảnh đọc từ máy thay vì tải mạng.
- Thứ tự tìm ảnh trong `Repo`: cache RAM (200 KB) → cache RMS → mạng. Khóa = URL đầy đủ (đổi máy chủ thì không dính ảnh máy chủ cũ).
- Hạn mức tự co theo chỗ trống RMS của máy: tối đa 1/4 chỗ trống và 256 KB (dưới 16 KB thì tắt cache). Máy S60 có RMS lớn nên giữ được nhiều ảnh nhất (khoảng 60-80 thumbnail 3-4 KB); máy S40 cũ chỉ vài chục KB (10-20 ảnh).
- Chỉ lưu ảnh ≤ 16 KB (thumbnail từ Worker mới ~3-4 KB). Hết hạn mức thì xóa ảnh cũ nhất trước (vào trước ra trước). Ảnh quá 7 ngày bị bỏ và tải lại. RMS đầy/bị chặn: xả nửa số ảnh, lỗi 3 lần thì ngừng cache trong phiên đó, app vẫn chạy bình thường.
- Đã cân nhắc FileConnection (JSR-75, ghi ra ổ/thẻ nhớ S60): dung lượng lớn hơn nhưng máy S60 bản chưa ký hỏi quyền truy cập file ở mỗi lần mở (khó chịu hơn lợi), và nhiều máy S40 không có. Giữ RMS, không cần quyền gì.
- Thử: `bash tools/imgstore-test/run.sh` (RMS giả trong bộ nhớ: lưu/đọc lại sau đóng mở, hạn mức + xóa cũ, hết hạn 7 ngày, RMS nhỏ/đầy). Chưa thử trên máy thật.

Kèm Worker (không cần app mới): `/v1/sc` phát thumbnail 3-4 KB trong R2 `th/` cho ảnh nguồn pic/pi, cache biên; xem `docs/api-contract.md`.
