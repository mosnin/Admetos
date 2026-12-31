# Admetos for Rust

**Internal preview @RELEASE@ · Architecture @REVISION@ · @LINE@ reference**

[Start with an assigned read](platform/docs/sdk/rust/first-read-1.27.md) · [Guide](platform/docs/sdk/rust/README.md) · [Upgrade](platform/docs/sdk/rust/migration-1.27.md) · [Architecture](platform/docs/sdk/rust/architecture-1.27.md)

This source kit contains the native SDK, geometry library, standalone starter, two application examples, checks and selected reference documents. Match it to the **@LINE@** release of `@admetos/sdk` **@TYPESCRIPT@**. Keep that release’s scope registry and fixtures together. A Rust-only exercise needs neither Node nor Python on the service request path.

## Try a read

Authenticate the archive and source revision independently before extracting into a clean private directory. The enclosed file list detects changed contents after extraction. Its origin is the same as the archive. See [SOURCE.json](SOURCE.json) for the release inputs.

Use a trusted Linux worker, Rust 1.89 or newer and a C compiler and linker for the workspace examples. From the extracted root, with a verified Cargo cache, run the following.

```sh
set -eu
umask 077
sha256sum --quiet --strict -c SHA256SUMS
export CARGO_TARGET_DIR="$(mktemp -d)"
export CARGO_NET_OFFLINE=true
cd platform/rust
cargo run --quiet --frozen -p admetos-sdk --example assigned-read
cargo test --frozen --manifest-path starter/Cargo.toml
```

The demonstration signs local test identities, reads an assigned job, withdraws access and checks that both callers lose access. Keep live credentials, keys and product data off this worker. See [offline setup](platform/docs/sdk/rust/offline-1.27.md) for a worker with no Cargo cache.

## Review a change

From `platform/rust` run `bash ../scripts/sdk-rust/review.sh` with Python 3.11 or newer, rustfmt and Clippy installed. The checks include both locks, public declarations, documented layer boundaries, observed read decisions and the Queue Watch tutorial. Use [the verification guide](platform/rust/checks/README.md) for optional cross-builds and tests against separately installed applications. The full platform, dependency caches, binaries and the separate TypeScript and Python kit are outside this archive.

This is an evaluation package. It does not enroll a user, publish a crate, grant authority or deploy a service. Check [the release conditions](platform/docs/sdk/rust/migration-1.27.md) with the owner of the actual product before any pilot.
