#!/bin/bash
# Redraws docs/images/spaceship-*.png from ship.js. Needs npm install, Chrome, Python and ImageMagick.
set -e
cd "$(dirname "$0")/../.."
port=8765
tmp=$(mktemp -d)
python3 -m http.server $port --bind 127.0.0.1 >/dev/null 2>&1 &
server=$!
trap 'kill $server; rm -rf "$tmp"' EXIT
sleep 1

# draw <view> <image> <width> <height>
draw() {
  # Headless Chrome's page is shorter than its window, so take a taller window and crop.
  timeout 60 google-chrome --headless=new --user-data-dir="$tmp/profile" --use-angle=swiftshader \
    --enable-unsafe-swiftshader --hide-scrollbars --virtual-time-budget=15000 \
    --window-size="$3,$(($4 + 87))" --screenshot="$tmp/$1.png" \
    "http://127.0.0.1:$port/docs/spaceship-model/?view=$1" 2>/dev/null
  magick "$tmp/$1.png" -crop "$3x$4+0+0" +repage "docs/images/spaceship-$2.png"
}
draw hero front 1600 1000
draw rear rear 1600 1000
draw plan plan 1300 1213
