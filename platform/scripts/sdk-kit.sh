#!/usr/bin/env bash
# Build a self-contained Admetos preview. Third-party dependencies still come from npm.
set -euo pipefail
if [[ $# -ne 1 || -z "$1" ]]; then
  echo "Usage: pnpm sdk:kit <new directory>" >&2
  exit 2
fi
mkdir -- "$1"
dest="$(cd -- "$1" && pwd -P)"
cd "$(dirname "$0")/.."
pnpm build:packages
node packages/contracts/scripts/json-schema.mjs --check
node scripts/sdk-api.mjs
node scripts/sdk-wire.mjs --check
mkdir "$dest/packs"
for part in contracts sdk conformance; do
  (cd "packages/$part" && pnpm pack --pack-destination "$dest/packs")
done
bootstrap="$(mktemp -d)"
trap 'rm -rf "$bootstrap"' EXIT
(
  cd "$bootstrap"
  echo '{"private":true,"type":"module"}' > package.json
  npm install --ignore-scripts --no-fund --no-audit "$dest"/packs/*.tgz
  ./node_modules/.bin/admetos-create "$dest/field-notes" --packs "$dest/packs" --origin https://notes.example.org
)
cp docs/sdk/v1/kit.md "$dest/README.md"
cp -R schemas "$dest/schemas"
cp -R docs/sdk/v1 "$dest/architecture"
# Preserve cross-references when the versioned guide travels without the repository.
sed 's|(../sdk/v1/|(|g' docs/adr/0079-application-sdk.md > "$dest/architecture/decision.md"
sed 's|(../../adr/0079-application-sdk.md)|(decision.md)|g' docs/sdk/v1/README.md > "$dest/architecture/README.md"
cp scripts/verify-kit.mjs "$dest/verify.mjs"
(
  cd "$dest/field-notes"
  npm install --package-lock-only --ignore-scripts --no-fund --no-audit
  cd ..
  node verify.mjs --record
  node verify.mjs
)
printf 'Ready in %s\n' "$dest"
