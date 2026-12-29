# Rust application architecture 1.26

**29 December 2026 · Native preview 0.1.0-preview.1 · Contract v1**

[Decision 0081](../../adr/0081-native-application-sdk.md) · [Build an application](../../../rust/README.md) · [Adoption evidence](adoption-1.26.md) · [Operations](operations-1.26.md) · [Offline builds](offline-1.26.md) · [Your first read](first-read-1.26.md) · [Reproduce the checks](../../../rust/checks/README.md)

## The first service to move

Run one read at the current product owner. Job Desk lets an authenticated person or enrolled agent ask for the state of one known job. The product host chooses the workspace and exact job first. The caller must request that same job. The reply contains its URN, a state from the reviewed list and the record version. No model needs database access, a copy of the roster or an issuer key. A service can run this path entirely in Rust.

Use this path to check routing and shadow authorization decisions, then compare redacted results with the current owner. Begin with test identities. Only one writer can own a key at a time. For the harder case of edits and lost replies, [Field Notes](../../../rust/examples/field-notes/src/store/mod.rs) shows how a product can store its receipt, row and pending event together. Its test credentials and SQLite deployment assumptions belong in a laboratory.

## Boundaries

```text
person or agent
    │   approved host chooses workspace, profile, record and operation
    ▼
existing gateway or enrolled direct client
    │   authenticated application protocol
    ▼
product host ────── separate trusted channels ────── Accounts, Govern, product roster
    │   limits, clock, cancellation, trusted keys
    ▼
native SDK ──────── reviewed contract ────────────── explicit handler and schemas
    │   validated principal, action, exact key
    ▼
current writer ──── one guarded decision ────────── grant, session, policy, ownership
    │
    ├── read or commit ──────────────────────────── record, receipt, pending event
    └── later, separate leased publication ──────── Events and subscribers
```

The application owns its storage and all trusted inputs. The protocol can run on the same process as the owner. A gateway exchange and a direct application sign-in can carry different claims. Accept only a profile for which the product can establish a live enrollment. Make that choice before looking at untrusted fields. A transport with incomplete evidence may authenticate a signed assertion and still refuse application access.

| Layer | Rust implementation | Product responsibility |
|---|---|---|
| Stable placement | [`admetos-geometry`](../../../rust/geometry/src/lib.rs) | Use the exact workspace and URN for keys and authorization |
| Contract | [`catalog`](../../../rust/sdk/src/catalog.rs), [`status`](../../../rust/sdk/src/status.rs), [exporter](../../../rust/bridge/export.mjs) | Review the whole declaration, run platform checks, pin the bytes and implement the matching effects |
| Identity | [`auth`](../../../rust/sdk/src/auth.rs), [`scope`](../../../rust/sdk/src/scope.rs) | Configure a trusted issuer and audience, maintain fresh keys and durable retirements |
| Transport | [`mcp`](../../../rust/sdk/src/mcp.rs), [HTTP binding](../../../rust/sdk/src/mcp/http.rs), [`discovery`](../../../rust/sdk/src/discovery.rs) | Secure connections, endpoints, raw fields, limits and the caller's identity |
| Local authority | [`access`](../../../rust/sdk/src/access.rs), [`installation`](../../../rust/sdk/src/installation.rs), [`directory`](../../../rust/sdk/src/directory.rs) | Establish independent enrollment, grant history and live product policy in the owner's transaction |
| Physical authority | [`routing`](../../../rust/sdk/src/routing.rs), [`owners`](../../../rust/sdk/src/owners/mod.rs) | Authenticate the owner inventory and fence old writers across restarts, failover and transfers |
| Capacity | [`admission`](../../../rust/sdk/src/admission.rs), [`workload`](../../../rust/sdk/src/workload.rs) | Choose ceilings, close windows, compare revisions and coordinate budgets across replicas |
| Durable changes | [`records`](../../../rust/sdk/src/records.rs), [`delivery`](../../../rust/sdk/src/delivery.rs), [`webhooks`](../../../rust/sdk/src/webhooks.rs) | Commit atomically, keep private retry state, settle only evidence for that event and apply withdrawals |

## One declaration, two authoring paths

For a new Rust status service, start from [the starter](../../../rust/starter/README.md). `Definition::propose` emits a candidate manifest, descriptors and handler declarations. Verify and review that complete bundle through the existing application checks. Record a separate expected digest for `reviewed`. The package has no platform registration credential. There is no automatic publication.

For an existing application, export the checked public declaration at build time. Keep its vocabulary, schema versions, exact names and wire shape. Handwrite the Rust bindings from that declaration. Reject an undeclared handler, ambiguous target, scope mismatch or effect that the profile cannot express. A schema changing in a consumer repository must not silently update the installed permission set. Regenerate, review and record a new pin.

A canonical Rust document and a differently formatted TypeScript export can describe the same checked JSON. Compare parsed declarations for conformance. Compare the **exact enrolled bytes** for a release pin. Neither digest authorizes an action. A match between an app manifest and the catalog still leaves input validation, output validation and execution with the product.

## One request

1. **Constrain the host.** Choose the issuer, app, workspace, endpoint, MCP profile, deadline and permitted output independently of the caller's arguments. Bound connections, frames and buffers before parsing. Reserve local capacity before expensive work. Parse raw wire documents with [`wire::parse`](../../../rust/sdk/src/wire.rs). Reject duplicate fields before deserializing. Preserve original signed bytes.
2. **Authenticate.** Verify the token for this resource using a fresh trusted key view. Check claims and lifetimes in seconds. Keep UTC milliseconds for application state. Pin the credential to a separately provisioned enrollment. A new token requires a trusted decision for that credential.
3. **Dispatch.** Match one reviewed tool. Require its declared target, scope, record kind, actor class and effect. Verify the workspace and full subject. Validate all other arguments locally. An optional metadata copy must agree with the operation key. A strong condition stays with the operation.
4. **Route.** Charge the authenticated workspace and selected cell. Carry the full key, routing revision and independent writer pin. A private directory lookup can narrow a decision. Consume one fresh answer in the owner transaction. A route, directory response or reservation alone cannot grant access.
5. **Decide at the owner.** Open the guard only once the request is eligible. Check the issuer key, credential, session or agent, enrollment, live installation, original grant, local membership, exact owner, approved effect and per-record policy. Apply the current deadline, revocation, erasure and cancellation checks. Hold the view stable through finalization. Recheck after waiting.
6. **Finish.** Return only the reviewed result to the same caller. An RPC success can still carry a tool refusal. Hold admission until work has actually settled. A lost commit reply is uncertain. Retain the original private identity for reconciliation.

The [starter implementation](../../../rust/starter/src/lib.rs) makes the store supply a transaction guard. A product must guarantee serialization, an atomic final check, and rollback of an unfinished guard. Rust lifetimes constrain how code holds references. They cannot make two services share a transaction.

## Origin survives a restart

Keep three independent facts about a request. Its signed identity says who presented a credential. Its enrollment says which credential was admitted for this installation and product grant. The current product decision says whether the credential may still act on this exact record. A sign-in, a directory reply and a historical receipt answer different questions.

| Change | Durable owner behavior |
|---|---|
| Key withdrawal | Advance trusted key history. Refuse the retired identity on a fresh request, an open session and a retry |
| Back-channel logout | Verify the signed form for the independently configured OAuth client. Record client, subject and session together across workspaces, even when the notice precedes enrollment |
| Agent withdrawal | Revoke the actual agent binding and permission. Keep agent and human evidence separate |
| Removal or reinstall | Preserve the prior grant end and installation generation. Start a fresh product lifetime on authorized return. Keep old attempts, tokens and enrollments closed |
| Policy or roster change | Test current role, membership version, teams, tools, scopes and record policy before returning data, including a previous result |
| Missing or conflicting observations | Hold until an authoritative refresh. Preserve stronger removal, erasure and transfer decisions |

The [SQLite schema](../../../rust/examples/field-notes/src/store/schema.sql) is a concrete example for one issuer and application per database. An issuer-wide key, token or session withdrawal is distinct from a client-specific logout. Keep both forms of denial. Authenticate and order the control channel independently. The [webhook receiver](../../../rust/sdk/src/webhooks.rs) treats bus notices as denial evidence. An incoming notice cannot provision or restore an actor.

## A handful of keys to a large population

The placement contract uses the same logical key at every size. The hash mixes both stable lanes of the two-element JSON encoding and selects 24 high bits. The v1 wire value has 16,777,216 possible homes. Different records, and different tenants, can share a home. Equality and policy must always compare the complete pair. Rust follows the platform's UTF-16 ordering where it matters for boundaries and canonical output. Avoid implicit normalization in the database collation.

| Deployment | Directory | Work during a change |
|---|---|---|
| One writer | Depth zero, no explicit split | All traffic stays on one leaf. A split adds two children for that leaf |
| Uniform cut | One depth from zero through 24 | The base is implicit. No table of all possible homes is necessary |
| Uneven cells | Up to 4,096 explicit divided parents | Each parent must refine the current cut. A changed subtree leaves other keys in place |
| Uneven homes | Private range boundaries, up to 65,536 positions per directory | Use bare home boundaries or exact workspace and record keys in the shared order. Transfer with independent fencing |
| A single overloaded key | A single authority for that record | Reduce admitted work, coalesce safe reads or redesign the product operation. Splitting a prefix cannot divide one authoritative edit |

The placement crate uses `no_std` and `alloc`. Key validation, placement and route lookup allocate nothing. Building an adaptive layout stores its explicit parents and a bounded leaf index. The uniform portion remains implicit. Directory construction and lookup use ordered boundaries. No global table proportional to users exists in the SDK. Applications still pay for their own records, indexes, histories and replication.

Process admission is independent of physical ownership. A gate tracks outstanding work globally, by authenticated workspace and by active cell. `regroup` reconstructs counts from in-flight homes and adopts a newer revision only if every ceiling still holds. Existing route snapshots stay immutable. A failed change keeps the old charges. A drained gate can use `reconfigure`. Replicated processes each need a share of any fleet-wide limit.

### What a worker can observe

A caller with the complete authenticated address can use `Gate::enter`. A caller verifying an incoming message can first hold a process slot with `Gate::prepare`, then pass the checked request to `Pending::route`. The routed handle keeps exactly that request together with its admission ticket. A host that learns the workspace earlier can split identification and entry. Each handle remains charged between calls.

A successful call changes all counters for that step together. A refused cell returns the earlier process and workspace charges under the same state lock as the refusal. The controller can see the reservation before entry, the accepted reservation after entry or the completed refund. The controller must never see a failed capacity decision with a charge that is still waiting to be released. Input checking and address calculation can run outside the lock. No handler, authorization lookup or I/O runs under the gate lock. A poisoned lock or inconsistent counter stops admission.

Keep the [gate](../../../rust/sdk/src/admission.rs) separate from the owner transaction. A concurrent split changes how the host accounts for existing work. The original route on a permit is useful for tracing. It cannot authorize a request against a former writer. See the [concurrency results](adoption-1.26.md#overlapping-requests-and-regrouping).

### Capacity review

Use `Survey::open` with the private v1 window. Pin one app, domain, immutable snapshot, half-open interval, existing layout, independent occupied-home count, change budget and one to eight resource names, totals and per-cell ceilings. The digest includes the sorted layout and the ordered metrics. Authenticate each worker through a separate channel.

Each worker scans strictly increasing occupied homes. Keep one accumulator per prefix depth, including the root, with totals and both peaks per resource. Nonnegative quantities make the rule local. If a leaf fits every limit then every descendant fits. If one limit fails, any feasible refinement must divide that leaf. Repeat for both children. This gives the fewest new divisions of the current cut when a solution exists. A single overloaded home produces a hold with at most eight examples.

Merge only ordered sibling reports. A collector accepts a disjoint prefix cover from home zero to the end. Include an explicit report for every empty assigned interval. A duplicate or gap cannot substitute for a missing interval with the same totals. A failed row or failed receipt closes that observation. A missing tail or disagreeing total yields an incomplete decision. Reject arithmetic outside the shared safe-integer domain. The report contains a null split list when the change budget is exceeded.

The collector retains at most one pending report per level between additions. Each report has bounded metrics, examples and split count. A worker's memory depends on depth, metrics and change budget. The independent census verifier uses a separate 64 MiB histogram for comparison. That table is unnecessary when the product streams already grouped rows.

A review can propose the next revision after compressing complete levels into the base depth. The change budget applies before compression. An unrepresentable revision or excessive remaining exceptions force a hold. A window digest says which question a worker answered. It cannot establish the truth of its measurements. A review must never install a layout, transfer a writer or increase runtime limits automatically.

## Commits and recovery

Before dispatch, bind `admetos.record.request.v1` to the workspace, exact record, actor class and id, tool, canonical argument hash, operation key, next version and optional strong condition. Keep the original input and expected commit privately. The receiving writer checks authorized access and the product's own grant and owner fences. Serialize the compare-and-set, mutation, receipt and durable event intent in a single transaction.

If the reply disappears, inspect the original operation under current authorization. Compare the receipt to the saved expectation. Resume an allowed retry with the same operation identity and original condition. Refuse any drift. Replaying the historical result says nothing about the latest row or successful delivery. Never invent a new operation key to resolve uncertainty.

Publication is a separate lease. Persist the claim, then check the actual row, writer, install grant, clock and cancellation before requesting a publisher token and again before sending. Do the same binding checks at settlement. An exact acknowledgement for a submission already made may retire the matching row after withdrawal. It may never authorize another send. A lost reply consumes an attempt and preserves the event identity. The receiver controls deduplication and final acceptance across a network gap.

## Agent participation

A trusted host holds the credential and chooses the operation. Direct agents require a Govern origin, a live agent enrollment, explicit tool permission and the same target and product checks as any other caller. Keep the model outside enrollment, retry, resolution and publication state. For the Job Desk read, pass the private attempt binding only on the opted-in path. The model receives the reviewed state.

A native discovery client checks one workspace and one bounded page of exact descriptors. It exposes search and describe. The gateway continues to own approval policy and hosted execution. Existing TypeScript and Python clients can drive a Rust application. A tool result or description is untrusted content to an agent. Keep it separate from instructions. Check every later action against fresh authority.

## Version boundaries

Architecture 1.26 adds a native implementation to [the application design](../../adr/0079-application-sdk.md) and [the approval continuity decision](../../adr/0080-gateway-approval-continuity.md). Existing wire and placement versions continue to apply. The private SQLite example uses schema 3 and requires a fresh database or a separately reviewed migration from older demonstrations.

The first native preview uses the Rust tree at `f751dd4590c26d0f7ba40da374493e078f0c507c`. Earlier internal comparisons at `d37e7eae869f61b971afe9ef71d9348922ae2a26` predate the gate correction. The gate implementation and its tests changed. The public item inventory, package version, wire formats, dependency locks and geometry stayed fixed. Compare `SOURCE.json` and the complete file inventory before relying on an archive. Pin the expected archive digest through a separate trusted channel.

Record every future change with the base commit, language and package versions, semantic difference, compatibility matrix, negative controls, rollback rule and independent consumer evidence. A new language alone is insufficient reason to fork a wire protocol. Change a version when a previously valid peer would otherwise assign different meaning to the same bytes.
