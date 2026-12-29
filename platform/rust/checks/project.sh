#!/bin/bash
# Compare a checked Field Notes project. Write only to stdout.
set -euo pipefail
if [ "$#" -ne 1 ]; then
  echo "Usage: bash project.sh <generated Field Notes directory>" >&2
  exit 2
fi
home=$(cd -- "$(dirname -- "$0")" && pwd -P)
consumer=$(cd -- "$1" && pwd -P)
node=$(realpath -- "$(command -v node)")
test -s "$consumer/dist/contract.js"
exec bwrap --unshare-all --new-session --die-with-parent --clearenv --cap-drop ALL \
    --ro-bind /usr /usr --symlink usr/lib /lib --symlink usr/lib64 /lib64 --symlink usr/bin /bin \
    --dev /dev --proc /proc --tmpfs /tmp --tmpfs /home --dir /etc \
    --ro-bind /etc/ld.so.cache /etc/ld.so.cache \
    --ro-bind "$node" /node --ro-bind "$home/../bridge" /consumer/bridge \
    --ro-bind "$consumer/node_modules" /consumer/node_modules \
    --ro-bind "$consumer/dist" /consumer/dist \
    --ro-bind "$home/project.mjs" /consumer/agent-demo.mjs \
    --setenv PATH /:/usr/bin:/bin --setenv HOME /home --setenv TMPDIR /tmp \
    --setenv LC_ALL C.UTF-8 --setenv CI 1 --setenv NO_COLOR 1 --setenv DO_NOT_TRACK 1 \
    --chdir /consumer /node agent-demo.mjs
