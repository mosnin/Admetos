#!/usr/bin/env bash
# Compare installed, trusted copies. Neither source aliases nor registry metadata are needed.
set -euo pipefail
if [[ $# -ne 2 ]]; then
  echo "Usage: bash scripts/sdk-compat.sh <built prior platform directory> <installed kit field-notes directory>" >&2
  exit 2
fi
before="$(cd "$1" && pwd -P)"
after="$(cd "$2" && pwd -P)"
vendor="$after/../packs/vendor"
base="$(cd "$(dirname "$0")" && pwd -P)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
for p in contracts sdk conformance; do
  (cd "$before/packages/$p" && pnpm pack --pack-destination "$work") >&2
done
(
  cd "$work"
  echo '{"type":"module","private":true}' >package.json
  npm install --offline --ignore-scripts --no-fund --no-audit --cache "$work/cache" \
    ./admetos-*.tgz "$vendor/jose.tgz" "$vendor/zod.tgz" >&2
)
# A second installation of the old build controls for private class and symbol identity.
mkdir "$work/twin"
cp -R "$work/node_modules" "$work/twin/"
node "$base/sdk-compat.mjs" "$work" "$work/twin" "$after"
