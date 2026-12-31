# 0081 A native Rust SDK for application servers

**Proposed 29 December 2026** · Application SDK architecture 1.26 · Rust 0.1.0-preview.1

[Decision history](0079-application-sdk.md) · [Authority across upgrades](0080-gateway-approval-continuity.md) · [Native SDK](../../rust/README.md)

## Decision

Adopt Rust for new backend components where resource ceilings, durable state or stable routing dominate. Start with a single record read and a shadow routing comparison. Keep TypeScript as the existing application and protocol reference. Keep Python and TypeScript agents on their current host APIs. A team can start a new service in Rust or compile an existing checked declaration and bind it to explicit Rust handlers. Neither path requires a JavaScript runtime to serve records.

The language boundary is the protocol. Applications retain their current Accounts identity, product policy, MCP names, JSON contracts, event subscriptions and storage keys. The Rust crates run in process. They require no central routing service, shared process memory, new token issuer, foreign function calls or privileged agent connection.

## Why this boundary

A service that hashes a different key can send a retry to another writer. A tool that advertises a read while performing a broader action changes the meaning of an approval. And a familiar username after reinstall is insufficient to justify access to the old installation. Agreement across all three boundaries matters more than which language owns a particular service.

The deployment options are deliberately separate.

| Option | Suitable for | Cost or constraint |
|---|---|---|
| A small placement crate | Existing native code, workers, admission and offline planning | Callers still need authoritative writer state, authentication and budgets |
| A native product backend | Typed reads, authenticated record updates, durable outbox | Needs product-owned storage, controls, transport and recovery |
| Another runtime calling the Rust binary per action | Offline comparison and isolated demonstrations | Process startup, serialization, crash handling and a second credential boundary make this a poor default for serving |
| A shared rewrite of the gateway and every SDK | Revisit only if system measurements warrant it | Couples rollouts and duplicates approval, enrollment and recovery semantics at once |

No decision here assumes that an AI model, a browser or a Cloudflare Worker must run Rust. The security argument depends on typed boundaries, checks at the point of use, compatible protocol tests and maintained dependencies. Memory safety alone cannot validate an account, an approval or an installation.

## Contract and authority

1. Keep the checked public manifest, full descriptors and local handler declarations together in contract version 1. Use the platform checks before registration. Review bytes and the expected digest separately from untrusted requests. A product can keep using its existing generator. The Rust status declaration generates the same logical Job Desk contract with canonical key ordering.
2. Use [geometry v1](../../rust/geometry/src/lib.rs). A home is a 24-bit hint. Pair the exact workspace with the exact record URN. Keep the full key through routing, admission, replay, comparison, movement and deletion.
3. Verify the caller, audience, scope, installation generation, product grant, current enrollment and application policy. Enroll only at an independently authorized step. Require a fresh credential binding on a session or grant change. Never infer a session from the user id. In this preview a direct person needs session and originating app claims. A gateway-exchanged person lacking them cannot satisfy that stricter path.
4. Keep approvals and delegated effects at the existing gateway and Govern boundary. Limit native product bindings to declared local record reads and reversible writes. An agent needs its own explicit permission and current enrollment. Protect the host-selected record and private operation key. Keep product text out of host instructions.
5. Preserve one transactional writer. Serialize every protected read, replay and mutation with live controls. Commit the record, receipt and event together. Reconcile an uncertain write against the original operation. Keep one event identity across retries. The receiver must tolerate duplicate deliveries.
6. Pin a protocol family before the first frame. Require the modern mirrors for the per-request HTTP profile. Preserve exact metadata or refuse the operation. A discovery result can be cached. Use it for comparison only.

## Rollout and reversal

Start with paired synthetic requests. Compare the entire record key, owner revision, selected product policy and exact reply shape. Run shadow calculations without performing a second read or write. Protect private identifiers in any retained trace. Investigate differing decisions. Do not merge grants to make the paths agree.

Then enable one low-risk read in a controlled workspace. Keep the authoritative owner and one rollback route. Approve a writer separately after testing actual removal, restart, key rotation, a lost reply, ownership change and redelivery. Drain in-flight requests and reconcile old receipts before moving any writer. If ownership or format compatibility is unclear, hold both sides for recovery. Rolling back a binary cannot roll back a committed event, grant revision or retired key.

## Release conditions

The preview is internal. Version 1.26 supplements the application SDK 1.25 review. It does not advance the TypeScript package versions or change a wire revision. A subsequent release must retain test vectors, the prior digest inventory, build provenance, supply review, migration and recovery examples, and evidence from the actual products in scope. Public distribution needs licensing and publication approval. Production readiness additionally needs independent security review, actual service transport and persistence checks, and representative traffic and failure measurements.

See the [native architecture record](../sdk/rust/architecture-1.26.md) for the boundary inventory, [adoption notes](../sdk/rust/adoption-1.26.md) for migration evidence and [operations](../sdk/rust/operations-1.26.md) for deployment gates.
