# Architecture 1.27 · One protected read

**Rust 0.1.0-preview.2 · 31 December 2026 · Internal evaluation**

[Decision 0082](../../adr/0082-assigned-reads.md) · [Build a read](first-read-1.27.md) · [Capacity](capacity-1.27.md) · [Upgrade](migration-1.27.md) · [Previous architecture](architecture-1.26.md)

Job Desk exposes the state and version of one assigned job. A Rust worker can call it in process. People and enrolled agents can use the existing MCP endpoint. The product chooses the record and owns the transaction in both cases. The SDK verifies the caller, accounts for resources and limits the result.

This revision changes the native implementation. Contract v1, placement v1, the two MCP profiles, existing TypeScript packages and Python agent interfaces retain their previous versions. The previous [language map](interfaces-1.26.md) still identifies the 59 entry points reviewed across those packages. The optional per-record limit is local Rust configuration. No new message field, agent privilege or network protocol is involved.

## System context

At startup the operator binds a reviewed declaration, an independently approved digest, issuer and key history, protocol profile and shared limits. For each request the trusted host supplies the workspace, entire record URN, clock, cancellation and deadline.

1. **Choose one entry point**
   - A Rust worker gives [`Service::read`](../../../rust/sdk/src/status/service.rs) a compact access token.
   - An MCP adapter gives [`Service::respond`](../../../rust/sdk/src/status/service.rs) the original bounded POST.
2. **Check identity and capacity.** The SDK verifies the caller, charges the assigned record and prepares a typed query.
3. **Consult the product owner.** [`Store::begin`](../../../rust/sdk/src/status/owner.rs) opens a transaction. Check current controls, decide whether the attempt is allowed, load, project, recheck and finish.
4. **Release the answer.** The closing clock must still be valid. Return a typed result to the worker or a bounded MCP reply to the caller.

This sequence describes an assigned status read. The general MCP server also supports applications with multiple tools. They must implement their own transaction and projection rules. A discovery response, routing hint or capacity permit cannot authorize access.

| Boundary | Product or platform decision | SDK responsibility |
|---|---|---|
| Declaration | Check the manifest, complete descriptors, endpoint ownership and digest outside request handling | Build a deterministic proposal and compare the reviewed bytes and handler bindings |
| Identity | Accounts issues credentials. The operator pins the issuer, public keys and retirement history | Validate the credential against the configured issuer, application, key view, clock and scopes |
| Assignment | The product or an authorized host selects an entire workspace and URN | Reject a different workspace, app, kind or tool target before opening the assigned store |
| Capacity | Infrastructure chooses process, tenant, cell and optional exact-record limits | Reserve in order, refuse excess work and release each charge as the synchronous operation settles |
| Authorization | The product enrolls callers separately and owns its current installation, policy and writer fence | Compare the principal and enrollment with the grant and live answers under the transaction |
| Persistence | The authoritative product store locks the correct resource and finalizes or discards the transaction | Validate the returned key, installation, state and version. Withhold an outcome on uncertainty |
| Output | The host selects who may see a result and preserves transport controls | Return only the approved fields and content-free error categories |

## Dependency direction

The [module plan](../../../rust/inventory/layers-1.27.json) records which parts can be compiled together. Each group can use its listed prerequisites and their dependencies. External crates are recorded separately in the plan. The last two rows are stricter builds of the accounting ledger and transaction code inside their parent modules. Select a responsibility to open its example or test.

<!-- layers:begin -->
| Boundary | Modules | Requires | Responsibility and test |
|---|---|---|---|
| wire | [`wire`](../../../rust/sdk/src/wire.rs), [`scope`](../../../rust/sdk/src/scope.rs) | None | [Bound input, canonical values and vocabulary.](../../../rust/sdk/tests/wire.rs) |
| placement | [`routing`](../../../rust/sdk/src/routing.rs), [`workload`](../../../rust/sdk/src/workload.rs) | wire | [Read layouts and compare load without making a writer current.](../../../rust/sdk/tests/workload.rs) |
| ownership | [`owners`](../../../rust/sdk/src/owners/mod.rs) | placement | [Select a writer from a fenced, complete inventory.](../../../rust/sdk/tests/owners.rs) |
| authority | [`auth`](../../../rust/sdk/src/auth.rs), [`installation`](../../../rust/sdk/src/installation.rs), [`access`](../../../rust/sdk/src/access.rs) | wire | [Verify identity, current grants, enrollment and product policy.](../../../rust/sdk/tests/access.rs) |
| admission | [`admission`](../../../rust/sdk/src/admission.rs) | authority | [Charge one shared gate and retain the original route.](../../../rust/sdk/tests/record_limits.rs) |
| catalog | [`catalog`](../../../rust/sdk/src/catalog.rs) | authority | [Bind the reviewed declaration to the local handlers.](../../../rust/sdk/tests/catalog.rs) |
| storage | [`records`](../../../rust/sdk/src/records.rs), [`directory`](../../../rust/sdk/src/directory.rs) | authority | [Check local data, replay evidence and directory replies.](../../../rust/sdk/tests/records.rs) |
| events | [`delivery`](../../../rust/sdk/src/delivery.rs), [`webhooks`](../../../rust/sdk/src/webhooks.rs) | authority, ownership | [Validate delivery, current destination and lifecycle notices.](../../../rust/sdk/tests/delivery.rs) |
| protocol | [`mcp`](../../../rust/sdk/src/mcp.rs) | admission, catalog, storage | [Dispatch one checked operation over the selected MCP profile.](../../../rust/sdk/tests/http.rs) |
| discovery | [`discovery`](../../../rust/sdk/src/discovery.rs) | protocol | [Compare public descriptions before a host decides to connect.](../../../rust/sdk/tests/discovery.rs) |
| application | [`status`](../../../rust/sdk/src/status.rs) | protocol | [Connect native and MCP callers to the same guarded read.](../../../rust/sdk/examples/job/assigned.rs) |
| ledger | [`admission::ledger`](../../../rust/sdk/src/admission/ledger.rs), [`admission::policy`](../../../rust/sdk/src/admission/policy.rs) | None | [Reserve, project and refund without credentials or protocol code.](../../../rust/sdk/tests/record_limits.rs) |
| owner | [`status::owner`](../../../rust/sdk/src/status/owner.rs) | authority | [Complete the live transaction without transport, placement policy or admission decisions.](../../../rust/sdk/examples/job/assigned.rs) |
<!-- layers:end -->

[The compiler check](../../../rust/checks/layers.py) builds the locked library, then compiles each group from its actual source files in a temporary directory. The ledger sees its public policy types and the placement crate. The transaction sees authority and wire primitives. Both compile without MCP, a transport adapter or a database driver. The check also inserts a valid MCP import in a temporary copy of the owner and an identity import in a temporary copy of the ledger. Each must compile in the assembled product and fail in isolation for the expected missing module.

The graph checks availability within a dependency closure. It cannot prove which methods a host calls, exclude every indirect dependency, enforce transaction isolation in a database or certify production behavior. Changing the graph is a design change. Review the reason, failing check and updated table together.

## How a request crosses the boundary

1. **Bind trusted state.** [Backend::open](../../../rust/starter/src/lib.rs) pins the product, gate and profile. `Backend::bind` prepares a borrowed [Service](../../../rust/sdk/src/status/service.rs). A verifier for another product or a broader set of personal or agent scopes is refused. A restricted verifier can still decline an otherwise valid caller. The host remains responsible for the issuer.
2. **Reserve process capacity.** Take a pending slot before token verification. The HTTP adapter must bound the original message before buffering. A total hold avoids the expensive identity check.
3. **Verify the caller.** The [verification window](../../../rust/sdk/src/auth/window.rs) reads the trusted application clock and verifies the presented access token. The gate identifies the workspace from the verified principal. All clock readings use Unix milliseconds. Key observation and token times use Unix seconds.
4. **Bind the assignment.** The native path receives an independent address. MCP also validates the declared method, profile, mirrors and argument. The assigned service refuses a conflicting tool target before charging that other record. Messages that consult visibility also reserve the assigned key. A plain `Server::handle` without a host assignment has only workspace admission for control messages.
5. **Charge the resource.** Compare the current cell and optional record limit in the same critical section. A later layout switch can move a cell charge. The exact assignment remains fixed. The lock is released before calling any product code.
6. **Open the owner once.** [Query::run](../../../rust/sdk/src/status/owner.rs) asks the store for one guard. The guard supplies current authority, private attempt policy and the selected data. The native path passes no attempt key. If the owner requires one, the read is refused. No automatic fallback to another transport occurs.
7. **Check again before disclosure.** Recheck live authority after the attempt check and after the load. Validate the complete address, installation ID, positive safe integer version and one of the declared states. Even an absent record requires successful finalization. On any earlier return the guard must discard unfinished work.
8. **Conclude.** A failed finish suppresses the result. A failed closing clock or stale verifier also suppresses the answer, including a record or cell hold. Return an approved status, an authorized absence or a bounded failure. A transport failure never instructs the SDK to retry.

## Authority over time

A credential verified at the edge is only the first observation. The [product transaction](../../../rust/sdk/src/access.rs) checks the actor, session or agent, issuer key, current installation generation, grant revision, tool enablement, scopes and exact record policy. It consults the owner before and after the protected operation. Serialize permission changes against that same owner. A second query to an eventually consistent cache cannot supply this guarantee.

| Time | Long-lived state | Per-call state |
|---|---|---|
| Startup | Reviewed contract, policy, verifier view and shared gate | None |
| Before admission | Live key and retirement source, operator limits | Original credential, independent assignment, deadline and cancellation |
| While held | Authoritative storage, current fence and durable revocations | Verified principal, exact record charge, transaction and enrollment snapshot |
| After finish | Record data, grants, retirement history and any required audit evidence | Return the selected value only while the closing check succeeds. Release the reservation. |

A verifier retains an identity for each trusted key. Independently rebuilding a verifier from identical public bytes creates a distinct view. It cannot validate the first view's principal at the owner. Share the same verifier object, for example via `Arc<Verifier>`, and let a controller manage refresh. A borrowed service cannot mutate the verifier. A production controller must still propagate emergency retirements to durable owner controls immediately. See [rollout and rotation](migration-1.27.md).

## Choosing an entry point

| Need | Use | Constraint |
|---|---|---|
| Native status read with an access token | `Service::read` | No private attempt key. An authorized absence is `Ok(None)`. |
| Existing person or agent tool call | `Service::respond` | Forward the original bounded POST, duplicate headers and independent assignment. Preserve the reply headers. |
| Existing starter integration | `Backend::respond` | Creates a checked binding for one call. Use `bind` for a stable worker view. |
| Multi-tool application | `Catalog`, `Server`, `Endpoint` | Implement current policy, data validation and atomicity for each declared handler. |
| Receipt, reversible mutation or outbox | [Field Notes](../../../rust/examples/field-notes/src/demo.rs) | A separate design for a single writer, idempotency, replay, delivery and recovery. Do not extend the status transaction into a writer. |
| Routing only | [admetos-geometry](../../../rust/geometry/src/lib.rs) | Keep the full key with every route. The library supplies no authorization or storage. |

## How to change this design

- A new status product starts with [a public declaration](../../../rust/sdk/src/status/contract.rs), an independent pin, a product-owned store and the first-read exercise.
- A new transport should construct the same typed operation, retain admission and deadline behavior and supply the same outcome cases. Keep framing and serializers out of the owner.
- A new authority source must define freshness, retirement, restart, rollback and behavior when evidence is missing. Add refusal cases before enabling it.
- A change to the public API, wire schema, key placement or effect requires a versioned compatibility record. Keep the previous inputs. Verify both release lines and representative installed clients.
- A rollout needs an explicit owner, measurable success and stop conditions, a rollback path and an independent review of the actual deployment. The [pilot checklist](migration-1.27.md) covers the first read.
