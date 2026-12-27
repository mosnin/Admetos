# 0081 A stable operation across approval, delivery and recovery

Implemented on 2026-12-26. Extends ADRs 0026, 0032, 0038, 0040 and 0054. See [authority](0080-mcp-authority.md), [onboarding](../specs/mcp-product-guide.md) and [operations](../runbooks/mcp.md).

## Problem

An agent requests a change. A human approves it while two clients are connected. Both clients may follow the handle, a transport may deliver a request twice, and a provider may accept the action before its reply is lost. A second submission can send a second message or incur a second charge. An HTTP timeout cannot resolve what happened.

## Decisions

| ID | Decision | Consequence |
| --- | --- | --- |
| D21 | Require a stable intent key for every enterprise write, external or destructive action. | The host chooses one key per intent before the first attempt. A model cannot reliably infer the identity of two user actions. |
| D22 | Reserve independently at the global gateway and the owning product. | Separate approvals, direct and wrapped calls converge on one global owner. Duplicate delivery at a service boundary is stopped by the product database. Both stores must be durable. |
| D23 | Reserve after policy and token exchange, immediately before dispatch. | A refusal before dispatch does not consume the key. A crash between reservation and sending may leave an unresolved record despite no external change. |
| D24 | Store a digest, lifecycle state and times. Never turn a timeout into an automatic retry. | A lost answer may require a human investigation. An operation lookup does not replay business data. |
| D25 | Separate approval status from execution. | Polling cannot start product work in enterprise mode. A client must explicitly request `mode: "execute"`. Older deployments can execute on omission. |
| D26 | Keep the journal and exact-inverse rules. | Undo is a new governed mutation. It has its own intent, access checks, record reread and a conditional version when supported. Some work needs a person. |
| D27 | Use typed tools with closed schemas and an explicit product authorization hook for new apps. | The same definitions construct registration, listing and server behavior. Existing products keep their domain logic through a shared authenticated adapter. |
| D28 | Propagate authorized receipt references and untrusted-input labels through native clients. | A reference supports correlation. It cannot authorize an action. Credentials and user inputs stay out of the operation registry. |
| D29 | Keep finite evidence and explicit failure cases in CI. | Model checks can expose assumptions. External providers, deployed configuration and latency distributions require separate evidence. |

## Operation identity and transition rules

```text
ref   = SHA-256(canonicalJson(["admetos.operation-key/v1", org, actor.kind,
                              actor.id, app, tool, idempotencyKey]))
id    = SHA-256(canonicalJson(["admetos.operation/v2", org, actor.kind,
                              actor.id, app, tool, ref]))
input = SHA-256(canonicalJson({ args, ifMatch }))
```

Both stores use the same two-step identity. [Read-only comparison](0086-mcp-reconciliation.md) transmits only the reference to the selected product. The application, workspace and principal are part of identity. Connection, policy receipt, request id and short-lived JWT are deliberately outside it. Two client connections of one principal cannot submit the same key twice to the same tool during retention. Two people, two workspaces or two tools can each use the same key. A key reused for different inputs conflicts. Very different arguments with new keys are distinct intents. Pure metadata such as the trace id cannot create a new operation.

The gateway's `OPERATIONS` namespace names a Durable Object by operation id. A storage transaction is the admission point. Product D1 enforces the same guard using an atomic insert under `PRIMARY KEY (org_id, operation)`. Store the product database in the same isolation domain as the records it protects. Bypassing the adapter, splitting a workspace between independent databases or restoring old state can invalidate the guarantee.

| Current record | Attempt | Action |
| --- | --- | --- |
| Absent | Valid reservation | Write `submitted`. Only its owner can send. |
| Submitted | Same input | Suppress delivery. Inspect the provider and reconcile. |
| Submitted | Valid matching acknowledgement | Record `complete`. |
| Complete | Same input | Return completion information. Retrieve current state from the product. |
| Any present | Different input | Refuse the conflict. Resolve the original intent first. |
| Unavailable or malformed store | Any write | Refuse to start. After possible delivery preserve uncertainty. |

For a fixed operation during retention the state can only advance. Two successful first inserts for one primary key cannot both be linearized before the other. Consequently at most one owner can start the protected path at each layer, assuming the atomic store and an implementation that obeys the result. This does **not** imply exactly-once effects. A single owner can crash, a provider can enqueue work asynchronously, and an external service can duplicate a submission. Use a business uniqueness constraint or a transactional outbox and a stable provider key at the domain boundary. A receipt of job acceptance is different from job completion.

## Wire behavior and recovery

* Use `admetos_call.idempotencyKey`, `params._meta["com.admetos/idempotency-key"]` or an existing native `arguments.idempotencyKey`. Direct tools without a native key advertise `admetosOperationKey` on `/all`. It is consumed at the gateway. All supplied key values must agree. Key syntax is `^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$`. Native products may have narrower limits.
* The gateway fills a missing declared native key before hashing the arguments, consulting policy or requesting an approval. A host should choose a durable random key compatible with the product schema. Residents use their existing effect ledger. Candor binds optional drafting to the workspace, tool and exact review inputs.
* A held call binds the connection, subject, destination, installed policy, scopes and arguments. It must still be visible. A status response returns lifecycle information only. Execution rechecks live authority, votes, expiry, hash and Govern, then claims the waitpoint before obtaining its execution grant. The only release path is a confirmed failure before delivery. Concurrent execution and separate approved handles still face the global operation guard.
* Enterprise product answers can carry the gateway's `com.admetos/receipt-id` and `admetos-receipt-id` response header. Compare with Govern and product records. A product cannot assign these reserved metadata fields. An authorization receipt alone is insufficient proof of success.
* `admetos_describe` with the fully qualified name and original key reads `operation.state` for the current principal. `absent` includes pre-approval, never seen, expired and wrong-identity cases. `submitted` includes missing acknowledgements and product refusals after dispatch. `complete` means the product returned a successful tool result. Check authoritative current state before further action.
* Use the journal id for an undo. Verify the record and its written fields. When the product supports an ETag, pass a strong `if-match` through the signed inverse. The product must compare and mutate atomically. A reread without a conditional write leaves a race. For contested or irreversible records, use manual compensation. Any approval for a held inverse resumes via `admetos_undo`, forcing a new record check.

## Retention and incident limits

| Store | Content | Current disposition |
| --- | --- | --- |
| Gateway operation | Input digest, state, expiry under a digest id | Alarm scheduled 30 days after reservation. After deletion, absence proves nothing. |
| Product command | Org id, operation and input digests, start and completion timestamps | Existing product maintenance removes up to 1,000 completions older than 35 days per run using a partial index. Unresolved records remain until an audited owner reconciliation. |
| Approval waitpoint | Original arguments up to 64 KiB, principal, decision context, optional scrubbed answer up to 256 KiB | Approval lifetime normally 24 hours, record retained another seven days. A minted credential is never saved for replay. |
| Journal | Compensation details and record comparison data, up to 16 KiB per stored inverse call | 30-day journal window. The journal can contain business identifiers and values. |
| Domain records, events and provider receipts | Product-specific business state | Follow the product's retention, privacy and deletion obligations. A digest may still be personal data. |

After an outage or restore, freeze writes while matching gateway submissions, D1 reservations and provider receipts. Do not delete live guards, mark an operation complete solely on elapsed time, or issue a new key to overcome an uncertain result. Before permanent workspace deletion, revoke credentials, quiesce in-flight actions and handle unresolved records under the applicable erasure and evidence policy. The platform has no global transaction spanning a third-party provider and all stores.

The [model and implementation tests](../testing/mcp-evidence.md) check two simultaneous attempts and the failure of deliberately weakened variants. They explicitly allow an already authorized call to arrive after revocation.
