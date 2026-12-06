-- Giảm hàng đọc D1 (hạn mức free 5 triệu hàng đọc/ngày). Chạy được nhiều lần; ĐÃ chạy trên D1 thật 2026-12-06 (tạo chỉ mục ghi ~1.500 hàng một lần).
-- items_url: SELECT ... WHERE url IN (...) (stats.json mỗi lượt xem trang web) và WHERE url=? (banner) trước đây quét cả bảng ~1.500 hàng/lượt.
CREATE INDEX IF NOT EXISTS items_url ON items(url);
-- items_icon_todo: backfillIcons (cron 5 phút) tìm mục chưa có icon; chỉ mục riêng rỗng khi không còn việc nên đọc 0 hàng.
CREATE INDEX IF NOT EXISTS items_icon_todo ON items(n) WHERE file_h IS NULL AND jar <> '' AND icon_state IS NULL AND type IN ('game','app');
