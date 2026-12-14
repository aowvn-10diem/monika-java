// Monika API (Cloudflare Worker + D1). Contract: memory "monika-api-contract".
// Nguồn dữ liệu: feed Blogger (BLOG_URL). Cron quét từng trang 40 bài, xóa mục mất khỏi blog sau mỗi vòng quét.

import { pdDirect, upstream, pdServe, pdImage, pdIds, pdAlias, ALIAS_RE } from "./pd.js";
import { UP_PAGE, handleUpload, fileDownload, fileJad, itemFile, iconOfItem, iconOfFile, iconsJson, ingestExternal, backfillIcons, admin } from "./up.js";
import { serveFile } from "./store.js";
import { resolveCat, typeFromLabels, isTypeLabel, ITEM_TYPES, parseTags, parsePlat, parseRes, guessTags, parseKey, orderFor, fetchRows, jsonItem, countDownload, tooFast, hotlinked, recompute, statsJson, catsJson, menuJson, resBits } from "./rank.js";
import { pagerJson } from "./pager.js";
import { r2Allow, r2Note, r2Tick, r2Flush, r2Hit, r2Status, withGuard, tierEvery, ecoOn, cacheMult, PLACEHOLDER_JPG } from "./r2guard.js";
import { submit as fbSubmit, formPage as fbForm, challengeBin as fbChallenge, adminList as fbAdmin, flush as fbFlush } from "./feedback.js";

const PAGE = 15;
const FEED_PAGE = 40;
const DAY = 86400000;
const NEW_DAYS = 7;

// ---------- encoding (Java DataOutputStream, modified UTF-8) ----------
class Out {
  constructor() { this.a = []; }
  u8(v) { this.a.push(v & 255); return this; }
  u16(v) { this.a.push((v >> 8) & 255, v & 255); return this; }
  i32(v) { this.a.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); return this; }
  utf(s, max = 65535) {
    s = String(s == null ? "" : s);
    const b = [];
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c !== 0 && c < 0x80) b.push(c);
      else if (c < 0x800) b.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else b.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      if (b.length > max - 3) break;
    }
    this.u16(b.length);
    for (const x of b) this.a.push(x);
    return this;
  }
  bytes() { return new Uint8Array(this.a); }
}

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
const clip = (s, n) => { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

function decodeEntities(s) {
  return s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
    e = e.toLowerCase();
    if (e === "amp") return "&"; if (e === "lt") return "<"; if (e === "gt") return ">";
    if (e === "quot") return '"'; if (e === "apos") return "'"; if (e === "nbsp") return " ";
    const n = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(n) ? String.fromCodePoint(n) : m;
  });
}
function htmlToText(h) {
  return decodeEntities(String(h || "").replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)[^>]*>/gi, "\n").replace(/<[^>]+>/g, ""));
}

// ---------- Blogger post -> record ----------
const META_RE = /<(pre|blockquote|div)\b[^>]*mk-meta[^>]*>([\s\S]*?)<\/\1>/i;
function parseEntry(e) {
  const html = (e.content && e.content.$t) || "";
  const m = META_RE.exec(html);
  const meta = {};
  const vl = []; // dòng v, v1..v99: link tải ngoài theo độ phân giải (bài chỉ dẫn link, không có jar)
  if (m) {
    for (const line of htmlToText(m[2]).split("\n")) {
      const i = line.indexOf(":");
      if (i <= 0) continue;
      const k = line.slice(0, i).trim().toLowerCase(), val = line.slice(i + 1).trim();
      const vm = /^v(\d{1,2})?$/.exec(k);
      if (vm) vl.push([vm[1] ? +vm[1] : 0, val]); else meta[k] = val;
    }
  }
  const ext = vl.sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  const labels = (e.category || []).map((c) => c.term);
  const labelsL = labels.map((l) => l.toLowerCase());
  let type = (meta.type || "").toLowerCase();
  if (!type) for (const t of ["banner", "self", "game", "app"]) if (labelsL.includes(t)) { type = t; break; }
  if (!type) type = typeFromLabels(labels); // bài không khai type: nhãn nhóm (Giao diện, Âm thanh, Bài viết) hoặc tên danh mục của nhóm 3, 4, 5
  const id = String((e.id && e.id.$t) || "");
  const src = (id.match(/post-(\d+)$/) || [])[1];
  const alt = ((e.link || []).find((l) => l.rel === "alternate") || {}).href || "";
  const title = decodeEntities((e.title && e.title.$t) || "").trim();
  const body = m ? html.replace(m[0], "") : html;
  const img = meta.img || firstShot(body) || (e.media$thumbnail && e.media$thumbnail.url) || "";
  const cat = meta.cat || labels.find((l) => !isTypeLabel(l)) || "";
  const num = (v) => { const n = parseInt(String(v || "").replace(/[^\d]/g, ""), 10); return Number.isFinite(n) ? n : 0; };
  const descr = htmlToText(body).replace(/\s+/g, " ").trim();
  const rc = resolveCat(cat, type);
  const net = meta.net === "1" || /^(y|yes|true)$/i.test(meta.net || "");
  const tags = (parseTags(meta.tags) || (meta.tags ? 0 : guessTags(title) | parseTags(labels.join(",")))) | (net ? 128 : 0);
  return {
    src, type, title, alt, img, ext, cat, catId: rc.id, catUnknown: rc.unknown || "", tags, plat: parsePlat(meta.plat), res: parseRes(meta.res || "", meta.jar || "", title), meta,
    fileK: (/^[0-9a-f]{10}$/i.test(meta.file || "") ? meta.file : ((/\/v1\/f\/[^\/?#]*-([0-9a-f]{10})\.jar/i.exec(meta.jar || "") || [])[1] || "")).toLowerCase(),
    ver: meta.ver || meta.version || "", size: num(meta.size), price: num(meta.price),
    pds: pdIds(ext), jar: directJar(meta.jar || ""), descr: meta.desc || descr,
    flags: (meta.net === "1" || /^(y|yes|true)$/i.test(meta.net || "") ? 4 : 0) | (meta.hot === "1" ? 8 : 0) | (meta.port === "1" ? 256 : 0), // 256: game Port, chỉ chạy trên giả lập, ẩn khỏi app
    published: Date.parse(e.published && e.published.$t) || 0,
    updated: Date.parse(e.updated && e.updated.$t) || 0,
  };
}
// Ảnh minh họa = ảnh đầu tiên trong bài không phải icon Monika (/v1/fi/, /v1/ic/), bỏ ảnh quá nhỏ khai báo width/height <= 80.
function firstShot(body) {
  const re = /<img\b[^>]*>/gi;
  let m;
  while ((m = re.exec(body))) {
    const t = m[0];
    const src = (/\bsrc=["']([^"']+)["']/i.exec(t) || [])[1];
    if (!src || /\/v1\/(fi|ic)\//.test(src)) continue;
    const w = parseInt((/\bwidth=["']?(\d+)/i.exec(t) || [])[1], 10);
    if (w && w <= 80) continue;
    return decodeEntities(src);
  }
  return "";
}
function directJar(u) {
  u = (u || "").trim();
  let m = /^https?:\/\/drive\.google\.com\/file\/d\/([\w-]+)/i.exec(u) || /^https?:\/\/drive\.google\.com\/(?:open|uc)\?(?:[^#]*&)?id=([\w-]+)/i.exec(u);
  if (m) return "https://drive.usercontent.google.com/download?export=download&confirm=t&id=" + m[1];
  m = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/i.exec(u);
  if (m) return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`;
  return pdDirect(u);
}

// ---------- sync ----------
async function getMeta(db, k, d) {
  const r = await db.prepare("SELECT v FROM meta WHERE k=?").bind(k).first();
  return r ? r.v : d;
}
const setMetaStmt = (db, k, v) => db.prepare("INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(k, String(v));

async function syncStep(env) {
  const base = (env.BLOG_URL || "").replace(/\/+$/, "");
  if (!base) return { skipped: "no BLOG_URL" };
  const db = env.DB;
  const cursor = parseInt(await getMeta(db, "cursor", "1"), 10) || 1;
  const sweep = 0; // cột sweep không còn dùng để quét xóa (xem seen:* bên dưới); chỉ giữ cho dòng mới
  const r = await fetch(`${base}/feeds/posts/default?alt=json&orderby=published&start-index=${cursor}&max-results=${FEED_PAGE}`, { headers: { "user-agent": "MonikaSync/1" } });
  if (!r.ok) return { error: "feed " + r.status };
  const feed = (await r.json()).feed || {};
  const entries = feed.entry || [];
  const st = [];
  const pdst = []; // ánh xạ Pixeldrain: batch riêng, lỗi (chưa chạy migration 006) không làm hỏng đồng bộ chính
  const seen = []; // src các bài thấy ở trang này
  let n = 0;
  for (const e of entries) {
    const p = parseEntry(e);
    if (!p.src || !p.type) continue;
    n++;
    if (p.type === "banner") {
      st.push(db.prepare(
        `INSERT INTO banners(src,slot,img,link,alt,updated,sweep) VALUES(?,?,?,?,?,?,?)
         ON CONFLICT(src) DO UPDATE SET slot=excluded.slot,img=excluded.img,link=excluded.link,alt=excluded.alt,updated=excluded.updated
         WHERE banners.slot IS NOT excluded.slot OR banners.img IS NOT excluded.img OR banners.link IS NOT excluded.link OR banners.alt IS NOT excluded.alt OR banners.updated IS NOT excluded.updated`
      ).bind(p.src, (p.meta.slot || "top").toLowerCase(), p.img, p.meta.link || "", p.meta.alt || p.title, p.updated, sweep));
      seen.push(p.src);
      continue;
    }
    seen.push(p.src);
    for (const id of p.pds || []) pdst.push(db.prepare("INSERT INTO pd_links(pd,src) VALUES(?,?) ON CONFLICT(pd) DO UPDATE SET src=excluded.src WHERE pd_links.src IS NOT excluded.src").bind(id, p.src));
    if (p.catUnknown) st.push(db.prepare("INSERT OR IGNORE INTO meta(k,v) VALUES(?,?)").bind("unk:" + p.catUnknown.slice(0, 60), p.alt || p.src));
    st.push(db.prepare(
      `INSERT INTO items(src,type,title,norm,cat_n,ver,size_kb,price,jar,descr,url,flags,published,updated,sweep,img,file_h,tags,plat,res)
       VALUES(?,?,?,?,?,?,COALESCE(NULLIF(?,0),(SELECT MAX(1,(size+512)/1024) FROM files WHERE k=?),0),?,?,?,?,?,?,?,?,?,(SELECT k FROM files WHERE k=?),?,?,?)
       ON CONFLICT(src) DO UPDATE SET type=excluded.type,title=excluded.title,norm=excluded.norm,cat_n=excluded.cat_n,ver=excluded.ver,tags=excluded.tags,plat=excluded.plat,res=excluded.res,
         size_kb=CASE WHEN excluded.size_kb>0 THEN excluded.size_kb ELSE items.size_kb END,
         price=excluded.price,descr=excluded.descr,url=excluded.url,flags=excluded.flags,published=excluded.published,updated=excluded.updated,
         img=excluded.img,file_h=excluded.file_h,
         jad_text=CASE WHEN items.jar IS NOT excluded.jar THEN NULL ELSE items.jad_text END,
         jar_size=CASE WHEN items.jar IS NOT excluded.jar THEN NULL ELSE items.jar_size END,
         ic32=CASE WHEN items.jar IS NOT excluded.jar THEN NULL ELSE items.ic32 END,
         ic64=CASE WHEN items.jar IS NOT excluded.jar THEN NULL ELSE items.ic64 END,
         icon_state=CASE WHEN items.jar IS NOT excluded.jar THEN NULL ELSE items.icon_state END,
         jar=excluded.jar
       WHERE items.type IS NOT excluded.type OR items.title IS NOT excluded.title OR items.norm IS NOT excluded.norm OR items.cat_n IS NOT excluded.cat_n OR items.ver IS NOT excluded.ver
         OR items.tags IS NOT excluded.tags OR items.plat IS NOT excluded.plat OR items.res IS NOT excluded.res OR (excluded.size_kb>0 AND items.size_kb IS NOT excluded.size_kb)
         OR items.price IS NOT excluded.price OR items.descr IS NOT excluded.descr OR items.url IS NOT excluded.url OR items.flags IS NOT excluded.flags
         OR items.published IS NOT excluded.published OR items.updated IS NOT excluded.updated OR items.img IS NOT excluded.img OR items.file_h IS NOT excluded.file_h OR items.jar IS NOT excluded.jar`
    ).bind(p.src, p.type, p.title, norm(p.title), p.catId || null, p.ver, p.size, p.fileK || "", p.price, p.jar, clip(p.descr, 300), p.alt, p.flags, p.published, p.updated, sweep, p.img || "", p.fileK || "", p.tags, p.plat, p.res));
  }
  const done = entries.length < FEED_PAGE;
  // Danh sách src thấy ở mỗi trang của lượt quét hiện tại (meta seen:<cursor>), chỉ ghi khi đổi. Thay cho cột sweep: trước đây mỗi lượt quét ghi lại TOÀN BỘ mục (D1 tốn ~90k hàng/ngày).
  const seenVal = seen.join("\n");
  if ((await getMeta(db, "seen:" + cursor, null)) !== seenVal) st.push(setMetaStmt(db, "seen:" + cursor, seenVal));
  if (done) {
    if (!(cursor === 1 && entries.length === 0)) {
      const lists = new Map(((await db.prepare("SELECT k,v FROM meta WHERE k LIKE 'seen:%'").all()).results || []).map((r) => [parseInt(r.k.slice(5), 10), r.v || ""]));
      lists.set(cursor, seenVal);
      for (const c of lists.keys()) if (c > cursor) st.push(db.prepare("DELETE FROM meta WHERE k=?").bind("seen:" + c)); // feed ngắn đi: bỏ trang thừa
      let complete = true; // thiếu danh sách trang nào (ví dụ lượt quét đang dở lúc nâng cấp) thì chưa xóa gì, lượt sau đủ
      for (let c = 1; c <= cursor; c += FEED_PAGE) if (!lists.has(c)) { complete = false; break; }
      if (complete) {
        const all = new Set();
        for (const [c, v] of lists) if (c <= cursor && v) for (const x of v.split("\n")) all.add(x);
        const gone = (rows) => (rows || []).map((r) => r.src).filter((x) => !all.has(x));
        const gi = gone((await db.prepare("SELECT src FROM items WHERE sweep < 999999999").all()).results); // sweep 999999999 = mục up trực tiếp, không quét
        const gb = gone((await db.prepare("SELECT src FROM banners").all()).results);
        const total = (await db.prepare("SELECT COUNT(*) c FROM items").first()).c;
        if (gi.length > Math.max(20, total * 0.2)) st.push(setMetaStmt(db, "sync_warn", `bỏ qua xóa ${gi.length}/${total} mục (nghi feed lỗi) lúc ${new Date().toISOString()}`));
        else for (let i = 0; i < gi.length; i += 80) { const c = gi.slice(i, i + 80); st.push(db.prepare(`DELETE FROM items WHERE src IN (${c.map(() => "?").join(",")})`).bind(...c)); }
        for (let i = 0; i < gb.length; i += 80) { const c = gb.slice(i, i + 80); st.push(db.prepare(`DELETE FROM banners WHERE src IN (${c.map(() => "?").join(",")})`).bind(...c)); }
      }
      st.push(db.prepare("DELETE FROM items WHERE src LIKE 'up-%' AND file_h IN (SELECT file_h FROM items WHERE src NOT LIKE 'up-%' AND file_h IS NOT NULL)"));
      pdst.push(db.prepare("DELETE FROM pd_links WHERE src NOT IN (SELECT src FROM items)"));
    }
    st.push(setMetaStmt(db, "cursor", 1));
    st.push(setMetaStmt(db, "synced", Date.now()));
  } else {
    st.push(setMetaStmt(db, "cursor", cursor + FEED_PAGE));
  }
  if (st.length) await db.batch(st);
  if (pdst.length) { try { await db.batch(pdst); } catch (_) {} }
  return { cursor, entries: entries.length, parsed: n, done };
}

// ---------- JAD cho JAR ở link ngoài ----------
async function buildJad(env, it, origin) {
  return ingestExternal(env, it, origin);
}

// ---------- images ----------
function resizeGoogle(u, w, h) {
  if (!/(googleusercontent|ggpht)\.com|blogger\.com\/img/i.test(u)) return u.replace("{w}", w);
  const spec = `w${w}-h${h}-c-rp`;
  if (/=[swh]\d[^/]*$/i.test(u)) return u.replace(/=[swh]\d[^/]*$/i, "=" + spec);
  if (/\/[swh]\d+(-[a-z0-9-]*)?\/[^/]+$/i.test(u)) return u.replace(/\/[swh]\d+(-[a-z0-9-]*)?\/([^/]+)$/i, `/${spec}/$2`);
  return u + "=" + spec;
}

// ---------- handlers ----------
const flagsOf = (r, now) => {
  let f = r.flags & 12;
  if (now - r.published < NEW_DAYS * DAY) f |= 1;
  else if (now - r.updated < NEW_DAYS * DAY && r.updated - r.published > DAY) f |= 2;
  if (r.hot) f |= 8;
  if (r.hasic) f |= 16; // có icon: app gọi /v1/ic/{id}-32.png
  if (r.hasimg) f |= 32; // có ảnh minh họa: app gọi /v1/sc/{id}-{w}x{h}.jpg
  if (r.type === "post") f |= 64; // bài viết (truyện, thủ thuật): nút Mở chuyển tới trang bài, không có lượt tải
  else if (r.type === "media") f |= 128; // giao diện, âm thanh: nút Tải mở trang chọn bản
  return f;
};
const bin = (u8, ttl = 60) => new Response(u8, { headers: { "content-type": "application/octet-stream", "cache-control": `public, max-age=${ttl}`, "access-control-allow-origin": "*" } });
const text = (s, status = 200) => new Response(s, { status, headers: { "content-type": "text/plain; charset=utf-8", "access-control-allow-origin": "*" } });

async function resolveBannerLink(env, link) {
  const l = (link || "").trim();
  if (!l) return "";
  if (/^(hot|new|dl|app|game)$/i.test(l)) return "l:" + l.toLowerCase();
  let m = /^cat:(.+)$/i.exec(l);
  if (m) { const c = await env.DB.prepare("SELECT n FROM cats WHERE name=?").bind(m[1].trim()).first(); return c ? "l:c" + c.n : ""; }
  if (/^https?:\/\//i.test(l)) {
    const it = await env.DB.prepare("SELECT n FROM items WHERE url=?").bind(l).first();
    return it ? "g:" + it.n : "";
  }
  m = /^(?:g:)?(\d+)$/.exec(l);
  return m ? "g:" + m[1] : "";
}

async function home(env) {
  const db = env.DB, now = Date.now();
  const newCount = (await db.prepare("SELECT COUNT(*) c FROM items WHERE type IN ('game','app') AND (flags & 256) = 0 AND published > ?").bind(now - NEW_DAYS * DAY).first()).c;
  const self = await db.prepare("SELECT n,ver FROM items WHERE type='self' ORDER BY updated DESC LIMIT 1").first();
  const cats = (await db.prepare("SELECT c.n,c.name,COUNT(i.n) cnt FROM cats c JOIN items i ON i.cat_n=c.n AND i.type IN ('game','app') AND (i.flags & 256) = 0 GROUP BY c.n ORDER BY c.name LIMIT 100").all()).results;
  const bn = (await db.prepare("SELECT n,alt,link FROM banners WHERE slot='top' ORDER BY updated DESC LIMIT 10").all()).results;
  const o = new Out().i32(0x4d4b4831).u8(1).u16(newCount).utf(self ? self.ver : "").utf(self ? `http://${env.API_HOST}/v1/j/${self.n}.jar` : "");
  o.u8(cats.length);
  for (const c of cats) o.u8(c.n).utf(c.name).u16(c.cnt);
  o.u8(bn.length);
  for (const b of bn) o.u8(b.n).utf(b.alt).utf(await resolveBannerLink(env, b.link));
  return bin(o.bytes());
}

async function list(env, where, binds, page, order, types) {
  const now = Date.now();
  const { total, rows } = await fetchRows(env, where, binds, page, order, PAGE, types, true); // app: không có mục Port
  const o = new Out().i32(0x4d4b4c31).u8(1).u16(Math.min(total, 65535)).u16(page).u8(rows.length);
  for (const r of rows) {
    o.i32(r.n).u8(r.cat).u8(flagsOf(r, now)).u16(Math.min(r.size_kb || 0, 65535)).i32(r.price || 0)
      .utf(r.ver).utf(r.title).utf(clip(r.descr, 120)).utf(`/v1/j/${r.n}.jad`);
  }
  return bin(o.bytes());
}

// v2: thêm dl (int), tags (ushort), plat (ubyte) giữa price và version. App 0.3 không dùng.
async function list2(env, where, binds, page, order, types) {
  const now = Date.now();
  const { total, rows } = await fetchRows(env, where, binds, page, order, PAGE, types, true); // app: không có mục Port
  const o = new Out().i32(0x4d4b4c32).u8(2).u16(Math.min(total, 65535)).u16(page).u8(rows.length);
  for (const r of rows) {
    o.i32(r.n).u8(r.cat).u8(flagsOf(r, now)).u16(Math.min(r.size_kb || 0, 65535)).i32(r.price || 0).i32(r.dl || 0).u16(r.tags || 0).u8((r.plat || 1) | resBits(r.res))
      .utf(r.ver).utf(r.title).utf(clip(r.descr, 120)).utf(`/v1/j/${r.n}.jad`);
  }
  return bin(o.bytes());
}

async function listJson(env, key, page) {
  const q = parseKey(key);
  if (!q) return jsonResp({ error: "bad key" }, 400);
  const now = Date.now();
  const { total, rows } = await fetchRows(env, q.where, q.binds, page, await orderFor(env, q.sort, q.screen), PAGE, q.types);
  return jsonResp({ total, page, items: rows.map((r, i) => jsonItem(r, i, flagsOf(r, now))) });
}
const jsonResp = (o, status = 200, ttl = 60) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${ttl}`, "access-control-allow-origin": "*" } });

// danh mục v2: kind 1 game, 2 app; tên chuẩn lấy từ taxonomy. v3 (home3.bin, magic MKH3, cùng bố cục) liệt kê thêm nhóm 3 bài viết, 4 giao diện, 5 âm thanh.
async function home2(env, v3) {
  const db = env.DB, now = Date.now();
  const newCount = (await db.prepare("SELECT COUNT(*) c FROM items WHERE type IN ('game','app') AND (flags & 256) = 0 AND published > ?").bind(now - NEW_DAYS * DAY).first()).c;
  const self = await db.prepare("SELECT n,ver FROM items WHERE type='self' ORDER BY updated DESC LIMIT 1").first();
  const cats = (await catsJson(env, true)).filter((c) => v3 || c.kind === 1 || c.kind === 2).slice(0, 100);
  const bn = (await db.prepare("SELECT n,alt,link FROM banners WHERE slot='top' ORDER BY updated DESC LIMIT 10").all()).results;
  const o = new Out().i32(v3 ? 0x4d4b4833 : 0x4d4b4832).u8(v3 ? 3 : 2).u16(newCount).utf(self ? self.ver : "").utf(self ? `http://${env.API_HOST}/v1/j/${self.n}.jar` : "");
  o.u8(cats.length);
  for (const c of cats) o.u8(c.id).u8(c.kind).utf(c.name).u16(c.count);
  o.u8(bn.length);
  for (const b of bn) o.u8(b.n).utf(b.alt).utf(await resolveBannerLink(env, b.link));
  return bin(o.bytes());
}

async function banner(env, id, w) {
  const b = await env.DB.prepare("SELECT img FROM banners WHERE n=?").bind(id).first();
  if (!b || !b.img) return text("not found", 404);
  const h = w <= 240 ? 60 : Math.round(w / 5);
  const tryUrls = [resizeGoogle(b.img, w, h), b.img];
  for (const u of [...new Set(tryUrls)]) {
    const r = await fetch(u, { headers: { "user-agent": "MonikaImg/1" } });
    const ct = r.headers.get("content-type") || "";
    if (r.ok && /^image\//.test(ct)) {
      return new Response(r.body, { headers: { "content-type": ct, "cache-control": "public, max-age=3600", "access-control-allow-origin": "*" } });
    }
  }
  return text("upstream image error", 502);
}

// Ảnh minh họa cho lưới trong app: thu nhỏ vừa khung w x h (giữ tỉ lệ, không cắt, không méo; ảnh dọc 240x320 và ngang 320x240 đều vừa), JPEG chất lượng 70 (vài KB). Nguồn Google/Blogger thì Google thu nhỏ và nén,
// nguồn khác trả nguyên bản. Cloudflare cache 1 ngày nên mỗi cỡ chỉ kéo từ Google một lần.
function resizeShot(u, w, h) {
  if (!/(googleusercontent|ggpht)\.com|blogger\.com\/img|bp\.blogspot\.com/i.test(u)) return u;
  const spec = `w${w}-h${h}-rj-l70`;
  if (/=[swh]\d[^/]*$/i.test(u)) return u.replace(/=[swh]\d[^/]*$/i, "=" + spec);
  if (/\/[swh]\d+(-[a-z0-9-]*)?\/[^/]+$/i.test(u)) return u.replace(/\/[swh]\d+(-[a-z0-9-]*)?\/([^/]+)$/i, `/${spec}/$2`);
  return u + "=" + spec;
}
async function shot(env, id, w, h, noThumb = false) {
  const it = await env.DB.prepare("SELECT img FROM items WHERE n=?").bind(id).first();
  if (!it || !it.img) return text("not found", 404);
  // Ảnh nguồn của mình (R2 /v1/pic, Pixeldrain /v1/pi) là ảnh gốc 176x208..240x320, 12-20 KB: nếu đã có bản thu nhỏ (R2 th/<tên>, khoảng 3 KB, do tools/make_thumbs.py sinh) thì phát bản đó.
  const tn = thumbName(env, it.img);
  if (tn && !noThumb) { const t = await thumbGet(env, tn); if (t) return t; }
  const pn = picName(env, it.img);
  if (pn) return await pic(env, pn, true);
  // Ảnh đã chuyển về Pixeldrain (/v1/pi/<ID>/<tên>) của chính API: gọi thẳng hàm phát ảnh. Worker tự fetch tên miền của chính nó sẽ treo ~20 giây rồi 502 (ô ảnh trống, trang tải chậm).
  const pi = /^https?:\/\/([^/]+)\/v1\/pi\/([A-Za-z0-9_-]{4,40})\/([A-Za-z0-9._-]{1,80})$/.exec(it.img);
  if (pi && pi[1].toLowerCase() === String(env.API_HOST || "").toLowerCase()) {
    return await pdImage(env, new Request(`https://${env.API_HOST}/v1/sc/${id}`), pi[2], pi[3], text);
  }
  const urls = [...new Set([resizeShot(it.img, w, h), it.img])];
  for (const u of urls) {
    const r = await fetch(u, { headers: { "user-agent": "MonikaImg/1" }, cf: { cacheTtl: 86400, cacheEverything: true } });
    const ct = r.headers.get("content-type") || "";
    if (r.ok && /^image\//.test(ct)) {
      return new Response(r.body, { headers: { "content-type": ct, "cache-control": "public, max-age=86400", "access-control-allow-origin": "*" } });
    }
  }
  return text("upstream image error", 502);
}

// ---------- Ảnh thu nhỏ (thumbnail) cho lưới trong app ----------
// Khóa R2: th/<tên>, tên = tên tệp cuối của URL ảnh (pic: "3873_1.jpg"; pi: "waptai-img-<hash>.jpg"). Sinh bằng tools/make_thumbs.py qua /v1/admin/th/*.
const thumbName = (env, u) => {
  const pn = picName(env, u);
  if (pn) return pn;
  const pi = /^https?:\/\/([^/]+)\/v1\/pi\/[A-Za-z0-9_-]{4,40}\/([A-Za-z0-9._-]{1,80})$/.exec(u || "");
  return pi && pi[1].toLowerCase() === String(env.API_HOST || "").toLowerCase() ? pi[2] : "";
};
async function thumbGet(env, name) {
  if (!env.R2) return null;
  try {
    if (!(await r2Allow(env, "read")).ok) return null;
    await r2Note(env, "b");
    const o = await env.R2.get("th/" + name);
    if (!o) return null;
    return new Response(o.body, { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=86400", "access-control-allow-origin": "*", "x-monika-th": "1" } });
  } catch (_) { return null; }
}
// Cache biên cho /v1/sc: trúng cache thì không đụng D1/R2/Google/Pixeldrain. Bản không phải thumbnail chỉ giữ 1 giờ để thumbnail sinh sau được dùng sớm (ảnh pi gốc có max-age 1 năm).
async function shotCached(env, ctx, id, w, h) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const key = new Request(`https://${env.API_HOST || "api"}/v1/sc/${id}-${w}x${h}.jpg?v=2`);
  if (cache) { const hit = await cache.match(key); if (hit) return hit; }
  const res = await shot(env, id, w, h);
  if (cache && res.status === 200 && ctx && ctx.waitUntil) {
    const keep = new Response(res.clone().body, res);
    if (!res.headers.get("x-monika-th")) keep.headers.set("cache-control", "public, max-age=3600");
    ctx.waitUntil(cache.put(key, keep).catch(() => {}));
  }
  return res;
}
// Quản trị thumbnail (Bearer THUMB_TOKEN hoặc UP_TOKEN): list = mục còn thiếu thumbnail, orig = ảnh gốc của mục, put = nhận thumbnail JPEG.
async function thumbAdmin(env, req, u) {
  const jr = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  const t = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "") || req.headers.get("x-token") || "";
  const same = (k) => { if (!k || t.length !== k.length) return false; let d = 0; for (let i = 0; i < k.length; i++) d |= k.charCodeAt(i) ^ t.charCodeAt(i); return d === 0; };
  if (!(same(env.THUMB_TOKEN || "") || same(env.UP_TOKEN || ""))) return jr({ ok: false, error: "Sai token" }, 401);
  if (!env.R2) return jr({ ok: false, error: "chưa có R2" }, 503);
  const p = u.pathname;
  let m;
  if (p === "/v1/admin/th/list") {
    // Tiết kiệm hạn mức free: R2 khóa ghi hoặc D1/Worker đang ở bậc tiết kiệm thì báo tạm dừng, không giao việc (script tự dừng).
    const wr = await r2Allow(env, "write");
    if (!wr.ok || (await ecoOn(env))) return jr({ ok: true, paused: wr.ok ? "đang tiết kiệm hạn mức D1/Worker" : wr.reason, next: 0, have: 0, items: [] });
    let after = Math.max(parseInt(u.searchParams.get("after") || "0", 10) || 0, 0);
    const lim = Math.min(Math.max(parseInt(u.searchParams.get("limit") || "100", 10) || 100, 1), 500);
    const have = new Set();
    let cursor;
    for (let i = 0; i < 20; i++) {
      await r2Note(env, "a");
      const l = await env.R2.list({ prefix: "th/", limit: 1000, cursor });
      for (const o of l.objects) have.add(o.key.slice(3));
      if (!l.truncated) break;
      cursor = l.cursor;
    }
    // quét tới khi đủ lim mục thiếu (hoặc hết bảng), tối đa 20 lượt x 500 hàng mỗi lần gọi
    const items = [];
    let next = 0;
    for (let i = 0; i < 20 && items.length < lim; i++) {
      const rows = (await env.DB.prepare("SELECT n,img FROM items WHERE n>? AND (img LIKE '%/v1/pi/%' OR img LIKE '%/v1/pic/%') ORDER BY n LIMIT 500").bind(after).all()).results;
      for (const r of rows) {
        after = r.n;
        const nm = thumbName(env, r.img);
        if (nm && !have.has(nm)) { items.push({ n: r.n, name: nm }); if (items.length >= lim) break; }
      }
      next = rows.length === 500 || items.length >= lim ? after : 0;
      if (rows.length < 500) break;
    }
    return jr({ ok: true, next, have: have.size, items });
  }
  if ((m = /^\/v1\/admin\/th\/orig\/(\d+)$/.exec(p))) {
    const r = await shot(env, parseInt(m[1], 10), 320, 320, true);
    const out = new Response(r.body, r);
    out.headers.set("cache-control", "no-store");
    return out;
  }
  if ((m = /^\/v1\/admin\/th\/put\/([A-Za-z0-9._-]{1,80})$/.exec(p)) && req.method === "PUT") {
    const b = new Uint8Array(await req.arrayBuffer());
    if (b.length < 100 || b.length > 60000 || b[0] !== 0xff || b[1] !== 0xd8) return jr({ ok: false, error: "không phải JPEG 100 B..60 KB" }, 400);
    const a = await r2Allow(env, "write", b.length);
    if (!a.ok) return jr({ ok: false, error: a.reason }, 503);
    await r2Note(env, "a");
    await env.R2.put("th/" + m[1], b, { httpMetadata: { contentType: "image/jpeg" } });
    return jr({ ok: true, name: m[1], bytes: b.length });
  }
  return jr({ ok: false, error: "not found" }, 404);
}

// Link tải thẳng /v1/f/<tên>-<hash10>.jar: đếm vào mục (ưu tiên bài thật, không phải mục up-) dùng file đó.
async function countFile(env, req, fname) {
  const m = /-([0-9a-f]{10})\.jar$/.exec(fname);
  if (!m) return "skip:name";
  const it = await env.DB.prepare("SELECT n FROM items WHERE file_h=? ORDER BY (src LIKE 'up-%') ASC, n LIMIT 1").bind(m[1]).first();
  return it ? countDownload(env, req, it.n) : "skip:noitem";
}

// Bài link-only (không có jar, có các dòng v1..vN trong mk-meta): trang HTML nhẹ liệt kê bản tải theo độ phân giải.
// Dòng v: "240x320|365|JAD=http://...|JAR=http://..." (cỡ | KB | nhãn=URL ...). Nút Tải của app mở /v1/j/<id>.jad trên trình duyệt máy, nên máy cũ vào trang này qua HTTP.
const hesc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
export function chooserHtml(title, lines, blog) {
  const rows = [];
  let nlink = 0;
  for (const l of lines.slice(0, 40)) {
    const p = l.split("|").map((x) => x.trim());
    const links = p.slice(2).map((x) => /^([^=<>"]{1,20})=(https?:\/\/[^\s<>"]+)$/i.exec(x)).filter(Boolean)
      .map((x) => `<a href="${hesc(x[2])}">${hesc(x[1])}</a>`);
    nlink = Math.max(nlink, links.length);
    // trường đầu: độ phân giải (game, hình nền) hoặc nhãn ngắn (theme, nhạc chuông, video: "Nokia S60v3", "MP3 128k")
    if (!/^(\d{2,3}x\d{2,3}|[\p{L}\p{N} ._+()-]{1,24})$/u.test(p[0] || "") || !links.length) continue;
    rows.push(`<tr><td><b>${hesc(p[0])}</b></td><td>${p[1] && /^\d+$/.test(p[1]) ? p[1] + " KB" : "&nbsp;"}</td>` +
      Array.from({ length: nlink || links.length }, (_, i) => `<td>${links[i] || "&nbsp;"}</td>`).join("") + "</tr>");
  }
  // bảng thật (không float, không CSS mới) để Opera Mini, Nokia S40/S60 cũ vẫn thẳng cột; số cột link theo dòng nhiều link nhất
  if (rows.length) {
    const cols = nlink;
    for (let i = 0; i < rows.length; i++) {
      const have = (rows[i].match(/<td>/g) || []).length - 2;
      if (have < cols) rows[i] = rows[i].replace("</tr>", "<td>&nbsp;</td>".repeat(cols - have) + "</tr>");
    }
  }
  if (!rows.length) return "";
  return `<html><head><meta charset="utf-8"><title>${hesc(title)}</title></head><body><h3>${hesc(title)}</h3>` +
    `<p>Chọn dòng đúng với máy bạn (độ phân giải màn hình hoặc loại máy). Tệp tải từ trang nguồn.</p>` +
    `<table border="1" cellpadding="4" cellspacing="0" width="100%"><tr><th align="left">Máy / màn hình</th><th align="left">Dung lượng</th><th align="left" colspan="${Math.max(nlink, 1)}">Tải về</th></tr>${rows.join("")}</table>` +
    `<p><a href="${hesc(blog || "/")}">Monika</a></p></body></html>`;
}
async function chooser(env, it) {
  const base = (env.BLOG_URL || "").replace(/\/+$/, "");
  if (!base || !/^\d+$/.test(String(it.src))) return null;
  let e;
  try {
    const r = await fetch(`${base}/feeds/posts/default/${it.src}?alt=json`, { headers: { "user-agent": "MonikaSync/1" }, cf: { cacheTtl: 300, cacheEverything: true } });
    if (!r.ok) return null;
    e = (await r.json()).entry;
  } catch (_) { return null; }
  if (!e) return null;
  const html = chooserHtml(it.title || "Tải game", parseEntry(e).ext, base);
  if (!html) return null;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300", "access-control-allow-origin": "*" } });
}

// Ảnh minh họa lưu trong R2 (khóa pic/<tên>.jpg), phát qua /v1/pic/<tên>.jpg. Không có R2 thì 404.
// Chốt chặn hạn mức (r2guard.js): R2 khóa đọc (hoặc thiếu object) thì lấy ảnh gốc: trình duyệt (web) được chuyển hướng 302, app (qua /v1/sc) được Worker tải hộ từ nguồn gốc;
// không có nguồn gốc thì trả ảnh giữ chỗ. Nguồn gốc = meta `pic:<tên>` hoặc bảng sinh sẵn pic-src.js (tools/gen_pic_src.py).
async function pic(env, name, app = false) {
  if (!env.R2) return text("no r2", 404);
  // Cache biên: ảnh đã đọc một lần thì các lần sau không tốn lượt đọc R2 (hạn mức Class B). Tên không có cũng cache 60 giây.
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const key = new Request(`https://${env.API_HOST || "api"}/v1/pic/${name}`);
  if (cache) { const hit = await cache.match(key); if (hit) return hit; }
  if (!(await r2Allow(env, "read")).ok) return await picFallback(env, name, app, true);
  await r2Note(env, "b");
  const o = await env.R2.get("pic/" + name);
  if (!o) {
    const alt = await picOrigin(env, name);
    if (alt) return await picFallback(env, name, app, false);
    const nf = new Response("not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=60" } });
    if (cache) { try { await cache.put(key, nf.clone()); } catch (_) {} }
    return nf;
  }
  const res = new Response(o.body, { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=86400", "access-control-allow-origin": "*" } });
  if (cache) { try { await cache.put(key, res.clone()); } catch (_) {} }
  return res;
}
let picMap = null;
async function picOrigin(env, name) {
  try {
    const row = await env.DB.prepare("SELECT v FROM meta WHERE k=?").bind("pic:" + name).first();
    if (row && /^https?:\/\//i.test(row.v || "")) return row.v;
  } catch (_) {}
  try {
    if (!picMap) { const m = await import("./pic-src.js"); picMap = new Map(m.DATA.split("\n").map((l) => { const t = l.indexOf("\t"); return [l.slice(0, t), l.slice(t + 1)]; })); picMap.base = m.BASE; }
    const u = picMap.get(name);
    return u ? (/^https?:\/\//i.test(u) ? u : picMap.base + u) : "";
  } catch (_) { return ""; }
}
async function picFallback(env, name, app, locked) {
  const origin = await picOrigin(env, name);
  const hd = { "cache-control": "public, max-age=300", "access-control-allow-origin": "*", "x-monika-fallback": locked ? "r2-locked" : "r2-missing" };
  if (origin && !app) return new Response(null, { status: 302, headers: { ...hd, location: origin } });
  if (origin) {
    try {
      const r = await fetch(origin, { headers: { "user-agent": "MonikaImg/1" }, cf: { cacheTtl: 86400, cacheEverything: true } });
      const ct = r.headers.get("content-type") || "";
      if (r.ok && /^image\//.test(ct)) return new Response(r.body, { headers: { ...hd, "content-type": ct, "cache-control": "public, max-age=86400" } });
    } catch (_) {}
  }
  return new Response(PLACEHOLDER_JPG, { headers: { ...hd, "content-type": "image/jpeg" } });
}
const picName = (env, u) => { const m = /^https?:\/\/([^/]+)\/v1\/pic\/([A-Za-z0-9_-]{1,60}\.jpg)$/.exec(u || ""); return m && m[1].toLowerCase() === String(env.API_HOST || "").toLowerCase() ? m[2] : ""; };

const tooMany = () => new Response("Tai qua nhanh, thu lai sau 1 phut.", { status: 429, headers: { "content-type": "text/plain; charset=utf-8", "retry-after": "60", "access-control-allow-origin": "*" } });

async function download(env, ctx, req, n, ext) {
  const it = await env.DB.prepare("SELECT n,type,src,title,jar,jad_text,file_h,url FROM items WHERE n=?").bind(n).first();
  // bài viết (truyện, thủ thuật) không có file: nút Mở của app đi qua đường này và được chuyển thẳng tới trang bài
  if (it && it.type === "post" && it.url && /^https?:\/\//i.test(it.url)) return Response.redirect(it.url, 302);
  if (it && !it.jar && !it.file_h && ext === "jad") { const pg = await chooser(env, it); if (pg) return pg; }
  if (!it || (!it.jar && !it.file_h)) return text("not found", 404);
  if (ext === "jar") {
    if (hotlinked(env, req)) return Response.redirect(it.url || env.BLOG_URL || `http://${env.API_HOST}/`, 302);
    if (await tooFast(env, req, "RL_DL")) return tooMany();
    if (!(await ecoOn(env))) ctx.waitUntil(countDownload(env, req, n));
  }
  const origin = `http://${env.API_HOST}`;
  if (ext === "jad") {
    let jad = it.file_h ? await fileJad(env, n, origin) : it.jad_text;
    if (!jad) {
      try { jad = await buildJad(env, { ...it, title: "" }, origin); } catch (e) { return text("jad error: " + e.message, 502); }
    }
    return new Response(jad, { headers: { "content-type": "text/vnd.sun.j2me.app-descriptor; charset=utf-8", "cache-control": "no-cache" } });
  }
  if (it.file_h) {
    const f = await itemFile(env, n);
    if (f) return serveFile(env, req, f, `monika-${n}.jar`);
  }
  const h = {};
  const rg = req.headers.get("range"); if (rg) h.range = rg;
  const r = await upstream(env, it.jar, { headers: { ...h, "user-agent": "MonikaDl/1" } });
  if (!r.ok && r.status !== 206) return text("upstream " + r.status, 502);
  const hd = new Headers({ "content-type": "application/java-archive", "cache-control": "public, max-age=300", "accept-ranges": "bytes", "content-disposition": `attachment; filename="monika-${n}.jar"` });
  for (const k of ["content-length", "content-range"]) if (r.headers.get(k)) hd.set(k, r.headers.get(k));
  return new Response(r.body, { status: r.status, headers: hd });
}

async function bannersJson(env, slot) {
  const rows = (await env.DB.prepare("SELECT n,slot,alt,link,img FROM banners WHERE (?1='' OR slot=?1) ORDER BY updated DESC LIMIT 20").bind(slot).all()).results;
  const out = [];
  for (const b of rows) {
    const l = (b.link || "").trim();
    let href = "";
    if (/^https?:\/\//i.test(l)) href = l;
    else if (/^(hot|new|dl)$/i.test(l)) href = "/search/label/" + encodeURIComponent(l);
    else if (/^(app|game)$/i.test(l)) href = "/search/label/" + encodeURIComponent(l[0].toUpperCase() + l.slice(1).toLowerCase());
    else if (/^cat:/i.test(l)) href = "/search/label/" + encodeURIComponent(l.slice(4).trim());
    out.push({ id: b.n, slot: b.slot, alt: b.alt, href, src: String(b.img).replace("{w}", "640"), img: `/v1/b/${b.n}-320.png`, img2: `/v1/b/${b.n}-640.png` });
  }
  return new Response(JSON.stringify(out), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=60", "access-control-allow-origin": "*" } });
}

// Cache biên cho các endpoint đọc D1 (menu, danh sách, thống kê, icon...). Worker tự trả lời nên Cloudflare KHÔNG tự cache theo cache-control: không có đoạn này mọi lượt gọi đều quét bảng items (~1.500 hàng/lượt, D1 free chỉ 5 triệu hàng đọc/ngày).
// Trúng cache = 0 lượt D1. TTL nhân theo bậc tiết kiệm (r2guard.cacheMult): D1 càng gần hạn mức thì cache càng lâu. Chỉ cache GET trả 200; khóa cache do nơi gọi chuẩn hóa (không để query lạ tạo khóa mới).
async function edge(env, ctx, req, tag, ttl, make) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  if (!cache || req.method !== "GET") return await make();
  const key = new Request(`https://${env.API_HOST || "api"}/__ec/${tag}`);
  try { const hit = await cache.match(key); if (hit) return hit; } catch (_) {}
  const res = await make();
  if (res.status === 200 && ctx && ctx.waitUntil) {
    let mult = 1;
    try { mult = cacheMult(await r2Status(env)); } catch (_) {}
    const keep = new Response(res.clone().body, res);
    keep.headers.set("cache-control", `public, max-age=${Math.round(ttl * mult)}`);
    ctx.waitUntil(cache.put(key, keep).catch(() => {}));
  }
  return res;
}
const TTL = { list: 300, home: 300, stats: 300, menu: 600, banner: 300, icon: 3600 };

export default {
  async fetch(req, env, ctx) {
    env = withGuard(env); // đo hàng D1 đã ghi và lượt gọi Worker trong ngày (r2guard.js)
    r2Hit(env, ctx);
    try {
      const u = new URL(req.url);
      const p = u.pathname;
      let m;
      if (p === "/" || p === "/v1") return text("Monika API v1\n");
      if (p === "/v1/home.bin") return await edge(env, ctx, req, "home", TTL.home, () => home(env));
      if (p === "/v1/home2.bin") return await edge(env, ctx, req, "home2", TTL.home, () => home2(env, false));
      if (p === "/v1/home3.bin") return await edge(env, ctx, req, "home3", TTL.home, () => home2(env, true));
      if ((m = /^\/v1\/(l|l2)\/([a-z0-9.]+)\/(\d+)\.bin$/.exec(p))) {
        const page = Math.min(parseInt(m[3], 10), 4000), q = parseKey(m[2]);
        if (!q) return text("bad key", 404);
        const pg = q.where.startsWith("i.n=?") ? 0 : page;
        return await edge(env, ctx, req, `${m[1]}/${m[2]}/${pg}`, TTL.list, async () => (m[1] === "l2" ? list2 : list)(env, q.where, q.binds, pg, await orderFor(env, q.sort, q.screen), q.types));
      }
      if (p === "/v1/list.json") {
        const lk = String(u.searchParams.get("key") || "new").toLowerCase().slice(0, 80), lp = Math.min(Math.max(parseInt(u.searchParams.get("page") || "0", 10) || 0, 0), 4000);
        return await edge(env, ctx, req, `lj/${encodeURIComponent(lk)}/${lp}`, TTL.list, () => listJson(env, lk, lp));
      }
      if (p === "/v1/stats.json") {
        const si = String(u.searchParams.get("ids") || "").slice(0, 400), sp = String(u.searchParams.get("paths") || "").slice(0, 4000);
        if (!si && !sp) return jsonResp({});
        return await edge(env, ctx, req, `st/${encodeURIComponent(si)}/${encodeURIComponent(sp)}`, TTL.stats, async () => jsonResp(await statsJson(env, si, sp)));
      }
      if (p === "/v1/cats.json") return await edge(env, ctx, req, "cats", TTL.menu, async () => jsonResp(await catsJson(env), 200, 300));
      if (p === "/v1/menu.json") return await edge(env, ctx, req, "menu", TTL.menu, async () => jsonResp(await menuJson(env), 200, 300));
      if (p === "/v1/pager.json") return await pagerJson(env, u, ctx);
      if ((m = /^\/v1\/s\/([^/]*)\/(\d+)\.bin$/.exec(p))) {
        let key = "";
        try { key = norm(decodeURIComponent(m[1].replace(/\+/g, " "))).replace(/[%_\\]/g, "").trim().slice(0, 40); } catch (_) {}
        if (!key) return await list(env, "0=1", [], 0, "i.n");
        if (await tooFast(env, req, "RL_SEARCH")) return tooMany();
        const sg = Math.min(parseInt(m[2], 10), 4000);
        return await edge(env, ctx, req, `s/${encodeURIComponent(key)}/${sg}`, TTL.list, () => list(env, "i.norm LIKE ?", ["%" + key + "%"], sg, "i.updated DESC", ITEM_TYPES));
      }
      if ((m = /^\/v1\/b\/(\d+)-(\d+)\.png$/.exec(p))) return await banner(env, parseInt(m[1], 10), Math.min(Math.max(parseInt(m[2], 10), 60), 1000));
      if ((m = /^\/v1\/sc\/(\d+)-(\d+)x(\d+)\.jpg$/.exec(p))) return await shotCached(env, ctx, parseInt(m[1], 10), Math.min(Math.max(parseInt(m[2], 10), 40), 320), Math.min(Math.max(parseInt(m[3], 10), 30), 320));
      if ((m = /^\/v1\/pic\/([A-Za-z0-9_-]{1,60}\.jpg)$/.exec(p))) return await pic(env, m[1]);
      if ((m = /^\/v1\/j\/(\d+)\.(jad|jar)$/.exec(p))) return await download(env, ctx, req, parseInt(m[1], 10), m[2]);
      if ((m = /^\/v1\/p\/([A-Za-z0-9]{6,12})\/([^/]{1,120}\.(?:jar|sis|sisx|nth|mp3))$/.exec(p))) {
        if (hotlinked(env, req)) return Response.redirect(env.BLOG_URL || `http://${env.API_HOST}/`, 302);
        if (await tooFast(env, req, "RL_DL")) return tooMany();
        // đếm lượt vào đúng mục nếu ID đã có trong pd_links (chưa có bảng/ánh xạ thì chỉ phục vụ, không đếm)
        try {
          const row = await env.DB.prepare("SELECT i.n FROM pd_links l JOIN items i ON i.src=l.src WHERE l.pd=?").bind(m[1]).first();
          if (row && !(await ecoOn(env))) ctx.waitUntil(countDownload(env, req, row.n));
        } catch (_) {}
        // khóa ổn định b<10 hex> (nguồn có bản vá): đổi sang ID Pixeldrain hiện hành; ID thường phát thẳng như trước
        let pid = m[1];
        if (ALIAS_RE.test(pid)) { const al = await pdAlias(env, pid); if (!al) return text("not found", 404); pid = al.pd; }
        return await pdServe(env, req, pid, decodeURIComponent(m[2]), text);
      }
      if ((m = /^\/v1\/pi\/([A-Za-z0-9]{6,12})\/([^/]{1,60})$/.exec(p)) && (req.method === "GET" || req.method === "HEAD")) {
        return await pdImage(env, req, m[1], decodeURIComponent(m[2]), text);
      }
      if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type,x-token,x-filename", "access-control-allow-methods": "GET,POST,OPTIONS" } });
      if (p === "/v1/fb/c.bin") return await fbChallenge(env);
      if (p === "/v1/fb" && req.method === "POST") return await fbSubmit(env, req);
      if ((p === "/fb" || p === "/fb/") && (req.method === "GET" || req.method === "HEAD")) return await fbForm(env, u.searchParams.get("g"), u.searchParams.get("p"), u.searchParams.get("k"), u.searchParams.get("u"), req);
      if (p === "/v1/admin/feedback") return await fbAdmin(env, req, u);
      if (p === "/up") return new Response(UP_PAGE, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      if (p === "/v1/up" && req.method === "POST") return await handleUpload(env, ctx, req, u);
      if (p.startsWith("/v1/admin/th/")) return await thumbAdmin(env, req, u);
      if (p.startsWith("/v1/admin/")) return await admin(env, req, u);
      if ((m = /^\/v1\/f\/([^/]+)$/.exec(p))) {
        const fname = decodeURIComponent(m[1]);
        if (hotlinked(env, req)) return Response.redirect(env.BLOG_URL || `http://${env.API_HOST}/`, 302);
        if (await tooFast(env, req, "RL_DL")) return tooMany();
        if (!(await ecoOn(env))) ctx.waitUntil(countFile(env, req, fname));
        return await fileDownload(env, req, fname);
      }
      if ((m = /^\/v1\/ic\/(\d+)-(32|64)\.png$/.exec(p))) return await edge(env, ctx, req, `ic/${m[1]}-${m[2]}`, TTL.icon, () => iconOfItem(env, parseInt(m[1], 10), parseInt(m[2], 10)));
      if ((m = /^\/v1\/fi\/([0-9a-f]{10})-(32|64)\.png$/.exec(p))) return await edge(env, ctx, req, `fi/${m[1]}-${m[2]}`, TTL.icon, () => iconOfFile(env, m[1], parseInt(m[2], 10)));
      if (p === "/v1/icons.json") return await edge(env, ctx, req, "icons", TTL.menu, () => iconsJson(env));
      if (p === "/v1/banners.json") { const bs = (u.searchParams.get("slot") || "").toLowerCase().slice(0, 20); return await edge(env, ctx, req, `bn/${encodeURIComponent(bs)}`, TTL.banner, () => bannersJson(env, bs)); }
      if (p === "/v1/sync" && env.SYNC_TOKEN && u.searchParams.get("t") === env.SYNC_TOKEN) {
        return text(JSON.stringify(await syncStep(env)));
      }
      return text("not found", 404);
    } catch (e) {
      return text("error: " + (e && e.message), 500);
    }
  },
  async scheduled(ev, env, ctx) {
    env = withGuard(env);
    // Chốt chặn hạn mức free (r2guard.js): D1 ghi theo bậc 0-3 thì đồng bộ Blogger thưa dần (mỗi 1/2/4/12 lượt cron 5 phút); bậc >= 2 thôi bù icon và tính Hot.
    const g = await r2Tick(env);
    const slot = Math.floor(Date.now() / 300000), run = [];
    if (slot % tierEvery(g.tier || 0) === 0) run.push(syncStep(env));
    run.push(fbFlush(env).catch(() => {})); // gom góp ý gửi email: 1 lượt đọc D1 mỗi 5 phút khi không có tin, chạy cả khi tiết kiệm D1
    if ((g.tier || 0) < 2) {
      run.push(backfillIcons(env));
      if (Math.floor(Date.now() / 60000) % 15 < 5) run.push(recompute(env)); // 15 phút một lần (cron chạy 5 phút)
    }
    ctx.waitUntil(Promise.allSettled(run).then(() => r2Flush(env)));
  },
};

