# Recheck a Rust preview

Run these checks on a disposable Linux worker from the [Rust workspace](../README.md). Verify the source revision, toolchains, dependencies, fixtures and any external kits before running code. A checksum beside a file cannot identify its author. All local examples use synthetic identities. Never supply a production credential, private signing key, database or real record.

## 1. Prepare a trusted worker

Use Rust 1.89 or a current supported stable release with rustfmt, Clippy, the host standard library and a C toolchain for the optional SQLite host. Python 3.11 or newer is required for the inventory checks. The cross-language suite also requires Linux namespaces, bubblewrap, Node 22.24 or 24, npm and trusted local dependencies. No external identity provider, model or cloud account is needed.

Set a private target directory for both Cargo workspaces. Use different directories for different toolchains. Keep the target, registry and toolchain outside the packaged source. Start from a fresh documentation build when comparing interfaces.

```sh
set -eu
umask 077
export CARGO_TARGET_DIR="$(mktemp -d)"
cargo fetch --locked
cargo fetch --locked --manifest-path starter/Cargo.toml
export CARGO_NET_OFFLINE=true
bash ../scripts/sdk-rust/review.sh
```

The two fetch commands are the only connected steps in this example. Substitute a verified prepopulated cache or approved mirror on an isolated worker. The check uses frozen resolution, compares both dependency inventories and the public API inventory, runs workspace tests and all targets, compiles documentation with warnings denied, runs Clippy with warnings denied, builds the independent starter, runs the local examples and verifies Job Desk against an independent digest. It fails on the first failed command.

For a cross-build, install the `thumbv7em-none-eabihf`, `wasm32-unknown-unknown` and `aarch64-unknown-linux-gnu` standard library components for the selected toolchain first. Run `bash ../scripts/sdk-rust/review.sh --targets`. Geometry builds without the standard library on the first two targets. The last build compiles the backend library. No target runner is implied.

The platform wrapper calls [the native runner](run.sh), compares the 59 language entry points and v1 vectors, checks the [published dependency table](../../docs/sdk/rust/architecture-1.27.md) and compiles the [tutorial](../../docs/sdk/rust/first-read-1.27.md) in a temporary directory. The tutorial check uses symbolic links and builds trusted Rust source. It never runs shell blocks from Markdown. The native runner alone works from a standalone Rust tree.

To review a boundary change, inspect [the layer plan](../inventory/layers-1.27.json) and run these focused checks from the Rust workspace with `set -o pipefail`.

```sh
python3 -IBS checks/layers.py --self-test
python3 -IBS checks/layers.py --guide ../docs/sdk/rust/architecture-1.27.md
cargo run --quiet --frozen -p admetos-sdk --example assigned-read -- --observations |
  python3 -IBS checks/observations.py
```

The layer check builds the real modules with only their allowed prerequisites. The controls require disallowed imports to fail. Review [the 336 decisions](../inventory/reads-1.27.jsonl) alongside [the independent expectations](observations.py) and [the application](../sdk/examples/assigned-read.rs). Treat a change in reads, refusals, finalization or discarded guards as a behavior change even when public signatures are identical.

## 2. Review the API and supply chain

The API inventory is a readable review aid. It includes visible rustdoc declarations and inherent public signatures from the two libraries and starter. It is sensitive to rustdoc formatting. It omits automatic and blanket implementations, inferred behavior, wire semantics, private types and deployment configuration. A declaration match never substitutes for rebuilding callers. Run the following checks against a **fresh** output directory.

```sh
python3 -IBS checks/api.py --docs "$CARGO_TARGET_DIR/doc"
python3 -IBS checks/inventory.py
python3 -IBS checks/footprint.py
```

To use both Cargo target settings automatically, run `python3 -IBS checks/api.py --built` after the documentation build. If the starter used a separate target, add `--starter starter/target/doc` to the first command. To inspect differences without modifying the approved file, pass a new path through `--candidate` and compare it to [the current inventory](../inventory/api-1.27.json). The checker also compares retained declarations with [the 1.26 inventory](../inventory/api-1.26.json). Review removals, changed semantics, new authorities, rollback and downstream compatibility before updating any pin.

[The build profiles](../inventory/footprint-1.27.json) use Cargo's normal and build dependency trees for each reviewed package and target. The [comparison](footprint.py) joins features and edges by package. It checks for a single locked version per name. A host with other dependencies can enable extra features through unification. Repeat the check in that host. In particular, the SDK selects `base64` with `alloc` and `std`, omitting the optional `simd-unsafe` feature. This says nothing about unsafe code in the rest of the dependency graph. System libraries, optional development tools and deployment artifacts require independent review.

[The inventory program](inventory.py) recomputes both CycloneDX graphs from the full locked resolutions with development, optional and target-specific dependencies. [The offline version check](supply.py) uses independently obtained, verified local copies of the OSV crates.io ZIP and RustSec advisory database tarball.

```sh
python3 -IBS checks/supply.py "$OSV_ARCHIVE" "$RUSTSEC_ARCHIVE"
```

The latter covers this lockfile and the supported range forms in those datasets. New ranges need review. Cross-check the exact deployment feature graph, compiled native code, toolchains, container and platform libraries before release. A clean comparison has no bearing on unpublished issues. Archive the inputs by digest and record their dates.

## 3. Compare installed applications

Use one matching release line at a time. Set `KIT` to the absolute root of the expanded and authenticated TypeScript kit. Work in a fresh copy. Follow the kit's own instructions to build both projects if the kit layout changes.

```sh
(cd "$KIT" && node verify.mjs)
for app in job-desk field-notes; do
  (cd "$KIT/$app" &&
    npm ci --offline --ignore-scripts --no-audit --no-fund &&
    npm test)
done
cargo build --frozen --workspace --all-features --bins --examples
PROFILE="$CARGO_TARGET_DIR/debug"
python3 -IBS checks/scopes.py "$KIT"
python3 -IBS checks/kit.py "$KIT" "$PROFILE"
```

The all-features build enables **test-only drivers**. Never package its binaries in a product. Run the comparison in a private working directory. The drivers use fresh namespaces without external networking. They do not need live secrets or production configuration.

Run `node checks/registry.mjs` after building the matching platform packages to compare the [reserved application IDs](../sdk/src/status/reserved-apps.v1.json) used by the Rust compiler with the platform registry. The Job Desk tests reject each reserved ID and accept each valid distinct sibling. The installed-kit check repeats the registry comparison independently.

The [kit suite](kit.py) checks the raw Field Notes export, the canonical Job Desk contract, the test issuer clock, signed callers, layout and range interchange, demand reductions, local service requests, publication and stopped writer inventories. It checks input hashes again before printing a single JSON summary. Progress goes to standard error. The default example directory is `$PROFILE/examples`. Use `--examples` only when comparing a separately preserved build.

For the additional checks set `PLATFORM` to an absolute, prepared checkout's `platform/` folder. Use the pinned workspace package manager, matching frozen dependencies, built packages and the native SQLite module for the selected Node ABI. Set `VENV` to a clean Python virtual environment with the matching wheel and the kit's hashed gateway requirements installed. Use a standalone runtime accessible inside the sandbox. Run the prepared platform tests before the comparisons.

```sh
python3 -IBS checks/api.py --platform "$PLATFORM"
python3 -IBS checks/vectors.py --source "$PLATFORM/docs/sdk/v1/interop.json"
python3 -IBS checks/interfaces.py "$PLATFORM" "$KIT"
python3 -IBS checks/kit.py "$KIT" "$PROFILE" --platform "$PLATFORM"
python3 -IBS checks/services.py "$PLATFORM" "$KIT" "$VENV" "$PROFILE"
```

| Check | Question it answers |
|---|---|
| [Interface reader](interfaces.py) | Do the installed package paths, named exports, normalized declaration files and Python wheel agree with the matching platform's inventories? |
| [Scope reader](scopes.py) | Does the installed vocabulary still match the independent fixtures for the common profile? |
| [Discovery](discovery.py) | Does the Rust client agree with the host's discovery reference without calling a product? |
| [Resident host](resident.py) | Do the frame and HTTP paths agree about which calls can run and what a provider can see? |
| [Standard I/O](stdio.sh) | Can the two pinned client releases inspect, update and reopen a local record through the native host? |
| [Service suite](services.py) | Can the current Accounts, Events and Gateway fixtures authenticate both actors, verify removal, close a signed-out session and recover one journal across languages? |

The service suite runs an unchanged reference scenario before switching the writer. For an individual comparison use [Accounts](accounts.sh), [Events](events.py) and [Gateway](gateway.py). Their test substitutions are version-specific. Inspect fixture changes before refreshing hashes. Keep request and test traces private. For a missed deadline, preserve the failed phase and repeat under controlled CPU and storage conditions. Never widen a token lifetime or an approval to make a check pass.

## 4. Compare geometry and demand

Run the small fixtures first. Each census writes only synthetic data. Use a fresh private directory on a local disk. The workload example writes a 64 MiB little-endian table, two report streams and a small result file. This table belongs to the experiment. The streaming SDK does not require a population table.

```sh
cargo run --frozen --release -p admetos-geometry --example census
cargo run --frozen --release -p admetos-sdk --example workload-grid
OUT="$(mktemp -d)"
cargo run --frozen --release -p admetos-sdk --example workload-census -- "$OUT/small"
bash checks/field.sh "$KIT/field-notes" "$OUT/small" census
```

For the complete population use the following commands. Budget multiple CPU cores and time for all one billion names. Save the exact toolchain, host, file hashes, exit code and all rejected comparisons.

```sh
cargo run --frozen --release -p admetos-geometry --example census -- --billion
cargo run --frozen --release -p admetos-sdk --example workload-census -- "$OUT/full" --billion
bash checks/field.sh "$KIT/field-notes" "$OUT/full" census
```

The placement census compares v1 routes with independent retained counts. The TypeScript workload check recomputes demand over each supplied home, compares every canonical partition report and reduces the full window separately. The geometry and workload results measure deterministic decisions. They cannot estimate production capacity. See the [adoption record](../../docs/sdk/rust/adoption-1.26.md) for the measured boundary.
