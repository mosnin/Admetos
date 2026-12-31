# Application protocol v1

[Architecture](README.md) · [Quickstart](quickstart.md) · [Operations](operations.md)

This profile defines the SDK's supported path through manifest v1, Admetos OAuth, JSON-RPC over MCP Streamable HTTP and the existing event bus. The SDK uses the existing service protocols and private versioned structures for the tasks below. `FleetWindow` describes [fleet concurrency and handoff](fleet.md) under a fixed budget. `AppContract` captures private application declarations for build comparison. `CellLayout` controls grouping, `LayoutEntry` records a reviewed change, `RecordReceipt` identifies an observed commit and `InstallationSnapshot`, `PrincipalQuery` and `PrincipalDecision` carry private access information. `WorkloadWindow` and `WorkloadReport` bind a private [joint capacity review](geometry.md) to one source interval. `OwnerBinding` and `OwnerSplit` describe [physical SQLite placement](owners.md) and the confirmed transition to two children. `RangeBinding` and `RangeSplit` preserve exact intervals. `WriterJoin` records [the return to one writer](contraction.md) at both sources. The index in [api.json](api.json) covers the TypeScript surface. Wire behavior lives in `@admetos/contracts` and the service specifications under `platform/docs/specs/`.

## 1. Declare once

`defineApp({ manifest, tools })` derives the manifest's pinned policy declarations and the MCP catalog in lexical tool order. The caller supplies only `mcp.url` in the manifest input. A tool has a description, input and output object schemas, installation scopes and a policy. Optional `agents`, `keyArgument` and `acceptsIfMatch` change server behavior. Keep this module free of handlers, credentials and product storage. Build both ends from a reviewed revision.

- Use object schemas that preserve the JSON value exactly. Extra top-level fields, coercion, stripping a nested value or manufacturing a missing default cause validation to fail. A portable schema has no hidden side effects. Use explicit strings for 64-bit ids, money or decimals outside the safe JSON number range.
- Declare 1–500 tools. The federated name `<app>_<tool>` uses 1–64 ASCII letters, digits, underscores or hyphens. A declared target must name a real argument. On a call it must hold a local URN of a declared kind. Every routed tool must declare a target.
- Require at least one installation scope and list it once. Agent tools require an explicit app-wide grantable agent scope set and a per-tool opt-in. The app cannot grant a scope by advertising it.
- Declare the true effect, irreversible operations, sensitive areas, environmental facts, spend, affected recipients and any inverse. Default tool output is untrusted. Promote output only under the platform's reviewed trusted-output policy.
- Expose `GET /.well-known/admetos-app.json` at the homepage origin. A successful discovery request is public and grants no tool access. Register and install through Accounts. A change to the live catalog needs matching registration and grant review.

### One read on existing data

A [read-only starter](first-read.md) uses the same manifest v1, typed tool, policy target, agent opt-in, signed delivery and negotiated invocation. Authorize before the handler. Recheck the installation lifetime, grant revision and product permission against the actual row in a single local transaction. Require the source's own workspace, installation and URN. Reject inconsistent bindings. Distinguish absence from failure to obtain the row. Validate the public fields and detach them before releasing the transaction. Match the caller's expected URN even on a typed success. No new wire version, effect, read receipt or cross-service transaction follows from the template.

### Compare builds in private

`AppContract` v1 holds the normalized manifest with MCP and one entry per tool in ascending name order. Each entry records its description, input and output JSON Schemas, ordered scopes, `agents`, `acceptsIfMatch` and optional `keyArgument`. Both schemas describe closed objects. The validator checks coverage, applicable scopes, required fields, key placement and declared links. It does not evaluate every schema keyword. Use `captureAppContract` with the reviewed `defineApp` output. Do not derive a baseline from a caller-filtered catalog.

`formatAppContract` emits stable UTF-8 JSON with sorted object keys. `readAppContract` accepts the emitted spelling or compact `canonicalJson` with an optional final newline. CRLF converts to LF. Array order counts. The reader requires exact normalized content, a maximum of 16 MiB and at most 64 levels below the root. Duplicate keys, unsupported versions and files that would silently gain defaults or drop fields fail. Keep the full unfiltered catalog private. Serve only the manifest on the well-known route.

The [review procedure](versions.md) separates a digest over this whole declaration from the workspace policy digest. Neither digest attests to executable behavior. The comparator runs offline and leaves controls, grants, tool selection and installation review with their existing owners.

## 2. Authenticate at every boundary

| Boundary | What the verifier accepts | Additional check |
|---|---|---|
| User or agent → workspace gateway | Gateway credential for that workspace, including the existing scoped MCP access key path | Current installations, pinned declarations, Govern decision, floor, taint, mandate and limits |
| Gateway → app | Accounts `at+jwt` for `urn:admetos:app:<id>` | Verified caller kind, current access, relevant scopes, target and app-local rules |
| App ingress → private owner | The app bearer forwarded only to the private binding | Verify it again, recompute the home and contract, compare the route stamp and fresh local decision |
| App → Events | Installation machine credential with `events:publish` for the bus | Matching source, namespace, workspace and actor rules. A live agent event also needs app-bound agent proof. |
| Events → webhook | Signature over the original body using the subscription secret | Verify the bound workspace, filter, current installation lifetime, event identity and allowed publisher |
| Web callback → app session | A consumed, browser-bound authorization response, matching ID and access tokens | Verify workspace, current membership, product policy and session lifecycle |

`principalVerifier` uses a token hint only to select the strict verifier. A failed agent check cannot fall through to a person. A person gets a member role and the membership snapshot in the verified token. Accounts can add its own `<issuer>/oauth2/userinfo` as the only second audience when `openid` was granted. Agent tokens have one audience, a lifetime of at most 300 seconds, the platform agent authority and the corresponding agent identity. Unknown agent scopes are refused. Machine callers and delegation via an `act` chain are outside this handler profile. Reject access on expiry. An app must never use an ID token to authorize tools.

`signIn` is the confidential web flow. `begin` generates state, nonce, S256 PKCE and a separate random browser binding. The verifier remains on the server and the browser gets an HttpOnly, Secure, SameSite=Lax, host-only cookie. A new attempt replaces this browser's cookie. Pending attempts last five minutes by default, ten at most. `finish` requires the registered HTTPS callback, a matching issuer and browser, consumes the attempt atomically **before** the token exchange and verifies both tokens. `orgHint` suggests a workspace. `expectedOrgId` requires one. Credentials are retrieved explicitly with `credentials()`. ID and access claims still contain private data. Never log the returned object. Set the host's session and apply `clearCookie` separately.

### Internal service requests

A service host can import `requestServiceJson`, `ServiceRequest` and `ServiceReply` from `@admetos/sdk/http`. Supply a fixed, trusted HTTPS `baseUrl` and an array of unencoded path segments. Optional `query` is a `URLSearchParams`. Use `bearer` for a GET or add `json` for a POST. The alternative form POST uses `clientId`, `clientSecret` and `form` together. Never supply the service destination from model output, request input or a product reply.

The helper makes one attempt with no redirects, cookies or ambient credentials. The default ten-second deadline includes the bearer provider, transport and body. The response budget defaults to 1 MiB with a 4 MiB maximum. Opt into `empty204` only for a POST whose protocol permits that acknowledgement. Validate the returned `status` and `data` against the expected principal, scope, lifetime and operation before use. An error status can carry empty data. A transport failure after dispatch can represent a committed operation. `parseWireJson` checks structure, Unicode and duplicate names. It cannot check authorization or the domain schema.

A gateway exchange may supply `catalogBinding` from the current Accounts catalog. The server check and echo together bind that token exchange to the observed installation and grant. A digest is only an equality precondition. Every service still authenticates the caller and authorizes the operation.

### Short web sessions v1

For a confidential product, [`webSessions`](web.md) owns a separate pending namespace, an opaque server handle and a verified end marker. It requests `openid`. Issue only after the existing exchange, with matching person, workspace, client, signing key and Accounts `sid`. No refresh or token forwarding. Require current product authorization, recorded grant and unexpired tokens on every use. `read` accepts GET. A change and local sign-out require a same-origin POST and a proof bound to that browser. Do not send this proof in a URL.

- Pending home is `homeOf(appId, formatUrn(appId, "web_pending", state))`. One current `__Host-` pending cookie is bound by digest. A verified callback consumes the row before exchange.
- The end key is `storeKey("web-end", appId, serviceBase(issuer), clientId, subject, sessionId)`. Use `stableHash` of that key as the local id of a `web_session` URN. Its home in the private app space gives the six routing digits. These are placement hints only. Compare the full end key.
- `__Host-admetos-<appId>-session` carries `adm_web1_<six lowercase hex digits>_<32 random bytes as unpadded base64url>`. The lookup uses `argumentsHash` over `["admetos.web.session.v1", appId, issuer, clientId, redirectUri, handle]`. For the form proof use `admetos.web.csrf.v1` in the first position and replace the digest prefix with `adm_form1_`. Use the normalized issuer throughout. Set Secure, HttpOnly, Path=/ and SameSite=Lax, without Domain.
- `webVersion: 1` retains the verified person principal, Accounts session id, absolute expiry and local grant. Never store the handle, form proof or tokens in this row. Take the earliest of the access and ID token expiries, access issuance plus 900 seconds and local creation plus the chosen cap. Validity ends at equality.
- Accept a single `logout_token` field in a bounded URL-encoded POST at the exact endpoint. Verify the Accounts ES256 `logout+jwt`, issuer, single client audience, event, no nonce, issued-at time, expiry within 120 seconds of issuance, `jti`, `sid` and `sub`. Persist the exact end marker once even before a browser exists. Return 200 after commit or a duplicate, 400 for unverifiable input and 503 for a failed store operation. A marker is scheduled for cleanup 930 seconds from receipt. This needs a 30-second clock bound and no new issuance for an ended Accounts session.
- Keep browser state separate from product records, gateway credentials, actor permissions, API scopes and application events. A server cannot observe a missed notification here. The finite cap remains mandatory even with monitoring.

### Product attachments

The [Drive binding](attachments.md) uses an existing OAuth resource. The confidential backend requests `urn:admetos:app:drive` with `drive:app` as the sole granted scope in one active installation. It identifies the installing organization and application. Retain the original user's or agent's identity inside the product and recheck report permission independently. The machine grant has no delegation to act as that person or agent.

`POST /v1/uploads` returns the private upload token. Status, part, completion and cancellation requests authenticate with only that token. Observe `GET /v1/uploads/{id}` before resuming. Parts are one-based, ordered by position, 8 MiB except the tail, with one empty part for zero bytes. For completion compare the file and version reported by the ticket with the current authorized metadata. A later current version leaves the original superseded. A missing ticket gives no evidence of absence. File reads obtain a signed, version-specific URL for internal consumption. Request its content without either bearer. Never use a file name, a ticket or a successful scan as product authorization.

### Application meter v1

Send the same [strict request](../../../schemas/meter-request.v1.schema.json) to `POST /v1/meter/inspect` or `POST /v1/meter/submit`. Use `application/json`, strict UTF-8, a 16 KiB request and response limit, no redirects, no ambient cookies and no automatic retries. Present only a Billing machine grant with `wallet:charge`. Match the authenticated product and immutable workspace. Verify any agent in the product before constructing the request. The owner must authorize the complete operation.

The top level contains `meterVersion: 1`, `orgId`, `appId`, `agentId` (verified Govern id or explicit null) and `action`. A keyed action carries `idempotencyKey`, exactly one of `micros` or `credits`, and an optional description. One credit equals 1,000 micros. Use integers. Keep decimal quantities as exact strings.

| Action kind | Additional fields | Normalized request |
|---|---|---|
| `usage` | `meter` and optional `quantity` | Keep quantity spelling and units |
| `hold` | Optional `meter` and `ttlSeconds` | Absent TTL becomes 900 seconds |
| `capture` | `holdId` and optional `meter`, `quantity` and `final` | Absent final becomes false |
| `release` | Only `kind` and `holdId` | No operation key or amount |

The [reply](../../../schemas/meter-reply.v1.schema.json) carries `meterVersion: 1`, `binding` and `observation`. Compute `binding` with `argumentsHash(["admetos.meter.v1", normalizedRequest])`. First apply the defaults above. Leave all other omitted fields absent. Use the canonical JSON and digest rules below. The binding correlates an answer with the question. Authenticate the service separately. Billing matches the original scoped key, route and parsed body, including legacy operations, then matches the hold's immutable agent for capture or release.

- **Inspect** returns 200 with no replay header. A keyed operation reports `recorded`, `unseen` or `conflict`. Release inspection reports `current`. Treat these as observations at read time. There is no promise that an absent key will stay absent.
- **Submit** returns 201 on a new keyed operation, or 200 plus `Idempotent-Replayed: true` for replay. A release returns 200, including that header if the hold was already closed. Require a closed hold on release submission. Never accept an unseen or conflicting observation as success.
- **Match** the binding, kind, exact fields, positive debit amount, units after conversion, actor, meter, quantity, entry id format and hold link. A capture with no supplied meter inherits its hold's meter. Require total captured at least this debit and a captured state for a final charge. In an open hold, a positive remainder plus captured funds equals the reservation. Closed holds report zero remaining. A captured hold includes a debit. Released and expired holds had funds left to release. A recorded charge can outlive its reservation.
- **Refusals** on submit use a [bound response](../../../schemas/meter-refusal.v1.schema.json) with `error`. For usage or hold, accept `insufficient_funds` at 402 or `budget_exceeded` and `over_per_action_cap` at 403. At 409, `idempotency_conflict` applies to keyed actions, `hold_not_open` to capture or release, `hold_expired` and `over_hold` to capture. Other responses, including unbound 403 and 404, supply no receipt. An error after sending can hide a commit.
- **Persist** the [private plan](meter.md) before submitting. Format 1 contains the normalized request, canonical Billing base, installation id and local grant revision. Keep the dispatch claim at the product writer. Keep credentials out of that record. A different installation must never adopt an old plan.

## 3. Establish and end access

`lifecycle(app)` materializes the application's local view. Its privileged mutators accept facts the host has already verified. None is an HTTP endpoint. Keep directory and record owner clocks synchronized.

| Operation | Rule |
|---|---|
| `install` | Supply the Accounts installation id, actual granted scopes from this manifest and the expected prior revision. Use zero for first installation. A fresh lifetime receives a random UUID. Refreshing a live grant advances its revision. |
| `snapshot` and `applySnapshot` | Copy an installation observation from an authenticated, current private directory to one owner. Bind app and org, use milliseconds, accept at most 60 seconds, reject rollback and conflicting equal revisions. A copy cannot issue or extend another copy. No list of callers travels in it. |
| `enroll` | Supply verified person id, complete role, teams and membership version. Require fresh evidence to replace an existing membership. An erased person cannot rejoin. |
| `admitAgent` | A privileged admission for an explicitly enabled, currently authorized agent in this installation. An agent-revoked mark is terminal for that id. |
| `authorize` | Compare token age, key retirement, installation, effective tool scopes and exact person role, team set and membership version or agent admission. Combine with product policy and record permissions. Return the current grant, or null. |
| `apply` | Only after verifying the event and lifetime. Apply bound Accounts system events. A newer role/team footing replaces the previous one. Equal-version conflicting evidence closes access. A membership notification cannot create a new member. |
| `eraseReceipts` | Remove one bounded page of an erased person's indexed local attempts and receipts. Retain the deny marker and shared work. Schedule until `more` is false. Scrub application data, other stores and backups separately. |

An installation revision identifies a grant **inside the product**. It is distinct from the Accounts row id, membership version, credential timestamps, cell revision and record version. Accounts may reuse an installation id after removal. A verified removal followed by installation must yield a new local lifetime and rotate secrets. A deleted organization remains closed. On refresh require a freshly issued token. Use authoritative reconciliation to detect a missed removal before refreshing a projection.

A valid snapshot confirms only what its issuer observed. It is plain structured data without a signature. Never accept one from a user, agent, URL, tool argument or public header. A deployment must authenticate the directory, bound its replication lag, deliver withdrawals, check key retirement on every owner and refuse work if evidence is stale. A locally atomic access check cannot see a remote change that has yet to arrive.

### Optional partitioned directory

The default path keeps membership next to the record. Use the private directory path only where a bounded delay in observing a withdrawal is acceptable. This can remove the need to replicate a large workspace's roster to each record owner.

1. Use a separate, private set of bindings. Compute `principalHome(appId, orgId, actor)` with the verified workspace and actor. Its subject is the app's `principal` URN with id `stableHash(JSON.stringify([kind, id]))`, both unsigned lanes as eight lowercase hex digits each. Place that URN by [geometry v1](geometry.md). Collisions are normal. Store and check the exact workspace, actor kind and id.
2. Install the current private observation on each active owner. Only the authoritative principal directory needs that person's verified enrollment or agent admission. Sync withdrawals and key retirement. The host authenticates each private hop and checks the actual service binding against the requested name.
3. At ingress and separately at the record owner, call `registry.directory({ store, maxAgeMs, check, permit })`. Use its `authorize` as the service check and its `current` inside `records`. The trusted `check(home, question, signal)` callback calls `registry.checkPrincipal(store, boundName, question, signal)` at **one** directory owner. A typical routed tool call therefore takes two principal checks. Discovery and handshakes can add more.
4. The v1 question carries a fresh UUID nonce, application, workspace, token times in seconds, optional signing key id, actor kind and id, and for a person the role, teams and available membership version. No bearer, product arguments, action or scopes cross this interface. The answer binds the question by its canonical hash and returns the current grant, check time and expiry in milliseconds. It is usable only on the authenticated private channel.
5. Supply `maxAgeMs` explicitly from 1 through 5,000. Charge the full local round trip against it. Stop at the first limit among this deadline, the directory decision's expiry, either installation lease and token expiry. Never use a caller's clock. A failed refresh replaces earlier evidence. A new request requires a new observation even for the same action. A known local withdrawal always wins. The synchronous `permit(tx, request)` must return true for the current record and product rules.
6. A remote removal **after** the directory read can be invisible to a transaction already in flight. A test demonstrates the surviving request at 999 ms and denial at 1,000 ms. Source event lag and clock error add to the exposure. A short deadline cannot compensate for stale enrollment at the directory. If there must be no gap, serialize the relevant access mutation and the product operation under one authority.

The live fixture in `e2e/test/sdk-owner.worker.ts` shows the two private SQLite-backed Durable Object namespaces. Its environment injects synthetic enrollment and a fixed short-lived installation snapshot. A deployment must implement an authenticated refresh and reconciliation path.

### Private directory batch v1

An application can choose [one private batch port](directory.md) between its own authenticated services. It leaves every v1 question, answer and local permission rule intact. There is no public HTTP route, MCP capability, new user credential or automatic negotiation. Keep the individual port available through rollout.

1. Authenticate the sender and recipient out of band. Enforce byte and deadline ceilings in both directions before accepting input. For compact JSON v1, a 256 KiB body limit accommodates a full packet. Reject duplicate names and unknown fields. Never log a packet.
2. `PrincipalBatch` is an object with `batchVersion: 1`, `appId`, `orgId`, positive integer `layoutRevision`, `cell` and `questions`. The cell is the exact binary leaf of the pinned private layout, including the empty string for a root. Require one through 32 strict questions with unique nonce strings. Every app and workspace must match. Reject the entire request if any address falls outside this binding. A revision alone cannot identify a control plane. Pin the app, domain and authoritative cut on each side.
3. Resolve each exact principal home from its question within that binding. Perform a separate authoritative check for every live question. A refusal or per-item store failure gives a null entry. `PrincipalBatchResult` contains `batchVersion: 1` and `answers` in question order. Require one entry per question. No two affirmative answers can share a query hash.
4. Refuse all entries on transport failure, an invalid envelope, cardinality mismatch or a malformed decision. Within a structurally valid result accept a non-null entry only at its original position and only if its hash equals the canonical hash of that exact question. Check the individual start time, current time, own deadline and expiry. The outer directory still checks the live installation and grant and invokes the local product rule inside the transaction. A grouped transport gives no joint snapshot of different principals.
5. Each pending or dispatched question consumes one local position. No stopped caller may receive a decision. Pending cancellations can free a position immediately. Dispatched positions remain occupied until the operation settles. Close the shared transport when all active callers stop. No blind retry or fallback can revive an unanswered question.

## 4. Negotiate and invoke

By default `connectGateway` sends `initialize` and `notifications/initialized` before calls. It negotiates one of `2025-11-25`, `2025-06-18` and `2025-03-26`. The workspace URL uses `/<slug>` or `/<slug>/all`. The default connection supports [discovery by app id](discovery.md). Reserve `mode: "all"` for a full tool inventory. Each page can require another read of the entire directory. `list` returns a single page. `tools` requests pages as consumed, rejects a repeated cursor and fails on the configured bound. An installed tool is called as `<app>_<tool>` at the gateway and by its local name inside the app.

An opted-in gateway and client can use [MCP 2026-07-28](mcp.md) with a version on each request. The client sends `server/discover` once in place of the handshake. A gateway may advertise `com.admetos/catalog` version 1 during initialization or discovery. The [selection and observation rules](discovery.md) extend `admetos_describe` via MCP metadata. A successful page comparison binds 1–25 selected local descriptors from one filtered downstream page. The page can be cached. It grants no authority and says nothing about an omitted tool. Require the negotiated feature for page mode.

`serveApp` implements individual POSTs with JSON-RPC 2.0 and JSON replies, no stateful MCP session, server-initiated requests or SSE stream. For the MCP path the server refuses other methods. A notification returns 202 without executing a tool. Browser origins are denied unless explicitly allowed. The host still owns CORS if exposed to a browser. Discovery pages contain at most 50 tools. Tool scope filtering is a display aid. Authorization runs again when a tool is invoked.

On a [qualified invocation](discovery.md), the SDK binds the gateway outcome to the product name and input inside `admetos_call`. The optional `com.admetos/qualified-call` v1 capability lets a host preserve an operation key and source label on this path. Validate the [protected arguments](../../../schemas/qualified-call.v1.schema.json) before routing. In both forms policy must see the same product identity, input, caller and source history as on a direct submission. The gateway alone may issue a pending or uncertain outcome. Preserve its untrusted source label on tool errors.

A downstream request for the generated app can look like this.

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "method": "tools/call",
  "params": {
    "name": "save",
    "arguments": {
      "urn": "urn:admetos:field-notes:note:launch",
      "version": 0,
      "value": { "text": "One draft" },
      "requestId": "save-0123"
    },
    "_meta": { "com.admetos/idempotency-key": "save-0123" }
  }
}
```

An operation key matches `^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$`. Use opaque random values with no personal data. The `adm.r1.` prefix is reserved for record positions below. Every non-read requires one. For clients without custom metadata an explicitly declared, required string `keyArgument` supplies it. If both channels are present they must agree. A held call preserves the validated key on continuation. Strong entity tags travel in `com.admetos/etag`. The gateway uses `com.admetos/if-match` for conditional undo where declared. Normal Field Notes edits carry the expected version explicitly.

The app constructs the same `toolAction` as the gateway from the actual validated arguments. The gateway may ask for approvals and later re-evaluate. The SDK server conservatively refuses any local floor decision other than allow, even with a decision id. This preview has no approval attestation that would discharge a local obligation. Keep those effects on a service with verified enforcement. Never interpret `admetos-receipt-id`, a mandate id, a declared role, a caller-supplied tag or an approval URL as permission.

### Admit a person or an agent

Use `@admetos/sdk/ratelimit` to admit the request at a shared boundary. The product chooses its own policy. This local example gives each caller a 17-read burst and shares 20 reads across the workspace per minute, with continuous refill. Supply the stable IDs from the verified principal and the decision to let that principal read. Do not take a counter key from a tool argument.

```ts
import { rateLimitedResponse, type RateLimiter } from "@admetos/sdk/ratelimit";

type Principal = {
  orgId: string;
  kind: "person" | "agent";
  id: string;
};

export async function admitStatus(limiter: RateLimiter, who: Principal) {
  const scope = ["status", who.orgId];
  const result = await limiter.take(JSON.stringify(scope), [
    { key: JSON.stringify([...scope, who.kind, who.id]),
      max: 17, windowSeconds: 60 },
    { key: JSON.stringify(scope), max: 20, windowSeconds: 60 },
  ]);
  return result.ok ? null : rateLimitedResponse(result.retryAfterSeconds);
}
```

Pass the same limiter for every call. On a returned response, stop. On `null`, continue under the current access checks and concurrency limit. If the limiter rejects, use the host's explicit unavailability policy. A local refusal on one product cannot tell you whether a previous operation committed elsewhere. Use the [original receipt](operations.md) for that.

A batch has one through eight limits. Keys must independently identify their service, class and owner. Use one to 256 UTF-16 code units and exclude secrets. Each limit has an integer `max` from 1 to 1,000,000 and an integer `windowSeconds` from 1 to 86,400. Identical rules for one key count once. Different rules in the same batch for that key are invalid. Admission advances every distinct bucket together. Failure to admit advances none.

A full table waits for enough unrequested keys to refill. The first cold key in request order names a binding storage wait. A key is cold when absent or fully refilled. The longest wait wins, with the first named quota winning an exact tie. A refusal returns the positive ceiling in seconds. The protocol never sends the internal key to an end user. Apply the appropriate HTTP or MCP refusal profile. See [service operation](operations.md) for scope ownership, failure and rollout.

### Physical writer history

The private `owner-join.v1` schema describes a pair, fresh target, operator limits, observation time and confirmed totals. Require both ordered spans from the same actual split. Verify exact input identities and byte-identical shared state. For left and right non-header row counts `L` and `R` and shared input count `S`, the new writer retains `L + R − S`. The same subtraction applies to combined key, value and queue bytes. Record the identical decision at both permanently retired files. Replace the tree id only when the full root returns. Older split-only readers must stop on this fact.

### Private writer transfer v1

Use [the host sequence](transfer.md) for one parent and two independent target files. The stable home and the ordinary split format are unchanged. The public application transport has no transfer endpoint. Five schemas describe the private exchange. Enforce the additional invariants in `@admetos/contracts/writer-transfer` and the storage adapter at both ends. Disallow duplicate names, malformed UTF-8, lone surrogates, unknown fields and unsupported versions. A valid message carries no permission.

1. **Reserve.** Mint two distinct lowercase UUIDv4 slots, one per new authoritative file. The [plan](../../../schemas/writer-transfer-plan.v1.schema.json) fixes `transferVersion: 1`, parent, slots, exact review, byte ceiling and optional range cut. Use a private channel to install the reviewed plan locally before any pre-copy. The [stop](../../../schemas/writer-transfer-stop.v1.schema.json) fixes a fresh attempt, time, parent and shared totals and the ordered image of each child. A stopped pass always starts at the beginning, even with a seed. The stop must be independently approved on both receivers.
2. **Bind.** Every [request](../../../schemas/writer-transfer-request.v1.schema.json) and [reply](../../../schemas/writer-transfer-reply.v1.schema.json) repeats the version, slot and session digest. The pre-copy session is the plan. The stopped session is the entire stop. Validate each against the locally pinned value. Reject cross-session or cross-file replies. Bound request bodies to 2,097,152 bytes and reply bodies to 65,536 bytes before parsing.
3. **Resume.** `start` returns `position` with the durable progress and whether a seed was present, or `sealed` for the same completed stop. A window spans all source keys in `(after, through]` in SQLite BINARY order over UTF-8. The start sentinel is the empty string. A null upper edge includes the entire remaining suffix and ends the pass. A full final page may be followed by an empty page to check that suffix. Skipped rows for the other side count toward the scan. A target with no new rows in a window can still hold old rows to remove.
4. **Check or copy.** Send `replace` with an entire destination window for a cold file. For a seeded file, `compare` can return `accepted` or `different`. On a difference send `replace`. Alternatively `match` can accept or return `basis` with ordered, unique local row fingerprints. Then send `patch` with complete new tuples and increasing zero-based references into that same window. Reread the local window in the write transaction, expand the references and check the entire ordered image, bounds, row ownership, shared totals and schedules. Remove obsolete rows, apply changes and advance the cursor together. On `trimmed` repeat the same interval. A bounded prefix of obsolete local data was removed without moving the cursor. A lost reply requires a new `start`.
5. **Decide.** Only `seal` on an entirely copied, stopped and verified image can return a new `sealed` promise. Persist the promise before replying. The source checks both named promises and its own unchanged stop and image under a final local decision. Retire it permanently by replacing its data with the split and the exact stopped description in the same commit. Cancel only that exact stop before commitment. Discard the attempt's authority and retire its staged copies on confirmed cancellation.
6. **Release.** Each destination reads [the original source state](../../../schemas/writer-transfer-state.v1.schema.json) over the authenticated channel. Require `committed`, exact stop and decision, then check the exact local seal and full stored image in the opening transaction. An already active, identical binding can return successfully. `active`, `stopped`, an unrelated `retired` result and absent authority all deny an opening.

Use compact ECMAScript JSON string escaping, decimal safe integers and UTF-8 throughout. A row is `[key,value,queue,at]`. Key and value are the exact stored strings. Preserve the original spelling of JSON contained in a value. Queue and due time are both null or both present. Limit key and queue to 4,096 bytes each and value to 262,144 bytes. Exclude NUL and the physical header key. Count bytes as the UTF-8 lengths of key, value and any queue. Due time contributes to content equality. For each count and byte total require `left + right = parent + shared`, with positive space for every nonempty disjoint subset.

| Digest | Bytes after the literal prefix and one LF | Encoding of SHA-256 output |
|---|---|---|
| `admetos.writer-session/1` | `canonicalJson` of plan or stop, with no trailing LF | Lowercase hex |
| `admetos.writer-transfer/1` | Each ordered compact tuple followed by one LF. An empty image adds nothing. | Lowercase hex |
| `admetos.writer-row/1` | One compact tuple with no trailing LF | Base64url without padding |

Window `limit` is absent for up to 32 source rows. An explicit limit is 33 through 1,024. Charge the compact JSON of each tuple plus one separator byte toward the 2,000,000-byte payload limit. Check it again after expanding references. A receiver can return `trimmed` if the prior interval exceeds its row or logical byte limit. Confirm support for larger windows and row references before rollout. [Fixtures](interop.json) exercise shape and meaning separately, including a different but individually valid stop. Only the host can confirm that a read came from the authoritative file.

### Private routing and pressure

`routeApp` selects a private binding by recomputed `homeName` with `owner`, or by checked address with `ownerFor`. It forwards only the approved request components. The owner verifies the app bearer independently, repeats declaration, scope, policy and grant checks and confirms its own binding. The private comparison digest includes the product contract, normalized principal, action, grant, home, operation key, conditional tag and optional decision reference. A changed principal, condition or key cannot inherit the previous comparison. It excludes the changing cell and revision so rolling admission changes can coexist. The digest is an equality check inside a protected product network. Authenticate the private transport separately. Mixed builds that compute different digests must fail closed until both ends agree.

Choose a matched pair on both hops. `owner` and `owns` use internal stamp version 1. `ownerFor` and `ownsRecord` use version 2 and permit [ordered intervals](ranges.md). A service cannot select both. The workspace and exact target enter the approved context. The owner compares its trusted physical id and binding. Reject a mixed pair. Stop or drain earlier routers before transitioning. A changed directory does not grant access, transfer storage or settle an interrupted change.

Admission begins before credential verification. If the total or authenticated workspace is full before parsing, the server uses JSON-RPC id `null`. Once parsed it returns the request id. ADR 0062 responses use HTTP 429, `Cache-Control: no-store`, `Retry-After` in whole seconds and JSON-RPC error `-32029` with the same `data.retryAfter` and `data.error = "rate_limited"`. A private owner's positive integer wait is preserved. Missing or malformed waits become one second. These concurrency limits run alongside the platform's separate distributed rate limits.

### A bounded agent turn

`openAgentTurn(app, options)` creates one server-side session for an independently identified agent. It does not mint tokens, impersonate a person, provision a resident, grant spending authority or call a model. Use `@admetos/sdk/agents` for the existing registry and resident management clients. A specialist working on behalf of a person follows the platform's separate delegated profile.

- The host pins one app contract, workspace id, workspace slug, agent id, optional mandate, explicit local tool names and a synchronous `permit` function. Run it in trusted code. Never give the model the host, credentials, approval API or a callback that grants requests by default.
- Verify the identity of each replacement token **before** sending it. Require a valid Accounts agent token for the gateway with the expected id, tenant and slug. The gateway and downstream app still enforce current service policy and grant scope.
- Optionally set `catalogCheck` to `"page"` or `"individual"`. Check only the selected tools with the agent's own token. Fail setup on any mismatch. Individual calls can see different releases. The default uses only the local contract.
- The local catalog exposes only selected names. Require per-tool agent opt-in. Exclude irreversible, destructive, external and credential-returning tools. A write must target a record and declare the `RecordReceipt` output schema. This catalog describes reviewed capabilities. Their availability can change on any request.
- A turn has one active operation at a time, 1–100 attempted tool calls and a 1–120,000 ms deadline including initialization and time between calls. Overlap returns a local conflict. Serializing reads prevents a later write from racing an earlier result's input label. A labeled result updates the retained source if it is newer. The SDK supplies a conservative label for an unmarked, locally untrusted read. Persist relevant input provenance when retaining data across turns.
- `permit` receives a frozen copy of the exact validated arguments, policy action, scope, label and, for a change, the host-supplied operation key and expected receipt binding. Only literal true allows the call. Apply the host's current intent restrictions, target and budget. The local decision cannot fulfill an approval, grant or mandate.
- A successful read can precede another call within budget. Any non-successful read or a submission ends the turn. `submit` uses the durable caller log. It can return a previous attempt without dispatch. A stopped or closed turn cannot resume approval or send another call. Reconcile with a separate, authorized client. Per-turn limits do not impose global quotas. Use the gateway, product controls and a durable host budget for those.

### Optional read binding

A trusted caller can pass `AgentReadBinding` as the third argument of `read` or the second argument of `offer.respond`. Validate the host’s operation key before reviewing the resolved input. A declared key argument must agree. Include the operation in the frozen review and use the existing `com.admetos/idempotency-key` metadata when sending. A model reply using the binding cannot select a write. Keep the operation key outside the model’s proposal.

After a successful tool result, check that the turn is still live. Pass the frozen review and the validated, frozen structured value to `binding.accept`. Require a synchronous `true` and a still-live turn before projection. Reject a mismatch or exception as `invalid_response` with `sent: true`. If the turn expires after dispatch, the host must account for the possibility of execution. Do not retry automatically. The comparison establishes only the conditions the host checked. Some reads have product-specific consequences.

The [resident integration](residents.md) keeps the operation decision in private storage. Under `ledgerVersion: 1` the owner claims the wake batch and initial row together. At most one effect is in flight. Its key is indexed by `sending` and the first effect permanently marks `hasEffects`. An effect decision checks the current turn, key and prior state. The terminal transaction resolves a remaining send as indeterminate, commits the current resident budget and closes the turn. A failed turn may return its identified batch once only when it recorded no effects. Retryable transaction code performs no external I/O.

### Python caller profile 1

The [Python host](python.md) consumes the same private contract and record request v1. The profile adds no gateway method or service permission. Use the 2025-11-25 handshake, one workspace gateway, one independently verified agent and individual checks of 1–25 selected descriptors. There is no fallback to another protocol or a service URL. Treat all successful reads as labelled input, including reads whose service omits the label.

Callers share an operation only when the exact workspace, URN, agent and operation key select the same private log slot. A later submission with the same expectation can observe. An altered expectation conflicts. Preserve both versions of the caller row, including the original proposal label for held changes. Only a fresh authorized receipt read can supply missing evidence. Do not convert a hold or a successful approval vote into a successful save. The Python implementation can record a hold but leaves continuation to the separately reviewed host.

The [binding inventory](python-api.json) fixes this preview's Python source surface. The [paired check](python-interop.json) exercises request bytes, placement, evidence and restarts across the two runtimes. Application declarations and tools outside the [specified projection](python.md) still require the application SDK.

### One decision from a model

`openModelTurn(app, options)` is a host-side adapter for `openAgentTurn`. It uses the same identity, reviewed app, catalog check, host permission, durable submission and time and call limits. A private `tools` map supplies the selection. Its keys are local tool names. This interface changes neither the registered manifest nor the gateway protocol.

- Define 1–25 views. Supply a unique provider name and a reviewed description. `fixed` holds private input fields. `accept` selects model-proposed fields. The sets must be disjoint. The model cannot supply the `step` reference as a product argument, a declared policy argument, a key argument or a write's `version`. For a change set `intent.expectedVersion` and `intent.idempotencyKey` privately. Pin any other application-specific version fields too.
- A read must name at least one `expose` field. Selection is by top-level field. It includes the **entire nested value**. Review visible field schemas, descriptions and data for sensitive content. Use a more limited product tool where necessary. This adapter cannot decide which values are safe to send to a particular provider.
- Call `offer(names)` with a nonempty subset for one step. Send only `offer.tools` and approved context. The frozen descriptors fit the resident `ToolSpec` interface. Each includes a fresh public `step` string as the sole allowed value for that required argument. Its purpose is to distinguish delayed responses to identical-looking tools. It confers no permission. It is unrelated to an operation key.
- Pass the entire list from one reply to `offer.respond`. A single decoded call supplies `id`, `name` and an argument object. Use a fresh id of 1–128 ASCII letters, digits, underscores, periods, colons or hyphens. An empty list stops. More than one call, a missing or prior step, a repeated id, an unknown field or an invalid input ends the turn before dispatch. Never split a batch or repair a missing field on the model's behalf.
- Only one offer can be pending. Responding consumes it synchronously, before dispatch. A second response to a consumed offer cannot act on a new one. The SDK checks the proposed fields and the complete resolved input, then the agent host evaluates `permit`. It still needs explicit permission for the exact resolved call. An offer is limited to 256 KiB of descriptors. The proposal list and the projected JSON content each have a 64 KiB UTF-8 ceiling.
- Only `kind: "read"` carries a `message` for the model. Its content is JSON containing `data` and the `untrusted` flag. A successful read can precede another offer while budget remains. A `blocked` result, an exception, a `write` result or a stop is terminal. Preserve the full source from `status().untrusted` privately across retained context. Never send raw tool blocks, host exceptions, approval handles or a write's `submission` back to a model.
- Supply `turn.signal` to the provider, close in `finally` and use a trusted model adapter with its own service limits. The SDK cannot stop unrelated computation or prevent a host from disclosing private data. A provider call can cost money even when the proposal is declined. Keep scheduling, charging, policy and human review in their existing services.

### Workspace Graph context

`workspaceGraph` wraps the existing `admetos_object`, `admetos_related` and `admetos_brief` tools. A successful response must carry a valid untrusted label for the corresponding core tool. Validate the exact requested URN, resolver URL, canonical name priority and cursor direction. Keep each label with its response. Treat a missing or inconsistent result as incomplete evidence. A `same_as` name can change between calls. It never changes the authority, writer or destination chosen by the host.

A host may supply `brief` to `openModelTurn`. Preselect the exact source name, expected other names, provider-visible fields and UTF-8 budget before connecting. The gateway must allow `events:read`. Context setup consumes one call. This turn requires at least two calls. A mismatched identity set or unexpected cut stops setup. The selected, untrusted JSON travels separately from tool descriptors. Preserve the provenance on host review before authorizing the next action. See [field selection](shared.md).

`readUtf8(requestOrResponse, maxBytes, signal)` from `@admetos/sdk/http` consumes a single unlocked body as strict UTF-8 including an initial byte-order mark. The maximum is a positive safe integer. A declared or observed excess, invalid encoding or cancellation yields a typed error without a partial body. Use the untouched value when validating a signed message. A caller interpreting a JSON or SSE response may separately strip its leading mark. This helper alone cannot know whether a request was sent.

### Optional local read grouping

A product may [combine observation of a common view](reads.md) inside one serializable owner transaction. Authenticate, charge, authorize and respond to every caller independently. Recheck each grant, principal and exact target inside the transaction. Close the group before capture. Preserve each caller's operation key for its own policy and attempt record. Reuse no permission, conditional result, receipt or earlier observation. Personalized or effectful operations must stay separate. This local optimization has no wire negotiation.

## 5. Interpret the result

| SDK outcome | Meaning and next action |
|---|---|
| `result` | Matched JSON-RPC id, usable result and, for typed calls, valid output. For a write compare the receipt with the saved expectation. |
| `pending_approval` | Nothing ran yet. The tool and argument digest must match. An approval handle is optional. Use `approval(id)` to observe. Only an explicit authorized decision may invoke `resume(id)`. For a record write see [the status-only path and caller claim](approvals.md). |
| `refused` | A recognized refusal response. Check denial reasons, policy, permissions or rate limit. A new policy or business decision belongs to the caller. |
| `indeterminate` | Delivery or reply may have failed after a commit. Record the trace and read the original operation's receipt. Never immediately resubmit. |
| `tool_error` | The service reported a tool failure. Treat content as untrusted. Reconcile effects if their absence is uncertain. |
| Thrown `AdmetosError` | Inspect `code`, `sent`, optional HTTP status, `retryAfterMs` and trace id. A failure before fetch says nothing about other attempts. |

The [versioned approval read](approvals.md) returns metadata only. A compliant gateway never returns product output on a GET. The SDK returns `result_withheld` for an unrecognized observation, refuses a different handle and never falls back to the old route. Treat `resume(id)` as a possible action. Only the gateway can label a reply as an approval status using `com.admetos/approval-status`. Follow handles only at the configured gateway. Carry `untrusted` forward when output influences the next call. Agent reasoning, memory, generated code and instructions from tools remain untrusted. Never auto-execute a tool name or URL parsed from model content.

New clients cap requests at 256 KiB by default. The MCP app caps incoming bodies at 256 KiB and full JSON-RPC replies at 1 MiB, including the duplicated text representation. Gateway client responses default to 4 MiB. Signed delivery bodies are capped at 512 KiB. JSON input is bounded to 100,000 nodes and depth 48. Default request time is ten seconds with a maximum of 120 seconds. The inbox defaults to five seconds. An outer signal can cancel work. Only safe GETs may get a single retry for a transport failure, 408, 429, 502, 503 or 504 within the total deadline. MCP POSTs, login exchanges and individual publication attempts never retry in the transport.

### Error metadata v1

`outputSchema` describes a **successful** tool result. A strict client can validate any supplied `structuredContent` against that schema, even on an execution error. Putting a refusal there made a key conflict look like a client schema failure. [The validator comparison](verification.md) also covers approvals and interrupted writes.

- A tool opts in with `"_meta": {"com.admetos/tool-error": 1}` in its descriptor along with its output schema. The SDK declares this for every tool. `MCP_TOOL_ERROR_META` names the key.
- A success has structured content matching the declared record, the same JSON in a text block and no error detail key. The SDK checks the successful shape even if the client skips output validation.
- A tool error sets `isError: true`. The product supplies human-readable content. When there are error details they go under the same key in **result metadata**. Omit `structuredContent`. SDK refusals use the error code as the short text. Never interpret free text as a refusal code or authorization.
- The gateway preserves the original pending, indeterminate and untrusted-output markers. For an opted-in tool it moves structured error data into the detail key at the outer reply. A policy denial expressed as a JSON-RPC error stays a JSON-RPC error. The gateway's own status tools keep their own schemas.

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "result": {
    "isError": true,
    "content": [{"type": "text", "text": "conflict"}],
    "_meta": {"com.admetos/tool-error": {"error": {"code": "conflict"}}}
  }
}
```

`toolErrorDetails(result)` returns a single object from metadata or the earlier structured error format. It returns nothing for success, missing or invalid data, or two simultaneous payloads. Treat the returned object as untrusted and check its schema and binding. The SDK gateway client treats a reserved detail key on success, two payloads or a malformed detail as an invalid reply. A write can then be indeterminate. A valid approval or uncertainty still needs its own marker and request checks. See the [mixed-build order](versions.md) before rolling out.

### Local observation

`onService` records one local request and response at the matched MCP URL. A reserved request also records reserve and release in that order. Release may follow the response. A caller's deadline or cancellation leaves the real work charged until it settles. A forwarded HTTP 504 has different attribution from a local deadline. Count the public and private roles separately. An HTTP 200 can still carry an RPC error or explicit refusal. Only the product's transaction and verified receipt can establish a committed edit.

The [measurement profile](metrics.md) uses OTLP JSON for explicit private export, with cumulative sums and histograms, instantaneous gauges and a fixed attribute vocabulary. No public endpoint, placement metric label, grant, policy fact or retry hint follows from observing an event. The host controls collection and export. A trace id stays out of the metric set.

## 6. Commit one record

`records` requires an app, a declared kind, a record schema, a positive storage schema version, one local `AtomicStore` and a synchronous `current(tx, ctx)` callback. It can enqueue a declared version-only event. A new record reads as version zero with a null value. Every successful change advances exactly one version. A later null value is a tombstone. A deletion requires a destructive declaration. An external side effect cannot use this transaction as evidence of delivery.

```text
record key       = (workspace, subject, installation lifetime)
operation key    = (workspace, subject, principal kind, principal id, request id)
request binding  = (workspace, subject, principal, tool, arguments hash,
                    request id, next version, conditional tag or null)
owner intent     = (request hash, storage schema version, declared verb or null, new value)
```

Compute the digests before taking the lock. Inside the transaction verify cancellation, credential expiry, current access and the recorded grant. An existing operation on the same grant and intent returns the original receipt, including after a later write. A different intent or grant conflicts. Otherwise compare the expected version and any conditional tag, then write the new state, operation and queued event together. A failure rolls the whole transaction back. By default the owner retains the operation across installation lifetimes, preventing a removed installation's key from silently authorizing replacement work.

`ToolRefusal` is reserved for known rejections before effects. After a record commit or a live agent publication attempt, a broken handler reply is ambiguous. The SDK suppresses a false pre-effect refusal on those paths. A handler must await its work and respect `ctx.signal`. A captured context becomes unusable when the handler ends. External systems need their own durable intent, receipt and reconciliation.

### Optional prepared keys and finite receipt availability

An ordinary key is independent of the record version. Suppose a save commits version 1 and the reply disappears. A timer deletes the operation. The caller reads the latest version, reuses the same key and submits version 2. A writer with just a version check can accept this as new work. **Never delete ordinary operations on a timer.** Explicit erasure has a separate permanent denial requirement.

A product that can tolerate a limited period for recovering detailed evidence may offer an authorized read using `collection.prepare(ctx)`. This returns the same snapshot as `read` plus an `operationKey`. The server generates a fresh UUIDv4, removes the hyphens and uses the 32 lowercase hex digits as `nonce`. Compute the following private object using the platform's canonical JSON. The principal is the exact kind and id. The grant is the local installation lifetime and revision. No bearer, scopes or product content enter the object.

```text
protocol          "admetos.record.position.v1"
orgId             exact workspace id
subject           full record URN
principal         { kind, id }
grant             { installationId, revision }
expectedVersion   current nonnegative record version, below Number.MAX_SAFE_INTEGER
nonce             32 lowercase hexadecimal characters

operationKey      "adm.r1." + nonce + "." + lowercaseHex(SHA-256(canonical UTF-8 bytes))
```

The digest covers the seven named fields above it. [Wire vectors](interop.json) include the full synthetic input, bytes and key. The 104-character key conveys **no authority**. On every prepared change, regardless of retention settings, check spelling, reconstruct the binding from trusted identity and grant, supplied predecessor and embedded nonce, and reject a mismatch. Then use the ordinary live-grant, receipt, intent and version checks. Before commit the key does not lock the value or authorize a tool. The caller must separately pin the exact intended action.

For an opted-in change, store the eligibility deadline in the transaction that writes the receipt. Use `retainPreparedForMs` in positive safe integer milliseconds. Omission retains the receipt. A changed setting applies to new commits only. An existing scheduled receipt may be returned beyond the deadline until an explicit sweep. Erasure, access loss or a new grant can remove access earlier.

**Why a retired key stays spent.** A successful change from version `v` leaves the same record at least at `v + 1` forever in that installation. A tombstone still counts. The same key pins `v`, so the predecessor check fails. Changing `v`, installation, revision, actor, workspace or subject fails the binding. This depends on durable monotone state, unique lifetimes and every writer honoring the convention. A delayed first use can still succeed at an unchanged position. A newly issued key is a new operation, with no automatic protection against duplicate business intent.

After retirement the old operation cannot provide its receipt. A missing answer or a failed precondition on a subsequent request cannot establish that the old change failed. Keep the caller log, reconcile externally when needed and do not reissue on uncertainty. Read [the activation and recovery rules](operations.md) before enabling cleanup.

### Evidence across processes and languages

`expectCommit` validates the original arguments and trusted caller scope. `compareReceipt` distinguishes `match`, `missing`, `invalid` and `mismatch`. A v1 receipt includes the actor, organization, record, tool, argument digest, request digest, resulting version, commit id, time and optional event id. Only the authenticated owner can answer for a record. The receipt is an unsigned correlation record. It cannot establish present authority, current value, publication, billing or recipient acceptance.

Use SHA-256 of the UTF-8 encoding of the platform's `canonicalJson` with lowercase hex prefixed by `sha256:`. This procedure sorts object property names by JavaScript UTF-16 comparison, retains array order and uses ECMAScript JSON scalar spelling. Use JSON-compatible values throughout. The first digest is over the actual tool arguments. The second is over this exact field set.

```text
{
  protocol: "admetos.record.request.v1",
  orgId, subject, principal: {kind, id}, tool, argumentsHash,
  version: expectedVersion + 1, idempotencyKey, ifMatch: tag or null
}
```

The reproducible sample is in [the interrupted writer report](evidence/owners-linux-x64.json). `scripts/receipt-vectors.py` verifies the request digest independently for that fixture. For another runtime add test vectors covering all numeric and Unicode shapes used by that app.

`commitLog(app, { client, store, orgId, principal })` is a caller-side option for receipt-producing tools. A single transaction reserves the attempt **before dispatch**. `submit` returns `attempted` with a gateway outcome, `observe` for the original intention, `conflict` if the key would describe different work, or `discrepancy` for inconsistent success evidence. `lookup` reconstructs the expected operation after a restart. The log stores the exact scope and key, expected digests and version and a possible untrusted label. A newly held change records its handle, expiry, original input label if any and an optional continuation claim in the [version 2 row](versions.md). `inspect` reads a bound hold and `resume` requires a separate trusted host decision. It stores no token, argument payload or tool result. Its identifiers and digests remain private.

A crash between reserve and send can leave a permanently unresolved intention. The log chooses one possible dispatch over automatic progress. A fresh authorization and explicit new business decision are required before superseding such work. There is no global exactly-once execution claim.

### Offline record archive v1

The [record file profile](portability.md) serializes the current state of one app and workspace in UTF-8 JSON Lines. It preserves every subject and positive edit version, including tombstones. Match an independently approved description, the complete inventory, the product's schema versions, per-kind counts and both byte digests. Reject the whole import on any refusal or mismatch.

Only a private maintenance host can associate a file with a new, independently authorized workspace. A file conveys no access. The receiving transaction initializes an isolated root and records private evidence of the accepted plan. Restore reachability, policy and derived views separately. There is no new remote tool, token scope or user-facing import endpoint.

## 7. Publish and consume

- **Deferred record event.** The owner transaction queues the same event identity for every attempt. The system actor is the installed product. The data names the version and, when applicable, the initiating agent id. No user or agent bearer is saved. A durable alarm or cron must actually run the publisher.
- **Optional complete view.** `records({ publishView, ... })` replaces the version-only payload with a statement conforming to `RecordView`. Both save and delete must declare `RECORD_VIEW_SCHEMA`. Keep the publisher's increasing `revision` for the permanent subject. It travels with the owner and cannot reset with a grant. Publish marked events through `/v1/record-views` and require the exact ordered acknowledgement and `viewVersion: 1`. Every authorized delivery recipient can see the event. The current Graph audience governs Graph reads only. See [publication details](shared.md) and [migration](operations.md).
- **Owner wake.** Before changing a local schedule, arrange for host recovery. On an exclusive actor, `ownerAlarms` covers a producer before it can commit and recomputes the earliest local deadline afterwards. Use the same coordinator for every producer and for the host invocation. Host retry exhaustion requires a separate repair path. See [Operations](operations.md).
- **Shared requests.** An opt-in `drain({ batchSize })` groups consecutive due rows within a single queue by workspace, installation lifetime, revision and event type, up to 100 envelopes and 256 KiB per request. Each event retains its id, idempotency key and trace. Each call uses the trace of the first eligible event at that stage. Check the grant and claim of each row independently on both sides of token acquisition. A changed grant dead-letters that row. An unavailable access check delays it. A stale claim cannot settle the row. A remote change can still race a request already in progress.
- **Acceptance.** Require `accepted` to match the exact sequence of submitted ids. A malformed success or lost response leaves all submitted rows subject to the original retry policy. A permanent refusal under ADR 0060 dead-letters every submitted row. Each row has a separate attempt count and can reach its limit independently. An authorized redrive is always separate. The bus assigns a subject sequence at publication. Across retries, concurrent drains and ties, record versions can arrive late or out of version order. Deduplicate and refetch before applying newer state.
- **Agent activity.** Enable `agentEvents.byTool` only for a declared, targeted agent write. Await `ctx.reportAsAgent({ id, time, data })` at most once while the verified proof is live. The app supplies its bus machine token. Live access is checked around token acquisition. This path is separate from a queued system notification. Choose distinct facts and ids. Reconcile a lost acknowledgement without changing the actor or replaying a stale proof.
- **Consumer.** Verify the subscription secret over the exact original body using `admetos-signature` and its five-minute freshness window. The initial workspace and event type are untrusted lookup hints only. A successful reducer and the digest for `(app, consumer, workspace, event id)` commit together. An identical duplicate is acknowledged. Reuse of that id with another digest returns 409. An exception or asynchronous reducer rolls back. Authorize access separately in every downstream effect.
- **Leased deliveries.** For competing workers use [consumer v1](consumers.md) from `@admetos/sdk/consumers`. One reviewed position is bound to its exact creation id. A new delivery checks local authority and commits in the same inbox as a webhook using the same logical consumer and store. Settle the resulting lease through its exact position. Record ambiguous outcomes separately. A stale handle cannot prove absence of a local effect.
- **Cursor reads.** Use `eventReader` with the expected organization and an appropriate token. Treat `after` as opaque and scoped to that query. A filtered page can be empty yet advance. Apply events idempotently before advancing the durable cursor. Stop on a missing or unchanged next cursor. Reconcile a gap through an authoritative snapshot.
- **Reactions.** Preserve causation, correlation, origin chain, hop count, idempotency, budgets and taint with the existing `/safety` helpers. A version-only event lets consumers refetch what they are currently authorized to see. A notification conveys no access by itself.

### Webhook registration v1

Use a confidential client for the installed app, a verified direct machine token for the Events audience, scope `events:subscribe` and the workspace installation claim. Require `org.role` of `app`, `sub` equal to `client_id`, no session, delegated actor or agent header. Keep the token and the setup transport on the server. This extension adds no scope. The older `/v1/subscriptions` registration endpoint remains immediate.

Send UTF-8 JSON with `Content-Type: application/json` for each POST. The server reads up to 16 KiB. Do not follow redirects. Successful replies use JSON and `Cache-Control: no-store`. Paths below are relative to `/v1/webhooks` on the configured Events origin.

| Method and path | Input | Success |
|---|---|---|
| `POST /prepare` | [Request](../../../schemas/webhook-request.v1.schema.json) | 201 [Preparation](../../../schemas/webhook-preparation.v1.schema.json), the only reply with a secret |
| `GET /{id}` | Opaque id of this app's registration | 200 [Status](../../../schemas/webhook-status.v1.schema.json) including the exact binding |
| `POST /{id}/activate` | Complete [binding](../../../schemas/webhook-binding.v1.schema.json) | 200 `active` or the existing `paused` status |
| `POST /{id}/retire` | Same complete binding | 200 `{ retired: binding }` |

- **Target.** Send `webhookVersion: 1`, `orgId`, `appId`, `filter` and `endpoint`. Include `quiet` only if declared, with `after_seconds` and a `match` object. Use the exact canonical HTTPS URL with no credentials, fragment or query, at most 2,048 characters. The SDK checks the complete target against the current manifest. Events checks the permitted filter and outbound destination policy. The registration gives no permission to read another product.
- **Binding.** Events adds `id`, `installation: { id, generation }` and `createdAt`. The subscription id begins with `sub_` followed by 32 lowercase hexadecimal digits. The Accounts id and positive generation identify one lifetime. Times are nonnegative safe integers in UTC milliseconds since the Unix epoch. Compare complete parsed objects canonically, independent of member order. Require the exact subject in the request path, token, saved binding and response.
- **Preparation.** Return `{ state: "prepared", binding, expiresAt, secret }`. Require `expiresAt = binding.createdAt + 900000`. Handle the one-time `whsec_` value only inside the private key service. On status reads, the same preparation omits `secret`. A preparation is eligible for promotion only while server time is strictly earlier than expiry. It has no delivery backlog. The SDK keeps the local grant revision and requires a successful readback before returning.
- **Activation.** Require the original app, generation, current filter grant and local revision. The SDK checks authorization at dispatch and after the response. The service promotes only an existing eligible pending row and consumes it in one database transaction. Up to 50 unexpired preparations and 50 active subscriptions per workspace and app are separate allowances. Paused subscriptions occupy active positions. A newer generation can retire live predecessors of the same Accounts id in its promotion transaction. Legacy rows and different ids are outside this rule.
- **Status.** `active` has only `state` and `binding`. `paused` adds `pausedUntil`. `disabled` adds `disabledAt` and `reason` from `failing`, `not_granted` or `uninstalled`. Use the existing explicit enable route after resolving the fault. Require the same machine lifetime and current grant. Inspection and retirement of a known binding can still work under an unexpired original credential after grant withdrawal. Neither can reveal the secret.
- **Errors.** Malformed inputs return 400, missing or invalid credentials 401 and denied authority 403. A missing, expired, retired or invisible registration can return 404. A limit, concurrent change or disabled activation can return 409. A changed binding returns 412. Respect 429 and treat a 503 or interrupted reply as possibly unresolved. A repeated successful activation cannot add another registration. A repeated retirement can observe 404. Use [recovery by binding](registration.md).
- **Delivery.** For generated subscription ids the sender includes `admetos-subscription` on the existing signed POST. It selects a candidate key. It does not participate in the signature. Require one key for the selected endpoint, id, filter, workspace and app, validate the original payload and check the corresponding installation in the reducer. Preserve outer handling for any pre-existing receiver without this selector. Never try a set of private keys until one happens to match.

The four schemas cover local structure. Separately check the declared target, canonical URL, lifetime, expiry interval, binding equality, grant, destination and signature. The active state is an observation at one instant. External HTTP already dispatched can complete after a change. Enforce current authorization inside the receiving app.
