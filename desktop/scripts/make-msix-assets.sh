#!/bin/bash
# MSIX (Microsoft Store) のアイコンを作る (SPEC 6.1)。Mac の sips だけを使う。
#   desktop/scripts/make-msix-assets.sh
# 元は desktop/src-tauri/icons/app-icon.png。出来たもの (desktop/msix/Assets/) はコミットする
set -euo pipefail
cd "$(dirname "$0")/.."
SRC=src-tauri/icons/app-icon.png
OUT=msix/Assets
mkdir -p "$OUT"
sq() { sips -s format png -z "$1" "$1" "$SRC" --out "$OUT/$2" >/dev/null; }
sq 50 StoreLogo.png
sq 44 Square44x44Logo.png
sq 150 Square150x150Logo.png
# タスクバー・スタートメニューの一覧用 (板の上に乗せない)
for s in 16 24 32 48 256; do sq "$s" "Square44x44Logo.targetsize-${s}_altform-unplated.png"; done
# 横長: 真ん中に 150×150、左右は透明
sips -s format png -z 150 150 "$SRC" --out "$OUT/Wide310x150Logo.png" >/dev/null
sips -p 150 310 "$OUT/Wide310x150Logo.png" >/dev/null
sips -g pixelWidth -g pixelHeight -g hasAlpha "$OUT"/*.png
