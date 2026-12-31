# Job Desk in Rust

**Preview 0.1.0-preview.2** · [First read](../../docs/sdk/rust/first-read-1.27.md) · [Architecture](../../docs/sdk/rust/architecture-1.27.md) · [Pilot checklist](../../docs/sdk/rust/migration-1.27.md)

This is a small service library and an offline contract tool. It gives a person or an explicitly enrolled agent one read of one assigned job. Only the job URN, its public state and its version can leave the service. This sample has no private signing key, embedded grant, network listener or default database.

## Try the contract tool

Use Rust 1.89 or newer with edition 2024. Keep the SDK source tree at the pinned revision. This project owns its Cargo workspace and lockfile. Its only direct dependency is the local `admetos-sdk` crate.

Run these commands here with the locked dependencies available. For a connected development workstation, a reviewed `cargo fetch --locked` can populate Cargo's cache first.

```sh
cargo test --frozen
cargo run --quiet --frozen -- contract > job-desk.contract.json
cargo run --quiet --frozen -- digest
cargo run --quiet --frozen -- verify sha256:1bc297664a54d4d7cc593433764695e1d73afbaac304c9607e549db86158586a
```

The last command checks the unchanged example against the reference fixture. The output of `contract` is the canonical UTF-8 byte sequence, with no final newline. The printed digest identifies those exact bytes. Never feed a proposed digest directly back into service startup. Keep approval and promotion separate from the build.

To run the complete offline person and agent exercise, change to the parent directory and run `cargo run --frozen -p admetos-sdk --example assigned-read`. That exercise uses a separate local issuer and in-memory store. Neither is linked to this application.

## Make a product

1. Copy this directory to a new project. Update the SDK path in `Cargo.toml` to the reviewed SDK checkout. Keep the exact version requirement. Commit the lockfile. Run the checks in a clean directory without unrelated parent Cargo configuration.
2. Edit `PRODUCT` in [src/lib.rs](src/lib.rs). Choose an unused application id, an HTTPS origin that you own, a job kind, a collection name, a short description and a bounded list of public states. Set `agents` to false if no agent should have access. A true value makes a review possible. Each agent still needs explicit enrollment.
3. Check the complete contract and registered endpoints with the platform. Confirm the exact origin, approval policy, read scope, caller views, subscriptions and output fields. Example domains, account data and pins have no production authority. Publish the checked digest through authenticated release configuration. Replace the sample expectation in [tests/proposal.rs](tests/proposal.rs) after review.
4. Implement a product store. See [the store and transaction contracts](../sdk/src/status/owner.rs) and [the offline transaction tests](../sdk/examples/job/checks.rs). A store opens a serializable guard for the exact record and reads the live installation, independent enrollment, identity, signing key status and product policy. The read and the final checks run under that guard. Keep the deadline active through finalization. Roll back unfinished work on drop.
5. Exercise the complete lifecycle in an isolated workspace. Test a second workspace, session and agent. Remove the installation, repeat the notice, reconnect, install again and delay one old notice. Verify that a fresh grant never revives old authority. Check that native access follows its own policy. Review every retained field and signal independently.

## Connect the host

Open one `Backend` with the checked digest, an admission gate shared across requests and a fixed protocol family. Configure an Accounts verifier with `backend.resource()` and trusted keys. Keep the same verifier view available to the product transaction. Persist key retirement history and prevent restoration of older snapshots.

The host supplies the HTTPS authority, original path and header lines, bounded request body, trusted clock, cancellation, independent selection of the full workspace and job key, and a store handle. Use `Backend::bind` to create a checked service and `Service::respond` for one original MCP request. `Backend::respond` remains available for a single call. Expensive storage work starts in `Store::begin`. The SDK checks the caller and the selected record before that call. The store still has to check authority under lock. A different workspace with the same job name is a different record.

For a Rust worker use `Service::read`. Supply the compact access token without the HTTP scheme, the assigned record, clock and store. This entry point is unkeyed. Refuse it in `Source::attempt` when the job requires a private attempt key. Use the MCP path for an authorized keyed attempt. Never downgrade a keyed operation after a refusal.

Only `/mcp` is covered by the binding. Provide and verify login, callback, revocation, event delivery, deletion and job links separately before registration. Do not let a model or request pick the issuer, endpoint, profile or private selection. Keep private operation keys at the host. Use the private attempt check for a host-bound agent read.

Copy the response status, headers and exact bytes to the same authenticated caller. Send a fixed, empty failure if the host cannot initialize the service or loses control of the request. Do not log tokens, inputs or response bodies. Preserve uncertainty across retries. The endpoint can refuse a tool even within a successful HTTP exchange.

See the [operations checklist](../../docs/sdk/rust/operations-1.26.md) and [adoption evidence](../../docs/sdk/rust/adoption-1.26.md) before enabling traffic.
