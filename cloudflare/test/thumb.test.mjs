// Thumbnail cho /v1/sc: có th/<tên> trong R2 thì phát bản đó (x-monika-th), không có thì rơi về ảnh gốc; admin put/list kiểm token, JPEG, kích thước.
// Chạy: node cloudflare/test/thumb.test.mjs
import assert from "node:assert/strict";
import w from "../worker.js";

const jpg = (n) => { const b = new Uint8Array(n); b[0] = 0xff; b[1] = 0xd8; return b; };
const store = new Map([["th/waptai-img-aaaaaaaaaaaa.jpg", jpg(300)]]);
const ITEMS = [{ n: 1, img: "http://api.test/v1/pi/Z8ZQ1NbL/waptai-img-aaaaaaaaaaaa.jpg" }, { n: 2, img: "http://api.test/v1/pi/Z8ZQ1NbL/waptai-img-bbbbbbbbbbbb.jpg" }, { n: 3, img: "https://api.test/v1/pic/3873_1.jpg" }];
const stmt = (sql) => ({ sql, args: [], bind(...a) { this.args = a; return this; },
  async first() { if (sql.includes("SELECT img FROM items")) return ITEMS.find((x) => x.n === this.args[0]) || null; return null; },
  async all() { if (sql.includes("SELECT img FROM items")) { const r = await this.first(); return { results: r ? [r] : [] }; } return { results: sql.includes("FROM items WHERE n>?") ? ITEMS.filter((x) => x.n > this.args[0]).slice(0, this.args[1]) : [] }; }, async run() {} });
const env = { API_HOST: "api.test", PD_KEY: "k", UP_TOKEN: "up-secret", THUMB_TOKEN: "th-secret", DB: { prepare: (s) => stmt(s), batch: async () => {} },
  R2: { async get(k) { const v = store.get(k); return v ? { body: v } : null; }, async put(k, b) { store.set(k, new Uint8Array(b)); },
        async list({ prefix }) { return { objects: [...store.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }; } } };
let pdHit = 0;
globalThis.fetch = async (u) => {
  u = String(u);
  if (u.includes("api.test")) throw new Error("không được tự fetch tên miền API: " + u);
  if (u.endsWith("/info")) return new Response(JSON.stringify({ name: "waptai-img-bbbbbbbbbbbb.jpg" }));
  if (u.includes("pixeldrain.com/api/file/")) { pdHit++; return new Response(jpg(20000), { headers: { "content-type": "application/octet-stream" } }); }
  return new Response("no", { status: 404 });
};
const ctx = { waitUntil() {} };
const get = (path, init) => w.fetch(new Request("http://api.test" + path, init), env, ctx);

// 1) có thumbnail: phát thumbnail, không chạm Pixeldrain
let r = await get("/v1/sc/1-100x80.jpg");
assert.equal(r.status, 200); assert.equal(r.headers.get("x-monika-th"), "1");
assert.equal((await r.arrayBuffer()).byteLength, 300); assert.equal(pdHit, 0);
// 2) chưa có thumbnail: rơi về ảnh gốc Pixeldrain
r = await get("/v1/sc/2-100x80.jpg");
assert.equal(r.status, 200); assert.equal(r.headers.get("x-monika-th"), null); assert.equal((await r.arrayBuffer()).byteLength, 20000);
// 3) admin: sai token
assert.equal((await get("/v1/admin/th/list")).status, 401);
assert.equal((await get("/v1/admin/th/list", { headers: { authorization: "Bearer nope" } })).status, 401);
// 4) list: chỉ mục thiếu thumbnail (2 và 3)
r = await get("/v1/admin/th/list?after=0&limit=100", { headers: { authorization: "Bearer th-secret" } });
let j = await r.json(); assert.deepEqual(j.items.map((x) => x.n), [2, 3]); assert.equal(j.items[1].name, "3873_1.jpg"); assert.equal(j.have, 1);
// 5) orig: ảnh gốc (không thumbnail) của mục 2
r = await get("/v1/admin/th/orig/2", { headers: { authorization: "Bearer up-secret" } });
assert.equal(r.status, 200); assert.equal((await r.arrayBuffer()).byteLength, 20000);
// 6) put: từ chối không phải JPEG / quá lớn, nhận JPEG hợp lệ
const H = { authorization: "Bearer th-secret" };
assert.equal((await get("/v1/admin/th/put/x.jpg", { method: "PUT", headers: H, body: new Uint8Array(500) })).status, 400);
assert.equal((await get("/v1/admin/th/put/x.jpg", { method: "PUT", headers: H, body: jpg(70000) })).status, 400);
assert.equal((await get("/v1/admin/th/put/..%2Fx", { method: "PUT", headers: H, body: jpg(500) })).status, 404);
r = await get("/v1/admin/th/put/waptai-img-bbbbbbbbbbbb.jpg", { method: "PUT", headers: H, body: jpg(2500) });
assert.equal(r.status, 200); assert.equal(store.get("th/waptai-img-bbbbbbbbbbbb.jpg").length, 2500);
// 7) sau khi put, /v1/sc dùng thumbnail mới
r = await get("/v1/sc/2-100x80.jpg");
assert.equal(r.headers.get("x-monika-th"), "1"); assert.equal((await r.arrayBuffer()).byteLength, 2500);
// 8) R2 khóa ghi (lưu trữ >= 90%): list báo tạm dừng, không giao việc; put bị từ chối
import { DatabaseSync } from "node:sqlite";
import { r2Reset } from "../r2guard.js";
const sq = new DatabaseSync(":memory:");
sq.exec("CREATE TABLE files(k TEXT, store TEXT, size INTEGER); CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT)");
sq.prepare("INSERT INTO meta(k,v) VALUES('r2x:bytes','9.5e9')").run();
const DB2 = { prepare(sql) { const s2 = { args: [], bind(...a) { s2.args = a; return s2; }, first: async () => sq.prepare(sql).get(...s2.args) || null, all: async () => ({ results: sq.prepare(sql).all(...s2.args) }), run: async () => { const r = sq.prepare(sql).run(...s2.args); return { meta: { changes: Number(r.changes), rows_written: 0 } }; } }; return s2; }, batch: async () => [] };
r2Reset();
const env2 = { ...env, DB: DB2 };
r = await w.fetch(new Request("http://api.test/v1/admin/th/list", { headers: H }), env2, ctx);
j = await r.json(); assert.ok(j.paused, "tạm dừng khi R2 khóa ghi"); assert.deepEqual(j.items, []);
r = await w.fetch(new Request("http://api.test/v1/admin/th/put/x.jpg", { method: "PUT", headers: H, body: jpg(500) }), env2, ctx);
assert.equal(r.status, 503);
console.log("thumb.test ok");
