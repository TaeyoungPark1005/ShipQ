#!/bin/sh
# build/icon.svg(벡터 01 로고)에서 build/icon.png(1024)와 멀티해상도 build/icon.icns를 만든다
# 필요: rsvg-convert(brew librsvg), macOS iconutil
set -eu
cd "$(dirname "$0")/.."
src=build/icon.svg
set_dir=$(mktemp -d)/icon.iconset
mkdir -p "$set_dir"
rsvg-convert -w 1024 -h 1024 "$src" -o build/icon.png
for size in 16 32 128 256 512; do
  rsvg-convert -w "$size" -h "$size" "$src" -o "$set_dir/icon_${size}x${size}.png"
  double=$((size * 2))
  rsvg-convert -w "$double" -h "$double" "$src" -o "$set_dir/icon_${size}x${size}@2x.png"
done
iconutil -c icns "$set_dir" -o build/icon.icns
rm -rf "$(dirname "$set_dir")"
echo "build/icon.png, build/icon.icns 생성"
