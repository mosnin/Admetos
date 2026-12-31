# Reproduce a Rust build offline · 1.26

**Team preview · Rust SDK `0.1.0-preview.1` · 29 December 2026**

[Adoption](adoption-1.26.md) · [Operations](operations-1.26.md) · [Native checks](../../../rust/checks/README.md)

Use this procedure for an isolated worker with no registry credentials, package index or shared build cache. It uses Cargo's directory source format. A developer with an existing verified local cache can instead run the [regular checks](../../../rust/README.md) directly.

## What to trust

Authenticate the SDK, its digest inventory, this checker and the compiler independently. Work on a static Linux filesystem with private directories and no concurrent writers. Review the two lockfiles, the compiler, build scripts and [dependency inventories](../../../rust/checks/README.md) before building. Rust compilation can run dependency code. Keep access to production data and credentials off both machines.

The SDK contains no third-party download cache. Use a source approved by the team. The full resolution includes 72 registry packages, including test and target-specific dependencies. The standalone starter selects 54. A review of these versions does not extend to another feature set, updated lockfile or unreviewed toolchain. Resolve notice and redistribution requirements before sharing dependencies. In particular, the reviewed `r-efi` and `rsqlite-vfs` archives lack a separate top-level license file.

## Prepare on a trusted worker

Start in `platform/rust` with a verified checkout and Python 3.11 or later. Select the actual Cargo and Rust binaries on PATH. If the approved cache is empty, first run both fetch commands in the [setup guide](../../../rust/checks/README.md). Preparation below is offline. Use a fresh destination on each attempt.

```sh
set -eu
umask 077
mirror="$(mktemp -d)"
cargo --version
cargo vendor --quiet --frozen --versioned-dirs --sync starter/Cargo.toml "$mirror/registry"
python3 -IBS ../scripts/sdk-rust/check_mirror.py "$mirror/registry"
python3 -IBS ../scripts/sdk-rust/test_mirror.py "$mirror/registry"
```

The [checker](../../../scripts/sdk-rust/check_mirror.py) reads the two lockfiles, checks all package directories, and hashes every regular file, including the Cargo checksum metadata. It performs no installations. Pass `--archives "$ARCHIVES"` to also compare all 72 original `.crate` files against the lockfiles. Supply the directory of files for the approved registry. The [controls](../../../scripts/sdk-rust/test_mirror.py) use a disposable copy and need about 70 MiB in the temporary directory.

If local policy permits, transfer only the checked `registry` directory with its hidden files to the isolated worker. Keep credentials, tool configuration, Cargo home and build products out. Arrange for read-only access to the source and registry during the build. If transfer is inappropriate, repeat preparation from an authorized on-site cache.

## Build with an empty Cargo home

Start a fresh shell in `platform/rust`. Point `mirror` at an absolute private directory containing the verified `registry` folder. Make it inaccessible to other writers. Use the isolated worker's installed toolchain, C compiler and linker. Run from a clean parent directory with no inherited Cargo configuration or compiler wrappers. Disable network access independently of Cargo.

```sh
set -eu
umask 077
python3 -IBS ../scripts/sdk-rust/check_mirror.py "$mirror/registry"
export CARGO_HOME="$mirror/cargo"
mkdir -m 700 "$CARGO_HOME"
cp ../scripts/sdk-rust/offline.toml "$CARGO_HOME/config.toml"
export CARGO_TARGET_DIR="$(mktemp -d)"
python3 -IBS checks/inventory.py
python3 -IBS checks/footprint.py
cargo test --frozen --manifest-path starter/Cargo.toml
cargo run --frozen --quiet --manifest-path starter/Cargo.toml -- verify \
  sha256:1bc297664a54d4d7cc593433764695e1d73afbaac304c9607e549db86158586a
cargo run --frozen -p admetos-sdk --example job-desk
cargo run --frozen -p field-notes-host
```

The [configuration](../../../scripts/sdk-rust/offline.toml) resolves `registry` relative to the parent of the new Cargo home. It applies to this shell's Cargo commands. Keep that home separate from an operator's normal configuration. Use a fresh shell to return to the previous environment. Run `bash checks/run.sh` in the isolated shell for the full workspace tests, lint and API comparison. Install the extra targets before isolation if using `--targets`.

## Identify the input and diagnose differences

The checker recognizes two exact materializations. `vendorLayout` identifies the layout used to produce the directory. Another compatible compiler can consume it. The digest is SHA-256 over byte-sorted records, each containing the file's lowercase SHA-256, two spaces, `./`, its relative path and one LF. There is a separate check on directory names.

| Cargo layout | Files | File bytes | Directory content digest |
|---|---:|---:|---|
| 1.101.0 | 3,776 | 50,441,768 | `bf100145b266d13b549b0242492369071567667042b2143e34a309e1e2ac3563` |
| 1.89.0 | 3,777 | 50,431,072 | `089f8344b5db63263bb3e92356b43ca50dc20737568981c24d09736c5c961ed9` |

All 3,704 shared package files matched the original checked archives. The two layouts differ in 72 Cargo-generated checksum documents and the presence of a single nested Git ignore file. Each full layout is checked separately. File modes, timestamps, compiler identity and build outputs are outside these content digests. The checker rejects links, nonregular files, extra directories, unreviewed files and changed lockfiles.

On refusal, preserve the observed inventory, confirm the source revision, registry and toolchain, then prepare a new directory. Never edit a lockfile or regenerate a trust pin merely to resolve a discrepancy. For a new Cargo layout, verify each downloaded archive against the approved lockfile, compare all directory entries with the original crate members, review omitted or generated files, and rerun the product and dependency checks before adding a versioned entry.
