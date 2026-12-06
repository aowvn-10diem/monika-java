# Monika API (Cloudflare Worker + D1)

Host: `http://api.justmonika.top` (HTTP cổng 80 cho máy Java cũ). Worker `monika-api`, D1 `monika`, cron mỗi 5 phút quét feed Blogger `https://m.justmonika.top/feeds/posts/default`.

- `worker.js`: mã nguồn Worker. Bản đang chạy là bản rút gọn của file này (esbuild --minify).
- `schema.sql`: lược đồ D1.
- Contract nhị phân giữa Worker, web và app Java: xem project memory `monika-api-contract`.
- Cách đăng bài: `../blogspot/HUONG-DAN-DANG-BAI.md`.

Biến cấu hình: `API_HOST`, `BLOG_URL` (plain text), `SYNC_TOKEN` (secret, dùng cho `/v1/sync?t=` chạy tay một lượt quét).
Link JAR: GitHub, Google Drive, host riêng. Pixeldrain chặn hotlink nên Worker gọi API kèm secret `PD_KEY` (`cloudflare/pd.js`): `jar: https://pixeldrain.com/u/<ID>` dùng được.

## Up file, icon, kho lưu trữ

- `POST /v1/up?name=<file>&type=game|app&cat=&desc=&net=&hot=&post=0|1` (header `Authorization: Bearer <UP_TOKEN>` hoặc `?token=`) nhận JAR thô, trả JSON gồm link, icon, khối HTML bài đăng. Trang giao diện: `/up`.
- `GET /v1/f/<tên>-<hash10>.jar` tải JAR (có Range), `/v1/fi/<hash10>-32|64.png` icon theo file, `/v1/ic/<id>-32|64.png` icon theo mục, `/v1/icons.json` bảng đường dẫn bài → icon cho web.
- `/v1/admin/files`, `/v1/admin/del` (cần token) xem thống kê và xóa file.
- Kho lưu: R2 (binding `R2`, tạo bucket `monika-files`) → GitHub (`GH_TOKEN`, repo `GH_REPO`, tối đa 20MB mỗi file, giới hạn mềm 0,9GB) → KV `FILES` (tối đa 25MB mỗi file, giới hạn mềm 0,9GB). Chưa bật R2 thì tự dùng KV.
- Cron mỗi 5 phút đồng bộ blog và bù icon cho file cũ (`backfillIcons`, có cơ chế chặn file lỗi lặp lại).
- Ảnh minh họa cho lưới trong app: cột `items.img` (migration `migrations/003-screenshot.sql`, **chạy trước khi deploy Worker mới**), cờ 32 trong `flags`, `GET /v1/sc/<id>-<w>x<h>.jpg` (Google thu nhỏ vừa khung, giữ tỉ lệ, JPEG q70, Cloudflare cache 1 ngày). Cron 5 phút tự điền `img` từ bài Blogspot. Thử: `node cloudflare/test/shot.test.mjs`.
- Migration: `migrations/002-upload.sql` (cột `file_h`, `jad_text`, `jar_size`, `ic32`, `ic64`, `icon_state`, bảng `files`).
- Thử cục bộ: `node cloudflare/test/jar.test.mjs`, `store.test.mjs`, `test/integ.sh` (cần wrangler).

## Danh mục chuẩn, đếm lượt tải, xếp hạng (v2)

- Nguồn danh mục: `catalog/taxonomy.json`. Sửa xong chạy `node tools/gen-taxonomy.mjs` (sinh `taxonomy.js` và `migrations/004-taxonomy.sql`); `--check` để kiểm tra file sinh ra còn khớp.
- Migration 004 (thêm cột `tags`, `plat`, `res`, `d1`, `d7`, `score`, `hold`, bảng `dl_seen`, `dl_cap`, `dl_day`, seed 27 danh mục, ánh xạ 4 danh mục demo cũ): **chạy trước, deploy Worker sau**. Chỉ chạy một lần.
- Đếm lượt tải (`rank.js`): 1 lượt = byte đầu file được phát, 1 lượt/máy/game/tuần, trần 3 lượt/IP/game/tuần, bot/HEAD/Range giữa chừng/UA rỗng không đếm, JAD không đếm. Không lưu IP (chỉ băm có muối). Mỗi lượt đếm tốn 4 hàng ghi D1.
- Cron 5 phút: cứ 15 phút tính lại `d1`/`d7`/điểm Hot (chỉ ghi mục thay đổi), mỗi ngày dọn dữ liệu quá 8 ngày. Hot: ghim tay (cờ `hot: 1` trong meta, tối đa 3 mục) rồi điểm `(3·d1 + d7) × (đăng dưới 14 ngày ? 1,5 : 1)`, cần `d7 ≥ 3`; cả site `d7 < 30` thì Hot = Mới.
- `hold = 1` (đặt tay trong D1: `UPDATE items SET hold=1 WHERE n=?`) loại mục khỏi Hot, Hôm nay, Tuần.
- Chặn lạm dụng: binding `RL_DL` (6 lần bắt đầu tải/phút/IP) và `RL_SEARCH` (60 lần/phút/IP) khai trong `wrangler.jsonc`; hotlink theo Referer (Referer rỗng cho qua); `REF_OK` thêm host được phép. Không bật Bot Fight Mode / JS challenge cho host API (máy J2ME không giải được).
- Endpoint mới: `/v1/home2.bin`, `/v1/l2/{key}/{page}.bin`, `/v1/list.json`, `/v1/stats.json`, `/v1/cats.json` (xem `docs/api-contract.md`, mục v2). `/v1/l/...` và `/v1/home.bin` giữ nguyên định dạng.
- Test: `node cloudflare/test/rank.test.mjs` (dùng `node:sqlite`, Node 24 trở lên).

## Deploy bằng GitHub Actions

Workflow `.github/workflows/deploy-worker.yml` chạy test rồi `wrangler deploy`, sau đó gọi thử 5 endpoint. Cần secret repo `CLOUDFLARE_API_TOKEN` và `CLOUDFLARE_ACCOUNT_ID` (tài khoản Cloudflare riêng của Monika Java). Secret của Worker giữ nguyên. Tự chạy khi push có sửa `cloudflare/` lên `main`.

## Danh mục v3, đề xuất hôm nay, phân trang số

- `node tools/gen-taxonomy.mjs` giờ sinh `taxonomy.js` và `migrations/005-taxonomy-v3.sql` (004 đã chạy, đóng băng). Migration 005 chạy được nhiều lần: nạp 48 danh mục theo nhóm; **chạy trước, deploy Worker sau**; mục đã có giữ nguyên id danh mục.
- Loại bài mới `media` (giao diện, âm thanh) và `post` (truyện, thủ thuật) cùng bảng `items`; Mới/Hot/Tải nhiều/Đề xuất và `home.bin`/`home2.bin` chỉ xét game và app.
- Endpoint mới: `/v1/menu.json`, `/v1/home3.bin`, `/v1/pager.json`, khóa `pick`/`k3`/`k4`/`k5` (xem `docs/api-contract.md`, mục v3).
- Test mới: `node cloudflare/test/v3.test.mjs` (migration 005, phân giải danh mục, đồng bộ bài media/post, đề xuất đổi theo ngày giờ Việt Nam, phân trang số).

- **Pixeldrain (migration 006, `pd_links`)**: dòng `v1..vN` chứa `…/v1/p/<ID>/…` được đồng bộ vào bảng `pd_links(pd, src)`; route `/v1/p/<ID>/<tên>.jar` tra ra mục của bài rồi `countDownload` (mọi độ phân giải cộng vào cùng một mục). Chưa chạy migration thì route vẫn phát file, chỉ không đếm. Thử: `node cloudflare/test/rank.test.mjs`, `node cloudflare/test/pd.test.mjs`.

## Chốt chặn hạn mức free (R2, D1, Worker)

Hạn mức free chính thức (docs Cloudflare R2 pricing, kiểm 2026-11-24): R2 Standard **10 GB-tháng lưu trữ, 1 triệu thao tác Class A (ghi/list), 10 triệu Class B (đọc) mỗi tháng**, egress miễn phí; vượt thì **tính tiền, không tự khóa**. Free tier không áp cho Infrequent Access. D1 free 100k hàng ghi/ngày, Workers Free 100k lượt gọi/ngày (reset 00:00 UTC).

`r2guard.js` tự canh, tự đổi luồng, **không cần báo người dùng** (test: `node cloudflare/test/r2guard.test.mjs`):
- Đếm Class A/B theo tháng UTC trong bảng `meta` (không cần migration; gom 20 thao tác mới ghi D1 một lần). Lưu trữ = tổng `files.size` của kho r2 + `meta r2x:bytes` (phần ảnh seed ngoài Worker).
- **D1 và Worker đo ngay trong Worker**, không cần token: `meterDb` bọc `env.DB` cộng `meta.rows_written` của mọi lệnh ghi, `r2Hit` đếm lượt gọi; mỗi isolate đẩy số đếm lên `meta r2w:<ngày>`, `r2q:<ngày>` tối đa 5 phút một lần. Có `CF_API_TOKEN` (Account Analytics:Read, Workers R2 Storage:Read) thì lấy số thật từ Cloudflare đối chiếu (lấy số lớn hơn), không bắt buộc.
- **R2 >= 90%**: khóa. Khóa ghi (lưu trữ hoặc Class A): `/up` tự rơi xuống GitHub rồi KV. Khóa đọc (Class B): `/v1/pic` chuyển hướng 302 sang ảnh gốc (`pic-src.js`, 4.971 ảnh dedomil, sinh bằng `tools/gen_pic_src.py`; hoặc `meta pic:<tên>`), app (`/v1/sc`) được Worker tải hộ ảnh gốc, không có nguồn thì ảnh giữ chỗ (header `x-monika-fallback`). Object thiếu trong R2 mà có ảnh gốc cũng lấy ảnh gốc. JAR trong R2 trả 503 kèm Retry-After. Ảnh đã có trong cache biên không tốn lượt đọc.
- **D1 ghi trong ngày theo bậc**: <60% bậc 0 (đồng bộ Blogger 5 phút/lần); 60-80% bậc 1 (10 phút); 80-90% bậc 2 (20 phút, thôi bù icon và tính Hot); >=90% bậc 3 (60 phút, thôi đếm lượt tải). Sang ngày mới tự về bậc 0. Lượt gọi Worker >= 90% chỉ ghi nhật ký.
- **Đồng bộ Blogger chỉ ghi phần đổi (2026-12-03)**: trước đó mỗi lượt quét ghi lại toàn bộ mục + `pd_links` (~90k hàng/ngày, 91% hạn mức D1). Nay `INSERT ... ON CONFLICT DO UPDATE ... WHERE <có cột đổi>` (không đổi thì 0 hàng ghi); cột `sweep` không còn dùng để quét xóa, thay bằng danh sách src từng trang `meta seen:<cursor>` (chỉ ghi khi đổi), cuối lượt quét ĐỦ trang mới xóa mục không còn trong feed (chặn xóa quá 20% một lần, ghi `meta sync_warn`). Thử: `node cloudflare/test/syncwrite.test.mjs`.
- Mọi lần đổi trạng thái/bậc ghi vào `meta r2:log` (20 dòng cuối), xem ở `GET /v1/admin/r2` (cần UP_TOKEN) hoặc trang `/up`. `ALERT_URL` (webhook) chỉ là tùy chọn.
- Công tắc tay (cần UP_TOKEN): `POST /v1/admin/r2?lock=1|0|auto`, chỉnh `ext_bytes=N`, `ext_a=N`, `sync=1`.

## Giảm hàng ĐỌC D1 (hạn mức free 5 triệu hàng đọc/ngày, reset 00:00 UTC)

Đo 2026-12-06 (GraphQL `d1QueriesAdaptiveGroups`): ~5-7 triệu hàng đọc/ngày từ 2026-12-03 (lượt gọi Worker tăng từ ~5k lên 20-60k/ngày). Nguyên nhân: bảng `items` ~1.500 hàng không có chỉ mục cho `url`, và Worker không cache kết quả nên mọi lượt gọi đều quét bảng.
- Migration `008-read-indexes.sql` (**đã chạy trên D1 thật**, chạy lại an toàn): `items_url` (stats.json tra `url IN (...)`, banner tra `url=?`) và `items_icon_todo` (chỉ mục riêng cho việc bù icon, rỗng khi hết việc; `backfillIcons` dùng `INDEXED BY`, thiếu chỉ mục thì rơi về truy vấn thường).
- `worker.js edge()`: cache biên (Cache API, domain tùy chỉnh) cho home*.bin, l/l2, list.json, stats.json, cats/menu/icons/banners, tìm kiếm, icon. Trúng cache = 0 lượt D1. TTL gốc 300 s (menu 600 s, icon 3600 s), nhân 3/6/12 theo bậc tiết kiệm D1. Khóa chuẩn hóa (tham số lạ không tạo khóa mới).
- `r2guard.js`: đo cả `meta.rows_read` (`r2r:<ngày>`, hạn mức `D1_READ_LIMIT`, mặc định 5 triệu); bậc tiết kiệm lấy mức cao hơn của hàng ghi và hàng đọc (60/80/90%). Hiện trong `GET /v1/admin/r2` mục `d1ReadsToday`. Thử: `node cloudflare/test/readcache.test.mjs`.
- Độ trễ: bài mới/xếp hạng hiện trên app chậm thêm tối đa ~5 phút so với trước (cache), ở bậc tiết kiệm cao thì lâu hơn.
