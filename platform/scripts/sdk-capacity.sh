#!/usr/bin/env bash
# Optional first argument is a retained binary census produced by geometry-crosscheck.cpp.
set -euo pipefail
cd "$(dirname "$0")/.."
bench="capacity"
if [[ "${1:-}" == "--joint" ]]; then bench="workload"; shift; fi
if [[ $# -gt 1 ]]; then echo "Usage: bash scripts/sdk-capacity.sh [--joint] [histograms]" >&2; exit 2; fi
if [[ $# -gt 0 ]]; then
  census="$(realpath "$1")"
else
  dir="$(mktemp -d)"
  trap 'rm -rf "$dir"' EXIT
  c++ -O3 -std=c++17 scripts/geometry-crosscheck.cpp -o "$dir/census"
  "$dir/census" > "$dir/histograms"
  census="$dir/histograms"
fi
bash scripts/sdk-bench.sh "$bench" "$census" "$PWD/docs/sdk/v1/evidence/geometry-crosscheck.json"
