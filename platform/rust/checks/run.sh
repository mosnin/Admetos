#!/usr/bin/env bash
# Local release check. Use a verified checkout and an isolated, populated Cargo cache.
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")/.."
if [[ $# -gt 1 || (${1:-} != "" && ${1:-} != --targets) ]]; then
  echo "Usage: bash checks/run.sh [--targets]" >&2
  exit 2
fi
export CARGO_NET_OFFLINE=true RUSTDOCFLAGS="-D warnings"
rustc -Vv
cargo --version
cargo fmt --all --check
cargo fmt --manifest-path starter/Cargo.toml --all --check
python3 -IBS checks/inventory.py
python3 -IBS checks/footprint.py
python3 -IBS checks/layers.py --self-test
cargo test --workspace --all-features --frozen
cargo test --workspace --all-features --all-targets --frozen
cargo clippy --workspace --all-features --all-targets --frozen -- -D warnings
cargo doc --workspace --all-features --no-deps --frozen
cargo test --manifest-path starter/Cargo.toml --frozen
cargo clippy --manifest-path starter/Cargo.toml --all-targets --frozen -- -D warnings
cargo doc --manifest-path starter/Cargo.toml --no-deps --frozen
python3 -IBS checks/api.py --built
cargo run --frozen --quiet -p admetos-sdk --example job-desk
cargo run --frozen --quiet -p admetos-sdk --example assigned-read
cargo run --frozen --quiet -p admetos-sdk --example assigned-read -- --observations |
  python3 -IBS checks/observations.py
cargo run --frozen --quiet -p field-notes-host
cargo run --frozen --quiet --manifest-path starter/Cargo.toml -- verify \
  sha256:1bc297664a54d4d7cc593433764695e1d73afbaac304c9607e549db86158586a
if [[ ${1:-} == --targets ]]; then
  for triple in thumbv7em-none-eabihf wasm32-unknown-unknown; do
    cargo build --frozen -p admetos-geometry --lib --target "$triple"
  done
  cargo build --frozen -p admetos-sdk --lib --target aarch64-unknown-linux-gnu
fi
echo "Locked native checks passed."
