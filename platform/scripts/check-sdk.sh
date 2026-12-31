#!/usr/bin/env bash
# Run after building the release candidates. No network and no credentials.
set -euo pipefail
cd "$(dirname "$0")/.."
for check in scripts/sdk-*.mjs; do node --check "$check"; done
node packages/contracts/scripts/json-schema.mjs --check
node scripts/sdk-api.mjs
node scripts/sdk-inventory-test.mjs
python3 -IBS scripts/sdk-pack-test.py
node scripts/sdk-python-profile.mjs
python3 -IBS scripts/sdk-python-api.py
python3 -IBS scripts/sdk-gateway-lock.py
node scripts/sdk-wire.mjs --check
node scripts/sdk-vocabulary.mjs --check
python3 scripts/geometry-vectors.py --check
(cd python && PYTHONPATH=src python3 -BS -m unittest discover -s tests)
python3 -IBS scripts/sdk-intervals.py
python3 -IBS scripts/sdk-view-sql.py --check
# CI uses Node 22. The installed ESM entry points also work on Node 20.
if node -e 'require("node:sqlite")' >/dev/null 2>&1; then
  node scripts/sdk-graph-matrix.mjs
fi
python3 scripts/receipt-vectors.py
python3 scripts/sdk-evidence.py --check
