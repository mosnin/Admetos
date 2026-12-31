# @admetos/sdk

Helpers for products on Admetos: OIDC relying-party helpers (`/auth`), event
creation and publishing (`/events`), webhook signing (`/webhooks`), the
realtime port (`/realtime`), manifest checks (`/manifest`), shared-model
records and links (`/objects`), the outbound URL guard (`/ssrf`) and logs with
a trace id (`/trace`). Standard protocols underneath; nothing here is required
to integrate.

## Global MCP

Use matching releases of `@admetos/sdk`, `@admetos/contracts` and `@admetos/conformance`. The MCP subpaths have different jobs.

- **Product.** `@admetos/sdk/mcp` exports `defineMcpTool`, `defineMcpCatalog` and `createMcpProduct`. Generate declarations and wire schemas from the same typed definitions. Supply issuer verification, per-principal authorization and current record checks. A product with effects also needs durable command ownership. Pass a store from `@admetos/sdk/mcp-commands` or implement the same atomic semantics in the product store.
- **Command store.** Use `d1McpCommands(db)` with `MCP_COMMANDS_SQL` for D1 or `postgresMcpCommands(query)` with `MCP_POSTGRES_COMMANDS_SQL` for PostgreSQL. For Convex, use the internal function templates from `admetos-conformance --init-mcp-store convex --out ./commands`. The other two engine names are `d1` and `postgres`. Apply migrations separately and follow the generated README for grants, maintenance and recovery. Test on a disposable primary with `verifyMcpCommands` and `verifyMcpCommandOrder` before admitting writes.
- **Product authority.** Supply exactly one of `authorize(principal, action)` or `async loadAuthorization(principal, {purpose, signal})`. The loader returns a function that decides each candidate or `null` to deny. Load current product grants by workspace and subject. A single signed request shares the lookup across up to eight simultaneous decisions. Another page, call or status check gets a new lookup. Run quota checks for calls and enforce record rights again at use. Keep the returned function local to that request.
- **Reviewed read pilot.** Use `defineMcpRead` for the description, closed schemas and typed function. Key each implementation by its local name. Pass the complete map and approved manifest to `bindMcpReadCatalog(manifest, handlers)`. Keep one SDK instance for both steps. Supply the returned catalog and your product's live authorization callback to `createMcpProduct`.
- **Product accounts.** Use [`@admetos/sdk/mcp-local`](../../docs/specs/mcp-local.md) for reviewed reads backed by existing local permissions. `defineMcpLocalRead` pairs a record check with a query. `createMcpReadAdapter` binds the exact signed caller to an active grant and checks a same-snapshot source before returning data. The [SQLite example](../conformance/templates/local-read/product.mjs) shows all three queries.
- **One record by ID.** Declare `recordIdField` and provide a dedicated [`lookupRecord`](../../docs/specs/mcp-local.md#look-up-one-record-by-id). It receives the exact ID and tool name without any other arguments. Return a live `McpRecordGrant` before redemption. Repeat `recordId` and `minimumRole` from the final authorized projection. A mismatch withholds the value.
- **Combined record check.** On a product-owned lookup, `includeReadTarget: true` adds a frozen third argument to `lookup(key, signal, target)` for a validated read. Use `target.tool` and `target.arguments` inside a local ACL query. Listing and legacy calls retain the two-argument lookup. Keep the inputs private. Check current membership, effective role, revision and record access again at delivery. See [the Worker approach](../../docs/specs/mcp-local.md#join-a-record-check-to-a-lookup).
- **Consumer.** `@admetos/sdk/mcp-client` exports `createGatewayClient` for a trusted Admetos workspace URL. Give every call its own user or agent token and deadline. It uses the stateless protocol and follows no redirects. It has no retry loop. The lazy `pages` iterator bounds a list to 32 pages and 8 MiB, then fails explicitly. Use filtered discovery for large catalogs.
- **Recovery.** `await client.inspectOperation({token, signal, name, idempotencyKey})` checks the current subject's original intent at both layers through `admetos_describe`. It returns gateway `state`, `productState`, `assessment` and local guidance. Even two missing records do not establish a safe retry. The optional `McpCommands.observe` method must read the primary store. Check current membership and tool authorization for `purpose: "status"`. All three starters supply this read. Missing support yields `unavailable`.
- **Transport.** `@admetos/sdk/mcp-wire` supplies bounded JSON and SSE readers, protocol checks and the portable schema filter. These utilities do not authorize an operation. For static, closed product-defined argument schemas, `mcpInputSchema` from `@admetos/sdk/mcp` returns an immutable definition per Zod instance. Keep dynamic provider metadata, ACLs and payloads separate. The gateway and local product conformance runner share `@admetos/sdk/mcp-downstream` for product traffic. That transport accepts only a caller-supplied fetch adapter. Use it with a reviewed, fixed route and an exact product grant. It has no authority to request those grants.

```ts
import { createGatewayClient } from "@admetos/sdk/mcp-client";

const gateway = createGatewayClient({
  url: "https://mcp.admetos.org/acme",
  client: { name: "desk", version: "1" }
});

export async function findFiles(token: string) {
  const reply = await gateway.request({
    id: 1, token, signal: AbortSignal.timeout(5000), method: "tools/call",
    params: { name: "admetos_search", arguments: { app: "drive", query: "list files" } }
  });
  if (!reply.result || reply.result.isError === true) throw new Error("Discovery failed");
  return reply.result;
}
```

`gateway.request` also accepts `resources/list`, `resources/templates/list`, `resources/read`, `prompts/list` and `prompts/get`. Pass one listed `params.uri` for a guide or `params.name` for a prompt. The client sets the routing header. These responses carry static instructions. Retrieving a prompt does not execute it.

If `server/discover` advertises `io.modelcontextprotocol/skills`, `gateway.request` also accepts `skills/list` and `skills/get`. The latter takes the same exact `params.uri` as the file read. These are low-level RPCs. The SDK does not activate skills or approve files. Hosts loading instructions must follow the [verification and approval rules](../../docs/specs/mcp-gateway.md#skills-over-mcp). The official `@modelcontextprotocol/client/ext/skills` library checks the files in our integration tests.

For a verified read, choose a previously approved file under `http/guides.json` in the [complete client kit](../../integrations/mcp/README.md#product-guides). Call `gateway.readGuide({token, signal, approved: {server, skill}})` using the exact server and one entry of the approved index. The OAuth session binds its own token. A product URI such as `admetos://products/admetos-app-drive/SKILL.md` works through `resources/read`. The reader checks endpoint, URI, metadata, size and digest. It never activates the returned text. See the [host example](../../docs/specs/mcp-gateway.md#approved-product-guides).

Use `includeSchemas: true` on a `gateway.search` request to compare up to three admitted input and output definitions and their permission requirements. With this option the limit defaults to three and may not exceed it. Inspect `hit.details` or follow `hit.schemaOmitted === "size"` with a targeted `admetos_describe`. The option cannot run a tool. Keep all provider text untrusted.

For directory-wide ranking use `gateway.search`. It visits each app window once, preserves the previous window on equal scores and follows no business links. The default is eight hits, at most 32 windows and 8 MiB of serialized results. Choose 1–25 hits and at most 64 windows. A known `app` avoids the directory scan.

```ts
export async function shortlist(token: string, signal: AbortSignal) {
  const result = await gateway.search({
    token, signal, query: "find contract by title", effect: "read", limit: 5,
    maxWindows: 16,
  });
  if (!result.complete) throw new Error("A product was unavailable");
  return result.hits;
}
```

By default this method requires gateway support for `com.admetos/search-windows` version 1. For a gateway that advertises `rankWindows`, omit `app` and pass `windowsPerRequest: 3` to compare up to three successive windows per call. Each window still consumes one rate allowance and counts against `maxWindows`. The client reduces the last request to the remaining budget. The requested mode must be confirmed. There is no silent fallback. A malformed or incompatible response, a repeated position, a deadline or exceeding a budget rejects the request. Rankings apply to the live windows encountered. Check `admetos_describe` again before use.

Inspect results as untrusted data. Never let an argument, model response or remote record select the client endpoint, a credential or the host's credential acceptance setting. For effects, save a unique operation key with the user's intent before dispatch. On an ambiguous response, check the original key before considering further work.

The platform checkout contains `docs/specs/mcp-product-guide.md`, `docs/specs/mcp-gateway.md` and `packages/sdk/examples/notes.ts`. Start a project using the installed conformance CLI with `admetos-conformance --init-mcp notebooks --origin https://notebooks.example.org --out starter`.

### Enumerate visible product tools

Use this on a trusted host reviewing the coverage of one selected connection. The gateway must support the [inventory extension](../../docs/specs/mcp-gateway.md#live-product-inventory). A fresh, signed product listing can take longer than an ordinary search. Keep the result private. For normal agent tasks, prefer search and exact inspection of a small selection.

```ts
import { createGatewayClient, GatewayInventoryError } from "@admetos/sdk/mcp-client";

export async function visibleReads(token: string) {
  const api = createGatewayClient({
    url: "https://mcp.admetos.org/acme",
    client: { name: "connection-review", version: "1" }
  });
  try {
    const { tools } = await api.inventory({
      token, signal: AbortSignal.timeout(60_000), effect: "read", maxWindows: 32
    });
    return tools;
  } catch (error) {
    if (error instanceof GatewayInventoryError) throw new Error("Review incomplete (" + error.code + ")");
    throw error;
  }
}
```

A connected OAuth session has the same `inventory` method with no `token` parameter. The session supplies proof and identity. Omit `effect` for all visible effects. Each entry has exactly `app`, canonical `name` and `effect`. The immutable result includes `complete: true`, `windows` and `bytes` (response bodies). The method does not read product data, deliver credentials or spend read tickets.

Default limits are 32 windows and 16,384 tools. Set `maxWindows` from 1 to 64 and `maxTools` from 1 to 32,768. Every reply has a 2 MiB bound and all reply bodies together have an 8 MiB bound. The client throws on budget exhaustion, unconfirmed replies or unavailable services. Cancellation and invalid local options also stop the walk. It never returns a prefix on failure. A complete walk is a time-ordered observation. It cannot establish future execution rights or prove that a missing product was uninstalled.

### Compare OAuth inventories

For a local review, store one observation and keep its approved digest in a separate trusted location. Use a fresh login for the next observation with the same registered client, verified person, organization, endpoint, effect filter and profile bytes. The [desktop example](../../integrations/mcp/stdio/README.md#compare-visible-tools) uses this API. The profile parameter is a SHA-256 fingerprint in `sha256:<64 lowercase hex digits>` form. The SDK trusts the host to compute and approve the correct profile fingerprint.

```ts
import { validateInventoryReview, type GatewayInventoryBaseline } from "@admetos/sdk/mcp-oauth";

// session is a verified connectGatewayOAuth session.
const signal = AbortSignal.timeout(90_000);
const first = await session.reviewInventory({ signal, profile });
// Keep first.snapshot.text private. Independently approve first.snapshot.digest.

// At the next review use the exact stored text and its approved digest.
const baseline: GatewayInventoryBaseline = { text, digest };
const request = { signal: AbortSignal.timeout(90_000), profile, baseline };
await validateInventoryReview(request); // offline, before a new login if desired
const { current, differences, snapshot } = await nextSession.reviewInventory(request);
```

The snapshot uses `admetos.inventory-review/v1`, a compact JSON object ending in a single LF. The fields in order are `format`, `profile`, `salt` (a fresh UUIDv4 for an independent capture), `account`, `effect` (null for all) and `tools`. Each tool pair has a canonical name and effect in the gateway's product and local order. The local digest in `account` binds verified claims and the host profile to this comparison series. No account IDs, tokens, profiles or schemas are embedded. Treat the salted value as private, linkable metadata. The reader requires the approved digest of the exact UTF-8 bytes. The baseline limit is 4 MiB and the standard walk budgets apply.

The immutable `differences` array is present only for a comparison. Each record contains `name`, `before` and `after`, with null for absence. One scan over both lists takes O(previous size + current size) time. Only a complete walk can produce a snapshot. No prior file is modified. Keep the snapshot in private storage and handle session shutdown, including failed revocation. An unchanged list cannot establish execution rights or the cause of a permission change.

### Govern agent reads

Use `mintAgentReadToken` only inside Govern after verifying that the agent is active and that its job was approved for the specified workspace, tools and inputs. Keep the client secret and bearer away from the model. The host can perform a cross-product job without issuing a general agent token. This example uses a Drive list and an approved search term. It sends only fresh input commitments to Accounts.

```ts
import { mintAgentReadToken } from "@admetos/sdk/auth";
import { createGatewayClient } from "@admetos/sdk/mcp-client";

const signal = AbortSignal.timeout(15_000);
const reads = [
  { name: "drive_list_files", arguments: {} },
  { name: "drive_search_files", arguments: { query: approvedQuery } },
];
const grant = await mintAgentReadToken({
  issuer, clientId, clientSecret, orgId, agent, ttlSeconds: 90, signal,
  readList: {
    principal: "agent",
    rows: reads.map(({ name }) => ({ name, scopes: ["drive:read"] })),
  },
  readInputs: JSON.stringify(Object.fromEntries(reads.map(r => [r.name, r.arguments]))),
  oncePerTool: true,
});
const host = createGatewayClient({ url: workspaceUrl, client: { name: "approved-drive-check", version: "1" } });
const auth = { token: grant.access_token, signal };
const prepared = await host.prepareReads({ ...auth, names: reads.map(r => r.name) });
if (!prepared.complete) throw Error("The approved reads are unavailable");
const reply = await host.readGroup({ ...auth, prepared, reads });
if (!reply.complete) throw Error("Stop and reconcile individual outcomes");
```

`orgId` is immutable. `agent` contains the Govern id and display name. `workspaceUrl` is the matching HTTPS gateway mount. Supply a pinned `jwks` resolver when required. The default uses the configured issuer. The SDK rejects a different client, workspace, agent, audience, scope, commitment or excessive lifetime. It refuses redirects, refresh credentials and unexpected options. Never reuse `prepared` with a later token.

This example uses [one ticket per tool](../../docs/specs/mcp-gateway.md#one-ticket-per-selected-tool). Discovery spends nothing. If an exchange commits, a timeout or product error can still consume the ticket. Stop after an uncertain response. Each new grant starts a separate allowance. Require a fresh decision before issuing one.

For people, the same product can support [one-time OAuth tasks](../../docs/specs/mcp-permissions.md#choose-one-time-oauth-reads). Use the ordinary OAuth session and read APIs. The owner reviews exact arguments in Accounts. Prepare the original names and pass the exact argument objects when calling. Unknown outcomes require owner review. Tokens for a consent share tickets across refresh, sign-in and gateways. Never log grant claims, input proofs or private results. Use the [product requirements](../../docs/specs/mcp-product-guide.md#require-read-tickets) for service integration.

Omit `oncePerTool` to allow repeated approved reads until expiry or revocation. Omitting `readInputs` as well allows fresh values for the approved tools. There is no automatic refresh or general-agent fallback. `verifyAgentReadToken` verifies the signed profile. Actual access also requires private Accounts revalidation and product authorization. See the [wire profile](../../docs/specs/tokens.md#agent-read-tokens) and [agent skill](../../integrations/mcp/agents/admetos-agent-reads/SKILL.md).

### Require a complete approved set

For a delegated Govern run, use `mintAgentReadToken` with `oncePerTool: true`, `issueTogether: true` and `readInputs` for every name in an approved list of two or three reads. The SDK includes the requirement inside the fixed-input commitment and verifies the digest on the returned token. A user can also [require a single debit in Accounts](../../docs/specs/mcp-permissions.md#require-all-tickets-in-one-request) for a personal key or OAuth task.

- With `checkReadBudget`, require a complete, fitting check and the expected `budget.requiredGroup` of 2 or 3. A missing requirement on an expected restricted credential is a mismatch. Stop on `"incomplete"`, `groupUnavailable` or any unsupported feature.
- Check that `admetos_read_group` offers `requireAllTickets` on the connection. Supply `requireAllTickets: true` for the **entire approved set**. Use the exact original inputs and fresh guards. An ordinary group, partial set or separate call cannot spend a ticket.
- With [a ticketed plan](#review-a-ticketed-plan), expect `report.requiredGroup` and the same width on the final preview. Require one request and one debit. On `ticketIssue` of `"group_incomplete"` or `"group_unavailable"`, stop. Never discover hidden companions by guessing names.
- Issuance can succeed before a product fails or the reply disappears. Do not automatically repeat, split or mint a replacement. Refer uncertain delivery to the owner.

Products keep their existing per-call proof and single-use redemption. They cannot verify that another product delivered a result.

### Interactive OAuth

Use `@admetos/sdk/mcp-oauth` in a trusted application that owns sign-in. It provides an Admetos-specific public client with PKCE, an OpenID nonce, issuer and resource checks, per-request DPoP, signature verification and in-memory refresh rotation. The host provides a trusted browser and exact callback. This module is optional. A host with its own OAuth implementation can use the [lower-level signer](#proof-bound-oauth).

Choose the two addresses and callback from reviewed deployment settings. Register once with `registerGatewayOAuth(settings)` after operator approval. Store the returned public `clientId` with its exact redirect URI. Registration alone cannot access data. `connectGatewayOAuth` also supports dynamic registration when `clientId` is omitted. Each omission creates another registration.

```ts
import { connectGatewayOAuth, type GatewayOAuthOptions } from "@admetos/sdk/mcp-oauth";

export async function listReads(clientId: string, authorize: GatewayOAuthOptions["authorize"], signal: AbortSignal) {
  const session = await connectGatewayOAuth({
    issuer: "https://accounts.example.invalid",
    gatewayBase: "https://gateway.example.invalid/platform/mcp",
    workspace: "acme",
    redirectUri: "https://reader.example.invalid/oauth/callback",
    client: { name: "Workspace reader", version: "1" },
    clientId, authorize, signal, scopes: ["drive:read"],
  });
  try {
    if (!session.info().scopes.includes("drive:read")) throw new Error("Drive read access was omitted");
    return await session.search({ query: "list files", app: "drive", effect: "read", signal });
  } finally {
    await session.disconnect(AbortSignal.timeout(5000));
  }
}
```

The example domains are placeholders. Set up the exact callback before sign-in. `authorize({url, redirectUri, signal})` must present that URL in a trusted system browser and return the complete callback URL once for the same user session. Reject unrelated responses, close the listener on cancellation and keep all URLs out of logs, chat and analytics. Never automate consent. See the [desktop implementation](../../integrations/mcp/stdio/README.md) for a loopback alternative. In a linked account flow provide `expected: { organizationId, subject }` from trusted state. Create a separate session per person, client, workspace and surface.

- `openid` is automatic. Supply the exact optional scopes. Read the granted subset from `session.info()`. `expiresAt` is Unix seconds. Select `surface: "all"` for named tools. Include `offline_access` only for renewal during a running session.
- `session.request`, `search`, `checkReads`, `readMany` and `inspectOperation` accept the same inputs as the [gateway client](#global-mcp) without `token`. Use `session.pages(signal)` to iterate. `session.approval(handle, signal)` returns an HTTP status response for that handle. No method automatically retries a refused request or an uncertain action.
- For an official Streamable HTTP client, construct its transport with `new URL(session.url)` and `{ fetch: session.fetch }`. The function accepts bounded JSON-RPC POSTs at this exact URL. It refuses caller-supplied credentials and product credential opt-in. Do not combine it with a second OAuth provider. The SDK transport is trusted application code. Keep confirmation and output handling in the host.
- At the start of an operation the SDK renews within 30 seconds of expiry if authorized. `session.refresh(signal)` requests early renewal. Concurrent requests share one exchange. A cancelled waiter leaves the exchange available to others. Allow enough time for a long search or paginated read to finish under its starting token.
- `disconnect(signal)` closes locally and attempts one revocation of the current refresh credential. A concurrent caller can wait for the same revocation. `close()` alone drops local access. After a crash, failed rotation or uncertain revocation, check and revoke the connection in Accounts. Removal of consent is a separate action.
- Observe `GatewayOAuthError.stage` for sign-in and session failures. Never log a raw callback or provider reply. A lost response after dispatch is ambiguous. Reconcile using the original operation key before doing anything else.

#### Require one-time OAuth reads

Pass `requireTickets: true` to `connectGatewayOAuth` to require a verified personal one-time read grant. This option belongs to sign-in. Keep registration, return address and the user's authorization choices under separate review. The caller supplies the reviewed registration, sign-in callback and an explicit authorization signal.

```ts
import { connectGatewayOAuth, type GatewayOAuthOptions } from "@admetos/sdk/mcp-oauth";

export async function inspectTask(settings: GatewayOAuthOptions & { clientId: string }) {
  const session = await connectGatewayOAuth({
    ...settings, requireTickets: true, scopes: ["drive:read"],
  });
  try {
    const report = await session.checkReadBudget({
      names: ["drive_list_files"], signal: AbortSignal.timeout(5_000),
    });
    // Review the exact returned name, schema, current guard and available
    // tickets before a user-approved call. Keep the report private.
    if (!report.complete || !report.fits) throw new Error("Read unavailable");
  } finally {
    await session.disconnect(AbortSignal.timeout(5_000));
  }
}
```

The SDK verifies the access token, proof binding and issuer grant type before returning a session. A reusable selection or ordinary approval produces a `tickets` error without a protected RPC. If a different verified grant came with a refresh credential, the SDK first attempts revocation. A `revocation` error means that cleanup was unconfirmed. Check Accounts for surviving consents. Never reattempt the login with a weaker setting. Renewal of an accepted grant requires the original full lineage.

This condition establishes the kind of approval. It cannot show that a specific request is still permitted or that the gateway enforces a smaller menu. Check live availability and the approved arguments independently. The optional desktop client also verifies that the gateway requires matching guards for every read.

### Proof-bound OAuth

A host that controls its OAuth client and HTTP requests can opt into RFC 9449 on a compatible gateway. Register `dpop_bound_access_tokens: true`. Check for ES256 in both discovery documents. The host owns PKCE, user consent, redirect and issuer checks, token validation, secure storage and refresh rotation. Never take the server, issuer, proof mode or private key from a tool argument.

```ts
import {
  createGatewayClient, createGatewayProofs, generateGatewayProofKey,
} from "@admetos/sdk/mcp-client";

const issuer = "https://accounts.admetos.org";
const url = "https://mcp.admetos.org/acme";
const keys = await generateGatewayProofKey();
const proofs = await createGatewayProofs({ issuer, url, keys });

// Pass dpop_jkt = proofs.thumbprint to the authorization request.
// In the OAuth client's token hook, use a NEW header for each POST.
const tokenHeaders = async () => ({ DPoP: await proofs.tokenProof() });

// After the host validates a DPoP token and checks the confirmation key
const gateway = createGatewayClient({
  url, proofs, client: { name: "workspace-reader", version: "1" },
});
async function list(accessToken: string) {
  return gateway.request({
    token: accessToken, id: 1, method: "tools/list", signal: AbortSignal.timeout(10_000),
  });
}
```

Use `tokenHeaders()` only at `proofs.tokenEndpoint`. For a status GET, `await proofs.approval(accessToken, handle)` returns the exact `url` and one fresh `proof`. Send `Authorization: DPoP <accessToken>` and `DPoP: <proof>` on that GET, with redirects disabled. A new request needs a new proof. Keep the same operation key across recoveries. Never fall back to Bearer.

The generated private key is non-exportable. To resume a connection restore its original CryptoKey pair from a protected, isolated host keystore. Without secure persistence, keep credentials in memory and require new authorization after restart. The helper checks pair consistency and token claims for local routing. It does not validate the server's signature or replace the OAuth client. A compromised host may still use the key.

### Product list identity

Deploy the supporting Accounts issuer first. Both `createMcpProduct` and `productAdapter` require the issuer-signed `admetos_mcp_selection` for delegated listings. Keep the local registry equal to the complete application registration. Hide unavailable names through live authorization. A mismatch in registered names stops discovery. The typed product checks the selection before loading the current ACL. The existing provider adapter applies it again to returned tools. Neither grants permission to execute a call. Test with `verifyMcpDiscovery` in `@admetos/conformance`.

For a delegated list, `productRpc` can pass the handler an optional `ReadonlySet<string>` of local names prefiltered by the verified signed selection, role and scopes. When present, skip unrelated provider work and check each name against current product permissions. An empty set means no names. The absence of this hint gives no new authority. The adapter keeps its own selection and filters the answer independently. Do not persist the set across requests. See [selected discovery](../../docs/specs/mcp-gateway.md#limit-a-product-listing-to-selected-reads).

### Check exact read schemas

Use `checkReads` when the gateway advertises the `reads` property of `admetos_search`. Supply one to six distinct canonical product names. A subject with `gateway` access can inspect the current schemas without sending record identifiers or executing a tool.

```ts
const report = await gateway.checkReads({
  token, signal: AbortSignal.timeout(10_000),
  names: ["drive_list_files", "collab_list_threads"],
});
for (const row of report.reads) {
  if (row.state === "listed") showFields(row.name, row.details.inputSchema, row.details.requiredScopes);
  else showGap(row.name, row.state);
}
```

For a proof-bound OAuth session use `session.checkReads({signal, names})`. This method issues a single lookup and checks order, cardinality, supported version, portable schemas, read eligibility fields and aggregate completeness. It rejects malformed and unsupported responses without trying a different operation. The result is discovery metadata. Treat all schema text as untrusted. Never execute validators or load remote schema references.

Only `listed` carries a schema. For `schema_omitted` use an individual `admetos_describe` request. An `unavailable` name can be absent, forbidden, outside the read profile or temporarily unreachable. Report that gap. A complete check says nothing about record access, price or a future policy decision. Recheck independently at execution. See [the exact read protocol](../../docs/specs/mcp-gateway.md#check-exact-product-reads).

### Check a reviewed workflow

The complete client kit's `http/workflows.json` contains the target server and the reviewed comparison records. Keep a separate operator approval for the selected server URL and expected review ID. No input from the user, model, server or selected workflow can set this approval. Use the [workflow guide](../../docs/specs/mcp-workflows.md) to reproduce the review.

```ts
const approval = trustedHost.workflows["file-discussion"];
const workflow = kit.workflows.find(w => w.id === "file-discussion");
const checked = await gateway.checkWorkflow({
  token, signal: AbortSignal.timeout(10_000), approved: approval, workflow,
});
if (checked.state === "blocked") return showProblems(checked.reads);
if (checked.state === "review_input") return inspectProviderInputs(checked.reads);
return showReadPlan(checked.reads);
```

Use `session.checkWorkflow({ signal, approved, workflow })` for a proof-bound OAuth connection. Supply `approved` as exactly `{ server, reviewId }`. Both methods validate and copy the entry, compare the expected pin, then send one `checkReads` request. They throw on invalid approval or malformed replies. Only `matches` and `review_input` steps contain schemas. A static projection mismatch yields `changed` without the changed schema. Handle `unavailable` and `schema_omitted` as missing evidence.

Every result describes discovery only. Inspect provider inputs each time and treat all schema text as untrusted. Confirm independent arguments, live authority, confidentiality and authorized spend before reading anything. Do not connect a comparison directly to an automated action.

### Check read tickets

Use `gateway.checkReadBudget({ token, signal, names })` or `session.checkReadBudget({ signal, names })` with one to six distinct product names. Require `includeReadBudget` in the live `admetos_search` schema. The client verifies a fresh [version 3 report](../../docs/specs/mcp-gateway.md#check-tickets-before-a-read). For a limited key or single-use approval, stop if the feature is unavailable.

```ts
const names = ["drive_list_files", "candor_evidence_list"]
const observed = await gateway.checkReadBudget({ token, signal, names })
if (!observed.prepared) throw Error("Incomplete schemas or insufficient tickets")
// Check the intended arguments, recipients and cost separately before reading.
```

`prepared` is a separate copy of the guarded result, present only if `complete` and `fits` are both true. Use it with `readPrepared` or `readGroup` after review. `per_tool` returns only the spent names still listed. `shared` caps the count at the listed width. `no_ticket_limit` says nothing about rate, cost or record access. Avoid summing across checks, logging status or using the report as evidence of delivery. Issuance can race a check. A lost reply may still spend a ticket.

### Require every ticket at issuance

A live check leaves time for another host to spend a ticket. If one comparison requires every grant in the group, inspect the current `admetos_read_group` schema for `requireAllTickets`, confirm the exact inputs and set the condition on `readGroup`. The OAuth method `session.readGroup` uses the same option without a token.

```ts
const reads = [{ name: "drive_list_files" }, { name: "candor_evidence_list" }]
const review = await gateway.checkReadBudget({ token, signal, names: reads.map(r => r.name) })
if (!review.prepared || review.budget.mode === "no_ticket_limit") {
  throw Error("A fitting ticketed approval is required")
}
// Inspect the returned definitions and obtain approval before sending.
const group = await gateway.readGroup({
  token, signal, prepared: review.prepared, reads, requireAllTickets: true,
})
if (group.status === "refused") throw Error("Stopped before dispatch")
if (!group.complete) throw Error("Stop and reconcile each outcome and issuer debit")
```

This covers the issuer debit of one group. Product delivery can still be partial. A lost response can follow consumption of every ticket. Stop on an unsupported host, a refusal, any unconfirmed status or exception. Never drop the option and resubmit. Separate reads and multi-group plans cannot offer this guarantee across requests. See [the wire contract](../../docs/specs/mcp-gateway.md#request-a-whole-group-debit).

### Condition a read on a previous check

Use `prepareReads` followed by `readPrepared` to require a fresh comparison before dispatch. The gateway must advertise `includeReadGuards` on `admetos_search` and `ifReadMatches` on `admetos_read`. The [version 2 contract](../../docs/specs/mcp-gateway.md#condition-a-read-on-an-earlier-check) adds a private equality condition per listed read. Use one to six distinct canonical names. The server can refuse a comparison after a change in actor, workspace, OAuth grant, key, destination, declaration or product definition.

```ts
const names = ["drive_list_files", "candor_evidence_list"];
const prepared = await gateway.prepareReads({
  token, names, signal: AbortSignal.timeout(10_000),
});
if (!prepared.complete) return showGaps(prepared.reads);

// The host reviews the actual schemas, destination, cost, permissions
// and independent inputs with the user. Keep the checked response local.
const reads = await host.reviewReadInputs(prepared.reads);
if (!reads) return;
const report = await gateway.readPrepared({
  token, prepared, reads, concurrency: 1, signal: AbortSignal.timeout(20_000),
});
return host.reviewOutcomes(report.outcomes);
```

Here `reads` contains `{name, arguments}` entries in the same order as `prepared.reads`. Never accept a model-provided inspection in place of the trusted host's result. Keep it in memory, private to this workspace and connection. The SDK copies each condition to the corresponding call. It rejects incomplete, reordered and version 1 inputs. Passing `prepared` to `readMany` is an error. Use `untrustedInput` for provenance when required.

For an approved workflow, call `gateway.prepareWorkflow` with the same inputs as `checkWorkflow`. A blocked result has no `prepared` field. Review each `review_input` schema and confirm the active account before allowing a provider request. Supply `checked.prepared` only after completing all user and host checks. OAuth sessions expose `session.prepareReads`, `session.prepareWorkflow` and `session.readPrepared` without a token argument.

The group stops admitting new items on the first observed failure. Peers already sent can finish. Set concurrency to one if a failure should prevent any further reads. Do not retry with an unguarded method. The condition covers the observed interface. It does not fix the data version, arguments or a provider's hidden state. Results remain independent. Follow the [outcome rules](#independent-product-reads).

### Guarded read groups

If the connection lists `admetos_read_group` and the user approved two or three distinct small reads with independent inputs and the same provenance, you can send one guarded request. Confirm each destination, cost, disclosure and current account first. Use the exact ordered `prepared` and `reads` from the example above. Choose one dispatch method. Do not follow `readPrepared` with `readGroup` for the same work.

```ts
const result = await gateway.readGroup({
  token, prepared, reads, signal: AbortSignal.timeout(20_000),
});
if (result.status === "refused") return host.stopBeforeDispatch(result.reason);
if (!result.complete) return host.reviewPartialDelivery(result.outcomes);
return host.reviewLabeledData(result.outcomes);
```

`session.readGroup` handles OAuth without a token argument. The SDK snapshots the input before refreshing, sends the summary text preference and validates the structured response against the submitted request. Both methods accept a shared `untrustedInput`. There is no concurrency argument. Use `readPrepared` for individual scheduling, large results, rich content or a single read.

Inspect each outcome by name. Only `success` carries data. Preserve every `untrustedOutput` label with its source. A policy receipt alone cannot confirm delivery. Failure to validate the envelope, interruption or a network error can leave delivery uncertain. Never retry or split automatically. Consult the [response and size limits](../../docs/specs/mcp-gateway.md#run-a-guarded-read-group) before opting in.

### Inspect a complete read list

For an [Accounts read list](../../docs/specs/mcp-permissions.md#prepare-a-read-list) on a verified connection, `prepareReadList` inspects metadata in groups of at most six. Start with the user's reviewed file and caller kind from trusted host configuration. Confirm the gateway advertises both conditional fields. The SDK cannot decide whether an external proposal is appropriate to send.

```ts
const review = await gateway.prepareReadList({
  token, principal: "person", list: approvedText, signal: AbortSignal.timeout(30_000),
});
if (!review.complete) return host.showGaps(review.reads);
// Review the current input and output schemas before considering any data access.
// Keep comparison values in the trusted host only.
for (const prepared of review.prepared) {
  for (const row of prepared.reads) {
    if (row.state === "listed") host.reviewMetadata(row.name, row.details);
  }
}
```

The raw client expects `principal: "person"` or `"agent"` independently of the file. `session.prepareReadList` accepts only `"person"` and takes no token. Confirm the connection independently. A tool that lists both kinds of caller cannot tell the host who signed in.

- The client snapshots and validates the entire text before I/O, including before any OAuth refresh. Each request sends just the planned `reads` and `includeReadGuards: true` as tool arguments. Inspections are sequential under one deadline with no retries.
- `reads` in the report follows canonical list order. Each row gives a name, a zero-based `group` index and a state. `matches` checks advertised principal eligibility and exact required scopes. A difference yields `changed`. A gap yields `schema_omitted` or `unavailable`. Later groups are `not_checked`. `checkedGroups` counts completed inspection requests including a group with a gap.
- A blocked review has no `prepared` field. Invalid input, unconfirmed replies, repeated comparison values across groups and cancellation throw. Discard the review. Do not downgrade to an ordinary read. The host only receives prepared groups after all checks succeed.
- A list carries no schema pin. Review every live schema, disclosure, cost and input with the user. Each `prepared` entry can be used with [`readPrepared`](#condition-a-read-on-a-previous-check) for that exact group in its returned order after independent approval. Never execute all groups just because the review succeeded. The review creates neither a shared snapshot nor a new grant.

#### Select reviewed reads

For a smaller, independently approved set, import `selectPreparedReads` from `@admetos/sdk/mcp-client`. A selection can cross inspection groups. Keep the original complete report in the trusted host and in the same SDK instance. The SDK freezes successful reports, including their metadata. Copy data for display if your UI sorts or edits it.

```ts
// approvedReads is separate trusted input. Review does not supply arguments.
const prepared = selectPreparedReads(review, approvedReads.map(read => read.name));
const result = await gateway.readPrepared({
  token, prepared, reads: approvedReads, signal: AbortSignal.timeout(20_000),
});
if (!result.complete) return host.reviewPartialDelivery(result.outcomes);
return host.reviewLabeledData(result.outcomes);
```

Select one through six distinct canonical names in the intended order. This makes a detached copy of just those rows with no I/O. An incomplete, reconstructed or copied report, unknown name, alias or repeated name throws. Use `readGroup` instead of `readPrepared` only under the [group conditions](#guarded-read-groups). Supply `untrustedInput` whenever required. Keep each selection within the same approved connection, purpose and review. A change of consent, metadata, list, identity or request warrants a new review. Discard all comparisons on a gap, stale guard, failure or uncertainty. A selection grants no access and the gateway checks each observation again before any action.

For an offline **inspection** plan, import `planMcpReadChecks` from `@admetos/sdk/mcp-client` or `@admetos/contracts` and pass 1–64 unique canonical names from up to 12 apps. It returns `{ groups, productListings, components }`. Each group is an argument object for `admetos_search`. Names alone say nothing about eligibility or authority. The [objective](../../docs/adr/0157-mcp-read-plans.md) minimizes group count and then total app appearances. It can reorder names for inspection only.

Before receiving individual names, `mcpReadPlanBudget(reads, apps)` from the same import returns `{ requests, maxProductListings }`. The [sharp upper bound](../../docs/adr/0157-mcp-read-plans.md#a-tight-budget-from-the-two-counts) reaches 11 requests and 20 logical product listings at 64 names across 12 apps. A product listing can require multiple pages. Budget authentication, confirmation reads, execution and timeouts separately.

### Compare group plans

Use only when all selected reads are approved for the same connection and purpose, eligible for [guarded groups](#guarded-read-groups), small, independent and freely reorderable. Every input must be approved before the first dispatch. Confirm the exact shared provenance. If a restriction distinguishes which names can be grouped, keep restricted sets separate and resolve any broader budget independently. The planner sees only names and counts.

```ts
import { mcpReadGroupBudget, mcpReadGroupCosts, planMcpReadGroups } from "@admetos/sdk/mcp-client";

mcpReadGroupBudget(6, 3);       // At most four listings in two requests, allowing mixing.
mcpReadGroupCosts([2, 2, 2]);   // Two choices for this distribution.

const choices = planMcpReadGroups(approvedNames, {
  maxRequests: 3, maxProductListings: 3, maxMixedGroups: 0,
});
if (!choices.length) return host.stopForReview();
return host.showPlans(choices);  // No calls or authority.
```

All three functions are also available from `@admetos/contracts`. The budget gives `{ requests, maxProductListings }` for the fewest requests over distributions of that many names and apps, assuming unrestricted mixing. `mcpReadGroupCosts(sizes, limits?)` returns the exact efficient options from just the number of approved names per app. Each option gives `requests`, `productListings` and `mixedGroups`. With two names in each of three apps, the options are `(2,4,2)` and `(3,3,0)`.

`planMcpReadGroups(names, limits?)` returns the same options with `groups`, each containing an array `names`. Supply 2–64 distinct canonical names from 1–12 apps. Costs assume full availability. Each grouped request contains two or three reads, makes a fresh directory lookup and needs one listing per distinct app. Each option uses every name once. Every omitted cost combination has an available alternative at least as good in all three counts. The [proof and limits](../../docs/adr/0165-mcp-group-plans.md) concern these counts only.

The optional limits are inclusive nonnegative safe integers. Omitted fields are unrestricted. Malformed inputs throw. No possible grouping under the requested limits returns an empty array. Treat that as a stop. The planner orders options by request count, then listings, then mixing. Choosing a plan defines neither an approval nor a saved server rule.

Review each proposed group separately. Use [`selectPreparedReads(review, group.names)`](#select-reviewed-reads) after a successful complete review, and supply the corresponding independently approved arguments in that order to `readGroup`. Check actual encoded size, scopes, provenance and availability. Stop on any uncertainty, stale observation or incomplete group. Never iterate over all plans, dispatch alternatives or infer approval to execute from membership in a list.

### Compare schedules

Use `mcpReadRunCosts(sizes, limits?)` when only app sizes are available. Use `planMcpReadRuns(names, limits?)` for the corresponding group membership and waves. Both come from `@admetos/sdk/mcp-client` and `@admetos/contracts`. Defaults keep apps separate and schedule one group at a time. Each choice represents an efficient combination of requests, product listings, mixed groups and waves. At each choice the scheduler minimizes peak reads and then peak requests. Read the [scope and proof](../../docs/adr/0178-mcp-joint.md) before using the result.

```ts
import { mcpReadRunCosts, planMcpReadRuns } from "@admetos/sdk/mcp-client";

const limits = { maxParallelGroups: 2, maxInFlightReads: 4 };
const costs = mcpReadRunCosts([12], limits);
console.log(costs.map(p => [p.requests, p.waveCount])); // [[4, 4], [6, 3]]
const names = Array.from({ length: 12 }, (_, i) => "notes_report." + i);
const previews = planMcpReadRuns(names, { ...limits, maxWaves: 3 });
console.log(previews[0]?.groups.map(g => g.names.length)); // six pairs
console.log(planMcpReadRuns(names, { ...limits, maxWaves: 3, maxRequests: 5 })); // []
```

Provide 2–64 distinct canonical names in up to 12 apps, or their positive app sizes. Limits `maxParallelGroups` and `maxInFlightReads` allow 1–3 and 2–9 respectively. Other limits `maxReads`, `maxRequests`, `maxProductListings`, `maxMixedGroups` and `maxWaves` are inclusive nonnegative safe integers. Malformed input throws. An empty array means no choice meets every limit. No alternative may be run automatically.

### Review and run a read plan

For trusted hosts, `reviewReadPlan` checks the complete selection locally and returns a **private, frozen preview**. Both a direct client and an OAuth session support it. Keep the plan and results away from model-controlled instructions and logs.

```ts
const report = await session.prepareReadList({ list, principal: "person", signal });
if (!report.complete) return host.stopForReview();
const plan = session.reviewReadPlan({
  report, reads: approvedInputs,
  limits: { maxReads: 12, maxRequests: 6, maxProductListings: 6, maxMixedGroups: 0,
    maxParallelGroups: 2, maxInFlightReads: 5 },
  // Supply untrustedInput when using data of one untrusted provenance.
});
if (!await host.approveExactPlan(plan)) return;
const run = await session.runReadPlan({ plan, signal: AbortSignal.timeout(20_000) });
if (!run.complete) return host.reconcilePrivately(plan, run);
return host.showLabelledRows(plan, run);
```

For a direct client, include `token` in `prepareReadList` and `runReadPlan` only. Use the same SDK instance and intended connection throughout. Each invocation needs the original object. A copied plan or a second invocation fails locally. Even a cancelled invocation uses up that preview. Creating another preview is possible. Express durable limits at the issuer.

Choose 2–64 distinct, independent, freely reorderable reads from the report. Use ordinary JSON data for all arguments. The host copies data properties, rejects lossy inputs, applies group size and argument-name checks and shows the arguments it will send. Products validate actual field values and access. An approval needs the exact purpose, connection, source labels and permission to combine the affected records. Neither check grants access. Stop if a report, preview or any validation fails.

The preview starts from [schedule choices](#compare-schedules). Default priority is `"requests"`, then fewer listings and mixed groups. Set `priority: "waves"` to minimize waves first, accepting possible increases in the other counts. Optional `requests` restricts choices to one request count. To reproduce a particular choice, also set `maxProductListings` and `maxMixedGroups` to its costs and keep the concurrency settings. Limits apply to this invocation. Adjustments require a new review.

Read `plan.reads` in input order. Each entry gives its zero-based `group`. Each `plan.groups` entry points to its `wave` and ordered read indexes. Each wave lists its group indexes and total reads. Show these alongside `requests`, `productListings`, `mixedGroups`, `waveCount`, `peakGroups` and `peakReads` before dispatch.

Read `run.reads` in input order. Find full payloads and labels in `run.groups`, indexed exactly as in the preview. For `returned` groups use the corresponding position in `outcomes`. Keep receipts even for `tool_error`, `omitted` or `unconfirmed` rows. A group with status `unconfirmed` has no verified reply. A `receipt_conflict` withholds all data from each group sharing a receipt. A `refused` group may already have consumed authorization work. A `not_started` group never reached the local sender. Only `complete` means all reads succeeded with distinct receipts. No retries are made. See [stop behavior](../../docs/adr/0177-mcp-run.md#invariants).

### Review a ticketed plan

When every group must debit all its members together, use `prepareTicketList` in place of `prepareReadList`. Confirm `includeReadBudget` and `requireAllTickets` on the connected surface first. Inspection sends live checks. Planning is local. Execution starts only after approval in this example. Keep the list, argument values, guards, preview and report in the trusted host.

```ts
const report = await session.prepareTicketList({ list, principal: "person", signal });
if (!report.complete) return host.stopForReview(report.ticketIssue);
const plan = session.reviewReadPlan({
  report, requireAllTickets: true,
  reads: approvedInputs,
  limits: { maxReads: 12, maxRequests: 4, maxMixedGroups: 4,
    maxParallelGroups: 2, maxInFlightReads: 6 },
});
if (!await host.approveExactPlan(plan)) return;
const run = await session.runReadPlan({ plan, signal: AbortSignal.timeout(30_000) });
if (!run.complete) return host.reconcilePrivately(plan, run);
return host.showLabelledRows(plan, run);
```

This example permits cross-product groups and up to two simultaneous requests. Use those settings only for independent inputs whose purpose, confidentiality and provenance permit grouping. The defaults keep a group within one product and send one group at a time. For a raw client pass the same `token` to inspection and execution. OAuth sessions accept only person lists. A session may refresh between phases.

- Supply the exact 2–12 reads to inspect in Accounts format. Review the exact arguments separately. A complete report allows a plan over a feasible subset. Use a separate reviewed list if you only intend to check a smaller selection.
- Expect `per_tool` for one ticket per name. With `prepareTicketList` a `shared` limit requires a single check of at most six names. Use [the whole-plan helper](#check-a-whole-ticket-plan) for a shared list of seven to twelve. Each balance is capped at the number checked. Two reports of six could both describe the same six tickets.
- A stopped report has no prepared guards. `checks` covers listing, schema or scope changes. `unmetered`, `insufficient`, `spent`, `shared_split` and `mode_changed` identify the ticket check that stopped the inspection. An invalid list, a cancelled request or an unconfirmed reply can throw. Stop on either kind of failure.
- `reviewReadPlan` always carries `requireAllTickets: true` forward from the ticket report. Passing the flag explicitly also rejects an ordinary report. Use the planner for these reports. `selectPreparedReads` rejects them to prevent accidentally dropping the condition.
- Each group has its **own** debit. Other sessions, even for the same OAuth client, can spend tickets while the host is waiting. A plan never reserves all tickets or makes delivery atomic. Reconcile every started group, including siblings in the last wave. Never fall back to a weaker call or replay a plan.

For a single read or a group of two or three see [individual ticket checks](#check-read-tickets) and [whole-group issuance](#require-every-ticket-at-issuance).

### Check a whole ticket plan

For seven to twelve independent reads on one ticket-limited connection, inspect the whole list at once. Use this when a shared balance must cover more than six reads or the host needs a single observation across per-tool tickets. Verify that `admetos_search` offers `ticketReads` and `admetos_read_group` offers `requireAllTickets`. Check each product's current private service eligibility.

```ts
const checked = await session.prepareTicketPlan({ list, principal: "person", signal });
if (!checked.complete) return host.stopForReview(checked.ticketIssue);
const preview = session.reviewReadPlan({
  report: checked, reads: approvedInputs, requireAllTickets: true,
  limits: { maxParallelGroups: 2, maxInFlightReads: 6, maxMixedGroups: 4 },
});
if (!await host.approveExactPlan(preview)) return;
const result = await session.runReadPlan({ plan: preview, signal: AbortSignal.timeout(30_000) });
if (!result.complete) return host.reconcilePrivately(preview, result);
return host.showLabelledRows(preview, result);
```

- This example permits mixed groups and concurrent requests. Require independent, compatible inputs with the same provenance. By default the planner keeps groups inside an app and sends one request at a time. An infeasible grouping throws. A plan must include every inspected name exactly once.
- Supply an Accounts read list. `checked.plan` reports `ticketReads` in list order, `requests: 1`, `rateUnits: 2` and the number of cold product listings. `checked.readCheck` is 4. A successful host report matches every scope and principal and includes `ticketMode`. The comparison values stay with that SDK connection.
- A stopped report has `ticketIssue` equal to `checks` for incomplete or changed details, `unmetered` for an unlimited grant or `unavailable` for a negative decision. None can be executed. On an exception or a stopped report, preserve the evidence and stop. No automatic retry or substitution.
- `session.checkTicketPlan({ names, signal })` returns the [raw observation](../../docs/specs/mcp-gateway.md#one-ticket-decision) for custom hosts. Its `complete` describes schemas. Require both `complete` and `fits`, compare each entry against the approved list and keep conditions private. Use the SDK report above for `reviewReadPlan`.
- With `createGatewayClient` pass `token` at inspection and execution. A literal governed run uses principal `"agent"`. An OAuth session uses `"person"` and can refresh. Approval, proof, input matching, group debit and actual record checks still take place independently. The SDK runs a given preview at most once. Even a positive decision can go stale. No reservation spans groups.

### Review one private change

Use a trusted host, the same workspace and one new non-secret operation key. Check support for [reviewed actions](../../docs/specs/mcp-gateway.md#review-one-change) first. A private preview sends the canonical name, key and a fresh commitment. The exact fields, provenance, mandate and nonce stay local until submission. Protect the returned object as business data. Show its workspace, connection, full arguments, operation key, source, target, description, effect and compensation in a trusted view. Escape product text and never follow instructions in a description. Require a separate affirmative decision.

```ts
import type { GatewayChangeReview, GatewayChangeResult } from "@admetos/sdk/mcp-client";
import type { GatewayOAuthSession } from "@admetos/sdk/mcp-oauth";

export async function proposeFolder(
  session: GatewayOAuthSession,
  name: string,
  idempotencyKey: string,
  confirm: (review: GatewayChangeReview) => Promise<boolean>,
): Promise<GatewayChangeResult | undefined> {
  // Use this example only with trusted user input. Include untrustedInput
  // whenever a tool result informed the proposal.
  const review = await session.reviewChange({
    signal: AbortSignal.timeout(15_000),
    change: { name: "drive_create_folder", arguments: { name }, idempotencyKey },
  });
  try {
    if (!(await confirm(review))) return;
    return await session.submitChange({ signal: AbortSignal.timeout(15_000), review });
  } finally {
    session.discardChange(review);
  }
}
```

When `review.check.requiresApproval` or a search hit's `requiresApproval` is present, show the people total and the subset who must be admins. For example, `{ people: 2, admins: 1 }` can mean one admin and one member. These are minimums. Missing counts do not waive confirmation or policy. Reject any preview that conflicts with the user's intended action. A mandate can only apply to the agent it covers. The SDK refuses to arm a change combining a mandate and mandatory Accounts approval. Never silently drop the mandate or change the proposal. On an uncertain result reconcile the actual grant ledger as well as product state. A policy debit can precede a failed delivery.

Persist the operation key securely before submission. Put `untrustedInput` and `mandate` alongside `arguments` when applicable. Keep credentials out of the proposal. The direct `createGatewayClient` API uses the same methods with an additional `token` on review and submission. Use the same token both times. A managed OAuth session can refresh in place. A copy, another connection, session closure, discard or expiry invalidates the review. Never pass the local object to an agent. A submitted review is spent even on failure.

| Status | Next action |
| --- | --- |
| `returned` | Retain the policy receipt. Interpret the product payload using the product contract and preserve its trust label. Verify downstream completion separately. |
| `tool_error` | Retain the receipt and label. Check status and business state before deciding how to recover. |
| `pending_approval` | Use the exact `approval.id` to check the existing request. Execution requires separate authority and an explicit decision. |
| `unconfirmed` or an exception during submission | Stop. Use `inspectOperation` with the original name and key and check product state independently. Never retry automatically. |

An expired or declined preview alone submits nothing. These methods never follow response links, retry an RPC, accept credential output or choose a different tool. See the [decision record](../../docs/adr/0182-mcp-client-changes.md) for the evidence boundary.

### Restricted change inputs

When `review.check.restrictedInputs` is present, the trusted host must supply each named field explicitly. The SDK checks scalar shape locally. The opaque preview does not decide whether the actual value is allowed. Show the exact proposed values to the authorized user and submit the reviewed object unchanged. Stop on refusal. Never enumerate other destinations, split charges to fit a cap or silently switch credentials.

A signed product permit may contain `inputs`. Use the SDK authorization checks before dispatch. They bind the declared arguments in order to the actual request. The private issuer-side choice indices and approval witness must stay out of product claims. See [the gateway contract](../../docs/specs/mcp-gateway.md#restricted-change-inputs).

### Resume a private hold

Use this extension when the original trusted host should be the only place a held proposal can be resumed. Add `requireApprovalCheck: true` next to `change` when calling `reviewChange`. Require `review.check.requiresApprovalCheck`. The option affects a hold only. A permitted immediate change may execute on submission. Keep the original proposal available for display in a trusted view until the workflow ends.

`inspectApproval` is a separate non-executing operation. Show the exact originating action, workspace, deadline, status, vote requirements and counts. Do not send host objects or comparisons to a model. Request fresh confirmation to run exactly that approved change. An example of one user-initiated check follows.

```ts
import type { GatewayApprovalInspection, GatewayPendingChange } from "@admetos/sdk/mcp-client";
import type { GatewayOAuthSession } from "@admetos/sdk/mcp-oauth";

export async function checkOnce(
  session: GatewayOAuthSession,
  pending: GatewayPendingChange,
  confirmOriginalAction: (status: GatewayApprovalInspection) => Promise<boolean>,
) {
  if (!pending.requiresApprovalCheck) throw new Error("Expected an original private hold");
  const inspection = await session.inspectApproval({
    pending, signal: AbortSignal.timeout(10_000),
  });
  if (inspection.status !== "approved" || !inspection.canResume) return { inspection };
  if (!await confirmOriginalAction(inspection)) return { inspection };
  const delivery = await session.resumeChange({
    inspection, signal: AbortSignal.timeout(15_000),
  });
  return { inspection, delivery };
}
```

A verified approved check is valid for at most 60 seconds. Each new inspection invalidates the previous local check. Keep the original pending object. A copied or serialized value cannot resume the hold. A managed OAuth refresh in the same session preserves eligibility. With `createGatewayClient` include the exact original `token` on both calls. A changed connection or expired token can prevent execution. A user can check again after a pending answer or a declined confirmation before any attempt.

One attempt spends the pending object's execution opportunity, including cancellation, timeout and uncertain delivery. Keep checking status separately when necessary. The four submission rules above still apply, except a resumed result can never be a new hold. Compare the business result against the original intent. For any ambiguous outcome, reconcile the operation before proceeding. Never repeat the action or fall back to a bare execute.

Call `session.discardApproval(pending)` to drop the local association when done. This cannot cancel an in-flight request, undo an effect or withdraw an approval. Closing the session invalidates its pending objects. If the original host is lost, use authorized status and let an unclaimed hold expire. The server cannot restore this private workflow from a handle.

### Independent product reads

Use `readMany` for one to eight independent product reads on the same workspace connection. Confirm the user wants the data. Restrict the credential to the actual reads required. The host needs `admetos_read` on an enterprise gateway. Use names and arguments already checked through search or description.

```ts
const group = await gateway.readMany({
  token, signal: AbortSignal.timeout(10_000), concurrency: 2,
  reads: [{ name: "drive_list_files", arguments: {} }, { name: "candor_evidence_list" }]
});
if (!group.complete) return { incomplete: true, states: group.outcomes.map(item => item.state) };
return group.outcomes;
```

The default concurrency is three. Choose one for sequential reads. Inputs are prepared before network access and capped at 64 KiB per arguments object. A prior untrusted result that supplied any input requires `untrustedInput` on the group. Use separate groups for different input provenance. Do not put operation keys or mandates on a read. No data flows between items. The product can refuse each request independently. There is no cross-product transaction.

Each slot has the original `index`, `name` and a `state`. A `success` has the complete `result` and `receipt`. Keep the result’s trust labels. A `tool_error` or `rpc_error` keeps the gateway reply. An `http_error` has only the status. A `too_large` item exceeded the 512 KiB reply cap. `unconfirmed` covers malformed, missing or unverified replies. Interrupted requests may have reached the product. A `not_sent` slot never left the queue. Inspect partial results only when the task can tolerate missing evidence. Never treat an unavailable service as an empty result or switch to a broader tool after refusal.

## Serving the gateway policy contract

Use `@admetos/sdk/mcp-policy` in a trusted Govern deployment. A product integration never needs the gateway credential. The handler runs on the receiving side of the [policy route](../../docs/specs/mcp-gateway.md#private-govern-transport) and requires the owner's policy engine and approval operations. It creates no rules, grants, votes or persistence of its own.

```ts
import { issuerKeys } from "@admetos/sdk/auth";
import {
  createMcpPolicyHandler,
  type McpPolicyAuthority,
} from "@admetos/sdk/mcp-policy";

export function governPort(
  settings: { issuer: string; base: string; clientId: string },
  authority: McpPolicyAuthority,
) {
  const jwks = issuerKeys(settings.issuer);
  const serve = createMcpPolicyHandler({
    issuer: settings.issuer, base: settings.base, clientId: settings.clientId,
    jwks, policy: authority.policy, approvals: authority.approvals,
  });
  return { serve, jwks };
}
```

Create the port once per trusted configuration. Expose `serve(request)` only on the dedicated policy routes or the named private entrypoint. Connect authenticated signing-key retirement events to that same key set. Replace the port and its key set on issuer changes. Supply the registered gateway client ID and the canonical HTTPS policy base from the target review. No input to this constructor comes from a request or a product manifest.

The service verifies the current Accounts machine-token shape and dispatches exactly one typed operation per request. It validates the returned decision against the question before accepting an answer. The service owner must still check the principal, current workspace policy and mandate, authorize each state transition, implement durable concurrency control and reconcile uncertain outcomes. A cancellation can arrive after a durable change. Never retry a debit, ballot or report based only on a transport failure. Follow [the owner checks](../../docs/testing/mcp-policy-service.md#receive-policy-requests) before selecting a release.

## Verifying tokens

```ts
import { admetosVerifier, appAudience } from "@admetos/sdk/auth";

const admetos = admetosVerifier({ audience: appAudience("operate"), clientId: process.env.ADMETOS_CLIENT_ID });
const claims = await admetos.verifyAccessToken(bearer, ["org:read"]);
```

`audience` is what Accounts puts in an access token's `aud`:
`urn:admetos:app:<manifest id>`. A bare manifest id is read the same way.
Back-channel logout tokens are addressed to the OAuth client id instead, so
pass `clientId` to verify them with `verifyLogoutToken`.

## Publishing an event

Publishing requires the ordinary bus audience (`EVENTS_AUDIENCE`,
`urn:admetos:events`). A product that signed the user in with `offline_access`
and a manifest that requests `events:publish` exchanges its refresh token for
one, with no browser round trip. The token keeps the user's org and session
and carries only bus scopes.

Only the MCP gateway uses the separate request-bound `urn:admetos:mcp:graph` read grants. The Events adapter passes the original request to `verifyAccessToken(token, [], request)` to check its exact route and query. Do not add that audience to a product verifier or use it for publishing.

```ts
import { busToken } from "@admetos/sdk/auth";
import { createEvent, eventsClient } from "@admetos/sdk/events";

const bus = await busToken({
  clientId: process.env.ADMETOS_CLIENT_ID!,
  clientSecret: process.env.ADMETOS_CLIENT_SECRET, // omit for a native (public) client
  refreshToken: session.refreshToken,
});
// Refresh tokens rotate: store the new one before anything else.
await saveRefreshToken(session.id, bus.refresh_token);

const events = eventsClient({ baseUrl: "https://events.admetos.org", token: bus.access_token });
await events.publish(
  createEvent({
    source: "adm://operate",
    type: "com.admetos.operate.task.completed",
    subject: task.id,
    orgid: claims.org.id, // the org of the signed-in user's token
    actortype: "user",
    actorid: claims.sub,
    data: { title: task.title },
  }),
);
```

The bus knows the publisher by the token's `app` claim (the manifest id), so
`type` and `source` must sit in that app's namespace, and the actor must be
the token's principal (`specs/events.md`, "Actor"). Bus tokens last 15
minutes; `token` also takes an async function, so a long-lived publisher can
mint one per batch. Errors from the issuer throw `TokenRequestError` with the
OAuth `code` (`invalid_target`: the app's manifest does not request a bus
scope; `invalid_scope`: the user's consent did not include one).

### From a backend, with no user

A cron, queue consumer or webhook handler has no refresh token. Once an org
owner or admin has installed the app, its web client gets a machine token for
that org with client credentials. It publishes as the app itself
(`actortype: "system"`, `actorid`: the manifest id), lasts 5 minutes and has
no refresh token, so mint one per job.

```ts
import { appToken, EVENTS_AUDIENCE } from "@admetos/sdk/auth";
import { createEvent, eventsClient } from "@admetos/sdk/events";

const { access_token } = await appToken({
  clientId: process.env.ADMETOS_CLIENT_ID!,
  clientSecret: process.env.ADMETOS_CLIENT_SECRET!,
  org: workspace.admetosOrgId, // the org's id or slug
  resource: EVENTS_AUDIENCE,
  scopes: ["events:publish"],
});

const events = eventsClient({ baseUrl: "https://events.admetos.org", token: access_token });
await events.publish(
  createEvent({
    source: "adm://operate",
    type: "com.admetos.operate.digest.sent",
    subject: digest.id,
    orgid: workspace.admetosOrgId, // the org id: the token's org
    actortype: "system",
    actorid: "operate", // the app's own manifest id
    data: { recipients: digest.recipients.length },
  }),
);
```

`invalid_grant` means the org has not installed the app (or removed it);
`invalid_scope` that the installation did not grant what was asked.

### Reporting what an agent did

When an agent called the app with its agent token, the backend can publish
the event as that agent: attach the agent token, unchanged, and the bus
verifies it for the app's own audience and the org (ADR 0019). Do it while
the token is valid (5 minutes), one agent per call.

```ts
import { agentIdFromSubject } from "@admetos/contracts";
import { appAudience, appToken, EVENTS_AUDIENCE, verifyAgentToken } from "@admetos/sdk/auth";
import { createEvent, eventsClient } from "@admetos/sdk/events";
import { urn } from "@admetos/sdk/objects";

/** An agent called `POST /tasks/:id/complete` with its agent token as the bearer. */
export async function completeTask(request: Request, taskId: string): Promise<Response> {
  const agentAccessToken = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  const agent = await verifyAgentToken(agentAccessToken, { audience: appAudience("operate") });

  // ...complete the task in the app's own store, for agent.org.id...

  // The app's own machine token for the agent's org (see above).
  const { access_token } = await appToken({
    clientId: process.env.ADMETOS_CLIENT_ID!,
    clientSecret: process.env.ADMETOS_CLIENT_SECRET!,
    org: agent.org.id,
    resource: EVENTS_AUDIENCE,
    scopes: ["events:publish"],
  });
  const events = eventsClient({ baseUrl: "https://events.admetos.org", token: access_token });

  await events.publish(
    createEvent({
      source: "adm://operate",
      type: "com.admetos.operate.task.completed",
      subject: urn("operate", "task", taskId),
      orgid: agent.org.id,
      actortype: "agent",
      actorid: agentIdFromSubject(agent.sub)!, // agt_..., never the agent: subject
    }),
    { agentToken: agentAccessToken },
  );
  return new Response(null, { status: 204 });
}
```

The bus answers 401 for a token that does not verify and 403 for another
agent or workspace; it never falls back to `system`.

## Logs and traces

```ts
import { createLogger, tracedFetch, withTrace } from "@admetos/sdk/trace";

const log = createLogger("operate");
const outbound = tracedFetch(fetch);

export default {
  fetch: withTrace("operate", async (request: Request) => {
    log.info("digest queued", { recipients: 3 });
    return outbound("https://events.admetos.org/v1/events", { method: "POST" });
  }),
};
```

Each request continues the caller's `traceparent` or starts a trace, logs one
JSON line, and every log line and outbound call made inside it names the same
trace id. Events built inside it with `createEvent` or `objectEvent` carry the
current span as the envelope's `traceparent` (the same value for every event in
that span), unless the event sets its own; outside a trace they carry none. The
bus sends it on with each webhook. Workers need
`compatibility_flags = ["nodejs_compat"]`.

## Spans

Set `OTEL_EXPORTER_OTLP_ENDPOINT` (and, for the collector's credentials,
`OTEL_EXPORTER_OTLP_HEADERS`) as secrets, and the same wrappers record spans
and send them over OTLP/HTTP JSON to any collector. Unset, nothing is recorded
or sent.

```ts
import { flushSpans, tracingFromEnv } from "@admetos/sdk/spans";
import { inTrace, setSpanAttributes, withTrace } from "@admetos/sdk/trace";

const handle = withTrace("operate", async (request: Request, env: Env, ctx: ExecutionContext) => {
  setSpanAttributes({ "admetos.org": orgId, "admetos.app": "operate" });
  return new Response("ok");
});

export default {
  fetch(request, env, ctx) {
    tracingFromEnv(env); // once per configuration; cheap to repeat
    return handle(request, env, ctx); // spans go out through ctx.waitUntil
  },
  async scheduled(_c, env, ctx) {
    tracingFromEnv(env);
    try {
      await inTrace("operate", () => digest(env), undefined, { name: "operate.digest" });
    } finally {
      ctx.waitUntil(flushSpans());
    }
  },
};
```

A caller's sampled flag is kept; new traces are sampled at
`OTEL_TRACES_SAMPLER_ARG` (0 to 1, default 1). Only the attributes in
`SPAN_ATTRIBUTES` leave, and values that look like an email, a JWT or a
credential are redacted. Without AsyncLocalStorage, `openSpan(context, {...})`
and `end()` record a span by hand. ADR 0029 has the contract.

Log lines can go to a store as well as the console. With `AXIOM_TOKEN` and
`AXIOM_DATASET` set, `tracingFromEnv(env)` installs an Axiom sink and
`flushSpans()` flushes it; secrets, emails and tokens are redacted first.
Anything else implements `LogSink` from `@admetos/sdk/logs`:

```ts
import { installLogSink, memorySink } from "@admetos/sdk/logs";

const sink = memorySink();
installLogSink(sink); // tests read sink.records
```

### Single-use product reads

For individual stateless reads, declare `readTicket: "single-use"` or `readTicket: "fixed-single-use"` in the tool policy or selected manifest. The latter checks both the original argument approval and a fresh single-use grant. Either setting requires durable `redemptions` at startup and excludes ordinary OAuth credentials. A Govern run needs `oncePerTool: true` and fixed arguments. The product, operator registry and issuer must agree on the entire registration. Follow the [rollout procedure](../../docs/specs/mcp-product-guide.md#require-read-tickets) before enabling a route.

A key with a lifetime grant limit produces signed read credentials with `singleUse: true`. Set `redemptions` on `createMcpProduct` or `createMcpReadAdapter(...).open` before accepting these credentials. The six platform adapters using `productAdapter` use their private D1 database automatically after migration. No store is touched on ordinary reads or listings.

Import `d1McpReadRedemptions`, `sqliteMcpReadRedemptions` or `postgresMcpReadRedemptions` from `@admetos/sdk/mcp`. Use `MCP_READ_REDEMPTIONS_SQL` for SQLite or D1 and `MCP_POSTGRES_READ_REDEMPTIONS_SQL` for PostgreSQL. Apply the latter after any command migration. The CLI store starter also includes an internal Convex mutation. Node SQLite needs transaction state on a dedicated writable connection. Keep all business queries and ACLs independent.

A custom `McpReadRedemptions.redeem(ticket, expiresAt)` must return exactly `true` only after one unique insert commits to a shared primary, using its own clock to reject expired credentials and lifetimes over 65 seconds including clock skew. Expiry uses Unix seconds. Keep successful tickets until at least ten minutes after expiry. An interrupted claim remains consumed. Run `verifyMcpReadRedemptions` from `@admetos/conformance` in a disposable environment. See the [product contract](../../docs/specs/mcp-product-guide.md#single-use-reads).

## Product checks for reviewed actions

A conditional non-credential action can carry `definition` in a signed call grant. Require its exact private metadata counterpart and the current whole wire definition, including dynamic provider fields. `createMcpProduct` implements the comparison. Existing `productRpc` adapters must supply the independent local listing callback described in the [product contract](../../docs/specs/mcp-product-guide.md#conditional-actions). Never use the pending command as a discovery callback. Preserve ordinary record-level checks and the original command key on uncertainty.
