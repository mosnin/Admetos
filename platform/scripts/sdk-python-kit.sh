#!/usr/bin/env bash
# Build the platform Python companion and exercise its base wheel without extras.
set -euo pipefail
if [[ $# != 2 || ! -f "$1" || -e "$2" || -z "$2" ]]; then
  echo "Usage: bash scripts/sdk-python-kit.sh <Field Notes contract> <new directory>" >&2
  exit 2
fi
mkdir -- "$2"
out="$(cd "$2" && pwd -P)"
cp "$1" "$out/contract.v1.json"
cd "$(dirname "$0")/.."
python3 -IBS scripts/sdk-gateway-lock.py
cp python/requirements-gateway.txt "$out/"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
export PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_NO_INPUT=1 PYTHONDONTWRITEBYTECODE=1
export SOURCE_DATE_EPOCH=1577836800
python3 -IB -c 'import sys; sys.version_info >= (3,11) or sys.exit("Python 3.11+ is required")'
python3 -IB -m venv "$scratch/builder"
py="$scratch/builder/bin/python"
"$py" -IB -m pip install --no-deps --only-binary=:all: --require-hashes -r python/requirements-build.txt
"$py" -IB -m build --no-isolation --outdir "$out" python
# Build the wheel from the sdist, then install that wheel into an empty target.
python3 -IB -m venv "$scratch/base"
py="$scratch/base/bin/python"
"$py" -IB -m pip install --no-index --no-deps --no-cache-dir "$out"/*.whl
cp python/examples/{local,notes}.py "$out/"
"$py" -IB -m admetos_agent "$out/contract.v1.json" --tool get --tool save --tool receipt --output "$out/field_notes.py"
"$py" -IB -m admetos_agent "$out/contract.v1.json" --tool get --tool save --tool receipt --output "$out/field_notes.py" --check
(
  unset PYTHONPATH
  cd "$out"
  "$py" -B notes.py
)
