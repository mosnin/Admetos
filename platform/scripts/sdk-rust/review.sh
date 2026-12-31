#!/usr/bin/env bash
# Offline verification for a trusted platform checkout and Cargo cache.
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")/../.."
export CARGO_NET_OFFLINE=true
if [[ -z ${CARGO_TARGET_DIR:-} ]]; then
  CARGO_TARGET_DIR="$PWD/rust/target"
  export CARGO_TARGET_DIR
elif [[ "$CARGO_TARGET_DIR" != /* ]]; then
  echo "Use an absolute CARGO_TARGET_DIR across the two workspaces." >&2
  exit 2
fi
bash rust/checks/run.sh "$@"
python3 -IBS rust/checks/api.py --platform "$PWD"
python3 -IBS rust/checks/vectors.py --source docs/sdk/v1/interop.json
python3 -IBS rust/checks/layers.py --guide docs/sdk/rust/architecture-1.27.md
python3 -IBS scripts/sdk-rust/tutorial.py
