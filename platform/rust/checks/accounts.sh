#!/bin/bash
# Test the application SDK against local Accounts using synthetic browser and agent fixtures.
set -euo pipefail
if [ "$#" -ne 2 ]; then
  echo "Usage: bash accounts.sh <prepared platform directory> <absolute path to native-check>" >&2
  exit 2
fi
home=$(cd -- "$(dirname -- "$0")" && pwd -P)
platform=$(cd -- "$1" && pwd -P)
binary=$2
node=$(realpath -- "$(command -v node)")
test -x "$node" && test -x "$binary" && test -s "$platform/apps/accounts/test/sdk-signin.test.ts"
test -f "$platform/node_modules/vitest/vitest.mjs"
# Only the test module is substituted in this private mount. The real checkout stays read-only.
exec bwrap --unshare-all --new-session --die-with-parent --clearenv --cap-drop ALL \
    --ro-bind /usr /usr --symlink usr/lib /lib --symlink usr/lib64 /lib64 --symlink usr/bin /bin \
    --dev /dev --proc /proc --tmpfs /tmp --tmpfs /home --dir /etc \
    --ro-bind /etc/ld.so.cache /etc/ld.so.cache \
    --ro-bind "$node" /node --ro-bind "$binary" /native-check \
    --ro-bind "$platform" /runner \
    --ro-bind "$home/accounts.test.ts" /runner/apps/accounts/test/sdk-signin.test.ts \
    --setenv PATH /:/usr/bin:/bin --setenv HOME /home --setenv TMPDIR /tmp \
    --setenv LC_ALL C.UTF-8 --setenv CI 1 --setenv NO_COLOR 1 --setenv DO_NOT_TRACK 1 \
    --chdir /runner/apps/accounts \
    /node /runner/node_modules/vitest/vitest.mjs run test/sdk-signin.test.ts \
    --configLoader native --no-file-parallelism --maxWorkers=1 --no-cache --testTimeout 120000
