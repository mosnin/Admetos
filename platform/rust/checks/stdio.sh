#!/bin/bash
# Use the two installed, version-pinned MCP client libraries in a prepared platform checkout.
set -euo pipefail
if [ "$#" -ne 2 ];then echo 'Usage: bash checks/stdio.sh <platform> <absolute path to field-notes-host>' >&2;exit 2;fi
home=$(cd -- "$(dirname -- "$0")" && pwd -P)
platform=$(cd -- "$1" && pwd -P)
node=$(realpath -- "$(command -v node)")
test -x "$2" && test -f "$platform/e2e/scripts/sdk-stdio.mjs"
exec bwrap --unshare-all --new-session --die-with-parent --clearenv --cap-drop ALL \
    --ro-bind /usr /usr --symlink usr/lib /lib --symlink usr/lib64 /lib64 --symlink usr/bin /bin \
    --dev /dev --proc /proc --tmpfs /tmp --tmpfs /home --dir /etc \
    --ro-bind /etc/ld.so.cache /etc/ld.so.cache \
    --ro-bind "$node" /node --ro-bind "$2" /field-notes-host \
    --ro-bind "$platform" /runner --ro-bind "$home/stdio.mjs" /runner/e2e/scripts/sdk-stdio.mjs \
    --setenv PATH /:/usr/bin:/bin --setenv HOME /home --setenv TMPDIR /tmp \
    --setenv LC_ALL C.UTF-8 --setenv CI 1 --setenv NO_COLOR 1 --setenv DO_NOT_TRACK 1 \
    --chdir /runner/e2e /node scripts/sdk-stdio.mjs
