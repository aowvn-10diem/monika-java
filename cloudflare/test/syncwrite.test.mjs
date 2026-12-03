// Đồng bộ Blogger không ghi lại mục không đổi (tiết kiệm D1 hàng ghi/ngày) và vẫn xóa mục đã bị gỡ khỏi feed.
// Chạy: node cloudflare/test/syncwrite.test.mjs
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import w from "../worker.js";

const here = dirname(fileURLToPath(import.meta.url));
const rd = (f) => readFileSync(join(here, f), "utf8");
let writes = 0; // tổng hàng đổi của lệnh ghi vào items/pd_links/banners
function d1(db) {
  const stmt = (sql) => {
    const s = { sql, args: [], bind(...a) { s.args = a; return s; } };
    s.first = async () => db.prepare(sql).get(...s.args) || null;
    s.all = async () => ({ results: db.prepare(sql).all(...s.args) });
    s.run = async () => { const r = db.prepare(sql).run(...s.args); if (/^\s*(INSERT INTO (items|pd_links|banners)|DELETE FROM (items|pd_links|banners))/.test(sql)) writes += Number(r.changes); return { meta: { changes: Number(r.changes) } }; };
    return s;
  };
  return { prepare: stmt, batch: async (list) => { const out = []; for (const x of list) out.push(await x.run()); return out; } };
}
const db = new DatabaseSync(":memory:");
db.exec(rd("../schema.sql") + rd("../migrations/004-taxonomy.sql").split("\n").filter((l) => l.startsWith("INSERT OR REPLACE INTO cats")).join("\n"));
const now = new Date().toISOString();
const entry = (id) => ({
  id: { $t: "tag:blogger.com,1999:blog-1.post-" + id }, title: { $t: "Game " + id }, published: { $t: now }, updated: { $t: now },
  category: [{ term: "Game" }], link: [{ rel: "alternate", href: "https://blog.test/p/" + id }],
  content: { $t: `<pre class="mk-meta">cat: Hành động\nv1: 240x320|400|JAR=http://api.test/v1/p/babcdef0123${id}/g_240x320.jar</pre>` },
});
let FEED = [];
const env = { BLOG_URL: "https://blog.test", API_HOST: "api.test", SYNC_TOKEN: "st", UP_TOKEN: "ut", PD_KEY: "k", DB: d1(db) };
globalThis.fetch = async (u) => {
  u = String(u);
  if (u.startsWith("https://blog.test/feeds")) {
    const start = Number(/start-index=(\d+)/.exec(u)[1]), max = Number(/max-results=(\d+)/.exec(u)[1]);
    return new Response(JSON.stringify({ feed: { entry: FEED.slice(start - 1, start - 1 + max) } }));
  }
  return new Response("no", { status: 404 });
};
const pass = async () => { for (;;) { const r = await (await w.fetch(new Request("http://api.test/v1/sync?t=st"), env, { waitUntil() {} })).json(); if (r.done) return; } };
const count = () => db.prepare("SELECT COUNT(*) c FROM items WHERE src NOT LIKE 'up-%'").get().c;

// 95 bài = 3 trang (40+40+15)
FEED = Array.from({ length: 95 }, (_, i) => entry(i + 1));
await pass();
assert.equal(count(), 95, "lượt đầu thêm đủ");

writes = 0;
await pass();
assert.equal(writes, 0, "lượt 2 không đổi gì thì không ghi dòng nào vào items/pd_links");
assert.equal(count(), 95);

// Đổi 1 bài + gỡ 1 bài: chỉ ghi phần đổi, và mục bị gỡ bị xóa sau lượt quét ĐỦ
const e5 = FEED[4]; e5.title = { $t: "Game 5 mới" };
FEED = FEED.filter((_, i) => i !== 70); // gỡ bài 71 (trang 2)
writes = 0;
await pass(); // lượt này trang 2 vừa đổi danh sách; lượt quét đủ => xóa ngay
assert.equal(count(), 94, "bài bị gỡ khỏi feed bị xóa");
assert.equal(db.prepare("SELECT title FROM items WHERE src='5'").get().title, "Game 5 mới");
assert.ok(writes <= 8, "chỉ ghi vài hàng cho phần đổi, thực tế " + writes);

// Lượt quét đang dở lúc nâng cấp (cursor=81, chưa có danh sách trang 1-2) => lượt đó không xóa nhầm, lượt sau đủ danh sách mới xóa
db.prepare("DELETE FROM meta WHERE k LIKE 'seen:%'").run();
db.prepare("UPDATE meta SET v='81' WHERE k='cursor'").run();
FEED = FEED.filter((_, i) => i !== 0); // gỡ thêm bài đầu
await pass();
assert.equal(count(), 94, "thiếu danh sách trang thì chưa xóa");
await pass();
assert.equal(count(), 93, "lượt sau đủ danh sách thì xóa");

// Mục up trực tiếp (sweep 999999999) không bị quét xóa
db.prepare("INSERT INTO items(src,type,title,norm,sweep) VALUES('up-abc','game','Up','up',999999999)").run();
await pass();
assert.equal(db.prepare("SELECT COUNT(*) c FROM items WHERE src='up-abc'").get().c, 1);

// Feed rỗng (lỗi tạm) không xóa gì
FEED = [];
await pass();
assert.equal(count(), 93, "feed rỗng thì giữ nguyên");
console.log("syncwrite.test ok");
