#!/usr/bin/env bash
# From platform/ after pnpm install. Downloads only the ordinary package dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
pnpm --filter @admetos/contracts --filter @admetos/sdk run build >&2
for p in contracts sdk; do
  (cd "packages/$p" && pnpm pack --pack-destination "$dir" >&2)
done
cp packages/sdk/bench/geometry.mjs "$dir/"
cd "$dir"
echo '{"private":true,"type":"module"}' > package.json
npm install --ignore-scripts --no-audit --no-fund ./admetos-*.tgz >&2
node geometry.mjs "$@"
