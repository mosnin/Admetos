#!/usr/bin/env bash
# Assemble from the lockfile and public registry. The resulting kit installs offline.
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
node scripts/sdk-python-profile.mjs
python3 -IBS scripts/sdk-python-api.py
node scripts/sdk-wire.mjs --check
node scripts/sdk-vocabulary.mjs --check
mkdir "$dest/packs"
for part in contracts sdk conformance; do
  (cd "packages/$part" && pnpm pack --pack-destination "$dest/packs")
done
node scripts/sdk-vendor.mjs "$dest/packs/vendor"
bootstrap="$(mktemp -d)"
trap 'rm -rf "$bootstrap"' EXIT
(
  cd "$bootstrap"
  echo '{"private":true,"type":"module"}' > package.json
  npm install --offline --ignore-scripts --no-fund --no-audit "$dest"/packs/*.tgz "$dest"/packs/vendor/*.tgz
  ./node_modules/.bin/admetos-create "$dest/field-notes" --packs "$dest/packs" --origin https://notes.example.org
  ./node_modules/.bin/admetos-create "$dest/job-desk" --template read --packs "$dest/packs" --origin https://jobs.example.org
  # Capture the example release in a disposable copy. Leave the kit sources clean.
  cp -R "$dest/field-notes" "$bootstrap/field-notes"
  cd "$bootstrap/field-notes"
  npm run build
)
bash scripts/sdk-python-kit.sh "$bootstrap/field-notes/.admetos/contract.v1.json" "$dest/python"
sed -E 's|]\(([a-z0-9-]+\.md)\)|](architecture/\1)|g' docs/sdk/v1/kit.md > "$dest/README.md"
cp -R schemas "$dest/schemas"
cp -R docs/sdk/v1 "$dest/architecture"
# Preserve cross-references when the versioned guide travels without the repository.
for page in directory discovery ranges contraction portability versions range-checks shared approvals consumers protocol transfer meter; do
  sed 's|(../../../schemas/|(../schemas/|g' "docs/sdk/v1/$page.md" > "$dest/architecture/$page.md"
done
sed 's|(../sdk/v1/|(|g' docs/adr/0079-application-sdk.md > "$dest/architecture/decision.md"
sed 's|(../sdk/v1/|(|g' docs/adr/0080-gateway-approval-continuity.md > "$dest/architecture/gateway-decision.md"
sed -e 's|(../../adr/0079-application-sdk.md)|(decision.md)|g' \
    -e 's|(../../adr/0080-gateway-approval-continuity.md)|(gateway-decision.md)|g' docs/sdk/v1/README.md > "$dest/architecture/README.md"
cp scripts/verify-kit.mjs "$dest/verify.mjs"
mkdir -p "$dest/checks/tla"
cp specs/tla/{*.cfg,*.tla,run.sh} "$dest/checks/tla/"
cp scripts/sdk-census.mjs packages/sdk/bench/geometry.mjs scripts/geometry-crosscheck.py "$dest/checks/"
cp scripts/sdk-counter{.mjs,-guide.mjs,-trace.mjs,-load.mjs,-evidence.py} "$dest/checks/"
cp scripts/sdk-guide-blocks.mjs scripts/sdk-assurance-guide.mjs scripts/sdk-vocabulary.mjs scripts/sdk-meter-{guide.mjs,load.mjs,evidence.py} "$dest/checks/"
cp scripts/sdk-attachment-{check.mjs,guide.mjs,evidence.py} "$dest/checks/"
cp scripts/sdk-group-{read.mjs,guide.mjs,evidence.py} "$dest/checks/"
cp scripts/sdk-transfer*.mjs scripts/sdk-transfer*.py "$dest/checks/"
cp scripts/sdk-registration-evidence.py scripts/sdk-slot-evidence.py scripts/sdk-gate-pair.{py,mjs} scripts/sdk-filter-keys.mjs scripts/sdk-fanout-{sql,evidence}.py "$dest/checks/"
cp scripts/sdk-creator-schema.py scripts/sdk-creator-check.mjs scripts/sdk-starter-{move.mjs,evidence.py} scripts/sdk-resident-evidence.py scripts/sdk-directory-{waves,batches}.mjs scripts/sdk-directory-evidence.py "$dest/checks/"
cp scripts/sdk-locality.{mjs,py} scripts/sdk-locality-assignment.cpp scripts/sdk-locality-evidence.py "$dest/checks/"
cp scripts/sdk-adoption.{mjs,py} scripts/sdk-interruptions.py scripts/sdk-demand*.mjs scripts/sdk-demand*.py scripts/sdk-first-read.mjs scripts/sdk-agent-read.mjs scripts/sdk-python-cross.{py,mjs} scripts/sdk-connector.{py,mjs} scripts/sdk-stdio.py scripts/sdk-local.mjs scripts/sdk-mcp-wire.mjs scripts/sdk-negotiation.mjs scripts/sdk-contract-review.mjs scripts/sdk-fleet.mjs scripts/sdk-history.mjs scripts/sdk-mcp-*.txt "$dest/checks/"
cp scripts/sdk-range*.mjs scripts/sdk-range*.py scripts/sdk-growth*.mjs scripts/sdk-growth*.py \
  scripts/geometry-crosscheck.cpp scripts/sdk-dense.cpp scripts/sdk-dense-recount.py scripts/geometry-vectors.py packages/sdk/test/fixtures/geometry-v1.json \
  scripts/sdk-{pressure,metrics}.{mjs,py} scripts/sdk-web*.mjs scripts/sdk-web.py scripts/sdk-schema-interop.py scripts/sdk-intervals.py scripts/sdk-graph-evidence.py scripts/sdk-pull-evidence.py "$dest/checks/"
for check in "$dest"/checks/*.mjs; do node --check "$check"; done
for project in job-desk field-notes; do
  (
    cd "$dest/$project"
    npm install --offline --package-lock-only --ignore-scripts --no-fund --no-audit
    node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { packages } = JSON.parse(readFileSync("package-lock.json", "utf8"));
for (const [name, pkg] of Object.entries(packages)) {
  if (!name) continue;
  assert(pkg.resolved.startsWith("file:../packs/") && pkg.integrity.startsWith("sha512-"), name);
}
JS
  )
done
node scripts/sdk-creator-setup.mjs "$bootstrap" "$dest"
node "$dest/checks/sdk-creator-check.mjs"
(cd "$dest" && node verify.mjs --record && node verify.mjs --clean && node verify.mjs)
printf 'Ready in %s\n' "$dest"
