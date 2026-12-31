# Upgrade and operate an assigned read

**Architecture 1.27 · From Rust 0.1.0-preview.1 to 0.1.0-preview.2 · Internal evaluation**

[First read](first-read-1.27.md) · [Architecture](architecture-1.27.md) · [Capacity](capacity-1.27.md) · [Build and verify](../../../rust/checks/README.md) · [Full trust and recovery requirements](operations-1.26.md)

A safe first pilot is one read, one host-selected record and one authoritative transaction in an isolated workspace. Leave each existing writer, issuer, agent enrollment process and transport in place. Do not send a copy of a production token to the example.

## What changes

| Existing integration | Upgrade action | Behavior to recheck |
|---|---|---|
| Geometry only | Pin the new reviewed tree and exact local package version | v1 addresses, homes and layouts remain unchanged |
| `Gate::new` | Keep the constructor for existing limits | No per-record index. A new `Hold::Record` is possible with `Gate::with_limits`. Handle unknown reasons conservatively. |
| `Backend::respond` | Retain the signature or bind once with `Backend::bind` | Binding rejects a verifier outside the declared application or scopes. Assigned tool discovery now charges the record while checking visibility. |
| Generic `Server` or `App::endpoint` | Keep existing integration tests | An unassigned generic endpoint does not acquire a record permit for discovery. Callers with a pre-opened transaction must still finish it before releasing any response. |
| New Rust worker | Use `Service::read` from a checked binding | Ordinary reads only. A job requiring a private key for an individual attempt must reject this path. |
| Installed TypeScript or Python caller | Retain its exact contract, kit and issuer scope registry | Neither package gains native limits or new authority. Check the matching release line. |

The main Cargo workspace and the starter have separate locks. Pin the intended Git revision, update exact path requirements for the two libraries you actually use and regenerate the consuming lockfile in review. A local checkout is mutable even with an exact Cargo version. Compare package sources, features, licenses, build scripts and target libraries. The SDK's two locks change local versions only. See the [API comparison](../../../rust/checks/api.py), [new declarations](../../../rust/inventory/api-1.27.json) and [dependency profiles](../../../rust/inventory/footprint-1.27.json).

The previous 161 public items retain their declarations with one reviewed extension to a non-exhaustive enum. The four new items are `Limits`, `Service`, `Status` and `ReadError`. New inherent methods also appear on existing types. Rebuild your own consumers. Matching signatures cannot establish unchanged runtime behavior.

## Choose a service lifetime

- **Process.** Construct one [gate](../../../rust/sdk/src/admission.rs) and clone it when sharing. Creating one per request or per worker multiplies the budget. Limit total connections, buffered bytes and request lifetime separately at ingress.
- **Contract.** Independently approve the manifest, descriptor, handler, origin and canonical digest. Open the [backend](../../../rust/starter/src/lib.rs) against that pin. Choose the MCP family in trusted configuration.
- **Key view.** Configure the resource from the backend and pin the issuer independently. Bind a borrowed service to the verifier. Keep the same verifier available to the owner transaction. A second verifier built from identical bytes has a different trust identity. Do not move principals between them.
- **Invocation.** Supply a compact token, independently selected workspace and URN, trusted clock and a cheap store handle. The service creates a fresh principal per invocation. Never reuse a grant decision after a reconnect, reinstall, revocation or caller change.
- **Transaction.** Use an authoritative guard that covers current controls, the attempt policy, the data read, rechecks and finalization. Enforce cancellation and the deadline even when waiting for a lock. Roll back unfinished work on drop. Do not detach a task under the guard.

The host clock returns Unix **milliseconds**. Key snapshot observations use Unix **seconds**. Enforce elapsed deadlines with a monotonic timer. Signal cancellation or uncertain wall time with `Refused`. No clock callback can interrupt a blocked database driver by itself.

## Rotate or retire a key

1. Fetch from the configured issuer over an independently trusted channel. Validate freshness and record the accepted observation and retirement history durably. Reject rollback, including after a restore.
2. For an emergency, deny affected authority at the authoritative owner immediately. Stop routing affected calls if current controls cannot be established. Never wait for borrowed services to drain before enforcing a revocation.
3. Stop assigning work to the old view. Drain bounded calls or cancel them. Drop outstanding service borrows. If using `Arc<Verifier>`, obtain exclusive ownership before applying `refresh` or `retire`. Keep all previous retirements effective. A failed update must leave traffic stopped until trusted recovery.
4. Rebind the service and its owner to the same approved view. Keep the shared gate. Exercise a fresh caller and a retired caller against synthetic data. Repeat after a cold restart. Resume only with expected outcomes and a current writer fence.

A borrowed verifier does not subscribe to retirement notices. A live host needs a verified refresh mechanism, durable revocations and a fail-closed update policy. See the [verifier](../../../rust/sdk/src/auth.rs) and [rotation checks](../../../rust/sdk/tests/identity.rs).

## Respond to failures

| Observation | Meaning in this path | Required host behavior |
|---|---|---|
| `Ok(Some(status))` | Checked, projected and finalized | Give the authenticated caller only the reviewed fields. The workspace in the typed address is private. |
| `Ok(None)` or tool `not_found` | The authorized lookup completed without a row | Return the approved absence. Never use a denial as evidence of absence. |
| `ReadError::Refused` | Credential, assignment, authority, attempt, clock or product check failed | Return a neutral failure. Stop on unknown variants. Never probe another workspace, identity or transport. |
| `ReadError::Capacity` | One of the configured budgets held before the owner opened | Apply backpressure. A later read needs fresh permission and time. There is no internal queue or automatic retry. |
| `ReadError::Uncertain` | Finalization or the last time check failed | Discard every candidate answer, including absence. Do not infer whether a record was loaded. Investigate the owner or clock. |
| Binding error or failed host validation | No usable service reply | Fail closed without serving cached data. Check the approved deployment configuration. |

The transport uses its own error vocabulary. Preserve response status, all headers and exact bytes. A successful HTTP exchange can carry a JSON-RPC error or a tool result with `isError`. Check the response ID, shape and profile. A tool can report `forbidden`, `invalid_argument`, `not_found` or `capacity_exhausted`. An early capacity hold can yield HTTP 429. Uncertain completion can produce an empty 503. Visibility and control replies differ from tool replies. Never infer authorization from the HTTP status. See [framing](../../../rust/sdk/src/mcp/http.rs) and [tool errors](../../../rust/sdk/src/mcp.rs).

The [336 recorded cases](../../../rust/inventory/reads-1.27.jsonl) compare unkeyed reads. In the late-clock case, an already finished lookup still yields no data. A record hold with the same clock failure also yields uncertainty. A process or workspace hold can return earlier. These orderings matter to hosts deciding whether work is safe to repeat.

## Pilot checklist

| Owner | Evidence to obtain | Stop condition |
|---|---|---|
| Product | Reviewed declaration, independent digest, approved fields and endpoint ownership | Different bytes, broader scope or ambiguous assignment |
| Identity and agent team | Separate person and agent enrollment, fresh keys, revoked callers denied before load and after restart | Missing current controls or revoked caller gets a result |
| Storage | One serializable transaction per allowed call, correct row and installation, finalization and rollback under deadline | Stale writer, cross-record result, incomplete rollback or answer after cancellation |
| Infrastructure | Total budget across processes, bounded waiting, timeouts and independent traffic controls | Stalled drain, rising pool wait or hold rates above the agreed budget |
| Release engineer | Both compilers, independent caller comparisons, offline restore, validated previous release | Incompatible consumers, unverified artifacts or lost retirements |

Agree on service objectives and a stop threshold before the exercise. Measure completion, refusal, capacity, uncertainty and missed arrivals separately. Track wait time, transaction duration, finalization failures, pool saturation and drained occupancy using bounded categories. Keep tokens, prompts, inputs, response bodies, attempt identifiers, workspace names, full URNs and individual home labels out of metrics and routine logs. Protect any required audit store separately.

## Roll back

Pause routing and cancel or drain outstanding work. Preserve current authority, retirement history, installation epochs, writer fences and replay state. Verify the gate is empty and owner transactions have settled. If only the ceiling is unsuitable, construct a replacement shared gate with `per_record: None` after drain. A geometry regroup does not change limits.

For a code rollback, restore the reviewed prior application, SDK source, locks and deployment configuration together. Disable new native callers first. Keep independent emergency denials active. Recheck assignment, visibility, withdrawal, timeout and known-good reads before reopening. If the previous version cannot enforce the current policy, keep the affected route closed.
