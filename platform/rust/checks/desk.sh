#!/bin/bash
# Compare the read starter from a kit using its installed sibling's packages.
set -euo pipefail
if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
  echo "Usage: bash desk.sh <installed consumer directory> <kit job-desk directory> [absolute path to job-desk binary]" >&2
  exit 2
fi
home=$(cd -- "$(dirname -- "$0")" && pwd -P)
consumer=$(cd -- "$1" && pwd -P)
project=$(cd -- "$2" && pwd -P)
node=$(realpath -- "$(command -v node)")
test -f "$project/src/contract.ts"
mode=()
if [ "$#" -eq 3 ]; then
  test -x "$3"
  mode=(--ro-bind "$3" /job-desk)
fi
exec bwrap --unshare-all --new-session --die-with-parent --clearenv --cap-drop ALL \
    --ro-bind /usr /usr --symlink usr/lib /lib --symlink usr/lib64 /lib64 --symlink usr/bin /bin \
    --dev /dev --proc /proc --tmpfs /tmp --tmpfs /home --dir /etc \
    --ro-bind /etc/ld.so.cache /etc/ld.so.cache \
    --ro-bind "$node" /node --ro-bind "$home/../sdk/src/status/reserved-apps.v1.json" /reserved.json --ro-bind "$home/../bridge" /consumer/bridge \
    --ro-bind "$consumer/node_modules" /consumer/node_modules \
    --ro-bind "$project/package.json" /consumer/package.json \
    --ro-bind "$project/src/contract.ts" /consumer/contract.ts \
    --ro-bind "$home/desk.mjs" /consumer/desk.mjs "${mode[@]}" \
    --setenv PATH /:/usr/bin:/bin --setenv HOME /home --setenv TMPDIR /tmp \
    --setenv LC_ALL C.UTF-8 --setenv CI 1 --setenv NO_COLOR 1 --setenv DO_NOT_TRACK 1 \
    --chdir /consumer /node --experimental-strip-types desk.mjs
