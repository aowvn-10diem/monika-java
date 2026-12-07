# API Monika (Cloudflare Worker) cho app J2ME

App và web (m.justmonika.top) dùng chung dữ liệu: Worker quét bài Blogspot rồi phát lại cho app.
Host API: `http://api.justmonika.top`. Mọi đường dẫn bắt đầu bằng `/v1`.

Quy tắc chung:

- **Chỉ HTTP cổng 80**, không redirect sang HTTPS (máy Java cũ không có TLS). Với Cloudflare: tắt *Always Use HTTPS* và *Automatic HTTPS Rewrites* cho host API.
- GET, nhị phân big-endian kiểu `DataOutputStream`. `UTF` = `ushort` độ dài + UTF-8. Nên có `Cache-Control: max-age=60`.
- Kích thước tối đa app chấp nhận: `home.bin` 16 KB, trang danh sách 64 KB, ảnh banner 48 KB.
- Tên và mô tả để UTF-8 có dấu, app tự bỏ dấu nếu máy không có font.

## Endpoint

| Endpoint | Nội dung |
| --- | --- |
| `GET /v1/home.bin` | Trang chủ: số mục mới, bản app mới nhất, danh mục, banner |
| `GET /v1/b/{id}-240.png`, `GET /v1/b/{id}-320.png` | Ảnh banner, cao khoảng 60 px, app chọn 320 nếu màn rộng từ 300 px, không scale |
| `GET /v1/l/{key}/{page}.bin` | Danh sách phân trang, 15 mục mỗi trang, `page` đếm từ 0 |
| `GET /v1/s/{từ khóa}/{page}.bin` | Tìm kiếm: từ khóa chữ thường, bỏ dấu, chỉ a-z 0-9, khoảng trắng thành `%20` |
| `GET /v1/sc/{id}-{w}x{h}.jpg` | Ảnh minh họa của mục, thu nhỏ vừa khung w x h (giữ tỉ lệ, không cắt, không méo; w 40-320, h 30-320), JPEG chất lượng 70. Chỉ gọi khi `flags` có bit 32. Nguồn Google/Blogger được Google thu nhỏ và nén, nguồn khác trả bản gốc (app giới hạn 48 KB) |
| `GET /v1/j/{id}.jad` | JAD có `MIDlet-Jar-URL` tuyệt đối dạng http, MIME `text/vnd.sun.j2me.app-descriptor` |
| `GET /v1/j/{id}.jar` | File JAR, MIME `application/java-archive`, `MIDlet-Jar-Size` trong JAD phải đúng |

`{key}`: `app` (mọi mục không phải game), `game`, `new` (mới hoặc vừa cập nhật), `hot`, `dl` (tải nhiều), `c<idDanhMục>`, `i<idApp>` (đúng một mục, dùng cho banner trỏ tới `g:<id>`).

## Định dạng

`home.bin`:

```
int   magic 0x4D4B4831 ("MKH1")
ubyte version = 1
ushort newCount            số mục mới (hiện trên huy hiệu "Cập nhật")
UTF   latestVersion        bản app mới nhất, rỗng = không nhắc
UTF   latestJarUrl         URL tuyệt đối của JAR mới
ubyte nCats                rồi mỗi danh mục: ubyte id, UTF name, ushort count
ubyte nBanners (tối đa 3 được dùng)
                           rồi mỗi banner: ubyte id, UTF alt, UTF link
```

Link banner: rỗng, `l:<key>` (mở danh sách) hoặc `g:<id>` (mở trang một app).

Trang danh sách (`/v1/l`, `/v1/s`):

```
int   magic 0x4D4B4C31 ("MKL1")
ubyte version = 1
ushort total               tổng số mục của danh sách
ushort page                trang này
ubyte count                số mục trong trang
count lần: int id, ubyte cat, ubyte flags, ushort sizeKb, int price (0 = miễn phí),
           UTF version, UTF name, UTF desc (tối đa 120 ký tự), UTF jadPath
```

`flags`: 1 mới, 2 có cập nhật, 4 cần mạng khi chạy, 8 hot, 16 có icon (tải `GET /v1/ic/<id>-32.png`, PNG 32x32 trích từ JAR), 32 có ảnh minh họa (tải `GET /v1/sc/<id>-<w>x<h>.jpg`, app 0.3 vẽ ô lưới 2 cột). Bản app cũ bỏ qua bit lạ vẫn chạy đúng. `jadPath` là đường dẫn tương đối (ví dụ `/v1/j/123.jad`) hoặc URL http tuyệt đối. Nút Tải về của app gọi `platformRequest(<host> + jadPath)`, trình duyệt máy tải JAD rồi JAR và cài.

Thử không cần Cloudflare: `python3 tools/mock_api.py 8081`, dựng app với `MONIKA_BASE_URL=http://127.0.0.1:8081 ./tools/build.sh`.

---

## v2: danh mục chuẩn, đếm lượt tải, xếp hạng (PR này)

Nguồn chuẩn danh mục: `catalog/taxonomy.json` (id thể loại: game 10–23, app 30–39, bài viết 50–52 chỉ dùng cho nhãn web; nền tảng và thẻ là bit). `/v1/l/...` và `/v1/home.bin` GIỮ NGUYÊN định dạng (app 0.3 vẫn chạy); chỉ có thứ tự xếp hạng mới (hot, dl, new theo logic mới). App 0.4 và web dùng các endpoint dưới đây.

### Key danh sách (cho `/v1/l/`, `/v1/l2/`, `/v1/list.json`)
`<base>(.<mod>)*` với:
- base: `new` (theo ngày đăng) · `upd` (mới cập nhật) · `hot` · `dl` (tải nhiều từ trước đến nay) · `top1` (hôm nay) · `top7` (tuần) · `app` · `game` · `c<catId>` · `i<itemId>`
- mod: `new|upd|hot|dl|top1|top7` (đổi cách xếp, dùng sau `app`/`game`/`c<id>`), `p<mask>` (lọc nền tảng, nhận mặt nạ nhiều bit: mục khớp nếu có BẤT KỲ bit nào, ví dụ `p30` = mọi S60/S^3; bit 1 j2me, 2 s60v2, 4 s60v3, 8 s60v5, 16 s3; mục chưa khai nền tảng coi là j2me), `r<W>x<H>` (lọc độ phân giải, mục chưa khai cỡ thì luôn khớp), `t<bit>` (phải có thẻ đó)
- Ví dụ: `c12.top7`, `game.hot.p4`, `new.r240x320`, `dl.t2` (Việt hóa tải nhiều).
- `hot`/`top1`/`top7` bỏ mục đang bị giữ (`hold`). Cache biên 60 giây theo đường dẫn.

### `GET /v1/home2.bin`
`int 0x4D4B4832, ubyte ver=2, ushort newCount, UTF latestVersion, UTF latestJarUrl, ubyte nCats { ubyte id, ubyte kind (1 game, 2 app), UTF name, ushort count }, ubyte nBanners { ubyte id, UTF alt, UTF link }` (banner như v1). Danh mục sắp theo kind rồi thứ tự trong taxonomy; chỉ liệt kê danh mục có mục.

### `GET /v1/l2/{key}/{page}.bin`
Header: `int 0x4D4B4C32, ubyte ver=2, ushort total, ushort page, ubyte count`. Mỗi mục: `int id, ubyte cat, ubyte flags, ushort sizeKb, int price, int dl, ushort tags, ubyte plat, UTF version, UTF name, UTF desc(≤120), UTF jadPath` (khác v1: thêm `dl` = tổng lượt tải đã khử trùng, `tags` = bit thẻ, `plat` = bit nền tảng, đặt giữa `price` và `version`). `flags` giữ như v1 (1 mới, 2 cập nhật, 4 cần mạng, 8 hot, 16 icon, 32 ảnh minh họa). Trang 15 mục.

### `GET /v1/list.json?key=<key>&page=0` (web)
`{"total":N,"page":0,"items":[{"id":12,"title":"…","url":"<permalink Blogger>","cat":12,"catName":"Hành động","ver":"1.0","sizeKb":120,"price":0,"dl":340,"d7":25,"tags":["vh","3d"],"plat":["j2me"],"flags":9,"icon":"/v1/ic/12-64.png","shot":"/v1/sc/12-240x320.jpg","pos":0}]}`. 15 mục mỗi trang, CORS *, cache 60 giây. `icon`/`shot` rỗng nếu không có. `pos` = thứ hạng trong trang kết quả (từ 0).

### `GET /v1/stats.json?ids=1,2,3` hoặc `?paths=/2026/11/a.html,...` (web, mỗi loại tối đa 50)
`{"1":{"id":1,"dl":340,"d1":3,"d7":25}}`; với `paths` khóa là pathname của bài. Cache 60 giây. Không có thì bỏ qua.

### `GET /v1/cats.json`
`[{"id":10,"kind":1,"slug":"hanh-dong","name":"Hành động","count":7}]` chỉ danh mục có mục; web dùng dựng menu. Cache 300 giây.

### meta bài (mk-meta) mới
`tags: vh, mod, 3d` (slug hoặc nhãn ngắn), `plat: j2me, s60v3`, `res: 240x320, 320x240`. `cat:` nhận tên chuẩn hoặc bí danh trong taxonomy; tên lạ rơi vào "Khác" (23 game, 39 app) và ghi `meta` khóa `unk:<tên>` để duyệt.

### Quy tắc đếm
1 lượt = byte đầu của file được phát (`/v1/j/{id}.jar`, `/v1/f/…jar`), không tính JAD. Mỗi (máy, game) tối đa 1 lượt mỗi tuần; trần 3 lượt mỗi (IP, game, tuần). HEAD, Range không bắt đầu từ 0, UA rỗng/bot không đếm (vẫn phục vụ). Không lưu IP.


### Bài link-only và ảnh trong R2 (v2.1)
- **Bài link-only** (không có `jar`): thêm các dòng `v1`, `v2`, … (hoặc `v`) vào `mk-meta`, mỗi dòng `cỡ|KB|NHÃN=URL|NHÃN=URL`, ví dụ `v1: 240x320|365|JAD=http://host/a.jad|JAR=http://host/a.jar`. Nút Tải của app mở `/v1/j/<id>.jad`; với bài không có `jar` và không nằm trong kho, Worker trả một trang HTML nhẹ liệt kê các bản theo độ phân giải (chỉ link http/https, tối đa 40 dòng, cache 5 phút; Worker đọc lại bài qua `/feeds/posts/default/<id>?alt=json`). `.jar` của bài loại này luôn 404. Monika không lưu hay phát lại file.
- **Ảnh minh họa trong R2:** đặt object `pic/<tên>.jpg` (tên chỉ gồm `A-Za-z0-9_-`) vào bucket `monika-files`, `GET /v1/pic/<tên>.jpg` phát lại (cache 1 ngày). Trong `mk-meta` ghi `img: https://api.justmonika.top/v1/pic/<tên>.jpg`; `/v1/sc/...` thấy URL này thì đọc thẳng R2, không fetch ra ngoài. Chưa bật R2 thì `/v1/pic` trả 404.


---

## v3: nhóm nội dung mới, Đề xuất hôm nay, phân trang số

### Nhóm (kind) và loại bài
Nguồn: `catalog/taxonomy.json` (`kinds[]` + `cats[]`, 48 danh mục). Migration `005-taxonomy-v3.sql` (chạy được nhiều lần, sau 004, **chạy trước khi deploy Worker mới**).

| kind | Nhóm (menu) | Nhãn Blogger của nhóm | `type` trong D1 | Danh mục (id) |
| --- | --- | --- | --- | --- |
| 1 | Game | `Game` | `game` | 10–26: thêm Kiếm hiệp & võ hiệp (24), Sinh tồn & kinh dị (25), Thủ thành (26) |
| 2 | Phần mềm | `App` | `app` | 30–39, thêm Ảnh & camera (40), Giả lập & chạy game (41) |
| 4 | Hình nền & Theme | `Giao diện` | `media` | 60 Hình nền, 61 Anime & artist, 62 Theme, 63 Ảnh đẹp & ảnh vui, 64 Icon, 65 Khác |
| 5 | Nhạc & Video | `Âm thanh` | `media` | 66 Nhạc chuông, 67 Nhạc & album, 68 Video & Flash, 69 Khác |
| 3 | Truyện & Mẹo | `Bài viết` | `post` | 50 Thủ thuật & mẹo, 51 Truyện cười, 53 Truyện tình yêu, 54 Truyện kiếm hiệp, 55 Truyện tranh & manga, 56 Truyện ngắn & khác, 57 Tin nhắn hay, 58 Tử vi & đời sống, 52 Tin Monika |

- Bài không khai `type`: suy từ nhãn nhóm (Giao diện, Âm thanh, Bài viết) hoặc từ nhãn là tên một danh mục của nhóm 3, 4, 5. Nhãn game/app vẫn cần `type` hoặc nhãn `Game`/`App`.
- `cat:` được phân giải theo loại bài (alias trùng giữa nhóm như "Kiếm hiệp" hay "Khác" chọn đúng nhóm); tên của nhóm khác hoặc tên lạ rơi vào "Khác" của loại và ghi `unk:`.
- Game online và mod/hack game online không nhận (quy tắc lấy dữ liệu, Worker không tự lọc).
- Bài `media` link-only dùng dòng `v1..vN`: `cỡ-hoặc-nhãn|KB|NHÃN=URL`, trường đầu nhận độ phân giải hoặc nhãn ngắn ("Nokia S60v3"). Bài `post`: `/v1/j/{id}.jad` chuyển 302 tới trang bài.
- Plat mới: bit 32 `android`.
- `Mới/Hot/Tải nhiều/Hôm nay/Tuần/Đề xuất` và số đếm của `home.bin`, `home2.bin` chỉ xét game và app (media, bài viết không có lượt tải JAR). Tìm kiếm (`/v1/s/`) tìm cả bốn loại.

### Khóa danh sách mới
`pick` (Đề xuất hôm nay: chỉ game, bỏ mục `hold`, mục có ảnh minh họa lên trước, thứ tự xáo cố định theo ngày giờ Việt Nam nên cả ngày giữ nguyên và qua nửa đêm đổi), `k3`/`k4`/`k5` (cả nhóm bài viết, giao diện, âm thanh), và `c<id>` của danh mục nhóm 3, 4, 5 trả đúng loại `post`/`media`. Dùng được trong `/v1/l/`, `/v1/l2/`, `/v1/list.json` (ví dụ `list.json?key=pick`, `key=game.dl`, `key=c66`).

### `GET /v1/menu.json`
`{"kinds":[{"kind":1,"slug":"game","name":"Game","label":"Game","type":"game","count":28,"cats":[{"id":10,"kind":1,"slug":"hanh-dong","name":"Hành động","count":2}]}]}` theo thứ tự menu (1, 2, 4, 5, 3), `cats` chỉ gồm danh mục có mục, đúng thứ tự trong taxonomy. `label` là nhãn Blogger của cả nhóm ("Tất cả ..."). Cache 300 giây. `cats.json` giữ dạng mảng cũ (nay có cả kind 3, 4, 5).

### `GET /v1/home3.bin`
Cùng bố cục `home2.bin`, magic `0x4D4B4833`, `ubyte ver=3`, nhưng liệt kê thêm danh mục nhóm 3, 4, 5 (`kind` 1..5). `home2.bin` vẫn chỉ game/app để app cũ (coi mọi kind khác 1 là app) không bị sai.

### `GET /v1/pager.json?scope=&n=16&cur=1&w=6`
Phân trang số cho danh sách bài của Blogger (trang chủ, nhãn, tìm kiếm). `scope`: rỗng (trang chủ), `label:<tên nhãn>`, `q:<từ khóa>`; `n` số bài mỗi trang (4–40); `cur` trang hiện tại; `w` số trang quanh trang hiện tại (3–8). Trả `{"total":200,"n":16,"pages":13,"cur":1,"items":[{"p":1},{"p":2,"m":"2026-11-23T00:52:00-08:00"},…,{"p":13,"m":"…"}]}` (đã gồm trang 1 và trang cuối; `m` là `updated-max` của trang `p`). Trang `p` mở bằng `<đường dẫn>?updated-max=<m>&max-results=<n>&start=<(p-1)*n>&by-date=false` (dạng Blogger tự sinh cho liên kết "Cũ hơn"; đã đối chiếu trên blog thật). Worker tra mốc bằng tối đa w+1 lần đọc feed `max-results=1`, cache biên 120 giây. Lỗi feed thì 502 và template giữ liên kết Mới hơn/Cũ hơn.

### Bổ sung 0.6.0: ưu tiên màn hình, cờ loại bài, lượt tải
- Modifier `.s<W>x<H>` (ví dụ `pick.s240x320`, `new.s360x800`): **ưu tiên mềm**, không loại mục nào (khác `.r` loại hẳn). Thứ tự: cỡ khớp đúng lên đầu; máy lớn (cạnh ngắn ≥ 480, hoặc ≥ 360 và cạnh dài ≥ 800) coi là smartphone nên bản có nền tảng Android (bit 32) đứng tiếp; rồi mục không khai cỡ; rồi cùng bề rộng; rồi còn lại, mỗi nhóm giữ thứ tự gốc. Bảng xếp hạng (`dl`, `top1`, `top7`, `hot`) bỏ qua `.s`, vẫn xếp theo lượt tải.
- `flags` thêm bit 64 (bài viết: truyện, thủ thuật, không có lượt tải, nút Mở chuyển tới trang bài) và 128 (giao diện, âm thanh: nút mở trang chọn bản). App cũ bỏ qua bit lạ.
- Trang chọn bản của Worker (`/v1/j/<id>.jad` cho bài link-only) nay là bảng thật: Máy/màn hình, Dung lượng, Tải về (số cột link theo dòng nhiều link nhất).
- Lượt tải luôn hiển thị (kể cả 0): web (lưới, bài, bảng xếp hạng) và app (ô lưới, trang chi tiết). Bài viết, giao diện, âm thanh không hiện.

## v4: góp ý / báo lỗi game

Mọi tin lưu D1 (bảng `feedback`, `fb_rl`, Worker tự tạo ở lần nhận đầu tiên). Cron 5 phút gom tin chưa gửi thành một email gửi `FB_TO` (tối thiểu 30 phút một email, hoặc ngay khi có từ 20 tin; lỗi gửi thì thử lại sau 15 phút, tin vẫn nằm trong D1).

- `GET /v1/fb/c.bin`: câu hỏi phép tính cho app. Hai chuỗi UTF (ushort độ dài + byte): câu hỏi (`7 + 5 = ?`, phép + - x với số nhỏ) và token `<iat>.<nonce>.<chữ ký>`. Token ký HMAC-SHA256 theo đáp án, không lưu server; hợp lệ từ 3 giây đến 30 phút sau khi phát, mỗi token dùng được một lần (UNIQUE nonce).
- `POST /v1/fb` (`application/x-www-form-urlencoded`, UTF-8): `o=t` (app: trả văn bản `ok` hoặc `err:<mã>`; không có `o=t` là web: trả HTML), `s=app|web`, `k=bug|idea|other`, `g=<id mục API>` (tùy chọn), `v=<phiên bản app>`, `d=<mã thiết bị>`, `q=<token>`, `a=<đáp án>`, `m=<nội dung 5..400 ký tự>`, `c=<liên hệ, tối đa 60>`, `w=<ô bẫy, phải trống>`. Mã lỗi: `short` (400), `bad_captcha` (400), `expired` (400, hết hạn hoặc token đã dùng), `too_fast` (400), `slow` (429), `full` (429), `big` (413). Ô bẫy có chữ, tin có từ 2 liên kết trở lên, tin trùng nội dung trong 24 giờ: trả `ok` giả và bỏ.
- `GET /fb[?g=<id>|p=<mã bài Blogger>]`: trang form HTML thuần (không JavaScript, bảng, chạy trên Opera Mini và trình duyệt Nokia cũ) kèm câu hỏi mới. Template Blogspot trỏ tới đây (chân trang và cuối bài).
- `GET /v1/admin/feedback?limit=50` (Bearer `UP_TOKEN`): xem tin trong D1, số tin chưa gửi, lỗi gửi email gần nhất, kênh gửi đang có.

Chống spam, theo thứ tự rẻ trước (lỗi captcha và vượt giới hạn **không ghi D1**, giữ hạn mức 100.000 hàng ghi/ngày của gói Free): ô bẫy, phép tính ký HMAC, binding `RL_FB` (3 lần/phút/IP), độ dài, trần 8 tin/ngày/máy (IP băm có muối; Opera Mini dùng `X-Forwarded-For` vì cả nước đi chung vài IP Singapore), trần 300 tin/ngày toàn site, chống trùng. Mỗi tin nhận thật tốn 5 hàng ghi D1. Không lưu IP thô.

Gửi email: binding `send_email` (`EMAIL`, Cloudflare Email Service, gửi tới địa chỉ đã xác minh trong Email Routing, miễn phí gói Free) hoặc dự phòng secret `RESEND_KEY` (Resend, 100 email/ngày miễn phí). Biến `FB_TO`, `FB_FROM` trong `wrangler.jsonc`.


## v5: tag màn hình tiêu biểu 240x320 / 320x240 (app 0.7.1, template 2026-11-24)

- `GET /v1/list.json` mỗi mục có thêm `res`: mảng cỡ màn hình đã khai ("WxH"), rỗng nếu chưa rõ. Giao diện chỉ hiện tag cho hai cỡ tiêu biểu `240x320` và `320x240`, và chỉ cái nào game thật sự có.
- `GET /v1/l2/<khóa>` (MKL2): trong byte `plat` bit 64 = có bản 240x320, bit 128 = có bản 320x240 (DB không lưu hai bit này, Worker gắn khi xuất). App cũ bỏ qua hai bit này.
- Khóa danh sách thêm bộ lọc chặt `.x<W>x<H>` (ví dụ `game.x240x320.dl`): chỉ game có đúng cỡ, KHÔNG lấy bài chưa khai cỡ. `.r` giữ nguyên nghĩa cũ (lấy cả bài chưa khai cỡ), `.s` vẫn là ưu tiên mềm.
- `GET /v1/menu.json` thêm `screens: [{res, count}]` (số game theo cỡ, hai cỡ tiêu biểu luôn đứng đầu).
- Web: tag là liên kết tới nhãn Blogger cùng tên (`/search/label/240x320`), nên bài phải có nhãn `240x320` / `320x240`. Menu Game có mục "Theo màn hình" và "Theo thể loại". App: Danh mục > Game có "Game 240x320" và "Game 320x240".

## v6: game Port và khóa tải ổn định (nguồn bisduckopath)

- **Port:** game được port xuống Java nhưng chỉ chạy trên giả lập. Dòng `port: 1` trong `mk-meta` đặt cờ 256 trong cột `items.flags` (không đi ra `flags` ubyte của app). Mọi endpoint nhị phân của app (`/v1/l`, `/v1/l2`, `/v1/s`, `home*.bin` gồm số mục mới và số mục theo danh mục) **loại** mục Port; endpoint JSON cho web (`/v1/list.json`, `/v1/cats.json`, `/v1/menu.json`, `/v1/pager.json`) vẫn có và `list.json` thêm trường `port` (0/1). Web: nhãn Blogger `PORT` hiện thành chip như VH, MOD; bài có đoạn ghi chú Port ở đầu.
- **Khóa tải ổn định:** link trong bài dạng `/v1/p/b<10 hex>/<tên>.jar`. Khóa trỏ tới tệp Pixeldrain hiện hành theo bản đồ JSON công khai (mặc định `https://raw.githubusercontent.com/santa-monika/monika-v1/bdk-data/bdk-aliases.json`, đổi bằng biến `BDK_ALIASES_URL`), cache 5 phút. Workflow crawl-bisducko cập nhật bản đồ khi nguồn ra bản vá, nên link trong bài không phải sửa. Khóa lạ hoặc chưa có trong bản đồ: 404. Tiền tố tệp Pixeldrain được phát thêm `bdk-<số>-`.

**Thumbnail cho `/v1/sc` (2026-12-03):** ảnh nguồn của mình (`/v1/pic`, `/v1/pi`) là ảnh gốc 176x208..240x320, 12-20 KB. Nếu R2 có `th/<tên tệp cuối của URL ảnh>` (JPEG vừa khung 144x144, ~3 KB, sinh bằng `tools/make_thumbs.py`) thì `/v1/sc` phát bản đó (header `x-monika-th: 1`), chưa có thì phát ảnh gốc như cũ. Worker cache biên `/v1/sc` (trúng cache thì không đụng D1/R2). Quản trị (Bearer `THUMB_TOKEN` hoặc `UP_TOKEN`): `GET /v1/admin/th/list?after=&limit=` (mục thiếu thumbnail), `GET /v1/admin/th/orig/<id>` (ảnh gốc), `PUT /v1/admin/th/put/<tên>` (nhận JPEG 100 B..60 KB). App không cần đổi.

**Lịch sinh thumbnail:** workflow `thumbs` (.github/workflows/thumbs.yml) chạy 02:17 giờ VN mỗi ngày, tối đa 150 ảnh mỗi lượt, cần secret repo `THUMB_TOKEN` + `MONIKA_KEY`. `GET /v1/admin/th/list` trả `paused` (không giao việc) khi R2 khóa ghi hoặc D1/Worker ở bậc tiết kiệm.

## v7: nút Báo lỗi + tự nhận diện máy (app 0.7.4, template 2026-12-07)

Dùng lại hệ thống góp ý v4 (cùng `POST /v1/fb`, cùng bảng D1 `feedback`, không đổi lược đồ, không route mới). Thêm:

- Tham số mới của `POST /v1/fb`: `x` = chi tiết máy do client tự thu (≤ 240 ký tự), `u` = trang đang xem (đường dẫn, ≤ 100). Worker gộp `d` (mã thiết bị) + `x` + (web) `OM:`/`UA:` từ tiêu đề Opera Mini `X-OperaMini-Phone`, `X-OperaMini-Phone-UA` + `lang:` + `trang:` vào **cột `dev`** (tối đa 300 ký tự). Email tổng hợp in "máy ...". App cũ (không gửi `x`) vẫn chạy.
- App gửi `x` dạng `pf:<nền tảng>;cfg:;prof:;loc:;scr:WxH;col:;mem:<trống>/<tổng>K;touch:;full:;fit:;nav:;vi:;src:;net:<lỗi mạng gần nhất>`.
- Web: `GET /fb?k=bug|idea|other&u=<đường dẫn>[&g=|&p=]`: chọn sẵn loại (mặc định Báo lỗi), form hiện UA máy, máy có JavaScript tự điền ô ẩn `x` (độ phân giải màn hình, cửa sổ, dpr, nền tảng, ngôn ngữ, loại mạng). Không có JavaScript thì vẫn gửi được, thiếu `x`.
- Mã lỗi mới: `wait` (429, mới gửi trong vòng `FB_COOLDOWN` ms, mặc định 60000, cùng máy), `junk` (400, nội dung dưới 3 ký tự khác nhau, ví dụ `aaaaaa`).
- Tiết kiệm D1: cooldown dùng luôn hàng đếm theo máy (`SELECT n,t`, không thêm lượt đọc); `DELETE FROM fb_rl` dọn hàng cũ chỉ chạy ở tin đầu tiên của mỗi ngày (trước đây mỗi tin quét bảng). Tin bị từ chối (captcha, cooldown, vô nghĩa, trần) vẫn **không ghi D1**. Mỗi tin nhận thật 4 hàng ghi (5 ở tin đầu ngày).
- Template: nút cam "Báo lỗi (tự gửi kèm thông tin máy)" ở chân trang mọi trang, link cuối bài đổi sang `?k=bug&p=<mã bài>`; script nhỏ cuối template gắn `&u=<đường dẫn đang xem>` vào mọi link có class `fbl`.
