#!/usr/bin/env bash
# Supply OpenCV Extra's testdata/dnn/dog416.png as the first argument.
# The source is not part of Files and no image is sent to an external host.
set -eu
src=$1
out=$2
digest=$(sha256sum "$src" | cut -d ' ' -f1)
test "$digest" = "61db162464c0770138c5136af0e999ce3b6556244cec257945427396480d9caf" || { echo "Unexpected fixture" >&2; exit 1; }
mkdir -m 700 "$out" || { echo "Choose a new output directory" >&2; exit 1; }
cp "$src" "$out/scene.png"
ffmpeg -nostdin -v error -f lavfi -i color=black:s=416x416:r=4:d=2 \
  -loop 1 -t 2 -framerate 4 -i "$src" \
  -filter_complex '[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p[out]' -map '[out]' \
  -c:v libvpx -b:v 1M -threads 1 -n "$out/clip.webm"
