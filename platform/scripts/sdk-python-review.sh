#!/usr/bin/env bash
# Test an installed wheel against the installed release candidate in Field Notes.
set -euo pipefail
if [[ $# != 1 || ! -d "$1/node_modules" || ! -f "$1/.admetos/contract.v1.json" ]]; then
  echo "Usage: bash scripts/sdk-python-review.sh <built Field Notes directory>" >&2
  exit 2
fi
notes="$(cd "$1" && pwd -P)"
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
bash scripts/sdk-python-kit.sh "$notes/.admetos/contract.v1.json" "$tmp/python"
export PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_NO_INPUT=1
# Test the exact optional dependency set a new host installs from the kit,
# without type checker or CI dependencies completing a missing package.
python3 -IB -m venv "$tmp/gateway"
gw="$tmp/gateway/bin/python"
"$gw" -IB -m pip install --require-hashes --only-binary=:all: -r "$tmp/python/requirements-gateway.txt"
wheel=("$tmp/python"/*.whl)
"$gw" -IB -m pip install --no-index --no-cache-dir "${wheel[0]}[gateway]"
"$gw" -IB -m pip check
"$gw" -IB -m unittest discover -s python/tests-gateway
python3 -IB -m venv "$tmp/check"
py="$tmp/check/bin/python"
"$py" -IB -m pip install --require-hashes --only-binary=:all: -r python/requirements-ci.txt
"$py" -IB -m pip install --no-index --no-deps --no-cache-dir "$tmp/python"/*.whl
"$py" -IB -m pip check
"$py" -IB -m unittest discover -s python/tests
"$py" -IB -m unittest discover -s python/tests-gateway
cp scripts/sdk-python-types.py "$tmp/python/negative.py"
(
  cd "$tmp/python"
  "$py" -IB -m mypy --strict notes.py field_notes.py local.py negative.py
)
"$py" -IB scripts/sdk-python-cross.py "$notes" --check
ADMETOS_AGENT_PYTHON="$py" pnpm --filter @admetos/e2e exec vitest run test/demo.test.ts -t 'passes a held edit between Python'
