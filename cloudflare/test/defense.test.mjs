// Thử phòng vệ: token chỉ qua header, so sánh hằng thời gian, ngưỡng riêng cho Opera Mini, 500 không lộ chi tiết.
// Chạy: node cloudflare/test/defense.test.mjs
import assert from "node:assert/strict";
import { authed, sameToken } from "../up.js";
import { tooFast } from "../rank.js";
import w from "../worker.js";

const req = (headers = {}, url = "http://x/v1/up") => new Request(url, { headers });
const u = (url) => new URL(url);

// sameToken
assert.equal(sameToken("abc", "abc"), true);
assert.equal(sameToken("abd", "abc"), false);
assert.equal(sameToken("ab", "abc"), false);
assert.equal(sameToken("abcd", "abc"), false);
assert.equal(sameToken("", ""), false); // chưa cấu hình token thì không bao giờ cho qua

// authed: header qua, URL không
const env = { UP_TOKEN: "secret-token-123" };
assert.equal(authed(env, req({ authorization: "Bearer secret-token-123" }), u("http://x/")), true);
assert.equal(authed(env, req({ "x-token": "secret-token-123" }), u("http://x/")), true);
assert.equal(authed(env, req({}, "http://x/?t=secret-token-123"), u("http://x/?t=secret-token-123")), false);
assert.equal(authed({}, req({ authorization: "Bearer " }), u("http://x/")), false);

// tooFast: Opera Mini dùng binding _OP, máy khác dùng binding thường
const calls = [];
const rl = (name) => ({ limit: async ({ key }) => { calls.push(name + ":" + key); return { success: false }; } });
const e2 = { RL_DL: rl("DL"), RL_DL_OP: rl("OP") };
const h = { "cf-connecting-ip": "1.2.3.4" };
assert.equal(await tooFast(e2, req({ ...h, "user-agent": "Opera/9.80 (J2ME/MIDP; Opera Mini/8.0.35158/191.397; U; vi)" }), "RL_DL"), true);
assert.equal(await tooFast(e2, req({ ...h, "user-agent": "Monika/0.5.0" }), "RL_DL"), true);
assert.deepEqual(calls, ["OP:1.2.3.4", "DL:1.2.3.4"]);
// Opera Mini mà chưa khai binding _OP thì rơi về binding thường
calls.length = 0;
await tooFast({ RL_DL: rl("DL") }, req({ ...h, "user-agent": "Opera Mini/8" }), "RL_DL");
assert.deepEqual(calls, ["DL:1.2.3.4"]);

// RL_AUTH chặn trước khi so token; lỗi 500 không lộ chi tiết
const eAuth = { RL_AUTH: rl("AUTH") };
const r1 = await w.fetch(req(h, "http://api/v1/admin/files"), eAuth, { waitUntil() {} });
assert.equal(r1.status, 429);
const r2 = await w.fetch(req({}, "http://api/v1/cats.json"), {}, { waitUntil() {} }); // thiếu DB → ném lỗi bên trong
assert.equal(r2.status, 500);
assert.equal(await r2.text(), "error");

console.log("defense.test.mjs OK");
