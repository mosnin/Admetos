# Language boundaries · Architecture 1.26

One product can use several SDKs. Use this crosswalk to decide which component owns an operation. The entries refer to the v1 [published TypeScript declarations](../v1/api.json) and [Python API](../v1/python-api.json). Each row covers one import path. Root exports include names available through other paths. Counts cannot establish functional parity.

| Status | What to do |
|---|---|
| Native | Start at the linked Rust module for the specific operation in the last column. Its accepted profile can be smaller than the TypeScript interface. |
| Peer | Keep the existing caller or service. Use the linked comparison to test the interaction with Rust. |
| Host | Supply this outside the preview crates and verify it as part of deploying the service. |
| Existing | Leave this capability with the current implementation. The Rust preview does not implement it. |

The Rust libraries require explicit trust, current product decisions, budgets and storage. A link to a crate, example or comparison never means permission to take over a service. The SDK has no generic facility to dispatch every existing tool.

## Application package

Import the root as `@admetos/sdk` and the other entries as subpaths of that package.

| Path | Status | Starting point | Scope and limit |
|---|---|---|---|
| `.` | Existing | [Module index](../../../rust/sdk/src/lib.rs) | Use explicit Rust modules. No drop-in JavaScript replacement. |
| `agent` | Peer | [Agent comparison](../../../rust/checks/resident.py) | Typed and model reads reach a native owner. Keep delegated turns, approvals and retries in the host. |
| `agents` | Existing | Govern | Keep enrollment and resident administration outside the product endpoint. |
| `alarms` | Host | [Publication](../../../rust/sdk/src/delivery.rs) | Schedule recovery and expiry in a durable host. The library controls decisions when invoked. |
| `app` | Native | [Job Desk](../../../rust/sdk/src/status.rs) | Declare and bind a reviewed record read. No arbitrary handler generation. |
| `archive` | Existing | Export owner | Keep portable export, retention and restoration with the original owner. |
| `attachments` | Existing | Blob owner | Preserve current admission, scanning, retention and sharing. |
| `auth` | Native | [Verification](../../../rust/sdk/src/auth.rs) | Check signed person and agent tokens, key retirement and logout. No general OAuth client or issuer. |
| `capacity` | Native | [Window analysis](../../../rust/sdk/src/workload.rs) | Review a bounded record workload. Separate from the full host capacity survey. |
| `cards` | Existing | Checkout owner | No payment or checkout authority. |
| `connections` | Existing | Connection service | Keep provider tokens and refresh state there. |
| `consumers` | Existing | Consumer owner | No native pull registry, worker, subscription lease or cursor store. |
| `discovery` | Native | [Search client](../../../rust/sdk/src/discovery.rs) | Match a bounded installed application, search and description. Execution stays separate. |
| `events` | Peer | [Integration test](../../../rust/checks/gateway.py) | The Rust publication workflow cooperates with Accounts and Events. A host supplies the actual transport. |
| `fleet` | Existing | Control plane | Split advice cannot authorize a fleet transition or a gate change. |
| `gateway` | Peer | [Mixed-language fixture](../../../rust/checks/gateway.py) | Existing Python and TypeScript clients use Gateway to reach Rust. Gateway retains approval custody. |
| `geometry` | Native | [Placement library](../../../rust/geometry/src/lib.rs) | Match addresses, v1 homes, layout revisions and cell routes. Check admission separately. |
| `graph` | Existing | Graph service | No cross-product workspace graph query engine. |
| `headers` | Native | [HTTP adapter](../../../rust/sdk/src/mcp/http.rs) | Check raw MCP headers and emit a narrow response policy. The edge owns general browser protections. |
| `http` | Host | [Service adapter](../../../rust/sdk/src/mcp/http.rs) | Supply a hardened server and outbound client. The adapter handles bounded MCP frames. |
| `inbox` | Host | [Receiver](../../../rust/sdk/src/webhooks.rs) | Validate the signed notice. Persist deduplication, ordering and effects in the owner. |
| `layouts` | Native | [Workload survey](../../../rust/sdk/src/workload.rs) | Compare a partitioned demand window and produce a proposal. No journal deployment or automatic activation. |
| `lifecycle` | Native | [Enrollment](../../../rust/sdk/src/installation.rs) | Honor live installation changes and compare grant history. The owner maintains authoritative positions and revocations. |
| `logs` | Host | Operations | Use a trusted, redacting sink with bounded retention. |
| `manifest` | Native | [Catalog](../../../rust/sdk/src/catalog.rs) | Pin a checked declaration and review its supported subset. Keep full platform validation and registration. |
| `mcp` | Native | [MCP](../../../rust/sdk/src/mcp.rs) | Serve the supported JSON tool profile with independent HTTP checks. No arbitrary protocol extensions. |
| `messaging` | Existing | Messaging service | No message transport or recipient resolver. |
| `meter` | Existing | Billing owner | Capacity estimates cannot authorize charges. |
| `metrics` | Host | [Admission](../../../rust/sdk/src/admission.rs) | Export low-cardinality counters with explicit limits. The crate has no metrics server. |
| `objects` | Native | [Address](../../../rust/geometry/src/address.rs) | Validate a workspace and canonical record URN. No link or object resolver. |
| `outbox` | Native | [Delivery state](../../../rust/sdk/src/delivery/state.rs) | Advance publication attempts. Commit the queue and recovered claims in product storage. |
| `owners` | Native | [Writer check](../../../rust/sdk/src/owners/mod.rs) | Recover a stopped inventory and verify the selected writer. The product must fence it atomically. |
| `range-pages` | Existing | Index owner | No replacement for persistent page addressing or page recovery. |
| `ranges` | Native | [Range directory](../../../rust/geometry/src/ranges.rs) | Route half-open ranges with collision handling. The owner supplies bounds and growth policy. |
| `ratelimit` | Host | [Admission](../../../rust/sdk/src/admission.rs) | Combine local reservations with a separate edge and fleet budget. |
| `reads` | Existing | Read planner | Use individual authorized reads in Rust. Keep batching at the current owner. |
| `realtime` | Existing | Realtime provider | Retain channel grants, browser feeds and message fanout. |
| `records` | Native | [Receipts](../../../rust/sdk/src/records.rs) | Verify strong revisions, operations and expected commits. Storage remains a product transaction. |
| `safety` | Existing | Event policy | Keep loop prevention, derivation and generic deduplication in the event service. |
| `signin` | Peer | [Direct service check](../../../rust/checks/person.inc.ts) | Accounts and the client complete the OAuth flow. Rust verifies the resulting caller and end notice. |
| `spans` | Host | Operations | Own trace export, sampling and redaction outside the library. |
| `ssrf` | Host | [Network controls](operations-1.26.md) | Bind destination validation, DNS, TLS and redirect policy at the transport. No outbound connector is bundled. |
| `storage` | Host | [Field Notes](../../../rust/examples/field-notes/src/demo.rs) | The local SQLite example demonstrates transactions. Choose and verify production storage separately. |
| `subscriptions` | Host | [Webhooks](../../../rust/sdk/src/webhooks.rs) | Bind trusted subscriptions before delivery and maintain the registry separately. |
| `trace` | Host | Operations | Keep untrusted attributes and private identifiers out of logs. |
| `web` | Existing | Web session owner | No native browser cookie or web session store. |
| `webhooks` | Native | [Receiver](../../../rust/sdk/src/webhooks.rs) | Verify signed bytes, freshness and supported notices. Keep signing secrets with the publisher. |
| `writer-transfer` | Existing | [Owner boundary](../../../rust/sdk/src/owners/mod.rs) | A stopped writer remains stopped. The external coordinator owns copying, handoff and cutover. |

## Contracts

Use the same paths under `@admetos/contracts`.

| Path | Status | Starting point | Scope and limit |
|---|---|---|---|
| `.` | Native | [Wire values](../../../rust/sdk/src/wire.rs) | Parse bounded public values and compare canonical bytes. The full schema and product rules stay with the platform. |
| `mcp-wire` | Native | [MCP session](../../../rust/sdk/src/mcp.rs) | Check the supported request and response forms. Preserve host policy and client negotiation. |
| `meter` | Existing | Billing owner | Do not infer metering from local demand. |
| `placement` | Native | [Routing](../../../rust/sdk/src/routing.rs) | Exchange checked geometry and range layouts and compare addresses across languages. |
| `writer-transfer` | Existing | Transfer coordinator | Preserve the reviewed transfer contract and state machine. |

## Conformance

Use these paths under `@admetos/conformance`. Keep both platform command-line tools for project creation and platform review.

| Path | Status | Starting point | Scope and limit |
|---|---|---|---|
| `.` | Peer | [Kit check](../../../rust/checks/kit.py) | Run the current synthetic issuer and project checks, then compare the Rust bindings. |
| `assurance` | Existing | Product review | The native tests provide additional evidence only. |
| `review` | Peer | [Exporter](../../../rust/bridge/export.mjs) | Pass reviewed public input across the build boundary. Keep catalog review and change approval separate. |
| `stdio` | Peer | [Independent clients](../../../rust/checks/stdio.sh) | Compare local standard I/O sessions. Keep existing caller and process policy. |

## Python

The two Python imports are companion interfaces, with the same restrictions on host authority as the TypeScript path.

| Path | Status | Starting point | Scope and limit |
|---|---|---|---|
| `admetos_agent` | Peer | [Gateway comparison](../../../rust/checks/gateway.py) | Operate the agent journal and recovery from Python while the product writer runs Rust. |
| `admetos_agent.https` | Existing | Transport owner | Preserve HTTPS policy in the client. The local test uses a closed transport. |

## How to recheck this map

Run the [verification commands](../../../rust/checks/README.md) whenever an entry point, crate or protocol changes. The path list is checked against the two language inventories. Package names and declaration hashes identify review scope. Compare semantics through the cited tests. Read the [adoption record](adoption-1.26.md) before promoting a binding.
