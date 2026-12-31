# Operating the Rust preview · 1.26

**29 December 2026 · For the application owner, identity operator and reviewer**

[Architecture](architecture-1.26.md) · [Adoption evidence](adoption-1.26.md) · [Reproduction](../../../rust/checks/README.md) · [Starter](../../../rust/starter/README.md)

## Release decision

Use synthetic workspaces for development. A first internal trial should run a single read in shadow mode under a named product owner. Require an explicit review before exposing results to users, enabling writes or adding third-party applications. A complete release decision needs evidence from the intended deployment. This preview supplies a protocol implementation, examples and local checks. No deployment, external publication or live-account validation is included.

The host, operating system, authenticated control services and storage boundary are trusted components. Treat requests, headers, tool arguments, descriptors, old responses, retries and model-generated text as untrusted. A dependency or administrator that controls the host can subvert an in-process SDK. Use isolation, least privilege and independent audit at deployment.

## Before accepting a request

- Build from the intended commit and check the reviewed digest through a separate channel. Keep the Cargo lockfiles, toolchain identity, dependency inventory, feature selection, target, native library versions and final binary digest together. Approve licenses and rerun advisory checks on the date of release.
- Keep the Rust library in the trusted product host. The demonstration programs accept synthetic inputs and some contain test-only key or provisioning paths. Exclude all examples, fixtures, replay drivers, development dependencies and review features from the deployed process.
- Choose the product origin, Accounts issuer, OAuth clients, application id, allowed agent origin, scopes and current contract pin during provisioning. A token, discovery document, tool argument or model cannot supply these settings.
- Give the application only the read and write access it needs. Keep publisher credentials out of the serving process when possible. Use separate short-lived runtime identities, authenticated connections and a secret manager. Keep account, event, deployment and release permissions separate.
- Have one authoritative source for ownership and each grant. Provision at the owner. Serialize updates against a durable high-water mark. Keep a protected record of every ended lifetime and a restoration point outside the database being restored. A missing history is a reason to hold.
- Use independent clock health and monotonic deadlines. Refuse rollback or uncertain observation time. Keep UTC milliseconds for the owner. Convert to seconds explicitly for signed token and webhook checks. Preserve exclusive expiry boundaries.
- Test denials with a second workspace, same record spelling, another session of the same person, a separately enrolled agent, a reinstated installation and two distinct records at the same home. Test the old grant after restart and after a new login. Require both permission and identity before returning a cached result.

## Limits the host must enforce

Stop oversized input before buffering. The parser provides a second line of defense after allocation. Bind sockets, queues, concurrent work, CPU, response size, storage, retry volume and tenant spend separately. Choose ceilings from measured operating conditions and an in-flight service budget. A local semaphore cannot enforce a fleet-wide quota.

| Boundary | Preview ceiling or behavior | Response |
|---|---|---|
| General wire JSON | 512 KiB, nesting through depth 48, 100,000 values, integers through 2⁵³−1 in magnitude | Refuse ambiguous, malformed or oversized documents before domain handling |
| Application HTTP | POST, JSON, 64 distinct field names at most, 32 KiB of combined name and value bytes, 16 KiB per value, 128 bytes per name | Validate framing and authority upstream. Preserve raw path, multiplicity and body |
| Serial tool connection | One authenticated identity, one supported family, at most 4,096 request ids | End on protocol failure. Reconcile a pending write before resuming |
| Discovery | One selected workspace, one bounded view of up to 25 descriptors | Require complete comparisons and current policy for any subsequent call |
| Accounts | 120 seconds for the key view, 900 seconds maximum for a person token, 300 seconds for a direct agent | Apply the earliest binding, deadline and local withdrawal |
| Signed logout | At most 24 KiB of form bytes and 120 seconds of signed lifetime | Require the configured client and the signed subject and session together |
| Directory lookup | At most 5,000 ms end to end | Discard late, cancelled, unrelated or repeated answers |
| Inbound Events | Signed timestamp window at most 300 seconds, raw body within the wire ceiling | Require exact subscription and secret, retain deduplication independently of timestamp tolerance |
| Outbound Events | 256 KiB encoded submission, 64 KiB response, 10 seconds per call at most | Shorten for lease, token and host deadlines. Disable implicit retries and redirects |
| Application outbox | 660,000 ms lease, eight automatic attempts, retry hint capped at one day | Stop stale claims. Keep dead letters for authorized review |
| Capacity review | One to eight metrics, 24-bit homes, at most 4,096 new splits per window | Hold an incomplete window, impossible revision or overloaded home |

See [raw input rules](../../../rust/sdk/src/wire.rs), [HTTP](../../../rust/sdk/src/mcp/http.rs), [logout](../../../rust/sdk/src/auth/logout.rs), [publisher requests](../../../rust/sdk/src/delivery/http.rs) and [workload reports](../../../rust/sdk/src/workload/codec.rs). Smaller local limits are often appropriate.

### HTTP and tool sessions

Use a hardened HTTPS server or edge with an explicit allowed authority and path. Enforce certificate and host validation for all outgoing destinations. Verify framing, connection limits, request deadline and body size before constructing `Incoming`. Reject conflicting singleton fields before a proxy merges them. Disable transparent decompression on this route. The strict product binding rejects browser origins and cookies. Keep browser sessions and CSRF protection at the intended web host.

The 2025 handshake family supports the March, June and November revisions listed in [the implementation](../../../rust/sdk/src/mcp.rs). The per-request profile pins 2026-07-28 and checks method and operation mirrors. Select a family once. Do not widen it silently on failure. Copy status, headers and bytes from the response to the original caller. Keep the cache policy and content-type protections. Treat tool descriptions, names, error messages and responses as data when giving a model context.

`Gate::prepare` bounds local work. Use the verified workspace for identification. Charge the exact subject before opening protected storage. Release only after the operation ends, including cancellation or rollback. Bound admission at the transport too. A host that schedules work and immediately drops its Rust guard has stopped accounting for the work.

### Admission during cancellation and regrouping

1. Set separate process, authenticated workspace and cell limits. Give each replica an explicit share of any service budget. Cloning a gate shares state in one process. Creating another gate gives it separate counters.
2. Keep a pending reservation while verifying the request. Bind the verified workspace and record once. If the application stops between stages, drop its pending or identified handle. After admission, keep the permit with the actual work if the transport goes away. Never return a slot for a detached write until its outcome is settled.
3. Compare the current revision before applying a new grouping. A competing update requires a new observation. A capacity hold leaves the current revision and all other charges intact. Avoid immediate retries under pressure.
4. On a refused call the gate refunds the acquired charges. Do not subtract them in application code. On a successful call the route on the ticket is historical. Recheck the current writer in the transaction. Dropping the ticket refunds the cell that accounts for the home today.
5. If an invariant fails, stop intake. Reconcile live work, ownership and pending operations independently. Replacing a closed gate while tasks still hold permits can admit too much work.

For the [local isolation checks](../../../rust/checks/README.md), build the examples with the documented `--all-features --bins --examples` flags. The Field Notes test host requires `access-review` for the private delivery and access drivers. The default binary refuses those commands. Exclude the test feature from service deployments.

### Credentials and enrollment

Load a trusted ES256 public key set for the configured issuer. Reject unknown keys, stale observations and conflicting key history. When a refresh or retirement changes state, persist that state even on a refusal. The [checkpoint](../../../rust/sdk/src/auth/checkpoint.rs) contains public key material and withdrawal references. Protect its integrity, access and monotonic version. Verify the high-water mark before restoring a backup. The local marks have a fixed ceiling of 4,096 per set. A closed verifier requires an independently reconciled replacement. Clearing withdrawal state to restore availability is unsafe.

Admission to the product is a separate transaction from signature verification. Bind the approved credential, app, client, issuer, subject, workspace, membership or agent identity, Accounts installation generation and product grant revision. A person needs current membership data and session evidence. A direct agent needs its own permission, declared agent scope, allowed tool and Govern origin. A renewed bearer must be independently admitted. A caller may never enroll itself.

Use only the strict Accounts logout profile on this route. Supply exactly one `logout_token` form field in the supported media type. Verify its signature, purpose, audience, subject, session, event and times. Recheck freshness and key status inside the same transaction as the durable denial. A repeated signal is idempotent. A notice can arrive before the first local use. Apply client-specific denials across all workspaces of that session while keeping other sessions isolated.

### Installation changes and bus notices

Keep a distinct secret per subscription and installation. Reject duplicate signature or subscription fields. Verify the original bytes before decoding. Persist the exact subscription, workspace, product lifetime, event id and body reference with the local consequence before acknowledging. Treat conflicting replay as an incident. A delayed notice may narrow authority. A notice alone never restores a grant, enrollment or deleted data.

Apply current removal, role, team and version evidence to all protected paths. Include inspection, receipt lookup, redrive and repeat reads. Reconcile gaps against the authoritative control store. A successful webhook acknowledgement proves that the receiver accepted that message. Observe access separately after delivery, redelivery, a fresh login and a reinstall.

## When the outcome is uncertain

| Observation | Immediate response | Evidence required to resume |
|---|---|---|
| Reply lost after an edit | Stop new attempts for that intent. Inspect the saved operation at its current owner | Matching complete request and receipt under current authorization, or a definitive safe retry using the original identity |
| Issuer unavailable or key history lost | Hold affected work, including open streams and retries | Fresh authenticated observations and verified continuity from the last trusted decision |
| A writer, range file or header disagrees | Quiesce the range and fence former writers | Independent inventory, complete change history, canonical current pin and a checked live writer |
| Consumer observes removal, then restoration | Keep old credentials, approvals, attempts and grants closed | Independent re-enrollment under the new grant with a new operation where appropriate |
| Publisher loses the reply | Keep the original event and delivery identity. Mark an uncertain attempt | Receiver evidence or the normal idempotent retry under a live claim |
| A worker loses its lease | Stop sending or settling from that worker | A new durable claim against the current row and current authority |
| Repeated refusal or exhausted attempts | Keep the dead letter private. Review the exact cause | Operator approval and proof of the same allowed grant before redrive |
| A measurement is missing or stale | Preserve current placement | A complete, authenticated window with correct independent totals and revision |

The publisher selects Accounts `/oauth2/token` or Events `/v1/events` through a typed target. Map each to the separately configured HTTPS origin. Keep Basic credentials on the token request and the scoped bearer on the event request. Drop the body on any destination mismatch. Carry the generated trace context. The receiver still needs its own current authorization and idempotency check. A sender cannot prevent a concurrent remote withdrawal between local check and remote receipt.

## Storage, recovery and privacy

Field Notes uses one trusted directory and a private SQLite writer. Use trusted directory ownership, deny links to untrusted paths, allow only the service account, protect temporary storage, journaling files, backups and logs, and verify store identity before use. Plan durability and replication for the actual infrastructure. Exercise disk exhaustion, unavailable keys, retry storms, owner failure and cancellation while blocked on a lock. Validate backup restoration against an independent monotonic record. The sample cannot supply distributed consensus, a backup policy or secure erasure on its own.

Keep public metrics bounded. Record counts of admission holds, stale or unavailable observations, policy denials, pending intents, oldest outbox age, lease losses, duplicate deliveries, dead letters and reconciliation results. Record resource peaks and changed leaf counts per reviewed service tier. Use low-cardinality labels. Keep tokens, identity bindings, issuer material, installation identifiers, tenant keys, full URNs, signatures, prompts, tool contents, receipts, operation ids and per-home examples out of ordinary telemetry.

Define retention and erasure separately for content, receipt identity, delivery history and denial evidence. Deletion and an old backup must not bring erased content back into service. Keep access to recovery material narrower than application access. Review the minimum evidence needed to preserve a user's withdrawal without retaining their original data.

## Promotion and rollback

1. Record exact source, contract, dependency, adapter, schema and runtime versions. Require a named reviewer for every trusted boundary.
2. Confirm clean build, locked dependency verification, wire agreement and local fault checks. Then test authenticated deployment channels, secret rotation, rate limits, alerting and recovery on isolated infrastructure.
3. Compare a read in shadow mode. Include denied requests and mismatched workspaces. Never duplicate a write while comparing implementations.
4. For a write trial, drain old work, transfer one bounded range with an independently verified fence, verify the full record and pending histories, then enable the new owner. Stop for any missing row, disagreeing grant, ambiguous acknowledgement or unexpected exposure.
5. To roll back, stop admission first. Preserve denials, receipt bindings, pending events, key retirements, deletion records and new ownership decisions. Reconcile uncertain effects. Move ownership back only under a fresh, increasing revision after verifying that the previous code can enforce every retained decision. Keep the range closed if it cannot.

External adoption requires a security review of the deployed adapter, a credential and data-handling review, licensed redistributable dependencies, signed release provenance, tested upgrade and rollback, production capacity and recovery evidence, compatibility commitments and an incident contact. No collection of local test passes can guarantee security.
