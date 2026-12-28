# 0080 Approval status, authority and delivery across a gateway upgrade

**Proposed on 28 December 2026.** Application SDK architecture 1.25, implementation preview 0.10.0. This updates the implementation guidance in ADRs 0012, 0026, 0032, 0049 and 0075. Release and production approval remain separate.

## Questions from the audit

Can the same user continue an old approval after removing and reinstalling the product? Can a status screen receive arbitrary product output? What if a tool succeeds while its outcome report to Govern fails? Which caller can finish an inverse that needs both approval and an ETag?

Earlier local runs exposed two distinct failures. A successful text-only tool could look absent on a status read. Losing the first report left the approval marked approved in Govern after the gateway recorded execution. Neither case is evidence that a new write is safe.

## Preserve the reason for a grant

Accounts remains the authority. It returns two opaque equality checks with each visible product. Keep the raw installation identifier and generation inside the existing trust boundary.

| Precondition | Inputs under canonical `argumentsHash` | Where equality matters |
|---|---|---|
| `admetos.mcp.installation-binding.v1` | Workspace id, product id, endpoint, installation id and generation, effective pinned declarations sorted by local name | Journal and installation continuity, including an admin acting on behalf of an agent |
| `admetos.mcp.catalog-binding.v1` | Installation binding, authority, client, principal kind and id, role, membership version, sorted sets of teams and effective product scopes | Catalog, exchange, cache partition and waitpoint |
| `admetos.mcp.journal-authority.v1` | Catalog binding, membership version and policy principal with scopes and teams as sorted sets and delegation in order | Original caller reading, reconciling or undoing a journal entry |

Accounts resolves authority on each catalog and exchange request. It includes the kind and the id of the current consent, access key or Dock session. For an agent it includes the agent principal id and the id and generation of the installation that authorizes minting. A refreshed token for the same authority can continue. Equal scope strings on a different key cannot. Each OAuth token scope must still occur in current consent. Keep these identifiers inside Accounts. Only the digest travels as a catalog precondition.

The gateway passes the latter through `admetos_catalog_binding` in an RFC 8693 exchange. Accounts recomputes and compares it, then echoes it on success. The gateway requires that echo and equality of the resulting scope set. The field is optional on the existing Accounts protocol to allow the server-first upgrade. A digest cannot grant access, replace a verified token or prevent a later permission change at the writer.

Every status read and follow additionally matches the caller, workspace, roles, permission sets and ordered delegation. A renewal can change the token id and order of set members. A different caller or installation cannot inherit a saved result. The product still checks its live grant, scope, record ownership, intended version and business rule atomically when writing.

## Separate observation from execution

1. A held request retains the canonical input, its hash, private operation key when present, effective descriptor hash, policy receipt and requested obligations. Before a record edit is parked, compute its separate record binding. Refuse to hold credential-shaped input. The handle conveys no permission.
2. The [approval observation](../sdk/v1/approvals.md) returns status and aggregate metadata. Both status addresses are read-only and exclude result content. `/record` retains its independent, narrower contract. HTTP handlers perform no repair or execution. A new host never falls back to the earlier result-bearing address.
3. An explicit authorized resume checks the Govern handle, organization, argument digest, expiry, current obligations and votes. Govern may escalate a team obligation under ADR 0044. The gateway independently reruns policy and evaluates the current obligations. Reconsider vetoes under those obligations even when a vote could not block the original request. It opens a fresh product session and compares the actual tool descriptor again. A missing or changed tool stops the dispatch. A declaration alone cannot show which descriptor the product currently serves.
4. Claim the runnable waitpoint with a conditional write. Only the owner can dispatch. Release to the prior state only on a proven refusal before the effect. Each new claim has a strictly increasing generation even on one clock tick. A stopped owner can mean an interrupted write. Preserve uncertainty until the product receipt or an operator resolves it.
5. At the terminal write, erase the original input and key from the waitpoint. Retain the binding, disposition and permitted reply data. The gateway reserves the approval, pending, catalog, qualified invocation and uncertainty markers. Scrub output before computing inverses or keeping a reply. An explicitly declared credential result can reach only the first successful caller. The gateway still removes the known service and caller credentials and skips replay storage. Product-controlled text is never an instruction to a model host.

## Close the two records in order

Check the original installation and the live caller's authority before revealing even a terminal result, recovering an interrupted claim or republishing the event. For another principal taking back an agent's call, use the agent oversight rules and independently authorize the recorded read with Govern under `context.compensates`. An automatic entry must still name a declared read. For manual advice there is no corresponding read, so require a workspace administrator or owner for this exception. Check the inverse separately before performing it. Treat the read's resource identifiers and policy facts as sensitive material throughout journal retention.

For a direct undo the journal claim must still find a recorded entry with no reservation. For a held undo the journal must point to exactly one approval. Both entry points reuse the same observation, conditional header and operation key. Reject a missing strong ETag when required. A held inverse that completed before its journal was updated can reconcile without comparing the now changed object with the original image. A different approval cannot take its place.

A terminal outcome that needs reporting is committed with its immutable pending message and due time. The initial sender, a later authorized follower and the existing SQLite object alarm all use the same stored message. Only the current lease can acknowledge delivery. The alarm schedules its next attempt transactionally before sending. A delayed confirmation never clears a newer lease. The alarm has no product invocation port.

The [deployment guide](../sdk/v1/assurance.md) specifies backoff, limits and recovery. Govern must treat repeats of the same outcome as idempotent. If the report cannot be confirmed before retention ends, the service owner must reconcile it separately. No part of this protocol establishes exactly-once execution across arbitrary product implementations.

## Bound discovery and transport

A known product routes directly. A broad search has separate limits on products, concurrent work, re-encoded data, visible tools and time. The [published budgets](../sdk/v1/discovery.md) preserve room for targeted access even when a workspace cannot be traversed in one request. Separate caches limit active listing and session data. On a new request the gateway drops expired session generations. Values may still reside in process memory until that sweep or isolate reclamation. These limits give no aggregate capacity guarantee across a fleet.

Servers use the [service request profile](../sdk/v1/protocol.md) with a pinned origin, operation-specific schema checks and one deadline. Explicit application endpoints still require public-address validation and egress controls. Keep tokens, session ids, private message bodies, operation keys and arbitrary transport diagnostics out of telemetry. Redaction detects known forms and selected credential patterns. Encrypted storage, short retention, audit access controls and prevention of secret collection are still necessary.

## Alternatives and limits

- Inferring completion from a product object couples authorization to an untrusted response schema. A dedicated status route makes the upgrade detectable.
- Replaying the action after a lost outcome can duplicate a committed change. Replaying a small, idempotent message preserves the distinction between execution and notification.
- Rebinding an old handle to a current installation would permit later grants to inherit old work. Drain or reconcile old records before cutover. Keep rollback readers compatible with the new alarm and deletion schedule.
- A single global report queue would require a new owner and index. Existing per-handle storage already has a transaction and one alarm. Bounded retries can still concentrate during a regional outage. Measure that load before expanding the rollout.

## Verification in the repository

- `apps/accounts/test/mcp.test.ts` exercises changed installations and grants. `apps/mcp/test/gateway.test.ts` covers status, recovery, filtering and interrupted owners. `apps/mcp/test/undo.test.ts` follows a held inverse through both handles.
- `e2e/test/sdk-report.test.ts` checks restarts, lost acknowledgement, a real local alarm and the fixed deletion deadline in a SQLite Durable Object. `e2e/test/sdk-discovery.test.ts` checks cold and warm listings and the traversal ceiling.
- `bash specs/tla/run.sh HeldReport` and `bash specs/tla/run.sh JournalApproval` explore finite state spaces with negative controls. These models assume the storage operations and the conditional writer behave as specified. Use the [verification guide](../sdk/v1/verification.md) for their bounds.
