#!/usr/bin/env python3
"""Sinh ảnh thu nhỏ (thumbnail) cho lưới ảnh trong app Monika và đẩy vào R2 qua Worker.

Ảnh minh họa nguồn của mình (R2 /v1/pic, Pixeldrain /v1/pi) là ảnh gốc 176x208..240x320, 12-20 KB; thumbnail vừa khung 144x144 chất lượng 70 chỉ ~2-4 KB,
nên máy Nokia mạng chậm tải nhanh hơn 4-8 lần. Worker (/v1/sc) tự dùng thumbnail nếu có (R2 th/<tên>), chưa có thì phát ảnh gốc như cũ.

Cần: Python 3 + Pillow. Biến môi trường:
  THUMB_TOKEN  (bắt buộc)  secret Worker THUMB_TOKEN (hoặc UP_TOKEN)
  MONIKA_API   mặc định http://api.justmonika.top
  MONIKA_KEY   khóa header x-monika-key nếu chạy từ ngoài VN/LA/NL/SG (tường lửa Cloudflare chặn nước ngoài)
Chạy: python3 tools/make_thumbs.py [--box 144] [--quality 70] [--max N] [--dry]
Chạy lại nhiều lần được: chỉ làm các mục còn thiếu thumbnail.
"""
import argparse, io, json, os, sys, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor

try:
    from PIL import Image
except ImportError:
    sys.exit("Thiếu Pillow: pip install pillow")

API = os.environ.get("MONIKA_API", "http://api.justmonika.top").rstrip("/")
TOKEN = os.environ.get("THUMB_TOKEN", "")
KEY = os.environ.get("MONIKA_KEY", "")


def req(path, method="GET", data=None, ctype=None):
    h = {"authorization": "Bearer " + TOKEN, "user-agent": "MonikaThumbs/1"}
    if KEY:
        h["x-monika-key"] = KEY
    if ctype:
        h["content-type"] = ctype
    r = urllib.request.Request(API + path, data=data, method=method, headers=h)
    with urllib.request.urlopen(r, timeout=60) as resp:
        return resp.read()


def make_thumb(raw, box, quality):
    im = Image.open(io.BytesIO(raw))
    im.load()
    if im.mode != "RGB":
        im = im.convert("RGB")
    if im.width > box or im.height > box:
        im.thumbnail((box, box), Image.LANCZOS)  # vừa khung, giữ tỉ lệ, không cắt
    out = io.BytesIO()
    im.save(out, "JPEG", quality=quality, optimize=True)
    return out.getvalue()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--box", type=int, default=144)
    ap.add_argument("--quality", type=int, default=70)
    ap.add_argument("--max", type=int, default=int(os.environ.get("THUMB_MAX", "0")), help="dừng sau N thumbnail mỗi lượt (0 = hết; chạy định kỳ nên đặt 150)")
    ap.add_argument("--dry", action="store_true", help="chỉ in, không đẩy lên")
    ap.add_argument("--workers", type=int, default=4, help="số luồng song song (mặc định 4)")
    a = ap.parse_args()
    if not TOKEN:
        sys.exit("Thiếu THUMB_TOKEN")
    after, done, fail, before, afterb, stop = 0, 0, 0, 0, 0, False
    while True:
        j = json.loads(req("/v1/admin/th/list?after=%d&limit=%d" % (after, min(200, (a.max - done) if a.max else 200))))
        if j.get("paused"):  # Worker đang giữ hạn mức free (R2 khóa ghi / chế độ tiết kiệm): dừng êm, lần sau chạy tiếp
            print("Tạm dừng, Worker đang tiết kiệm hạn mức: %s" % j["paused"])
            return 0
        items = j["items"][: (a.max - done) if a.max else None]

        def one(it):
            raw = req("/v1/admin/th/orig/%d" % it["n"])
            th = make_thumb(raw, a.box, a.quality)
            if len(th) >= len(raw):  # ảnh gốc đã nhỏ hơn: giữ gốc (vẫn phải là JPEG)
                th = raw if raw[:2] == b"\xff\xd8" else th
            if not a.dry:
                req("/v1/admin/th/put/" + it["name"], "PUT", th, "image/jpeg")
            return it, len(raw), len(th)

        with ThreadPoolExecutor(max_workers=max(a.workers, 1)) as ex:
            futs = [(it, ex.submit(one, it)) for it in items]
            for it, f in futs:
                try:
                    _, rl, tl = f.result()
                    done += 1
                    before += rl
                    afterb += tl
                    print("%6d %-34s %6d -> %5d B" % (it["n"], it["name"], rl, tl), flush=True)
                except urllib.error.HTTPError as e:
                    if e.code == 503:  # R2 khóa ghi giữa chừng: dừng cả lượt, không tính là lỗi
                        stop = True
                        continue
                    fail += 1
                    print("%6d %-34s LỖI %s" % (it["n"], it["name"], e), file=sys.stderr, flush=True)
                except (urllib.error.URLError, OSError, ValueError) as e:
                    fail += 1
                    print("%6d %-34s LỖI %s" % (it["n"], it["name"], e), file=sys.stderr, flush=True)
        if stop:
            print("Dừng: R2 khóa ghi (hạn mức free), lần sau chạy tiếp")
            break
        if (a.max and done >= a.max) or not j["next"]:
            break
        after = j["next"]
    if done:
        print("Xong %d ảnh (lỗi %d): %d KB -> %d KB (giảm %.1f lần)" % (done, fail, before // 1024, afterb // 1024, before / max(afterb, 1)))
    else:
        print("Không còn mục thiếu thumbnail (lỗi %d)" % fail)
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
