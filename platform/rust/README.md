# Admetos SDK for Rust

**Internal preview 0.1.0-preview.1** · Architecture 1.26 · Rust 1.89 or newer · Edition 2024

Build a product backend, add a read to an existing service, or use the routing library by itself. Rust speaks the same application contracts as the [v1 platform](../docs/sdk/v1/README.md). TypeScript and Python callers reach it through the existing protocol. Neither runtime is required on the native request path.

| Start here | What you get |
|---|---|
| [Job Desk starter](starter/README.md) | An independent Cargo project with one host-selected read, signed caller verification, bounded admission and an explicit transaction boundary |
| [Field Notes](examples/field-notes/src/demo.rs) | A local SQLite example with two writers competing for a record, a conditional save, inspection, replay, restart, event delivery and access withdrawal in its tests |
| [Geometry](geometry/src/lib.rs) | A dependency-free `no_std` library with `alloc` for layout and range data |
| [SDK modules](sdk/src/lib.rs) | Authentication, authorization, routing, discovery, application contracts, MCP, receipts, webhooks, publication and recovery checks |

Use the preview for isolated evaluations. Both libraries forbid unsafe Rust in their own code. The SQLite sample includes native C through a development host. All local packages have publishing disabled. There is no hosted service, preconfigured trust, automatic listing or permission to expose an application.

## Run locally

Use a verified checkout. The main workspace also needs a C compiler and linker for the bundled SQLite example. The independent starter has its own lockfile and requires no SQLite. Populate Cargo's cache from your approved source with `cargo fetch --locked` and `cargo fetch --locked --manifest-path starter/Cargo.toml` if necessary. The following checks work offline.

```sh
cargo test --workspace --all-features --frozen
cargo test --frozen -p admetos-sdk --example job-desk
cargo test --frozen --manifest-path starter/Cargo.toml
cargo run --frozen -p admetos-sdk --example job-desk
cargo run --frozen -p field-notes-host
cargo doc --workspace --no-deps --frozen
```

The examples generate local, ephemeral test keys. They use synthetic workspaces and never ask for Accounts credentials. Job Desk checks a direct person, an agent before and after enrollment and a withdrawal. Field Notes commits two versions and checks that retries, reopened state and a new installation respect the original authority. Inspect the generated API reference at `target/doc/admetos_sdk/index.html`.

## Integrate a crate

From an application next to `sdk/` and `geometry/`, add the desired path dependencies. A service that uses `admetos-sdk` already has access to `admetos_sdk::geometry`. Keep this tree at a reviewed revision. An exact package version alone cannot pin a mutable checkout.

```toml
[dependencies]
admetos-sdk = { path = "../sdk", version = "=0.1.0-preview.1" }
admetos-geometry = { path = "../geometry", version = "=0.1.0-preview.1" }
```

Compute the full key once. Start with one cell. A split changes placement without changing identity.

```rust
use admetos_geometry::{Address, Cell, Geometry};

fn main() -> Result<(), admetos_geometry::Error> {
    let key = Address::new("org_example1", "urn:admetos:demo:profile:0")?;
    let one = Geometry::default();
    let two = one.split(Cell::ROOT)?;
    assert_eq!(key.home().to_string(), "v1/735204");
    assert_eq!(one.route(key).cell(), Cell::ROOT);
    assert_eq!(two.route(key).cell().to_string(), "0");
    assert_eq!(two.route(key).address(), key);
    Ok(())
}
```

A home has 24 bits. Many records share it. Keep the exact workspace and URN in storage, authorization, concurrency decisions and every owner change. A placement change cannot move ownership by itself.

## Choose a connection

- **New application.** Use [Job Desk](starter/src/lib.rs). Propose the public declaration, check it against the platform, pin the reviewed digest and implement the store. Use the transaction example in [the tests](sdk/examples/job/checks.rs).
- **Existing application.** Pass the public result of the existing checked declaration to [the build-time exporter](bridge/export.mjs). Compare the manifest, descriptors and handlers with [the local bindings](sdk/tests/support/contract.rs). Keep the expected digest outside the request. Leave unsupported tools at their current owner.
- **Agent.** Enroll an agent separately through Govern and the product. The trusted host selects the workspace, record and operation. The product verifies the exact access token and current permission. Return only the reviewed output. Keep the model away from credentials, raw policy data and private retry state.
- **Gateway discovery.** The [native client](sdk/src/discovery.rs) compares bounded search and description responses through a host-supplied transport. A discovery match gives no access. Continue to use an authorized host for execution and approval.

## Read the design and limits

1. [Decision 0081](../docs/adr/0081-native-application-sdk.md) explains the language boundary and the roll-out decision.
2. [Architecture 1.26](../docs/sdk/rust/architecture-1.26.md) records the wire contracts, key geometry and failure semantics.
3. [Adoption evidence](../docs/sdk/rust/adoption-1.26.md) separates working paths, partial compatibility and the remaining work.
4. [Operating the preview](../docs/sdk/rust/operations-1.26.md) covers trust, installation, recovery, limits and release conditions.
5. [Verification](checks/README.md) lists the independent checks, fixtures, Cargo commands and optional platform tests.

Inventory both lockfiles with `python3 -IBS checks/inventory.py` on Python 3.11 or newer. The [workspace](inventory/sdk.cdx.json) and [starter](inventory/starter.cdx.json) bills of materials cover conditional and development dependencies. Recheck the actual resolved graph, native libraries, transport, storage and administration of a production deployment separately.
