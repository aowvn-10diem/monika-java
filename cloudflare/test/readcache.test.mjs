// Giảm hàng đọc D1: cache biên cho endpoint đọc, chỉ mục items_url / items_icon_todo, đo hàng đọc (meta.rows_read) và bậc tiết kiệm theo hàng đọc.
// Chạy: node cloudflare/test/readcache.test.mjs
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import w from "../worker.js";
import { r2Status, r2Reset, cacheMult, r2Flush, withGuard } from "../r2guard.js";
import { backfillIcons } from "../up.js";

const here = dirname(fileURLToPath(import.meta.url));
const rd = (f) => readFileSync(join(here, f), "utf8");
let selects = 0; // số lệnh SELECT chạm bảng items/cats/banners (mọi lượt đọc dữ liệu)
let readRows = 0;
function d1(db) {
  const mk = (sql) => {
    const s = { sql, args: [], bind(...a) { s.args = a; return s; } };
    const meta = () => ({ rows_read: /FROM items WHERE n=1/.test(sql) ? 1500 : 0, rows_written: 0 });
    s.first = async () => { if (/FROM (items|cats|banners)/.test(sql)) selects++; return db.prepare(sql).get(...s.args) || null; };
    s.all = async () => { if (/FROM (items|cats|banners)/.test(sql)) selects++; return { results: db.prepare(sql).all(...s.args), meta: meta() }; };
    s.run = async () => { const r = db.prepare(sql).run(...s.args); return { meta: { changes: Number(r.changes), rows_written: Number(r.changes), rows_read: 0 } }; };
    return s;
  };
  return { prepare: mk, batch: async (list) => { const out = []; for (const x of list) out.push(await x.run()); return out; } };
}
const db = new DatabaseSync(":memory:");
db.exec(rd("../schema.sql") + rd("../migrations/004-taxonomy.sql").split("\n").filter((l) => l.startsWith("INSERT OR REPLACE INTO cats")).join("\n"));
const ins = db.prepare("INSERT INTO items(src,type,title,norm,cat_n,url,published,updated,jar) VALUES(?,?,?,?,?,?,?,?,?)");
for (let i = 1; i <= 30; i++) ins.run("s" + i, "game", "Game " + i, "game " + i, 1, "https://blog.test/p/" + i + ".html", Date.now() - i * 1000, Date.now() - i * 1000, i % 2 ? "http://x/" + i + ".jar" : "");

// chỉ mục: tra theo URL dùng items_url; việc bù icon dùng chỉ mục riêng (rỗng thì không quét bảng)
const plan = (sql) => db.prepare("EXPLAIN QUERY PLAN " + sql).all().map((r) => r.detail).join(" | ");
assert.match(plan("SELECT n,url,dl,d1,d7 FROM items WHERE url IN ('a','b')"), /items_url/);
assert.match(plan("SELECT n FROM items WHERE url='a'"), /items_url/);
assert.match(plan("SELECT n,jar,title FROM items INDEXED BY items_icon_todo WHERE file_h IS NULL AND jar<>'' AND icon_state IS NULL AND type IN ('game','app') ORDER BY n LIMIT 1"), /items_icon_todo/);
console.log("ok chỉ mục");

// cache biên giả (Map), như caches.default trên domain tùy chỉnh
const store = new Map();
globalThis.caches = { default: {
  async match(req) { const r = store.get(req.url); return r ? r.clone() : undefined; },
  async put(req, res) { store.set(req.url, res.clone()); },
} };
const pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };
const env = { BLOG_URL: "https://blog.test", API_HOST: "api.test", UP_TOKEN: "ut", SYNC_TOKEN: "st", DB: d1(db) };
const get = async (path) => { const r = await w.fetch(new Request("http://api.test" + path), env, ctx); await Promise.all(pending.splice(0)); return r; };

const paths = ["/v1/home3.bin", "/v1/l2/new/0.bin", "/v1/list.json?key=new&page=0", "/v1/stats.json?paths=/p/1.html,/p/2.html", "/v1/cats.json", "/v1/menu.json", "/v1/icons.json", "/v1/banners.json?slot=top", "/v1/s/game/0.bin"];
for (const p of paths) {
  selects = 0;
  const a = await get(p);
  assert.equal(a.status, 200, p + " lượt 1");
  const bodyA = Buffer.from(await a.arrayBuffer());
  const n1 = selects;
  assert.ok(n1 > 0, p + " lượt đầu phải đọc D1");
  selects = 0;
  const b = await get(p);
  assert.equal(b.status, 200, p + " lượt 2");
  assert.equal(selects, 0, p + " lượt 2 phải trúng cache, 0 lượt D1");
  assert.deepEqual(Buffer.from(await b.arrayBuffer()), bodyA, p + " cùng nội dung");
}
console.log("ok cache biên: lượt 2 không đọc D1 (" + paths.length + " endpoint)");

// khóa chuẩn hóa: tham số lạ không tạo khóa mới; tham số khác nghĩa thì khóa khác
selects = 0;
await get("/v1/list.json?key=new&page=0&junk=1"); // cùng khóa với lượt trước (list.json key=new page=0)
assert.equal(selects, 0, "tham số thừa không được tạo khóa cache mới");
await get("/v1/list.json?key=new&page=1");
assert.ok(selects > 0, "trang khác phải đọc D1");
// stats.json không tham số: trả {} ngay, không đụng D1
selects = 0;
assert.equal(await (await get("/v1/stats.json")).text(), "{}");
assert.equal(selects, 0);
console.log("ok khóa cache");

// stats.json vẫn đúng nội dung
const st = await (await get("/v1/stats.json?paths=/p/3.html")).json();
assert.ok(st["/p/3.html"] && st["/p/3.html"].id > 0, "stats trả đúng bài theo URL");

// backfillIcons: xong hết việc thì chỉ mục rỗng, hàm trả none
db.prepare("UPDATE items SET icon_state=2").run();
assert.deepEqual(await backfillIcons(withGuard(env)), { none: true });
// DB cũ chưa có chỉ mục riêng: vẫn chạy bằng truy vấn thường
db.exec("DROP INDEX items_icon_todo");
assert.deepEqual(await backfillIcons(withGuard(env)), { none: true });
console.log("ok backfillIcons (có/không có chỉ mục)");

// đo hàng đọc: rows_read của lệnh first/all cộng vào r2r:<ngày>, vượt 60/80/90% hạn mức thì lên bậc và cache giữ lâu hơn
r2Reset();
const genv = withGuard({ ...env, D1_READ_LIMIT: "10000" }); // hạn mức giả 10.000 hàng đọc để dễ thử
await genv.DB.prepare("SELECT n FROM items WHERE n=1").first(); // meta.rows_read giả = 1500
let s = await r2Status(genv, true);
assert.equal(s.tier, 0);
assert.equal(s.d1r, 1500);
for (let i = 0; i < 4; i++) await genv.DB.prepare("SELECT n FROM items WHERE n=1").first(); // 7500 = 75%
await r2Flush(genv);
s = await r2Status(genv, true);
assert.equal(s.tier, 1, "75% hàng đọc = bậc 1");
assert.equal(cacheMult(s), 3);
await genv.DB.prepare("SELECT n FROM items WHERE n=1").first(); // 9000 = 90%
await r2Flush(genv);
s = await r2Status(genv, true);
assert.equal(s.tier, 3, "90% hàng đọc = bậc 3");
assert.equal(cacheMult(s), 12);
assert.ok(s.reasons.some((x) => /đọc 90%/.test(x)), s.reasons.join(";"));
assert.equal(cacheMult(null), 1);
console.log("ok đo hàng đọc + bậc tiết kiệm");
console.log("readcache.test ok");
