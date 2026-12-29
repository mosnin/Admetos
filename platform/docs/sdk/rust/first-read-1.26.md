# Start a native backend · 1.26

**Queue Watch · one read · local application tutorial**

[Starter](../../../rust/starter/README.md) · [Architecture](architecture-1.26.md) · [Operations](operations-1.26.md) · [Offline builds](offline-1.26.md) · [Language boundaries](interfaces-1.26.md)

Create a separate Cargo project from Job Desk, change its public contract and check the result against an independent client. A caller can request the state and version of one assigned task. This first version has no agent access.

The CLI emits a proposal and checks its identity. It opens no socket, issues no credentials and performs no registration. A host still has to bind an approved application to the product's existing authorization and storage.

## 1. Copy the starter

Verify and unpack the Rust preview to a directory named `preview`. Work in its parent on a trusted Linux machine. Use Rust 1.89 or newer, an approved compiler, a linker and a [populated offline cache](offline-1.26.md). A full checkout also works as `preview`. The commands assume a fresh private directory with no parent Cargo configuration.

```sh
set -eu
umask 077
test ! -e queue-watch
cp -R preview/platform/rust/starter queue-watch
cd queue-watch
export CARGO_TARGET_DIR="$(mktemp -d)"
```

In `Cargo.toml`, set the dependency path to the separate SDK. Keep the example package and binary names for this exercise so that the starter's reviewed `Cargo.lock` remains unchanged.

```toml
[dependencies]
admetos-sdk = { version = "=0.1.0-preview.1", path = "../preview/platform/rust/sdk" }
```

## 2. Define the product

Replace only `pub const PRODUCT` in [src/lib.rs](../../../rust/starter/src/lib.rs).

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

The contract proposes the `status` read, a required `urn`, a closed output with three fields, the lifecycle subscriptions, a callback and endpoints below the example origin. The object key has the form `urn:admetos:queue-watch:task:42`. The product also needs the exact workspace. A record name or URL alone cannot authorize a read.

## 3. Inspect before accepting

```sh
cargo fmt --all --check
cargo run --frozen --quiet -- contract > review.json
cargo run --frozen --quiet -- digest
```

Read the complete `review.json`. Confirm the origin, app id, requested scopes, declared subscriptions and response fields. Confirm the absence of an agent declaration and the handler's `agents: false` binding. A change to any of these values changes what the team must review.

The old Job Desk contract must be refused. This command is expected to exit unsuccessfully.

```sh
if cargo run --frozen --quiet -- verify \
  sha256:1bc297664a54d4d7cc593433764695e1d73afbaac304c9607e549db86158586a
then
  echo "Unexpected acceptance of the original Job Desk contract" >&2
  exit 1
fi
```

For this exact Queue Watch example the independent fixture is 2,609 canonical UTF-8 bytes without a trailing newline. Its digest is public test data. Use a separate, authenticated release decision for your product. Never let startup take its expected value from the proposal it is about to check.

```sh
cargo run --frozen --quiet -- verify \
  sha256:42a1a31cae52eeac5a3adff275f8b7bc4cf54a5cfdf65f3ba989c693ce9c7633
```

After that succeeds, update only the `SAMPLE` constant in [tests/proposal.rs](../../../rust/starter/tests/proposal.rs) to the reviewed Queue Watch digest, including the `sha256:` prefix. Keep the negative tests.

```sh
cargo test --frozen
cargo clippy --all-targets --frozen -- -D warnings
cmp Cargo.lock ../preview/platform/rust/starter/Cargo.lock
```

## 4. Compare the independent declaration

This step is optional for an application written entirely in Rust. Run it in an isolated build environment. Set `KIT` to a trusted disposable TypeScript kit with the matching Field Notes dependencies already installed from its frozen inventory. Set `PLATFORM` to the absolute path of `preview/platform`. Start in `queue-watch`. Use Node 22.24 or 24.22.

```sh
cp "$PLATFORM/rust/bridge/export.mjs" "$KIT/field-notes/export.mjs"
cp "$PLATFORM/scripts/sdk-rust/compare_queue.mjs" "$KIT/field-notes/compare_queue.mjs"
node "$KIT/field-notes/compare_queue.mjs" > peer.json
cmp review.json peer.json
```

The [client fixture](../../../scripts/sdk-rust/compare_queue.mjs) constructs the declaration via `defineApp`, checks the manifest and both agent settings, then canonicalizes it using the existing contracts package. Compare like encodings. The default bridge export has display formatting. Its raw file digest is different from that of the canonical representation.

## 5. Connect one host

The public function to study is [Backend::respond](../../../rust/starter/src/lib.rs). Keep the budget and key state across requests. Give the product a transaction boundary that covers current permission, the read, the selected output and finalization. The [worked store example](../../../rust/sdk/examples/job/checks.rs) exercises refusal and rollback without a real database.

| Host input | Where it comes from |
|---|---|
| Expected contract and protocol profile | Reviewed release configuration |
| Request and headers | Trusted, bounded HTTP adapter that preserves duplicates for checking |
| Full assigned address | Product's authorized job selection, independent of supplied tool arguments |
| Verifier and current identity | Trusted Accounts issuer and key history, including retirement |
| Clock and deadline | Host clock that fails closed on uncertainty, cancellation or expiry |
| Store | One authoritative transaction with live access to the product's policies and data |

For the original starter's working person and agent flow, run `cargo run --frozen -p admetos-sdk --example job-desk` from `preview/platform/rust`. Queue Watch remains person-only. Enabling an agent is a separate contract change. Require an explicit enrollment, a current grant and the same exact target check at the owner. Follow [the deployment gates](operations-1.26.md) before considering a live connection.
