#!/usr/bin/env bash
# Thử logic cache ảnh RMS (ImgStore) trên RMS giả trong bộ nhớ: lưu/đọc lại, hạn mức + xóa ảnh cũ, hết hạn 7 ngày, RMS nhỏ/đầy.
# Chạy: bash tools/imgstore-test/run.sh   (cần JDK; dùng ImgStore.java thật của client, không phải bản sao)
set -euo pipefail
D="$(cd "$(dirname "$0")" && pwd)"; ROOT="$D/../.."; W="$(mktemp -d)"
mkdir -p "$W/src/vn/aowvn/monika" "$W/out"
cp -r "$D/javax" "$W/src/"; cp "$D/vn/aowvn/monika/T.java" "$W/src/vn/aowvn/monika/"
cp "$ROOT/client/src/vn/aowvn/monika/ImgStore.java" "$W/src/vn/aowvn/monika/"
javac -nowarn -d "$W/out" "$W"/src/javax/microedition/rms/*.java "$W"/src/vn/aowvn/monika/*.java 2>&1 | grep -E "error" && exit 1
java -Dfile.encoding=UTF-8 -cp "$W/out" vn.aowvn.monika.T | tail -1
