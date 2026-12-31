# First read · From a local job to your product

**Architecture 1.27 · Rust 1.89+ · Internal preview 0.1.0-preview.2**

[Starter](../../../rust/starter/README.md) · [Architecture](architecture-1.27.md) · [Upgrade](migration-1.27.md) · [Capacity](capacity-1.27.md)

Start with an existing job in a synthetic workspace. Read it from Rust, read it through an enrolled agent and remove access to both. Then make a separate person-only product. Nothing in this exercise opens a socket, needs production credentials or registers a product.

## 1. Run a complete read

Use a verified checkout or source kit with a populated Cargo cache. Start at its root. A full checkout uses the same paths. Keep local SDK dependencies pinned to reviewed source and use a fresh target directory.

```sh
set -eu
umask 077
export CARGO_TARGET_DIR="$(mktemp -d)"
cd platform/rust
cargo run --frozen --quiet -p admetos-sdk --example assigned-read
cargo test --frozen -p admetos-sdk --example assigned-read
```

The executable should print this line.

```text
Rust and MCP returned the same job. Withdrawal closed both paths. All slots released.
```

Open [the runnable example](../../../rust/sdk/examples/assigned-read.rs) at `demonstrate`. It pins a known fixture, verifies the person and agent separately during simulated provisioning and shares the same verifier view with the owner. Both calls read version 14. After withdrawal, two more calls are denied. The store sees four transactions, two successful finishes, two discarded guards and only two loads.

For an independent comparison, run the following from the same directory.

```sh
cargo run --frozen --quiet -p admetos-sdk --example assigned-read -- --observations |
  python3 -IBS checks/observations.py
```

Expect **336 synthetic status decisions**. The [case generator](../../../rust/sdk/examples/job/observations.rs) runs the real starter under both transports. The [reference](../../../rust/checks/observations.py) derives the outcomes separately. Each result includes the numbers of transactions opened, records looked up, guards finalized and unfinished guards discarded. It includes no credential, row or user identifier.

## 2. Bind an existing host

The following functions compile together against the independent starter. The first configures one process budget. The second returns just the version of an assigned job. Supply your own limits after measuring the owner.

```rust
//! Host integration for one assigned, unkeyed status read.
use admetos_job_desk::Backend;
use admetos_sdk::{
    admission::{Gate, Hold, Limits},
    auth::{Refused, Verifier},
    geometry::{Address, Geometry},
    status::{ReadError, Store},
};

/// Create once per process. Choose limits for the actual owner.
pub fn shared_gate() -> Result<Gate, Hold> {
    Gate::with_limits(
        Limits {
            total: 16,
            per_workspace: 8,
            per_cell: 4,
            per_record: Some(2),
        },
        Geometry::default(),
    )
}

/// Return a verified record version or an authorized absence.
/// Refusal, overload and uncertain completion stay distinct.
pub fn assigned_version(
    backend: &Backend,
    verifier: &Verifier,
    credential: &str,
    assignment: Address<'_>,
    clock: impl Fn() -> Result<u64, Refused>,
    store: &mut impl Store,
) -> Result<Option<u64>, ReadError> {
    let service = backend.bind(verifier)?;
    let answer = service.read(credential, assignment, clock, store)?;
    Ok(answer.map(|record| record.version()))
}
```

Create the gate once. Pass it to `Backend::open` with the independently approved digest and fixed protocol profile. Configure a verifier with `backend.resource()` and the issuer's authenticated public keys. A worker can keep one bound service for the lifetime of that verifier view.

| Input | Trusted source | Check before use |
|---|---|---|
| Credential | Original bounded access token from your transport | Never log it or accept a caller-supplied user ID in its place |
| Assignment | Product-selected workspace and full job URN | Determine it independently of any tool argument |
| Clock | Host clock in Unix milliseconds | Return `Refused` on deadline, cancellation or uncertainty |
| Store | Cheap handle for the authoritative owner | Open a transaction only inside `Store::begin` after admission |
| Enrollment | Previous product sign-in or explicit agent approval | Read the current record under the same guard as the data |
| Key view | Same verifier object used by the service | Check durable retirement and current revocations inside the guard |

For HTTP, pass the original bounded POST to `service.respond`. Preserve duplicate headers, validate the HTTPS host and forward every response header. A 200 response can carry a tool error. The [response guide](migration-1.27.md#respond-to-failures) explains how to handle it.

The native read carries no private attempt key. A product that requires one must refuse an unkeyed call inside `Source::attempt`. Keep the pre-approved attempt on its existing MCP route. Never retry through a second transport to bypass a refusal.

## 3. Create Queue Watch

Start from the parent of a source directory named `preview`. For a full checkout use its name in both path references. This is a separate Cargo workspace. Keep the example package name and binary name for the exercise so that its pre-reviewed lockfile remains usable.

```sh
set -eu
umask 077
test ! -e queue-watch
cp -R preview/platform/rust/starter queue-watch
cd queue-watch
export CARGO_TARGET_DIR="$(mktemp -d)"
```

Replace the SDK dependency line in `Cargo.toml` with the following entry under `[dependencies]`.

```toml
admetos-sdk = { version = "=0.1.0-preview.2", path = "../preview/platform/rust/sdk" }
```

Replace only `pub const PRODUCT` in [src/lib.rs](../../../rust/starter/src/lib.rs). Queue Watch has a different origin, record kind, set of states and digest. It does not offer an agent grant.

```rust
pub const PRODUCT: Definition<'static> = Definition {
    id: "queue-watch",
    name: "Queue Watch",
    origin: "https://queue.example.org",
    description: "Look up the state of a queued task.",
    kind: "task",
    collection: "tasks",
    tool_description: "Read the state and version of one task by its exact URN.",
    states: &["ready", "working", "done"],
    agents: false,
};
```

Check the generated proposal and require the original digest to fail.

```sh
cargo fmt --all --check
cargo run --frozen --quiet -- contract > review.json
cargo run --frozen --quiet -- digest
if cargo run --frozen --quiet -- verify \
  sha256:1bc297664a54d4d7cc593433764695e1d73afbaac304c9607e549db86158586a
then
  echo "Unexpected acceptance of the original Job Desk contract" >&2
  exit 1
fi
```

Read `review.json`. Check the origin, lifecycle subscriptions, scopes, required URN, closed output schema and allowed states. Check the absence of agent scopes and the handler's false agent setting. The fixture for this exact proposal is 2,609 canonical UTF-8 bytes with no trailing newline.

```sh
cargo run --frozen --quiet -- verify \
  sha256:42a1a31cae52eeac5a3adff275f8b7bc4cf54a5cfdf65f3ba989c693ce9c7633
```

Update only the `SAMPLE` constant in [tests/proposal.rs](../../../rust/starter/tests/proposal.rs) to this independently checked Queue Watch digest, including the `sha256:` prefix. Keep the negative tests.

```sh
cargo test --frozen
cargo clippy --all-targets --frozen -- -D warnings
cmp Cargo.lock ../preview/platform/rust/starter/Cargo.lock
```

The [tutorial check](../../../scripts/sdk-rust/tutorial.py) repeats the source edits in a disposable directory and compiles the host functions. It ignores shell snippets in Markdown. Never trust a generated digest as its own approval.

## 4. Compare an installed TypeScript peer

This step is optional for a native product. Use one authenticated TypeScript kit with Field Notes installed from its matching lockfile. Work in a fresh copy. Set `KIT` to its absolute root and `PLATFORM` to the absolute path of `preview/platform`. Run these commands from `queue-watch` with Node 22.24 or 24.22.

```sh
cp "$PLATFORM/rust/bridge/export.mjs" "$KIT/field-notes/export.mjs"
cp "$PLATFORM/scripts/sdk-rust/compare_queue.mjs" "$KIT/field-notes/compare_queue.mjs"
node "$KIT/field-notes/compare_queue.mjs" > peer.json
cmp review.json peer.json
```

The [independent TypeScript fixture](../../../scripts/sdk-rust/compare_queue.mjs) uses the installed application and contract packages. Compare canonical bytes. A display-formatted export has a different digest.

## 5. Decide what can leave the lab

A successful exercise proves how the local pieces connect. Your product still owns issuer trust, enrollment, grant removal, persistence, cancellation, rate limits and recovery. Start with a shadow comparison of decisions for one synthetic record. Use the [pilot checklist](migration-1.27.md) before enabling any real read.
