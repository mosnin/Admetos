# Build and verify offline

**Architecture 1.27 · Rust 0.1.0-preview.2 · Linux**

[Verification](../../../rust/checks/README.md) · [Pilot checklist](migration-1.27.md) · [Prior build record](offline-1.26.md)

Start with an authenticated checkout, two reviewed lockfiles and a trusted compiler installation. The review worker needs Python 3.11 or newer, the actual Rust and Cargo binaries, rustfmt, Clippy, a C compiler and linker, and room for temporary build outputs. The tutorial check uses a symbolic link inside a private directory. Local packages have publishing disabled.

If a verified Cargo cache is already available, run `bash scripts/sdk-rust/review.sh` from `platform`. For a fresh isolated host, prepare the following directory source. Build scripts can execute code. Use a disposable worker without credentials, inherited Cargo configuration or access to any live service.

## 1. Prepare a mirror

Run in `platform/rust` with an approved cache. A connected preparation host can populate the cache using the [two locked fetches](../../../rust/checks/README.md). Authenticate the platform source, verifier tools and original package archives independently.

```sh
set -eu
umask 077
mirror="$(mktemp -d)"
cargo vendor --quiet --frozen --versioned-dirs --sync starter/Cargo.toml "$mirror/registry"
python3 -IBS ../scripts/sdk-rust/check_mirror.py "$mirror/registry"
python3 -IBS ../scripts/sdk-rust/test_mirror.py "$mirror/registry"
```

Pass `--archives "$ARCHIVES"` to [check_mirror.py](../../../scripts/sdk-rust/check_mirror.py) to verify the 72 original package archives as well. Use the exact cache directory holding those files. The starter resolves 54 packages from the registry. Both dependency sets retain the 1.26 third-party versions. The local SDK versions and both lockfile digests have changed. Use the tools in this checkout.

The [control cases](../../../scripts/sdk-rust/test_mirror.py) test a private copy. The directory verifier checks both locks, relative names, all ordinary files, generated metadata and the expected directory layout. It accepts the two reviewed materializations described in the [1.26 build record](offline-1.26.md). It must reject unknown layouts or changed inputs. Do not relax a pin to silence a failed comparison.

## 2. Transfer and build

If permitted, transfer only the verified `registry` directory with hidden files to the isolated worker. Keep it read-only alongside a new Cargo home under a private parent. Keep the application source read-only as well. Disable network access at the worker boundary. A Cargo flag alone cannot restrict the behavior of a build script.

Use a new shell in `platform` with `mirror` set to the absolute path of the parent. A fresh build needs a private writable temporary directory outside the checkout. The following commands create a new Cargo home. Point PATH at the approved compiler installation before running them.

```sh
set -eu
umask 077
python3 -IBS scripts/sdk-rust/check_mirror.py "$mirror/registry"
export CARGO_HOME="$mirror/cargo"
mkdir -m 700 "$CARGO_HOME"
cp scripts/sdk-rust/offline.toml "$CARGO_HOME/config.toml"
export CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$(mktemp -d)"
bash scripts/sdk-rust/review.sh
```

The [source mapping](../../../scripts/sdk-rust/offline.toml) resolves `registry` relative to the parent of `CARGO_HOME`. To include cross-builds, install `thumbv7em-none-eabihf`, `wasm32-unknown-unknown` and `aarch64-unknown-linux-gnu` for that compiler before isolation. Append `--targets` to [the review command](../../../scripts/sdk-rust/review.sh). Change the target directory for each compiler.

## 3. Interpret the result

The native checks compare both dependency graphs, target features, prior and current API declarations, layer boundaries, language inventories and v1 vectors. They run the examples and compile the tutorial. These tests use local fixtures. The [installed-consumer checks](../../../rust/checks/README.md) separately require the matching TypeScript and Python packages.

On failure retain compiler versions, digests and the failing stage in the review record. Check the exact release, mirror, tools and target setup. Recreate a clean directory from authenticated inputs before repeating a failed check. Keep logs private. Successful compilation says nothing about currently published advisories, deployment permissions, source authenticity or safe operation of a particular database.
