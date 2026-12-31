# MCP gateway

The default address is `https://mcp.admetos.org/<org slug>`. People and agents sign in at Accounts. A product needs an active, reviewed installation and an enabled route. Every list and action is scoped to a workspace. See the [architecture and decision index](../mcp.md), [permissions](mcp-permissions.md), [product inventory](mcp-products.md) and [operator runbook](../runbooks/mcp.md).

This document describes the enterprise Worker in `apps/mcp`. The Accounts implementation is in `apps/accounts/src/mcp.ts`. Public types live in `@admetos/contracts`. The explicit development profile exists for local compatibility testing. Covering the enterprise requirements on an old gateway requires migration.

The [target compiler](../runbooks/mcp-targets.md) keeps the [gateway registration](../../apps/mcp/admetos.app.json), reviewed tool definitions, service bindings, issuer, Workers and product manifests aligned when a deployment moves. Review the destination in Accounts again before allowing a changed installation.

## A shared hostname

A deployment can keep a dedicated host or publish the gateway under a fixed path. Set Accounts’ `MCP_ORIGIN` and the gateway’s `PUBLIC_ORIGIN` to the same absolute HTTPS base. Accounts’ `ISSUER` remains unchanged. Use the base in setup, in any copied server URL, and for authorization and refresh. The routes below assume the dedicated host.

For example, to use `https://admetos.si/mcp/workspaces`, preserve both prefixes when routing to the MCP Worker.

| Route | Purpose |
|---|---|
| `/mcp/workspaces/*` | Organization calls, `/all` and approval lookups |
| `/.well-known/oauth-protected-resource/mcp/workspaces/*` | OAuth discovery on the origin, with the full path |

Leave `/mcp`, `/mcp/apps`, `/mcp/apps/poggle` and Accounts routes on their current owners. Routing the entire `/mcp/*` prefix would intercept the app catalog. A workspace address ends in one slug and optionally `/all`. The path of a sibling product grants no gateway audience. On the shared host, the bare base does not select a workspace.

Before cutting over, register the gateway client, configure its confidential exchange, verify its bindings to Accounts, Govern, meters and Events, then check the discovery response and the unauthenticated challenge for both addresses. The resource must include the exact base, slug and mode. Check a scoped sign-in, refresh, catalog, held call and its approval link in one test workspace. Recheck personal MCP and the catalog independently. To roll back, restore both base values together with the two previous route assignments.

## Address and discovery

The table describes the standard menu. [Governed agents](#gateway-behavior) and [guarded personal tickets](#guarded-personal-ticket-menu) have narrower tool sets.

| Request | Answer |
|---|---|
| `POST /<slug>` | Streamable HTTP MCP, JSON-RPC 2.0, answered with `application/json`. Lists the twelve core tools (see Tools) |
| `POST /<slug>/all` | The same, listing every federated tool as well, paginated (see Tools) |
| `GET /<slug>` | 405 (no server-initiated stream in v1) |
| `GET /.well-known/oauth-protected-resource/<slug>[/all]` | RFC 9728 metadata: `resource` = the address, `authorization_servers` = [Accounts' issuer], `scopes_supported` = `MCP_CLIENT_SCOPES`, `bearer_methods_supported` = `["header"]` |
| `OPTIONS` for those routes | `204` for admitted origins. A disallowed origin gets `403` in enterprise mode. |

Without a bearer token the gateway answers `401` with `WWW-Authenticate: Bearer resource_metadata="https://mcp.admetos.org/.well-known/oauth-protected-resource/<slug>", scope="…"`. A token that fails verification gets `401` with `error="invalid_token"`; a valid token for another org gets `403`.

The gateway accepts a single JSON-RPC 2.0 message, a JSON content type and bearer authentication. Replies are JSON. Valid notifications receive `202`. Batches are refused. The gateway retains no client session.

| Wire revision | Request and result |
| --- | --- |
| `2026-07-28` | Send `MCP-Protocol-Version`, `Mcp-Method` and, for a tool call, `Mcp-Name`. Repeat the version in `params._meta["io.modelcontextprotocol/protocolVersion"]` and include the object `io.modelcontextprotocol/clientCapabilities`. Use `server/discover`, `tools/list` or `tools/call` directly. Complete responses include server info and `resultType: "complete"`. Discovery and listing advertise `ttlMs: 0` and `cacheScope: "private"`. |
| `2025-11-25`, `2025-06-18`, `2025-03-26` | Use `initialize`, initialized notification, `ping`, `tools/list` and `tools/call`. Omitting the protocol header and version metadata selects this compatibility path. |

Routing/body disagreement returns `-32020`. Unsupported explicit protocol versions return `-32022` with supported versions. Unknown methods return `-32601` and modern requests get HTTP 404. Use `@admetos/sdk/mcp-client` to build the modern envelope. Never switch transports to retry a mutation. The server offers tools only. There is no general endpoint for arbitrary URLs, shell commands, prompts or code execution.

Example body for a read-only modern request with `Mcp-Method: tools/call` and `Mcp-Name: admetos_search`

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "admetos_search",
    "arguments": { "app": "drive", "query": "list files", "effect": "read", "limit": 5 },
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {},
      "com.admetos/accept-credential": false
    }
  }
}
```

**Browser requests.** The enterprise default accepts server-side requests without `Origin`. Direct browsers require an exact origin from `MCP_BROWSER_ORIGINS`, a JSON array of at most 128 canonical HTTPS origins. An empty array disables direct browser access. A nonmatching origin, `null` or malformed origin receives 403 before bearer authentication. The development profile retains the ADR 0058 behavior for valid HTTP(S) origins unless a list is configured. For an accepted browser origin the gateway varies by `Origin` and exposes the challenge, session, version and receipt headers. It never enables credentialed cookies. Origin validation is separate from OAuth client and callback admission. Accounts uses its own CORS rules for public discovery, keys and OAuth endpoints. See [client verification](../testing/mcp.md).

## Agent guides and prompts

Both workspace addresses advertise tools, resources and prompts. These extra methods contain only [reviewed static guidance](../adr/0124-mcp-agent-resources.md). The standard connection offers seven shared guides, eight optional product guides and four prompts regardless of product visibility. Reading them grants no access. A standard host can continue using the twelve core tools alone.

A [guarded personal connection](#guarded-personal-ticket-menu) has a separate four-tool menu with its own skill. A **governed agent run** receives one resource and one modern skill, `admetos://skills/admetos-agent-reads/SKILL.md`. Its resource template list is empty. Its sole prompt is `admetos-inventory`. It cannot read the shared skills, product guide files or interactive search page through this connection. The [local installer](../../integrations/mcp/README.md#verify-a-skill-selection) supplies these same instructions with `--set governed`. The following tables describe a standard connection.

| Method | Caller supplies | Response |
| --- | --- | --- |
| `resources/list` | No cursor | Seven names, titles, MIME types, descriptions, UTF-8 sizes and exact URIs |
| `resources/read` | One listed `uri` or an exact reviewed product-guide URI | One `text/markdown` document with the corresponding agent skill |
| `resources/templates/list` | No cursor | One template for approved product instructions, `admetos://products/admetos-app-{app}/SKILL.md` |
| `prompts/list` | No cursor | `admetos-inventory`, `admetos-plan`, `admetos-reconcile` and `admetos-crosscheck` |
| `prompts/get` | One listed `name`, no arguments or an empty object | One fixed user-role text message for the host to present |

A modern request uses the same version and capability metadata as a tool request. Set `Mcp-Method` to the method and `Mcp-Name` to the exact URI for `resources/read` or the prompt name for `prompts/get`. An example URI is `admetos://skills/admetos-discover/SKILL.md`. No URI is dereferenced. Current clients receive `-32602` for unknown resources or invalid parameters, while initialize-era clients receive `-32002` for an absent resource. Mismatched routing fields receive `-32020`. Resource reads and list responses carry `cacheScope: "private"` and `ttlMs: 0` on the modern protocol.

The gateway does not subscribe to changes or expose product records through resources. A user may choose a prompt explicitly. Fetching a prompt neither executes it nor substitutes for user authorization. Check later tool requests independently.

### Skills over MCP

Both stateless addresses advertise `capabilities.extensions["io.modelcontextprotocol/skills"]` in `server/discover`. The [published Beta specification](https://github.com/modelcontextprotocol/ext-skills/blob/1556add740cef9fb4322ee084f6ecaa4574fdece/specification/beta/skills.mdx) applies to `2026-07-28`. These calls require authentication and the same request metadata as other methods.

| Method | Parameters in addition to `_meta` | What the host receives |
| --- | --- | --- |
| `skills/list` | None | One page with seven entries. Each has `uri`, `frontmatter` (name and description), and one file in `resources`. |
| `skills/get` | An exact shared skill `uri` from the listing | The same entry in `skill`. No file content. |
| `resources/read` | The entry's exact `uri` | The UTF-8 text, including its front matter. |

Supply `Mcp-Method` on each request. Only the file read uses `Mcp-Name` in this sequence. The two skill metadata responses are complete, private and have `ttlMs: 0`. A new cursor, an unknown URI or an extra parameter is invalid. The server offers no directory reads, dynamic skills or engineering instructions through this interface. Older protocol versions still have the Markdown resources above. See [0126](../adr/0126-mcp-skill-extension.md).

**Host responsibilities**

1. Show the originating server, workspace and skill before loading it. Hold the entry the user approved, bound to the server and exact URI. Avoid loading both plugin and server copies of the same guide.
2. Fetch the Markdown only when needed. Verify the raw UTF-8 byte count and `sha256:<64 lowercase hexadecimal digits>` against the held file. Check the parsed YAML against the entry’s front matter. The [TypeScript client tests](../../e2e/test/mcp-sdk.test.ts) exercise the official `SkillsClient` over HTTP and stdio.
3. Keep the entry while the skill is in context. Reject mismatches and unlisted files. If the file changed, refresh its metadata, show the change and obtain fresh approval. Never silently accept a different digest after a failed verification.
4. A skill remains lower priority than the user's policy. Reading it alone does not activate it. Neither the digest nor activation grants tool or filesystem access. A trusted server, reviewed release, limited account and ordinary approvals are still required.

### Optional search view

In a host that renders [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview), `admetos_search` can open a directory. A person can filter the current results by text and effect, compare the exact names and open a row to inspect inputs. With `includeSchemas: true`, the view can also show required scopes and handling instructions for some sensitive operations. These are the same data available to the host. **Previous** and **Next** move within that response. Ask the agent to follow `nextCursor` for a further search. No control in the directory runs a tool.

Use **Needs preview**, **Needs approval** or **Limited inputs** to see matching connection requirements on this page. Expand a row to inspect the minimum people, its admin subset and explicit fields. The summary omits the optional `?` suffix on a restricted field. The schema still describes the product’s own requirements. A missing hint never establishes that policy permits a change. The view discards an inconsistent page and never offers execution. See [D989–D994](../adr/0194-mcp-review-view.md).

For [exact read checks](#check-exact-product-reads) with `readCheck` version 1 or 2, the same sandbox shows a row for each requested name in order, its schema status and, when listed, the required scopes and up to 30 argument names. No input values or product prose are needed. A partial check remains visible as incomplete.

For [ticket checks](../adr/0228-mcp-ticket-view.md) with `readCheck` version 3 or 4, read the **Ticket check** summary for the whole selection. **Listed** describes the schema alone. Filtering or paging leaves the decision for the original set intact. This display omits schema properties, scopes, ticket counts, individual debits and comparison values. It shows only the requested names and schema status in each row. A check spends and reserves nothing. Recheck permission and review the exact inputs before any use.

An incomplete check needs all schemas to be confirmed. A required group must stay together. Stop on an unavailable group or plan, a missing limit for a wide check, or a ticket shortage. If a ticket was used, reconcile the previous operation before considering a new request. A plan failure alone cannot identify the cause. The original structured result remains visible to the host.

`MCP_SEARCH_VIEW` controls the gateway's display policy.

| Setting | When the gateway offers the view |
| --- | --- |
| `off` | Never. The UI resource is unavailable. Text and structured data remain available. |
| `supported` | Only stateless clients declaring `extensions["io.modelcontextprotocol/ui"].mimeTypes` with `text/html;profile=mcp-app` in their request capabilities. Default when omitted. |
| `compatible` | As above, plus a static hint for older protocol requests. Selected in Wrangler. An older host can ignore this optional metadata. |
| `chatgpt` | As for `compatible`, with `_meta.ui.domain` set to the configured HTTPS gateway origin, excluding the path. Use a dedicated deployment on an origin registered for this purpose. |

On `tools/list`, a compatible host reads `_meta.ui.resourceUri` from `admetos_search`. It must fetch that exact `ui://admetos/search-….html` URI through `resources/read` on the same server. The authenticated resource is omitted from `resources/list`. The full tool listing uses model-only visibility while offering the view. No product can add its own template or create a new UI resource. Rendering is optional. UI visibility is not an authorization mechanism.

The host must isolate the resource in a sandbox and respect the empty connection, frame and resource allowlists. The view requests no host tools, account data, links, clipboard, filesystem, device permissions or storage. Expired permissions always require a fresh check at use, even if the conversation still contains an older result. See [0127](../adr/0127-mcp-search-view.md) for the protocol boundaries and rollout checks.

### Approved product guides

The template exposes [eight fixed product guides](../../integrations/mcp/README.md#product-guides). Replace `{app}` with one listed product ID, for example `admetos://products/admetos-app-drive/SKILL.md`. The final directory must match the file's skill name. Resolve a product guide with `resources/read`. It is intentionally absent from `skills/list`, `skills/get` and `resources/list`. A resource reader gets documentation without a grant. The template never queries installation state.

Hosts can authorize a file from the complete kit's `http/guides.json` after reviewing that release, its source and the workspace server. The index has `version: 1`, `server` and `skills`. Each entry uses the one-file skill manifest. Keep a protected copy of only the approved entries. Do not trust a release digest obtained from the document being checked. The [decision](../adr/0135-mcp-product-guides.md) records the limits.

```ts
import { createGatewayClient, type GatewayGuide } from "@admetos/sdk/mcp-client";

// The host chooses the configured workspace independently of the release.
export async function readApprovedGuide(
  url: string, approved: GatewayGuide, token: string, signal: AbortSignal
) {
  const gateway = createGatewayClient({ url, client: { name: "workspace-desk", version: "1" } });
  return gateway.readGuide({ token, signal, approved });
}
```

Pass `{server: reviewedIndex.server, skill: selectedEntry}` as `approved`. The OAuth connection offers the same method with only `approved` and `signal`. The SDK compares the complete workspace URL including `/all`, reads exactly one file, verifies URI, name, description, size and digest and returns just `uri`, `name`, `digest` and `text`. It executes no content. A changed file needs an independent review. Hosts using the official `SkillsClient` can verify a held one-file entry with `skills.read(selectedEntry)` after checking the server separately.

## Gateway tokens

Require `urn:admetos:mcp` (`MCP_AUDIENCE`). An OpenID token may also name the exact issuer + `/oauth2/userinfo` endpoint. Reject every other audience combination. Products refuse gateway tokens (`mcp.gateway-token-refused`).

**People.** The MCP client registers at `POST /oauth2/register` (RFC 7591, advertised as `registration_endpoint`). Accounts keeps `client_name` (default "MCP client", at most 100 characters), `redirect_uris` (1 to 10) and the optional boolean `dpop_bound_access_tokens`. The registration is a public client (`token_endpoint_auth_method: none`), `authorization_code` and `refresh_token` grants, linked to `MCP_AUDIENCE` alone, scopes `MCP_CLIENT_SCOPES`, never first party. At most 20 registrations an hour per IP. The client then runs the code flow with PKCE S256 and `resource=https://mcp.admetos.org/<slug>`: Accounts maps the resource to `MCP_AUDIENCE` and the slug to `org_hint`. The consent page names the client and the host it returns to. A self-registered client is never drawn as an app on Admetos, and a name that reads as Admetos, an app on Admetos or a registered first-party client (compared case-, width- and punctuation-blind) is shown as "MCP client". A refresh keeps the gateway audience; an MCP client can ask for no other.

[Scope selection](mcp-permissions.md#choose-oauth-permissions) is per person, public client and workspace. Each new public authorization carries an opaque `mcpGrant` in the gateway access token. Accounts checks it during directory reads and exchanges. A removal closes renewal of the earlier authorization, retires its refresh grants and permanently limits that authorization to continuously permitted scopes. The grant reference is never forwarded as product authority. Existing grants and the coordinated upgrade are covered by [ADR 0130](../adr/0130-mcp-consent.md).

**People, by a metadata document (ADR 0058).** A client may instead use an https URL with a path as its `client_id` (advertised as `client_id_metadata_document_supported`). Accounts fetches it through the guarded fetch (https, public addresses, no redirects), within 5 seconds and 5 KB, caches it by ETag for its `max-age` (5 minutes to a day, an hour without one) and revalidates with `If-None-Match`. The document's `client_id` must equal its URL; it may not ask for a secret; Accounts keeps `client_name`, 1 to 10 `redirect_uris` and the optional sender-proof requirement. It applies the other registration rules above. A known client survives an unreadable document for a day after its last good read; a new one is `invalid_client`. Accounts advertises `authorization_response_iss_parameter_supported: true` and puts `iss` on every authorization response (RFC 9207), which is what gives ChatGPT its stable callback.

**People, by an access key (ADR 0059).** For a client that takes only a pasted Authorization header (Grok). A person mints a key at `/mcp-keys` for one workspace, with scopes from `MCP_ACCESS_KEY_SCOPES` and an expiry of at most 90 days; the key (`amk_` and 40 base62 characters, `isMcpAccessKey`) is shown once and stored as its SHA-256. The gateway trades a bearer of that shape on every request at `/oauth2/token` with `grant_type=urn:admetos:params:oauth:grant-type:mcp-access-key&access_key=<key>`, authenticated as its own client, for a gateway token with `client_id` `admetos-access-key`, `key` the key's id, the key's scopes and at most five minutes, never past the key, and uses only that token from there. A key is refused once revoked, expired, when the person is no longer a member, or when the membership's version differs from the one it was minted at; the catalog and the exchange check the key again for such a token. Every trade is audited (`mcp_key.used`, `mcp_key.refused`).

**Fixed read keys.** [ADR 0152](../adr/0152-mcp-fixed-reads.md) adds a verified human review at `/mcp-keys/reads` for allowed key-only clients. The review fixes a custom tool selection and disables graph access. The key’s scopes are the union of the reads’ explicit requirements. The maximum is 30 days with an earlier absolute expiry when a parent has an earlier deadline. Redemption, signed call permits and single-audience list exchange use the same paths as other keys. Live restrictions still apply. A permitted connection can receive core gateway methods with no authorized products. The [user flow](mcp-permissions.md#create-a-fixed-read-key) and [rollout](../runbooks/mcp.md#fixed-read-key-rollout) cover recovery from a lost response.

**The agent layer, as a person.** A specialist a person summoned reads as that person with a gateway token refreshed from the person's dock session: `client_id` and `app` `agents`, scope `context:read` alone (ADR 0027, decision 7; `specs/tokens.md`, "Agent layer tokens"). In place of the MCP client and consent checks, the catalog and exchange require the token's Accounts session to exist and the dock session's refresh token to be unrevoked and bound to the gateway.

**Agents.** Govern uses the agent grant (`specs/tokens.md`, "Agent tokens") with `resource=urn:admetos:mcp`. Every ADR 0011 check applies. Scopes: the union, over the org's installed apps, of each app's `auth.agents.scopes` ∩ its installation, narrowed by `scope`; nothing left is `invalid_scope`.

**Scheduled access.** The [permission editor](mcp-permissions.md#set-an-end-time) can set an exclusive Unix second `expiresAt` on inherited or custom access. For a person take the minimum of workspace, person and identified client or key, for an agent the minimum of workspace and agent. Missing times impose no additional deadline. Reaching the deadline denies new catalog entries, product and graph grants. Accounts clips every signed grant to the minimum of this deadline, the subject expiry and the grant lifetime. Enforce strict expiry when accepting a product permit or graph grant. A clock crossing cannot cancel work already accepted. See [0085](../adr/0085-mcp-expiry.md).

### OAuth sender proofs

The enterprise profile advertises `dpop_signing_alg_values_supported: ["ES256"]` in protected resource and issuer metadata. A host using [RFC 9449](https://www.rfc-editor.org/rfc/rfc9449.html) should keep one P-256 signing key per connection.

1. Register with `dpop_bound_access_tokens: true` via DCR or a client ID metadata document. Use S256, an unpredictable state and `dpop_jkt` equal to the public JWK thumbprint. Verify issuer, state and destination on return. A document cannot remove its proof requirement on rediscovery.
2. POST the code and verifier to `/oauth2/token`. Add a new `DPoP` proof header signed with this key, with `typ=dpop+jwt`, `alg=ES256` and the public JWK. Set `htu` to the exact endpoint without query or fragment, `htm=POST`, `iat` to the current UTC second and `jti` to a fresh unpredictable ID. Use new proofs on refresh. Require token type `DPoP` and the same confirmation thumbprint.
3. At the gateway send `Authorization: DPoP <access_token>` and a new `DPoP` header on every request. Bind `htu` to the public URL including its mount and exact path. Use `POST` for JSON-RPC or `GET` for the approval status address. Include `ath`, the unpadded base64url SHA-256 digest of the ASCII access token. Use the [SDK helper](../../packages/sdk/README.md#proof-bound-oauth) if the host controls transport. Preserve the public URL through the router.
4. Reject proof ages over 60 seconds or clocks more than five seconds ahead. The gateway caps the proof at 8,192 characters. An invalid or reused proof gets 401. An unavailable replay store gets 503 subject to the outer rate limit. Never retry using Bearer. For any uncertain write, reconcile with the existing operation key before considering another attempt.

A workspace can [require proof-bound registrations](mcp-permissions.md#require-oauth-sender-proofs). A proof sent voluntarily by a bearer-capable client cannot satisfy this policy. A proof on a Bearer request or a confirmation-bound token used as Bearer is refused. Agents, access keys and Admetos specialists have separate admission rules.

The gateway alone uses the private `McpIssuer` entrypoint for the issuer JWKS, directory and token exchange. It passes `Admetos-Subject` on the private directory path and uses authenticated subject-token exchange for products and graph. Accounts checks the subject again. Neither public HTTP nor request headers enable this context. Never attach another client to this binding. [Decision, limitations and replay argument](../adr/0131-mcp-sender-proofs.md).

## Govern agent reads

Use this optional profile for a short job by a named agent. A trusted Govern backend must first authenticate the agent and approve its task, workspace and exact list. Keep its client secret in the backend. A model, MCP plugin and browser client must never receive the secret. The profile leaves general agent credentials and a specialist acting as a person on their existing paths. See [the decisions](../adr/0195-mcp-agent-reads.md), [how to issue](../../packages/sdk/README.md#govern-agent-reads) and [release order](../runbooks/mcp.md#govern-agent-reads).

The operator selects a canonical [agent read list](mcp-permissions.md#prepare-a-read-list) with 1–64 distinct registered tools in up to twelve apps. Only the stateless protocol, agent membership in the declaration, exact explicitly approved scopes and eligible reads apply. A tool marked read can still be ineligible. For example, `cards_list_cards` requires `cards:pay`. A general payment grant is outside this profile. A Connections read under `connections:use` can qualify with an exact tool selection. The product still checks its own provider grant.

### Grant and lifetime

Govern uses `mintAgentReadToken` with the immutable workspace id, a canonical list and optional exact input objects. The issuer validates the [closed form](tokens.md#agent-read-tokens). At mint, a single primary statement observes the workspace, active Govern installation and web registration, agent binding or a prospective first use, workspace and agent boundaries and the selected product installations. Any missing read rejects the whole request before a principal is created or renamed. An audit append must succeed before returning the token. The identity registration itself can survive a later failure.

Only `MCP_AGENT_READ_AUDIENCE` is valid. The bearer expires at the earliest of the requested time, the current policy deadline and five minutes. It has no refresh flow. By default a holder can repeat permitted reads during that window and can request any arguments admitted by the current schema unless inputs were pinned. Use a short lifetime and protect the token as a secret. Revoke an agent or disable the client to stop future issuer checks. A product ticket already in flight can finish within its independent lifetime.

### Intersection and argument order

For product `p` let `D(p)` be its current reviewed declarations sorted by local name, `B(p)` the complete installation binding and `S(p)` the signed set of zero-based positions. A missing installation, binding mismatch or invalid position yields the empty set for that product. Otherwise the candidate reads are `{D(p)[i] for i in S(p)}`. Intersect those reads with the current workspace ceiling, the individual agent ceiling, active principal and client rules, role and scope eligibility and current safety controls. Time, policy, product ownership and optional provider checks remain independent conditions. A workspace requiring a saved selection still requires an individual custom agent entry. A run cannot replace it. The graph set is always empty.

Positions are bounded by the existing 500-tool manifest limit. Reordering unchanged declarations preserves meaning. Substituting a declaration, URL, protocol or installation grant changes the binding. One digest covers the reviewed text, complete set of application pins and optional input commitments. The SDK recomputes it and compares identity, scope, lifetime, groups and expected input hashes. Accounts remains trusted for the position mapping.

If inputs are supplied, every selected canonical name needs exactly one approved argument object. Use at most twelve tools and 8 KiB of JSON under the same [selector rules](mcp-permissions.md#restrict-the-read-arguments) as a fixed key. The SDK hashes a fresh nonce, product id, local name and exact arguments. Only the nonce and hashes go to Accounts. They follow full federated name order. For example `file-ops_find` precedes `file_find` even though `file` sorts before `file-ops`. The issuer checks the exact slot again before signing a call. The product checks the nonce, app, name, digest, receipt and actual stateless request bytes. A digest is an integrity commitment. Low-entropy values can still be guessed by a holder.

### One ticket per selected tool

Govern can require `readInputs` and `oncePerTool: true` on [issuance](../../packages/sdk/README.md#govern-agent-reads). This allows at most one call ticket for each distinct approved name in **this token**. For example a Drive list and a Drive search use separate slots even though both require `drive:read`. A different token starts a new allowance. A job runner that needs an overall budget must also control minting. Never replace a token automatically after a failure.

`initialize` and authenticated `server/discover` advertise the restriction. Catalog, schema, preparation and tool listings do not reserve or spend a slot. Listings continue to describe the authorized selection, including spent tools. A guard checks a binding at execution time. It cannot guarantee availability. A mismatched selection, argument or guard rejected before ticket issuance spends nothing.

On a call, Accounts rechecks the authority at its primary database and reserves each available slot with a successful exchange audit event in one statement. In a group, spent names can leave gaps at any position. Eligible distinct names can still receive tickets. Two concurrent groups can divide the successes across requests. Keep the original order and report the result per name. The gateway verifies the signed one-time marker and each product consumes the ticket before dispatch.

If an issuance commits and the network fails, the slot stays spent. An error, cancellation or lost response does not establish whether the product ran. Do not retry or infer a negative result. Consult the [rollout and reconciliation procedure](../runbooks/mcp.md#one-ticket-rollout). The [bound and its assumptions](../testing/mcp-evidence.md#one-time-agent-reads) cover issuance and product redemption. A provider can still have its own internal retry policy.

### Gateway behavior

The regular workspace endpoint and `/all` accept the grant only on an enterprise gateway with private, workspace-checked Accounts access. OAuth public discovery stays unchanged. No agent read token may be used directly at a product, at the public Accounts catalog or on a general exchange route.

| Surface | Available to the agent run |
| --- | --- |
| Core | `admetos_search`, `admetos_describe` with just `name`, `admetos_read` and `admetos_read_group` |
| Native | The current authorized product reads, with the same checks and receipts |
| Skills and resources | [admetos-agent-reads](../../integrations/mcp/agents/admetos-agent-reads/SKILL.md) only, via the ordinary resource and the negotiated skills extension |
| Prompts | `admetos-inventory` |
| Excluded | Graph, approvals, operation lookup, undo, changes, payment, credential returns, arbitrary calls, product guide templates and the interactive search view |

A read guard belongs to the exact signed token, even for the same agent and reviewed list. A run can use grouped resolution and grouped issuance when enabled. Each member still needs its own product permit and decision receipt. A policy hold stops the read without starting an approval workflow. Stop on a partial result and preserve the outcomes. Rebuild any later task from current authority. Never switch to a general agent grant to finish an incomplete request.

## Catalog

The deployed enterprise gateway also requires [operator-reviewed tool definitions](../adr/0097-mcp-definitions.md) per active route. The cold listing path compares every received tool before caching or presentation. A mismatch rejects the entire product traversal. Each explicitly variable provider input must still pass the closed, bounded schema filter. All other fields remain pinned. A hit repeats current authority checks, using previously reviewed metadata for its cache lifetime. Product ACLs and endpoint checks continue on calls.

The [scope prefilter](../adr/0107-mcp-sparse.md) skips impossible rows before decoding full policies. Only eligible apps can determine a public cursor.

For a selection pinned to an installation, Accounts recomputes the binding on each authorization. It can reuse [immutable public declarations](../adr/0174-mcp-binding.md) and their ordered JSON after exact comparison against both live source strings. The product ID, destination, protocol, effective installation scopes and agent scopes enter every fresh digest. Actual membership, consent, policy, spend limits and revocation still require their normal live checks.

Accounts serves `GET /mcp/apps?access=1&page=1` with a gateway bearer. A response contains `org`, `accessVersion: 1`, `page: 1`, `apps` and an optional `next` slug. Supply it as `after`. The page flag selects a cursor protocol. It stays at 1 on every page. A page carries at most 24 eligible apps and 3 MiB of entries. For one app, use `/mcp/apps?access=1&app=drive` without the page flag. Each app has an id, display name, endpoint, effective scopes, optional protocol version and visible installed declarations. The catalog is private. An inactive subject gets `401 invalid_token`.

Accounts filters current membership, OAuth consent or key state, agent grants, the installation and the [applicable permission levels](mcp-permissions.md). A compatibility reader omitting `access=1` cannot see restricted or typed products. An enterprise gateway refuses a missing or unexpected access version. Catalog visibility does not prove that a product currently accepts a record or even a particular tool.

On a named lookup, Accounts reads the caller, every applicable limit, the installation and its registered client in [one snapshot](../adr/0116-mcp-exchange-snapshot.md). The broader paged directory is a discovery aid. Its pages can represent different moments. Only validated [declarations](../adr/0115-mcp-declarations.md) with matching current inputs are reusable. No account, workspace approval or grant is inferred from a cache hit.

The enterprise gateway [checks both the organization ID and slug](../adr/0122-mcp-directory-workspace.md) from the authenticated principal against every directory envelope, including empty results and compact views. A missing or mismatched workspace ends the request with a generic `503`. The bearer alone selects the workspace. Request and response carry `Cache-Control: no-store`.

On the private binding, Accounts can [confirm the public signing key](../adr/0138-mcp-public-key.md) in the primary statement that reads the principal. It still checks every signature. An unconfirmed key takes the current issuer path, including the issuer's rotation and immediate retirement rules. The public endpoint continues to read the live issuer publication.

### Private catalog window

A paged request on the authenticated private binding uses the following limits for a full page or a specific effect. Accounts counts the authorized grants before choosing an effect projection or JSON encoding.

- 24 products, at most 500 declarations each.
- 2,048 declarations across the page, including other effects in the same authorized grants.
- 3 MiB for the sum of each grant's UTF-8 JSON size plus one byte per grant. Oversized registrations fail.

The public endpoint and browse pages retain the product and byte bounds. A query parameter cannot opt a public caller into a private grant. Named selections, plan checks, token exchange and execution keep their own limits. The page bound applies to returned grants. SQL can load 25 candidate rows per block, and sparse access can require multiple blocks. Service deadlines, policy, input limits and the host's own page budgets still apply. Review [measurements](../testing/mcp-evidence.md#signed-catalog-capacity) before setting a deployment budget.

For fixed grants each cost vector is nonnegative. Every single grant fits or discovery fails. Move the first boundary in any valid consecutive partition forward to the end of the longest fitting prefix. Remove any pages it consumes. The surviving pages are unchanged or lose a prefix, so they still fit. Apply the same argument to the remaining suffix by induction. This proves minimum page count for that order and those limits. Choosing 2,048 is an engineering judgment. Minimum page count gives no guarantee of minimum latency, particularly with varying product load.

Each continuation resumes strictly after the last admitted ID. The row itself need no longer exist. Older issuers may return wider pages. Consume the actual continuation and start a new walk on policy changes, rollout or rollback. Moving data has no snapshot guarantee across requests.

### Processing a directory block

Accounts reads a sorted block of candidate installations and current registrations. A directory projection acts on one product at a time and preserves its ID. For pages bounded by tool count, let `L` be that limit and `U` the number of tools confirmed on this page so far. Decode through the first product for which the pending count exceeds `L − U`, or through the end of the block. Project the decoded batch using the current subject and rules. Add admitted rows in order until the first actual overflow, accounting for products, bytes and tools. If necessary, continue with the next unopened row in the block.

This schedule avoids opening later registrations when the answer is already known. Product pin checks and access checks remain necessary on every row that contributes to either the result or the continuation. Raw counts cannot establish a continuation. An expired rule still invalidates the page. For a fixed ordered sequence and independent projections, processing any finite sequence of consecutive batches concatenates to the same ordered authorized sequence. Applying the same prefix rule to that sequence gives identical contents and positions. Under live edits a later request can observe new authority.

The private full and effect views use 2,048 as the count limit. The permission editor, read choices and effective views use their own 1,000-tool limit. The internal `prefetchTools` argument exists for scheduling comparisons. Its value never changes an authorization limit. There is no corresponding host parameter.

### Directory views

An enterprise gateway with a reviewed route table may send `view=browse` or an exact effect (`read`, `write`, `destructive`, `external`) with `access=1&page=1`. Each view uses the same authority. Browse can cover more products per page. Unknown or repeated view values are rejected on this endpoint.

- The projected response replaces `apps` with `projection: 1`, the requested `view` and ordered `entries`. All other paging rules apply. A single-field `{"id":"<app>"}` preserves an already-visible position that cannot contribute a result. Even a page of positions alone can have a valid `next`. No new unauthorized app IDs are included.
- Browse rows contain only `id`, `name`, `mcp` and `protocolVersion` for current products with explicit tool access. The gateway still checks its own routing table and returns only `id` and `name`. Browse rows cannot be consumed by token exchange, tool discovery or execution.
- A potential effect match returns the entire authorized catalog entry, including its other permitted tools. Token binding, cache isolation, validation of the live tool list and individual effect checks still apply. An outage at a product with no possible match does not make this search partial.
- An older Accounts instance can ignore `view` and send a full page. A dense effect page also uses the original schema. The gateway handles both formats without retry. A projection with the wrong view, missing version, invalid entry, invalid order or wrong final cursor fails. Named lookups and native tool lists use the original representation.

See [0121](../adr/0121-mcp-directory-views.md) for the rule and measured savings.

### Private directory transfer

The public directory always returns JSON. An enterprise gateway with `MCP_DIRECTORY_ENCODING=compact` can negotiate a private representation on the delegated Accounts binding. The default is `json`. Neither host clients nor product Workers have to speak this format. A browser header cannot enable it.

- The gateway sends `Accept: application/vnd.admetos.mcp-directory.v1+json, application/json;q=0.9` on versioned directory GETs and bound budget and plan POSTs. A browse request asks only for JSON. A compatible issuer can always return `application/json`, including an older installation. A malformed or unsolicited private representation fails the request. There is no retry, renegotiation or public lookup.
- Accounts builds the current authorized result before choosing the representation. The frame is `[1,body]` with the ordinary object and exactly one of `apps` or `entries`. It preserves ordering, sparse positions, workspace, target selection, page and check fields. Each nonempty product has at most 500 current declarations, each with explicit access. Private transfers allow one through 24 product positions. Unpaged compatibility responses can stay on ordinary JSON.
- For a tool with name `N` let `D` be the JSON declaration with only `name` removed. Send `[N,D]` at the first occurrence of that serialized declaration inside this product. For a repeat send `[N,i]` where `i` is the zero-based position of the first literal. References must point to an earlier literal in this product. Equal semantic values in different field order can cost an extra literal. The representation preserves policy fields without computing policy equivalence.
- Both the wire and expanded UTF-8 must fit 3 MiB. Use the compact form only for a normal body of at least 512 bytes with at least 128 bytes of body savings. Oversized selected responses still return 413. The private frame uses `Cache-Control: no-store` and `Vary: Accept`.
- Parse one bounded UTF-8 message with the normal JSON depth and finite-number limits. Require the parsed frame to reserialize exactly with `JSON.stringify`. The two brackets, version and comma cost four bytes. Each nonempty literal becomes a named object, adding five bytes. Each reference also adds `bytes(JSON(D)) - digits(i)`. Starting from wire bytes minus four, charge the whole reply before expanding each row. Stop immediately if the next charge exceeds the limit.
- The gateway applies the ordinary product, binding, projection, route and listing checks to the expanded data. In this representation an invalid, duplicate or discarded declaration fails the entire reply. Operations that bind a nonce still check it. Cache keys, permit digests and review controls use expanded values. A frame carries no authority of its own.

See [ADR 0235](../adr/0235-mcp-private-directory.md), the [codec](../../packages/sdk/src/mcp-directory-wire.ts) and the [operator procedure](../runbooks/mcp.md#private-directory-rollout).

### Selected directory entries

For an exact lookup use `GET /mcp/apps?access=1&selection=1&app=billing&app=drive` with the same gateway subject presentation. Repeat `app` in strictly increasing slug order, one to six distinct IDs, excluding `admetos`. No other keys, pages, projections or continuation tokens are valid. The response adds `selection: 1` and the exact requested `targets` array to the full `{org, accessVersion, apps}` shape. Missing and unauthorized IDs do not appear in `apps`. Every returned entry retains its complete authorized declarations, scopes and destination. App IDs come from the request. Tool names and arguments do not enter this query.

The issuer reads the installations with identity and limits in one bounded snapshot. A reply above 3 MiB gets HTTP 413 from Accounts. The gateway matches both workspace coordinates, the echoed set, order, version and complete grant shape before using the response. It refuses malformed, oversized and older single-app replies. Deploy the Accounts change before exposing exact checks. See [ADR 0153](../adr/0153-mcp-read-checks.md).

## One-time OAuth reads

[Review steps](mcp-permissions.md#choose-one-time-oauth-reads) · [Decisions](../adr/0204-mcp-oauth-tickets.md) · [Release gate](../runbooks/mcp.md#one-time-oauth-rollout)

A client follows the same OAuth flow with PKCE, resource indicators, registration restrictions and optional sender proofs. The review is an Accounts browser interaction. The client never asserts its own ticket allowance. When a registration has no current consent for this person and workspace, one-time reads can be approved independently of any existing editable selection. Direct consent remains a separate choice.

- Accounts validates an exact person list, one input object per name, a maximum age and optional refresh. It intersects live limits, selected scopes, reviewed installations and product minima. A signed review binds the list, argument commitments, approved scopes, identity, policy revisions and time. One statement saves the consent, immutable approval and both audit events. Confirmation carries the committed fingerprints, without a second submission of raw values.
- Grant classes distinguish ordinary grants, first-read selections (`r1_`) and tasks (`r2_`). A task id contains 32 random lowercase hex digits and an underscore followed by the UUID salt. Treat the full claim as opaque, private and specific to this grant. The same salt can span several grants for one consent. Neither a change in grant id nor token rotation replenishes slots. Only Accounts holds the per-tool commitments used at exchange.
- The gateway derives one fingerprint per exact request and binds the current call to its receipt. For a task the issuer checks the proof against the current approval. A mismatch can produce a generic refusal. Never infer that a failed reply proves an unspent ticket. The discovery and preparation methods can describe an eligible tool even after issuance. Consult the owner view for usage.
- The dedicated reservation uses one primary database statement per group. It rechecks consent lineage and version, permission ceiling, registration, current member and teams, current settings, installation, expiry and slot availability. A unique `(consentId, slot)` key protects all replicas. Repeated slots are skipped. Fresh slots and audit rows commit together. Map results by identity. Never assume all positions were accepted or that rows arrive in request order.
- A delegated human action carries `admetos_oauth_ticket: true`, `singleUse: true` and the exact fixed proof in the signed product permit. The marker is a top-level claim. The latter two fields belong to `admetos_mcp`. Only the named product receives this credential. No public grant id or table goes to the product. The gateway checks the signed response and permit before forwarding. The SDK verifies the original input and current call. The handler enforces its ACL and durable single redemption, including after a restart.
- The approval is immutable and cannot be released to current settings. A later scope screen can narrow the task. Disconnect the client to withdraw consent and retire the associated authorizations. A previously issued product credential can outlive this action until redemption or its own short deadline. Protect and audit the redemption store separately.

Use `prepareReads` or `prepareReadList` to check the live surface. For a credential with a read limit, check [ticket availability](#check-tickets-before-a-read) immediately before each group. Supply the approved inputs through the normal read methods. Pass no grant ids or proofs as tool arguments. Avoid automatic retries, including on partial or missing replies. If an eligible article or file changes after approval, the read may return current contents. The exact input commitment does not pin a record version.

## Personal ticket policy

[Workspace controls](mcp-permissions.md#require-one-ticket-per-personal-tool) · [ADR 0205](../adr/0205-mcp-personal-tickets.md)

The normalized client rules optionally contain `requireOAuthTickets: true` and `requireKeyTickets: true`. Omission leaves that credential class unchanged. A blocked key class cannot also request a key minimum. Only the workspace boundary can supply client rules. Enrollment is a separate operation.

- The issuer supplies the verified immutable task on a qualifying OAuth connection. It checks the grant class, nonce, current registration and approval. An access token containing a tool list, a previous first-read selection, a host-provided flag or an editable connection rule cannot qualify on its own.
- A qualifying access key requires an individual selection. Its server-owned, fixed read list includes the list digest, committed inputs, one ticket for every position and a matching total. A shared limit of one remains a different credential class.
- Product and graph admission use the same credential check. An approved task or qualifying key contributes a fixed read-only selection with graph access off. Current permissions, installation identity, expiry, the exact call commitment, issuer debit and product redemption still apply. A catalog is a description of choices. Repeated use can be denied after a successful lookup.
- A strict workspace allows sign-in alone when the client requests `openid`. Its new product approval must use the one-time review. A host requiring broad scopes or a new registration at each authorization can be incompatible with that policy. Preserve the registered client identity through administrative enrollment. DPoP and callback binding remain separate requirements.
- An ordinary credential issued before the change can remain valid for authentication. Its product and graph admission can return when the rule is relaxed. A strict task keeps its original ceiling and spent positions even if the workspace later permits ordinary consent. No claim, request parameter, host profile or metadata override can opt out.

The account review stamp includes the workspace revision. A concurrent workspace edit invalidates even an unsubmitted scope form. Hosts should start a new authorization in this case. Never silently retry by requesting a broader credential.

### Guarded personal ticket menu

An operator can set `MCP_TICKET_TOOLS=guarded` on the enterprise gateway. The default `standard` preserves existing clients. A guarded deployment narrows the public tools available to a person using a key with a lifetime read limit or one-time OAuth consent. The gateway recognizes these connections from verified issuer claims. Personal access restrictions, approvals, revocation and ledger membership continue to be checked by Accounts. See [D1588–D1609](../adr/0231-mcp-personal-ticket-menu.md).

The optional [ticket client](../../integrations/mcp/README.md#personal-ticket-clients) at the core address includes the dedicated skill and a local bridge that verifies the live menu before calls. Direct HTTP hosts rely on the server. A plugin label, request parameter or client tool list cannot select this mode. Check the issuer and operator settings separately. See [D1610–D1629](../adr/0232-mcp-ticket-clients.md).

| Credential | Standard deployment | Guarded deployment |
| --- | --- | --- |
| Personal key with a lifetime limit, including per-tool tickets | Standard | Guarded on both addresses |
| One-time OAuth read selection, including a proof-bound client | Standard | Guarded on both addresses |
| Unmetered key, even one with fixed arguments | Standard | Standard |
| Other OAuth or ordinary agent | Standard | Standard |
| Governed agent read run | [Agent menu](#gateway-behavior) | Agent menu |

**Guarded behavior**

- Authenticated `initialize` and `server/discover` describe the restriction. `tools/list` offers only `admetos_search`, `admetos_describe`, `admetos_read` and `admetos_read_group`. Both `/<slug>` and `/<slug>/all` return this single page and reject list cursors. Direct product names and all other core tools are refused. The approval status URL is unavailable to these tickets.
- Search supports only the read effect. The lookup and schema paths require a restricted, current directory with explicit person reads within the presented scopes. Describe accepts only `name`. It cannot look up a change, approval, operation or hidden core tool.
- Every dispatched read needs an `ifReadMatches` condition for the canonical name. Use `reads` with `includeReadBudget: true` for up to six or [one ticket decision](#one-ticket-decision) for seven through twelve. An individual [read guard](#condition-a-read-on-an-earlier-check) also works from a version 2 check. It verifies the matching listing. It does not record which check generated it, guarantee ticket availability or replace a required group. Always inspect the current budget before spending tickets.
- The **single** skill and Markdown resource is `admetos://skills/admetos-ticket-reads/SKILL.md`. The sole prompt is `admetos-inventory`. No product guide template is listed. The optional [interactive search page](#optional-search-view) retains the standard negotiation rules. The static skill is also available [locally](../../integrations/mcp/README.md#verify-a-skill-selection) with `--set ticketed`.
- Discard previous menus, prompts and cursors on a credential or deployment change. A local discovery probe before sign-in cannot identify the authenticated menu. Use only the approved resource URL, including for a proof-bound client. Never move a proof, credential or guard between addresses to change the selection.

[User checklist](mcp-permissions.md#use-a-guarded-personal-connection) · [Rollout](../runbooks/mcp.md#guarded-menu-rollout) · [Verification](../testing/mcp-evidence.md#guarded-ticket-tools)

## OAuth disconnection

[User path](mcp-permissions.md#disconnect-an-oauth-client) · [Decisions](../adr/0206-mcp-disconnect.md) · [Rollout](../runbooks/mcp.md#oauth-disconnection-rollout)

Accounts exposes a session-only, script-free list at `GET /mcp-permissions/connections?org=<slug>`. Each page contains up to 12 of that member's authorizations. A previously bound MCP consent remains eligible for withdrawal even if the registration loses its resource link. The detail uses the connection reference and current callback origins. No key, user ID, client secret, callback path or raw ticket is needed from the caller.

`POST /mcp-permissions/disconnect` accepts an exact-origin URL-encoded form. A review binds the session and target for five minutes. A separate confirmation withdraws the reviewed grant. This is outside the gateway tool surface. The existing `POST /oauth2/delete-consent` JSON operation retains its provider session and ownership checks. In both cases withdrawal of a workspace MCP consent uses one guarded database operation for the affected records and the `mcp_consent.disconnected` event. Other applications retain their existing provider behavior.

At the next live directory, grant or graph check, the old subject cannot authorize access. Existing signed access tokens can still load public control schemas and static guides during their lifetime. Active calls and existing product permits have separate deadlines. User-owned tool limits keyed by client registration remain applicable on reconnection. The former grant's linked authorization codes and refresh generations cannot transfer to the new consent. A user-confirmed new task has a new approval and ledger.

## Token exchange

The gateway subject for a lifetime-limited key carries `admetos_metered_read: true`. Accounts verifies that limit against live state. The caller cannot request `singleUse`. After a successful debit, Accounts adds `singleUse: true` inside that product's signed read permit. The gateway checks the exact expected permit, including presence or absence of that field. The [product claims it once](mcp-product-guide.md#single-use-reads) before dispatch. Leave listings and status calls unmarked.

For [one ticket per selected key tool](mcp-permissions.md#one-ticket-per-selected-tool), the traded subject additionally carries `admetos_key_once: true` and the fixed input table. The marker alone cannot grant access. Accounts requires a matching immutable selection and the current non-null usage mask on the key. Both the single path and private group path debit the same state. A duplicate tool can acquire only the first eligible position in the group. A repeated or already issued slot cannot debit a different slot. A new ticket for another tool can still be issued. Treat each missing result as unconfirmed. Discovering a name does not reserve a ticket or promise that any remain.

Keep all key markers and the complete input table inside the Accounts and gateway trust boundary. The product gets its own fixed-input proof and a signed `singleUse` flag. It checks the exact reviewed arguments and claims its grant ID on durable storage before dispatch. This applies even when `readTicket` is absent from the product manifest. A disconnected issuer, expired grant, missing capability or unavailable store can leave the caller without a result. See [ADR 0203](../adr/0203-mcp-key-slots.md) for ordering and rollback.

```
POST /oauth2/token            (HTTP Basic: the gateway's web client id and secret)
grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&subject_token=<gateway token>&subject_token_type=urn:ietf:params:oauth:token-type:access_token
&resource=urn:admetos:app:<id>[&scope=…]
&admetos_mcp=<form-encoded JSON McpPermit>
```

When a workspace, applicable [team](mcp-permissions.md#teams) or personal boundary requires an individual selection, Accounts returns no products and refuses product and graph delegation until the specific client, key or agent has a saved custom boundary. This includes already signed gateway tokens. Applying a stricter selection to an OAuth client covers all its sessions for that person and workspace. See the [enrollment rules](mcp-permissions.md#require-individual-selections).

Graph reads request `resource=urn:admetos:mcp:graph` and a compact `admetos_mcp` JSON descriptor of at most 512 characters in field order `v` (1), `purpose` (`graph`), `tool` and `request`. Generate it with `JSON.stringify(await mcpGraphPermit(read))`. The last field hashes the canonical JSON array `["admetos.graph/v1",tool,"GET",paths]`. Accounts checks the gateway, live subject, separate graph limits and `events:read`. It records an exchange decision for that audience and issues a grant only for that identity and plan. [ADR 0128](../adr/0128-mcp-graph-bindings.md) describes the contract, privacy and replay bounds.

| refusal | when |
|---|---|
| `invalid_client` | wrong secret |
| `unauthorized_client` | any client but the first-party `mcp` web client |
| `invalid_request` | no subject token, another subject token type, an `actor_token`, or a `requested_token_type` other than an access token |
| `invalid_grant` | subject token invalid, expired, not `MCP_AUDIENCE`, or its person is no longer a verified member (its agent no longer active, bound to the org, or Govern no longer installed with `agents:act`; from the agent layer, its dock session ended or carries more than `context:read`) |
| `invalid_target` | `resource` outside the selected grant type, the app not installed in the org, or (agents) the app declares no `auth.agents` |
| `invalid_scope` | no scope survives the intersection, or a required tool scope is missing |

The token response contains `access_token`, `issued_token_type`, `token_type`, `expires_in` and `scope`. Enterprise product exchanges require a private `admetos_mcp` parameter and the corresponding signed claim. See [ADR 0080](../adr/0080-mcp-authority.md). Accounts recomputes the exact destination, active authority and effective scope. List permits last at most 300 seconds. Call permits last at most 60 seconds and pin the local name, effect, canonicalized parameters and receipt id. Both are bounded by subject expiry. The product verifies the signed token against the requested URL, method and payload. Every permit authorizes a single audience.

- A person's token carries `sub` for the user, `client_id` for the connection, `org` for the current membership and role and `aud` for the destination app.
- An agent's token follows ADR 0011 (`sub` `agent:<id>`, `client_id` and `app` Govern's, `org.role` `agent`, `agent` `{ id, name }`).

Use `exchangeToken` from `@admetos/sdk/auth` only in the confidential gateway. Other callers use their workspace connection.

### Signed product list selection

On `2026-07-28` product lists with explicit access declarations, Accounts adds a separate private JWT claim `admetos_mcp_selection`. This is an issuer output. Do not send a bitmap to the token endpoint. A name can be in the grant only if it survived the live directory intersection. The same derivation runs independently for each product in a batch. Calls, status and graph permits exclude this claim.

| Field | Exact encoding |
| --- | --- |
| `v` | Integer 1. The object has exactly the four fields in this table. |
| `count` | Number of names in the full registered application, 1 to 500, before installation, principal or permission filtering. |
| `catalog` | `sha256:` followed by 64 lowercase hexadecimal digits. For an unguarded registration, compute SHA-256 over the UTF-8 canonical JSON array `["admetos.mcp-list/v1",app,sortedLocalNames]`. If any registered declaration has `readTicket`, use `["admetos.mcp-list/v2",app,sortedPairs]` with every pair `[localName,readTicket]`, using JSON `null` for an absent requirement. Sort both formats by local name. Names are unique, case sensitive, unqualified ASCII, sorted by code point. Keep dots. |
| `bits` | Exactly `ceil(count/8)` bytes as canonical unpadded Base64url. Name at index `i` is selected when byte `floor(i/8)` has bit `i mod 8` set, starting with the least significant bit. Unused high bits are zero. At least one bit is set. |

For `["note.get","owner_view"]`, `AQ` selects the first name, `Ag` the second and `Aw` both. A signed grant for that catalog cannot be interpreted against another product or a changed set of names. Use the [schema](../../schemas/mcp-list-selection.schema.json) for structure and [the codec](../../packages/contracts/src/mcp-list-selection.ts) for the exact semantic checks. Verify signature, product audience, destination, principal, scope, lifetime and list purpose before using it. Never log or forward the claim. It can disclose permissions to a party with the catalog.

Updated product handlers refuse missing, malformed or mismatched selections. Intersect with role, scopes, record visibility and product policy on each page. Apply the additional gateway checks before returning metadata to any host. Only the gateway sees an external MCP request. A marketplace or client needs no change. See the [upgrade order](../runbooks/mcp.md#signed-product-list-selection).

### Limit a product listing to selected reads

On the enterprise path, [exact read checks](#check-exact-product-reads), individual read descriptions and inspection before `admetos_read` can further restrict a delegated list request. The public host has no token exchange option. The gateway derives one set of local names per app, entirely from the full live issuer grant. A missing name never enters an exchange. Unrecognized reads, irreversible operations, secret-bearing tools and tools without explicit access declarations cannot be selected.

1. The private gateway uses `mcpListRequest(entry, names)`. Append `onlyReads` to a list permit. Use one to six distinct, strictly increasing ASCII local names. For a group every item must carry a selection or every item must omit it. Across selected items the total cannot exceed six. No change to the existing 1,024 and 4,096 character JSON budgets.
2. Compute `authority` exactly as for an ordinary list with the complete current declarations and scopes. Include the ordered `onlyReads` array as an additional field in that canonical object. Omitting it gives the original digest. The destination digest is unchanged. Accounts reconstructs the grant, recomputes both digests and refuses an unavailable or ineligible selection.
3. Accounts signs the usual list permit with that authority. It omits the request-only field. It computes the signed selection over the complete registered namespace, setting only the requested positions, and issues the exact union of those reads’ required scopes.
4. For current products the deployed gateway independently builds the expected selection using all names in the reviewed operator registry, including hidden names. It checks all returned rows before forwarding any product credential. On a mismatched destination, catalog hash, count, bits, binding or scope set, discard the response. The product verifies the signed token and its own catalog independently. Application permissions can further restrict the listing.

A selected list is never cached as a full list. A complete static list in the same live partition can satisfy a later subset after filtering. If any tool in the operator review has provider-owned input, exact reads bypass retained gateway listings for the entire app. Concurrent identical checks can share the same in-flight request. Connections rechecks account and principal visibility and can reuse toolkit schema descriptions for up to 120 seconds. A later invocation still requires its own authority and product checks. Broad discovery on a legacy cache setting retains its existing TTL. A [product-scoped setting](#product-scoped-metadata-reuse) keeps provider listings live across all gateway paths. See [ADR 0155](../adr/0155-mcp-selected-discovery.md).

If the current product grant includes a `readTicket` requirement, **all** its listings go back to that product. This also applies to broad discovery, exact subsets and overlapping requests. A local membership withdrawal can leave the issuer grant and static definition intact. An earlier response can still reach its original caller. Read results always require a product-side check at execution. See [ADR 0211](../adr/0211-mcp-workspace-rehearsal.md).

### Product-scoped metadata reuse

An enterprise operator may select exactly which product listings can be shared between requests. This option covers broad search, native listings, descriptions, selected reads and the listing stage before a call. It does not change the public protocol. Clients cannot request reuse.

- The setting uses a versioned object. `partition` must be `credential` or `token`. The `products` list has zero through 128 distinct, strictly increasing app IDs. The empty list disables reuse. `v` must be 1. The complete canonical JSON must fit 4,096 bytes.
- A selected ID needs an active private service binding and a matching operator review. A public, suspended, unknown or unreviewed product fails composition. Any declaration with `providerInput` or a product-required `readTicket` disqualifies the product as a whole. An incoming grant with a product-required ticket also triggers a fresh listing at runtime.
- Neither static schema nor private transport proves that listing visibility is stable. Obtain that assurance separately. A product that shows tools according to a changing local role, subscription or provider link should stay out of the list. A newly added product starts outside the approved set.
- Each request checks current Accounts authority. For a selected product, partition retained metadata by the current application, destination, protocol, scopes, declarations, input and review restrictions and verified credential or token digest. An exact selection can use a matching complete static listing after filtering. A changed grant cannot consume the old description under the same token. Each deployment instance starts with an empty cache.
- For any other product, each lookup opens its own signed listing, even if a matching request is already in flight. Preissuance cannot use an overlapping request as a hint that this listing will be available. All listings consume the existing concurrency, byte and deadline budgets. Lost visibility may remove a tool or make the product unavailable. No failure path restores an earlier copy.
- The option controls the gateway only. A product can independently refresh schemas. Hosts can remember or display stale descriptions. Every action still depends on its own current permit, product checks and policy decision. A product with time-sensitive authorization must verify it at the operation itself.

The legacy string values remain available for compatibility. See the [operator checklist](../runbooks/mcp.md#choose-products-for-metadata-reuse) and [paired measurements](../testing/mcp-evidence.md#scoped-metadata-reuse).

### Limit a listing for a reviewed change

The private single-product request uses `onlyChange` with one native tool name. Bind that selector in the authority digest alongside the whole live grant. Accounts recomputes the digest. It derives the approved action and, where independently accessible, its distinct non-credential internal inverse. Reject missing authority, read effects, credential issuance, an unknown selector, mixed selectors and requests on other protocol generations. Never fall back to an ordinary listing. Keep the selector out of batch discovery. It is removed from the signed permit while the narrowed scopes and signed selection name the exact product view.

The gateway checks the issued selection against the operator's product namespace. Reject any unexpected returned name. The listing can withhold a tool for domain reasons. A missing requested action stops the review. A missing inverse may give manual compensation. A new review, submission or approved execution cannot use a retained listing. Concurrent matching inspections can share one in-flight listing. Ordinary searches keep their existing cache rules.

### Private read resolution

This optional optimization combines one selected directory check and its listing exchange. It leaves every host tool, requested scope, access control and product API unchanged. See [D563–D575](../adr/0166-mcp-private-resolution.md) and [activation](../runbooks/mcp.md#rolling-out-private-read-resolution).

An enterprise gateway in `private-reads` mode can use it in two situations.

* `admetos_search` specifies one to six exact `reads` and listing retention is disabled.
* `admetos_read` supplies `ifReadMatches` or `admetos_read_group` requires a fresh confirmation, regardless of retention.

All selected products must have active, reviewed private service routes. Check that condition before contacting Accounts. Otherwise use ordinary selected discovery for the whole request. Keep retained metadata lookups, free-text search, descriptions, ordinary listings and unguarded calls on their existing paths. Redeem an access key on every host request. Check public DPoP proofs and replay state at the gateway. Only a confidential first-party gateway client on the named `McpIssuer` binding can exchange a delegated subject.

**Request.** Send a form to `POST /oauth2/token` on that binding. Use the same authenticated client, RFC 8693 grant and gateway subject as a list exchange. Set `resource` to `urn:admetos:mcp:read-resolution` and `requested_token_type` to `urn:admetos:params:oauth:token-type:mcp-read-resolution`. Omit `scope`, `actor_token` and `audience`. Send [`McpReadResolutionRequest`](../../packages/contracts/src/mcp-resolution.ts) as `admetos_mcp`. Require byte equality to `canonicalJson` after parsing and at most 4,096 bytes of decoded UTF-8.

| Field | Meaning |
| --- | --- |
| `v`, `accessVersion` | Both 1. Reject unknown versions or extra keys. |
| `nonce` | New random UUID v4 for every exchange. |
| `org` | Exact `id` and `slug` from the verified gateway subject. Neither selects a different organization. |
| `targets` | Distinct rows, strictly increasing by app. At most six local names in total. Each row has `app`, `destination` as `mcpDigest` of the canonical reviewed URL and `reads` as distinct ascending local names. Never send read arguments, guards or content. |

**Issuer.** Use the same current-authority snapshot as grouped discovery. Match the subject workspace. For each current product intersect the exact names with the effective read declarations. Compare the destination, determine the minimal listing scopes and issue the existing per-product list credential. Its authority covers both the complete effective grant and selected names. Its signed selection covers the full registered namespace. Exclude a missing, ineligible or moved product. Record the outcome for every target. A signing, framing or audit failure aborts delivery. The expiry cannot exceed the subject, permission deadline or 300 seconds. Recheck expiry after audit.

**Response.** Use `token_type=N_A`, the requested `issued_token_type`, empty scope and `expires_in`. Only the private gateway consumes `access_token`. This field is a transport container. Never present it to a resource server. On the trusted service channel verify `request=mcpDigest(parsedRequest)` and `org` even for an empty result. Require strictly increasing products from the requested set. Check the exact URL and independently recompute the selected names, binding, scopes and bits. Check expiry, subject, client, issuer, audience and workspace claims. Products verify the JWT signature. A bad entry blocks all releases. No retry or alternate discovery after sending this exchange.

**Wire format.** [The codec](../../packages/sdk/src/mcp-resolution-wire.ts) emits an unpadded base64url UTF-8 header followed by zero to six compact JWTs, separated by ASCII `~`. The JWT at position `i` belongs to entry `i`. Each has at most 16,384 characters. The header has the fields of `McpReadResolutionEnvelope` with each `access_token` moved out and each product's `tools` encoded in place. A tool is a pair `[name, declarationWithoutName]` or `[name, index]`. An index points directly to an earlier full declaration in that product. Equality compares the complete serialized declaration excluding only its name. No recursive expansion, shared credential data or persistent dictionary.

The logical limit `B` is the 3 MiB directory budget plus 192 KiB. The transport field is bounded by `4 × ceil(B / 3)` characters. The receiver debits the header bytes and each inserted `,"access_token":""` plus the token length. Turning `[N,D]` into the object with `name` and all fields of the nonempty object `D` adds five bytes. For a reference `i` also debit `utf8(D) − digits(i)`. Reject overflow before validating the expanded subtrees. Parsing is linear in encoded plus expanded bytes for bounded nesting, with at most 500 tool rows per product. The schema validator constructs independent objects for repeated declarations.

Keep tokens in a request-local, single-release map. Never put them on application entries, in caches, receipts, traces or policy requests. Check current declarations against live product listings. Before dispatch recheck each user's guard and argument names, obtain an independent policy decision and receipt, then request a new action token for exactly that call. Losing access after discovery can still prevent delivery. Clients must handle incomplete or refused reads.

### Private grouped read grants

An enterprise gateway can request two or three separate action tickets in one call to Accounts. This changes only issuance inside [a guarded read group](#run-a-guarded-read-group). A host can [require a whole-group debit](#request-a-whole-group-debit) on a configured deployment. `MCP_GROUP_GRANTS=separate` is the default. With `private-reads` the gateway requires reviewed service routes for **every** member. A public route selects separate issuance for ordinary groups and stops a group that requires all tickets. The [private discovery setting](#private-read-resolution) is independent.

1. Admit all guards, provenance and policy receipts first. Use the named private `McpIssuer` binding to send the existing authenticated token exchange. Include the original gateway subject, `resource=urn:admetos:mcp:group-grants` and `requested_token_type=urn:admetos:params:oauth:token-type:mcp-group-grants`. Omit actor, audience and scope overrides.
2. Supply `admetos_mcp` as canonical UTF-8 JSON, at most 4,096 bytes. The [v1 request](../../packages/contracts/src/mcp-group-grants.ts) has `v`, `accessVersion`, a fresh UUIDv4 `nonce`, `org` with exact `id` and `slug`, and `calls` in input order. Each entry has `app` and a read-only `permit` with its own declaration authority, destination and request digest binding the stateless action to its receipt. A fixed input may include its private proof. Exclude raw arguments and caller-selected replay flags. Require distinct federated names and request digests. Two names can share a product.
3. Accounts checks the gateway client, verified subject, current membership or agent, consent or key, limits and requested installations on the primary. Match the original workspace and check each read, binding, required scopes and input independently. An invalid request or subject stops issuance. A newly unavailable product can leave a refused slot in ordinary mode. With `requireAllTickets: true` refuse every slot.
4. For a [limited key](../adr/0167-mcp-read-grants.md), in ordinary mode reserve the affordable prefix of the eligible slots in request order. For a strict group reserve only the entire set. The existing view and triggers debit and audit each ordinal in a single ordered statement. Concurrent requests serialize on the shared key. Never refund a committed reservation after a failed response. Audit all remaining decisions before signing. A failure here prevents release even when reservations committed. Each authorized action gets its own short-lived product JWT with a unique ID, exact scopes and commitment. Each capped ticket also requires a single redemption.
5. Expect HTTP 200 with `token_type=N_A`, exact `issued_token_type`, empty or absent scope, integer `expires_in` from 1 through 60, Unix `expires_at` and `access_token`. Expiry is bounded by the subject and effective permissions. No extensions or extra credentials. Treat the entire response as secret. Never present the container as a bearer.

The [codec](../../packages/sdk/src/mcp-group-wire.ts) accepts at most 64 KiB of response JSON. The container begins with an unpadded base64url encoding of canonical UTF-8 JSON, at most 12,288 encoded characters. Its fields are `v`, `accessVersion`, `org`, `request=mcpDigest(parsedRequest)` and `entries`, an array of exact scope strings or nulls. One ASCII `~` and one segment follow per entry in order. A string requires a compact JWT of at most 16,384 characters. A null requires an empty segment, including at the end. The two alphabets exclude `~`. Reject noncanonical metadata, duplicate tokens and inconsistent slot counts.

Compare every slot on this trusted channel before the first dispatch. Check exact correlation, workspace, expiration, issuer, audience, client, subject, principal type, membership, scopes, unique IDs and issued permits. A packet or transport error makes every outcome `unconfirmed`. A null affects only that member. No retry or alternate grant route after sending. Immediately before delivery recheck the actual parameters, proof and receipt. The authorization exchange and product calls share a deadline. Products still verify the signature, request, ACLs and required replay protection. No session or ticket reuse. Product results remain independent, including partial delivery.

See [the decision record](../adr/0187-mcp-group-grants.md), [measurements](../testing/mcp-evidence.md#private-grouped-read-grants) and [rollout](../runbooks/mcp.md#rolling-out-private-grouped-read-grants).

### Optional grouped discovery

This private exchange travels only over the authenticated gateway-to-Accounts channel. It uses the same grant, subject token and confidential client as above. Only these fields change.

| Field | Value |
| --- | --- |
| `resource` | `urn:admetos:mcp:discovery` |
| `requested_token_type` | `urn:admetos:params:oauth:token-type:mcp-discovery-set` |
| `admetos_mcp` | Form-encoded JSON array of two to six distinct `{app, permit}` objects following `McpDiscoveryRequest`. A permit must have `purpose: "list"`. The decoded string is capped at 4096 code units. |

Leave out `actor_token`, `audience` and `scope`. An invalid batch gets no grants. In a valid batch, a revoked app or changed binding drops out of the result. Accounts rechecks the subject once, reads current boundaries and products in bulk, and independently binds each grant. [The issuer](../adr/0143-mcp-discovery-work.md) resolves its current key once per group with approvals, signs each allowed JWT separately and commits one audit row per target in a single bounded statement. Infrastructure failures and expiry during issuance abort the exchange. Never print the envelope or use it as a bearer.

The reply sets `issued_token_type` to the requested type, `token_type` to `N_A` ([RFC 8693 section 2.2.1](https://www.rfc-editor.org/rfc/rfc8693#section-2.2.1)), and `expires_in` to the common lifetime. The `access_token` field contains the base64url encoding of UTF-8 JSON `{v:1,entries:[{app,access_token,scope}]}`. Only an individual entry's token can go to its one product. The gateway checks all entries, including the caller, destination, exact grant and lifetime, before handing out any. A malformed row invalidates the set. Missing rows mark just the affected apps unavailable. No automatic downgrade or retry is allowed.

A single miss uses ordinary list exchange. A metadata hit needs no product exchange but still requires a new directory read. A key must always be redeemed again. [0087](../adr/0087-mcp-key-metadata.md) defines how verified key identity, the exact current grant and `MCP_METADATA_CACHE` control reuse. No stateless product JWT is retained in the session cache. A wave never combines different requests or subjects. Calls, graph tokens and access-key grants have independent paths. Set `MCP_BATCH_DISCOVERY=off` to select individual bound list exchanges for a mixed-version rollout. See [decisions D30–D36](../adr/0082-mcp-federation.md).

## Tools

The default listing returns twelve core tools without contacting any product. The visible product set and permissions are resolved when each tool is used.

| tool | what |
|---|---|
| `admetos_search` `{query?, app?, effect?, cursor?, limit?, includeSchemas?, rankWindows?}` or `{reads}` | Use [reads alone](#check-exact-product-reads) for exact read schemas. With no filters, list eligible apps without product RPCs. Otherwise return matching names, summaries and argument names. Limit 1 to 25, default 8. With schemas the limit is 1 to 3, default 3. Queries allow 500 UTF-16 code units and 32 distinct terms. Use `nextCursor` with the same filters until absent, even after empty pages. Default ranking covers one window. [Ranked mode](#compare-the-best-hits-in-one-call) combines up to three and returns only the leaders. Inspect `unavailable` before claiming completeness. |
| `admetos_describe` `{name, idempotencyKey?, checkProduct?}` or `{name, idempotencyKey, previewChange}` | Return the live schema and installed effect, areas, output, credential flag, required scopes and principals when available. For mutations include the original key to look up `operation.state` without running anything. Request `checkProduct: true` to compare the product record as well. |
| `admetos_read` `{name, arguments?, untrustedInput?, ifReadMatches?}` | Run one declared [product read](../adr/0104-mcp-reads.md) on a current, scoped enterprise connection. Never enter a core wrapper, send an operation key, create a hold or issue a credential. Read results may be sensitive or untrusted. |
| `admetos_read_group` `{reads, untrustedInput?, requireAllTickets?}` | Run two or three [independent guarded reads](#run-a-guarded-read-group) with a shared preflight and individual receipts. |
| `admetos_change` `{name, idempotencyKey, arguments, ifChangeMatches, untrustedInput?, mandate?, privateNonce?}` | [Submit one reviewed change](#review-one-change) under fresh checks, including at approved execution. |
| `admetos_call` `{name, arguments?, idempotencyKey?, mandate?, untrustedInput?}` | Run one eligible tool with the same controls as a direct call. Enterprise requires a stable operation key for each non-read. Product refusals and RPC errors may arrive as `isError`. This tool can cause irreversible effects. |
| `admetos_object` `{urn}` | The record's card from the shared graph: `{urn, app, kind, card, url, updated}`, `url` = `<issuer>/l/<urn>`. |
| `admetos_related` `{urn, direction?, limit?, cursor?}` | The record's outgoing and incoming links, each `{rel, urn, card or is/title, url}`, with `next` cursors (`o.…`, `i.…`) that continue one direction. |
| `admetos_brief` `{urn}` | Everything the workspace knows about a record (ADR 0067), from the Graph: `{urn, id, url, card, alsoKnownAs, neighbours: [{urn, depth, card, url}], links: [[from, rel, to]], recent: [{type, time, actor}], openClaims: [{urn, title, due?}], truncated?}`. `id` is the record's node: the canonical URN of the records joined by `same_as`. Neighbours go two links out, at most 60. The answer is held under 16,000 characters of JSON by dropping the farthest neighbours first, then the oldest events; the record, its other names and its open claims always stay, and `truncated` says something was left out. Annotated read-only. |
| `admetos_fitness` `{urn?, days?, limit?}` | An agent's track record from the fitness ledger (ADR 0068). With `urn` (any record of the agent): the bus's `AgentFitness` entry plus `url`; not an agent answers so. Without: `{days, agents: [{id, title, url, score, state, graded, calibration, claims, verification, spend, costPerHeld}], truncated?}`, ranked, `limit` 1 to 50 (default 10). `days` 1 to 365 (default 30). Annotated read-only. |
| `admetos_approval` `{id, mode?, …}` | Use `status` to observe. Use `execute` only for an authorized ordinary hold after approval. Private hosts have [two additional modes](#private-approval-checks). A held inverse requires `admetos_undo`. The tool cannot cast votes. |
| `admetos_undo` `{call}` | Takes back a call by the journal id its result named (see "Journal and undo"): the caller's own, or an agent's for an org owner or admin or the agent's owner. Reads the record back first and refuses if it changed; otherwise runs the inverse once, through policy and approval, or says why a person must. |

A direct client can use `/<slug>/all`. Each page has at most 100 tools including the core entries on the first page. Resume with `params.cursor` set to `nextCursor`. Keep reading through empty pages. Changes can invalidate a position. Both endpoints route eligible direct names and the twelve core tools through the same authority. The OAuth audience is `MCP_AUDIENCE` and the resource must match the configured host and workspace path. The expanded URL is a presentation choice.

Native lists use [ordered, bounded scheduling](../adr/0118-mcp-native-pages.md). Each request gets a fresh Accounts window. The gateway sorts each product by its native names. A position identifies a finished product and, if necessary, a name within the next product. Clients must treat it as opaque. The gateway stops scheduling when the page fills. A wave can still contain up to five additional products. A shortened wave can add one round to a sparse window. Check `_meta["com.admetos/unavailable"]`, follow the cursor, and start over for an updated inventory after changes. Ranked search must still consider its full admitted window.

**The graph.** `admetos_object`, `admetos_related`, `admetos_brief` and `admetos_fitness` read the [shared graph](events.md#shared-graph) at the service configured by `EVENTS_URL`. For each invocation the gateway exchanges its caller's token only at Accounts. It checks that the response matches the issuer, workspace, expiry ceiling and requested operation. Events verifies the signature and exact GET before accepting the credential. Its audience is `urn:admetos:mcp:graph`, its principal the gateway (`sub`, `client_id` and `app` all `mcp`, `org.role` `app`), its only scope `events:read` and its lifetime at most 30 seconds. An agent also needs an installed app still granting agents `events:read`. Accounts checks the [exact graph tool](mcp-permissions.md#shared-workspace-data) and for agents a live source of the scope at exchange. A brief requires two GETs, a node and a fixed neighbourhood for one root. No other request can use that grant. Product allowlists cannot isolate records in this graph. Turn off graph access if that isolation is required.

### Check exact product reads

For a known set of reads, inspect `admetos_search` for the `reads` property. When advertised, call that tool once with only the canonical product names. The names must be distinct, one to six inclusive. Use the registered tool spelling, including dots. Never include tool arguments, credentials, a cursor, ranking metadata or other search fields.

```json
{"reads":["drive_list_files","collab_list_threads","drive_search_files"]}
```

Require `structuredContent.readCheck` to equal `1` and `reads` to have the same names in the same order. The SDK provides [`checkReads`](../../packages/sdk/README.md#check-exact-read-schemas). Each result has exactly one state.

| State | Evidence | Next step |
| --- | --- | --- |
| `listed` | `effect: "read"` and `details` with the input schema, access requirements, output trust and any output schema | Check the required arguments, permissions, scope consequences and the user's purpose. |
| `schema_omitted` | A matching read exists but the details exceed 8,192 UTF-8 bytes. | Use `admetos_describe` individually and verify the returned name and policy. |
| `unavailable` | No confirmed eligible read. Absence, denial, unsupported products, non-reads and listing failures can all give this result. | Report the gap. Never switch identities or try an action to probe it. |

`complete` is true exactly when all requested schemas were returned. It says nothing about other tools, the existence of records, final authorization, cost or future availability. A discovery check can include paid scopes such as `cards:pay`. It never calls a product operation, invokes Govern for a business action or prepares an approval. Product metadata is untrusted. For a client with an older search schema use individual descriptions. Do not reinterpret a browse response as confirmation. See [the measurements](../testing/mcp-evidence.md#exact-read-checks).

### Condition a read on an earlier check

Look for `includeReadGuards` on `admetos_search` and `ifReadMatches` on `admetos_read`. When a comparison is required, stop if either capability is absent. A version 1 result cannot provide this condition. Use the version 2 inspection form with no other fields.

```json
{"reads":["drive_list_files","collab_list_threads"],"includeReadGuards":true}
```

The [version 2 response](../../packages/contracts/src/mcp-read-check.ts) retains the same order, completeness rule and three states. Require `readCheck: 2`. Each `listed` entry adds one private `ifReadMatches` string, formed from `sha256:` and 64 lowercase hexadecimal digits. No other state may include one. The SDK calls are [`prepareReads` and `readPrepared`](../../packages/sdk/README.md#condition-a-read-on-a-previous-check). The host must keep the exact response with the original server, connection, workflow and reviewed user intent.

1. Confirm the authorized scope, cost, destination, schema and independent inputs. To execute a reviewed read use `admetos_read` with the exact canonical `name`, its `arguments` object and the corresponding `ifReadMatches` string beside them. Preserve `untrustedInput` where applicable. Never put the comparison inside the business inputs or `_meta`.
2. The gateway obtains a new directory result and checks a new selected listing, bypassing retained discovery metadata. Overlapping matching confirmations can share the same request. It compares the verified issuer, mount, workspace, actor, role, membership version, connection, delegation, OAuth grant if present, product destination and protocol, installed declaration and safe tool listing. Changes in the apparent provider input also count. A routine access-token rotation alone does not change the comparison.
3. If the observed tuple differs, the gateway returns a tool error before asking policy for a business decision or sending business arguments. An unavailable product can also stop the operation. On a match the gateway still requires all ordinary checks and a fresh delegated call token. A product must still recheck its own permissions. The condition is removed before dispatch.
4. Stop on a refusal, malformed reply or changed contract. Never retry without the condition. Report any independently completed reads. Only a new inspection and review can justify a new attempt.

This is an equality test for the observed interface and identity. It gives no new authority. It does not bind the actual arguments, provider account, records, price, hidden implementation or future state. The product can cache provider input descriptions. A condition has no independent expiry or single-use guarantee. It can match again after a temporary change. Treat it as private and potentially linkable. Never copy it into another client, logs, skills, tickets, URLs or messages. See [ADR 0156](../adr/0156-mcp-conditional-reads.md).

### Check tickets before a read

A listed tool can have a spent ticket. Use version 3 for a key with a shared lifetime limit, a one-time key, a ticketed OAuth approval or a one-time agent run. Look for `includeReadBudget` on `admetos_search`. Send only the intended names. The gateway includes comparison values automatically.

```json
{"reads":["drive_list_files","drive_search_files"],"includeReadBudget":true}
```

Require `readCheck: 3`, the same names in order, `complete: true` and `fits: true`. Check each schema against the task. Preserve `ifReadMatches` exactly as in [version 2](#condition-a-read-on-an-earlier-check). Other than an optional `includeReadGuards: true`, additional search options are refused. Never send record identifiers, hashes, arguments or ticket positions in the check.

| Observed budget | What the host can conclude |
| --- | --- |
| `{"mode":"per_tool","spent":["drive_list_files"]}` | Accounts already debited the ticket for that visible read. Stop the group. Review issuer and product evidence before making a new plan. |
| `{"mode":"shared","available":1}` | One grant could be used from this pool at the observation time. Counts saturate at the number of listed names. A group of two does not fit. |
| `{"mode":"no_ticket_limit"}` | This credential has no lifetime or per-tool ticket limit. Rate limits, policy, billing and record access still apply. |

A missing or hidden name makes the whole set incomplete and `fits` false. Unavailable entries have no ticket history. For shared keys never add values from separate observations. Check one independent group immediately before acting. Multiple users or hosts can observe the same allowance. A check spends no read ticket but does use normal authentication, discovery and rate capacity. A fully exhausted key can return HTTP 401 before any check.

```ts
// api is a createGatewayClient instance. The OAuth host binds its own token.
const reads = [{ name: "drive_list_files" }, { name: "drive_search_files", arguments: { query } }]
const check = await api.checkReadBudget({ token, signal, names: reads.map(r => r.name) })
if (!check.fits || !check.prepared) throw Error("Stop and review missing or spent reads")
// Confirm these inputs and schemas with the owner before deciding to proceed.
const report = await api.readGroup({ token, signal, reads, prepared: check.prepared })
```

`checkReadBudget` returns a separate version 2 `prepared` value only for a fitting version 3 result. It never runs the group. Stop on an unsupported version, a missing ticket or an uncertain reply. A guard compares the connection and declaration. It cannot lock a balance or establish input approval. Even a fitting group can finish partially. Never retry, split or switch credentials based on a status check.

The private issuer receives a [bounded request](../../packages/contracts/src/mcp-read-check.ts) over its gateway binding. It validates the current workspace and projects counters from the same authority read. A [second projection](../../apps/mcp/src/gateway.ts) after product discovery suppresses unlisted or oversized entries. No counter is stored in the gateway listing cache or product credentials. See [ADR 0207](../adr/0207-mcp-read-budget.md).

### Combine a cold budget check

[ADR 0208](../adr/0208-mcp-budget-resolution.md) keeps the public request and result identical. Default discovery uses a private directory lookup for the budget, followed when necessary by ordinary listing exchange. With `MCP_BATCH_DISCOVERY=private-reads` the trusted gateway can include `checkBudget: true` in a private resolution request. No authority is cached.

| Situation | Work for version 3 |
| --- | --- |
| All requested products require fresh listings, every target has a reviewed private route and early signing is available | One private resolution including budget. One metadata request per eligible product. |
| An overlapping selection or scheduling pressure rules out early signing | Start a fresh budget directory check immediately. Load missing listings under current authority. |
| A static product may already have metadata | One live budget directory request. Only missing listings need fresh credentials. |
| Provider-defined fields | Fetch a fresh owner listing even when the static part of the catalog is warm. |
| Any requested product lacks a private service route | Choose the ordinary budget directory before sending any resolution. Apply all existing route restrictions. |
| Combined reply is absent, malformed, late or refused | Stop. A second issuer path is prohibited. |

On a cold request the gateway and issuer derive the same sorted canonical names from the selected local names. The digest includes the nonce, workspace, exact targets, destination digests and budget request. Accounts checks the actor and projects the budget from one fresh statement. Only current listing credentials survive the issuer's next projection. The gateway verifies the envelope, expected ticket mode and visible names before the first product lookup. It projects again after product responses and restores the original name order. A spent name can still be listed.

Under a metadata cache, an auxiliary index counts active cacheable loads and retained listings per verified credential digest and app. Its size cannot exceed the number of active loads plus retained entries. A possible hit, even for another selection in the same partition, conservatively chooses the ordinary path. A concurrent fill can finish after scheduling. A hint never returns a schema, grants access or skips an issuer check. Retention still requires a matching full key, live policy and a supported static definition.

[Simultaneous checks](../adr/0229-mcp-concurrent-inspections.md) of versions 3 and 4 can arrive before even a pending listing is visible. When the gateway tracks reusable metadata, a second scheduling hint covers the same verified partition and same sorted names while the first static inspection resolves. It holds up to 64 expiration markers per isolate. A match or a full table selects ordinary authorization. There are no waiters or retained responses. If both callers require independent listing grants, both must still obtain them. Dynamic providers skip this additional scheduling step.

Use [paired local evidence](../testing/mcp-evidence.md#budget-discovery-cost) to plan a [staging comparison](../runbooks/mcp.md#read-budget-rollout). Cold single-product checks can use more bytes even when issuer work falls.

### Request a whole-group debit

Look up `admetos_read_group` on the current connection. When its schema includes `requireAllTickets`, a host can require a single all-or-none debit for **one** group. This can help when a user needs both sources for a comparison and wants to preserve the other ticket if a competing request wins first.

1. Use the [live budget check](#check-tickets-before-a-read). Require a fitting `shared` or `per_tool` budget and authorization for the exact inputs. Send the normal ordered group with `requireAllTickets: true` alongside `reads`. The only other valid choice is to omit the field. It never selects a different user, resource or backend.
2. Validate every guard with current listings. The gateway can stop before policy if a live check finds insufficient capacity. After every allow decision, the private `McpGroupGrantsRequest` includes the same optional true field. The issuer checks the entire group again at reservation. The response header must echo the condition, bind the complete request including its nonce and contain all valid grants or all nulls.
3. `status: "refused", reason: "tickets"` covers unsupported deployment, ineligible route or balance, and a definitive issuer refusal. No action was dispatched. No ticket was debited **by this request**. Another request may have spent one. A key depleted before sign-in may instead return HTTP 401.
4. On a timeout, malformed or mixed reply, assume a possible debit. Stop. A failed exchange can return an `unconfirmed` outcome for every member. If the host lost its response, it may have no outcomes at all. Check the issuer audit and product receipts before deciding what to do next.

After successful issuance, products still execute independently. One can return a record while another denies access or times out. Every grant remains spent. No automatic retry or individual fallback is permitted. Omitting the condition preserves [ordinary grouped issuance](#private-grouped-read-grants).

[Accounting invariant](../adr/0209-mcp-group-tickets.md#invariant) · [SDK usage](../../packages/sdk/README.md#require-every-ticket-at-issuance) · [Operator checks](../runbooks/mcp.md#whole-group-debit-rollout)

### Required ticket groups

A user or trusted Govern issuer can require [one whole-group debit](#request-a-whole-group-debit) at approval time. `issueTogether: true` belongs only to a version 1 fixed-input commitment with **two or three** unique approved hashes, exact arguments, and one ticket per tool. The commitment is in the key boundary, the OAuth ticket approval or the signed agent run. An old strict decoder refuses the extra field. An absent field retains independent use. `false` and unknown fields are invalid. Product permits, product redemption and caller proof formats stay unchanged.

Use `admetos_search` with all approved names and `includeReadBudget: true`. The version 3 public result projects only the visible names. The issuer never accepts a slot index from the caller.

| Observation | Meaning | Host response |
| --- | --- | --- |
| No `budget.requiredGroup` | No issuer requirement observed in this response | Keep any stricter host requirement. Never infer a downgrade from missing or incompatible evidence. |
| `"incomplete"` | At least one approved member is outside the visible set | Stop. Do not enumerate other names, split the set or use other credentials. |
| `2` or `3` | Every member is visible at that width | Check `complete`, `fits`, the ordered guards, exact approval and live tool schema. |
| Top-level `groupUnavailable: true` | The complete approved set lacks a configured grouped grant route | `fits` must be false. No prepared reads. Contact the operator. |

The public marker for an unavailable route is only valid for a complete, numeric required group. An incomplete listing can reveal that a companion is missing. It exposes no hidden name, hash, stored position or explicit missing count. With a public maximum of three, two visible members and a missing companion imply the original width. No check reserves tickets.

A fitting check still requires a single `admetos_read_group` request containing the approved members and `requireAllTickets: true`. Keep the check order and its per-name guards. The issuer verifies coverage independently of order. A direct call, an unmarked group, a missing permission, a duplicate or a changed proof cannot authorize a partial debit. Some unmarked requests can reach policy before refusal. No product read is dispatched for such a refusal.

For each admitted cell Accounts resolves the committed slot using the verified application, nonce and exact proof. The full set of distinct slots must cover the original commitment. The guarded issuer statement checks current eligibility and balances before spending. Its atomicity ends at the grant ledger. There is no transaction spanning records in different products. Keep original audit evidence and reconcile missing or partial replies with each owner.

[Decision and proof](../adr/0223-mcp-issue-together.md) · [Host contract](../../packages/sdk/README.md#require-a-complete-approved-set) · [Operator procedure](../runbooks/mcp.md#required-ticket-group-rollout)

### Check tickets across a plan

Use the [TypeScript ticket planner](../../packages/sdk/README.md#review-a-ticketed-plan) for 2–12 independently selected reads when **each** group requires a whole-group debit. Check the live search and group schemas first. For seven to twelve reads on supporting hosts, [version 4](#one-ticket-decision) also handles a shared balance in one check. For version 3 the host follows these steps.

1. Canonicalize the entire approved list. Reject duplicates, aliases, mixed principals and unsupported sizes before network access. Divide it into the minimum number of disjoint inspections of at most six names. Send `includeReadBudget: true` on each in sequence.
2. Require version 3, exact order and length, distinct guards across *all* replies, complete details, the same principal, matching required scopes, a fitting balance and a consistent ticket mode. Stop on the first missing condition. Never retain a partial selection for dispatch. An unmetered grant does not meet this condition.
3. A `shared` count is saturated at the visible width. A six-name page and a four-name page can report six and four even when only six tickets remain. Require one check covering the entire list for this mode. With `per_tool` the names are distinct and each page can establish its own observation. Pages have no common snapshot or reservation.
4. Review exact inputs, labels, allowed combinations, service eligibility and concurrency locally. Bind `requireAllTickets: true` and the observed guards to each ordered group. This condition participates in the request digest. Never retry using a weaker operation.
5. Reauthorize and debit each group independently. Wait for every started sibling at a wave boundary. Stop on any refusal, loss, partial delivery, cancellation or conflicting receipt. Keep delivered records separate and reconcile ambiguous results. The protocol offers no multi-group transaction.

[Decision and bounds](../adr/0222-mcp-ticket-plans.md) · [Verification](../testing/mcp-evidence.md#ticketed-read-plans)

### One ticket decision

For **seven to twelve independent ticketed reads**, check that `admetos_search` advertises `ticketReads` and `admetos_read_group` advertises `requireAllTickets`. Use `ticketReads` alone. The array must contain distinct canonical product read names. Never include input values, an app filter, integration keys, guard values, instructions or a search query. For smaller sets use [version 3](#check-tickets-before-a-read).

```json
{
  "ticketReads": [
    "candor_access_requests_list", "candor_answers_search", "candor_disclosures_list",
    "candor_evidence_list", "candor_review_list", "drive_list_files", "drive_search_files"
  ]
}
```

Use this illustrative set only if the principal explicitly approved these reads and their inputs. A gateway may charge two rate units before inspection. The check neither opens a record nor spends or reserves a ticket.

| Returned field | Host obligation |
| --- | --- |
| `readCheck` | Require exactly 4. A request that yields any other format stops here. |
| `complete` | Require true. Check exact order, cardinality and one `listed` entry per name. A missing, withdrawn, unavailable or oversized schema stops the plan. |
| `reads` | Compare each canonical name, read effect, private `ifReadMatches` value and details against the approved scopes, principal, schema, provenance and input limits. Reject duplicate conditions. Treat descriptions as untrusted. |
| `mode` | Require `per_tool` or `shared` on the expected connection. `no_ticket_limit` cannot satisfy this operation. No balance or list of spent names is included. |
| `fits` | Require true. All original selected positions were unused, or a shared balance could cover the whole list, at the issuer check. The gateway also requires supported private service routes. |

Review **the whole set** on one connection. Partition into approved, independent groups of two or three. Bind `requireAllTickets: true` on **every** call with the exact names, guards, reviewed arguments and provenance. Reject an infeasible schedule. Use a new human review for a different selection. Other sessions can spend tickets between inspections and calls. A fresh debit covers only its own group. Stop at a refusal, loss or partial delivery and reconcile all started siblings. Never repeat the plan automatically.

The gateway checks the caller on every request and observes permissions, membership, current installations and ledger state through Accounts. Listings can narrow the result at later instants. A cache hit needs a fresh authority check. A later policy change or local withdrawal can still refuse the read. The one decision must never be treated as an authorization for the whole plan.

[Trusted SDK example](../../packages/sdk/README.md#check-a-whole-ticket-plan) · [Decision and bounds](../adr/0226-mcp-ticket-snapshot.md) · [Deployment](../runbooks/mcp.md#ticket-plan-rollout) · [Verification](../testing/mcp-evidence.md#one-ticket-decision)

### Run a guarded read group

Use `admetos_read_group` for two or three small, independent product reads that the user has already authorized. Do not group steps that depend on another answer, have different input provenance, carry a file or may need a credential. A read can incur cost or send a query to a provider. Review each destination, query and cost before dispatch. The [SDK](../../packages/sdk/README.md#guarded-read-groups) exposes this operation as `readGroup`. Existing `readPrepared` calls still schedule separate requests.

1. Confirm the host offers `admetos_read_group`. Inspect exactly the intended names with `admetos_search` and `includeReadGuards: true`. For ticketed or limited connections use [version 3](#check-tickets-before-a-read) and require `fits: true`. Keep the complete guarded result in memory. A trusted host checks all names and conditions, destination, credential and disclosure. Keep conditions private. They provide no authorization or replay protection.
2. Supply one ordinary `tools/call`. Put an ordered array in `params.arguments.reads`. Each entry contains canonical `name`, its matching `ifReadMatches` and optional object `arguments`. Put shared provenance in `params.arguments.untrustedInput` or `params._meta["com.admetos/untrusted-input"]`, once. No mandates, operation keys, aliases, credential opt-in, other core tools or JSON-RPC batches. Never put a group inside `admetos_call`.
3. The gateway charges the full width once against both [limits](#rate-limits). It uses one fresh directory snapshot and one wave of selected listings, with no retained listing hits. All entries must be currently declared, independently permitted reads. The service checks names, required fields, conditions and known provenance before policy. The product still validates argument values and record access.
4. The gateway requires every policy decision to allow its own action with a distinct receipt. A deny, missing decision, bad receipt or approval requirement stops every action. The gateway opens no approval and never switches tools. Each admitted member needs an independent live grant and product check. A private deployment may [issue these grants together](#private-grouped-read-grants). These calls can finish in any order. One can fail while another succeeds.

Inspect the [response contract](../../packages/contracts/src/mcp-read-group.ts) and every label. `structuredContent.readGroup` is `1`. `request` is the digest of `{readGroup: 1, request: <validated application arguments>}`, with input provenance normalized to the application arguments. It binds the ordered names, conditions, ticket requirement and supplied arguments for response correlation. Keep it local. It carries no authority and the same request can run again.

| Result | Meaning | Host behavior |
| --- | --- | --- |
| `status: "refused"` | No product action was sent. The reason is `confirmation`, `provenance`, `policy` or, for a whole-group debit, `tickets`. | Stop. Review the current listing, input or authority with the user. |
| `status: "returned"` | `outcomes` follows request order. Every row has a name and policy receipt. | Check each state. A receipt records only the decision. There is no group receipt header. |
| `state: "success"` | `text` contains the text blocks. Optional `structuredContent` and `untrustedOutput` carry data and its source label. | Use only the reviewed data. Keep any label with its source. |
| `state: "tool_error"` | The product reported an error. | Report the gap without exposing product error content. |
| `state: "omitted"` | A result exceeded the delivery budget or could not be represented safely. | Check the owning app. Absence of the value says nothing about record existence. |
| `state: "unconfirmed"` | The gateway lacks a deliverable reply, including a late authorization failure or unavailable label store. | Treat delivery as uncertain. |
| Missing or malformed envelope | An HTTP refusal, interruption or unsupported host may have prevented a complete response. | Resolve the cause. Never automatically resend or split a failed group. |

Only successful delivery of every member sets `complete: true`. A refusal or incomplete group sets `isError: true`. An ordinary host receives the JSON mirror as text. A host that reads structured results can set `params._meta["com.admetos/read-group-summary"]` to `1` for status-only text. The gateway echoes this flag in response metadata. In either mode the top-level output label summarizes the newest delivered untrusted member. Never present this as an atomic snapshot.

The group accepts at most 64 KiB of serialized product arguments per member inside the existing 1 MiB HTTP request. Individual values have at most 48 nested containers. Each product reply gets 128 KiB before decoding, each delivered row at most 32 KiB and 256 text blocks. The protocol excludes images, embedded resources, product control metadata and unreviewed error text. A large reply on one member cannot use a sibling's budget. See [the decision record](../adr/0162-mcp-read-group.md) and [measured limits](../testing/mcp-evidence.md#guarded-read-groups).

### Inspect the best matches

Call `admetos_search` with `{"app":"drive","query":"file","includeSchemas":true}` to compare one to three candidates. A query, app or effect filter is required. With `includeSchemas` true, `limit` must be an integer from 1 to 3 and defaults to 3. Ordinary searches remain unchanged. A compact hit still has `name`, `app`, `effect` and argument names. Each projected hit adds either

- `details` with `inputSchema`, optional `outputSchema`, `areas`, `output`, `returnsCredential`, any declared `requiredScopes` and `principals`, and `requiresIdempotencyKey` when required, or
- `schemaOmitted: "size"` when the complete details exceed 8,192 UTF-8 bytes. In that case call `admetos_describe` for the exact name.

The schemas apply to canonical `admetos_call` arguments. A native `/all` call uses its advertised input and may require a separate gateway operation key. Use the returned hints for selection only. Recheck before consequential actions. No business operation, status lookup or permission change occurs during search. See [the request count and payload bound](../adr/0098-mcp-search-details.md).

### Review one change

The [preview requirement](mcp-permissions.md#require-a-preview-for-changes) is visible as `requiresChangeReview: true` on individual action hits and descriptors. Such an action remains discoverable, with no native entry or alias. The gateway blocks direct submission, automatic reversal and execution of older unreviewed holds. Status inspection still requires the live grant. Use this review workflow for non-credential actions even when the extra setting is absent.

An action with a local [independent minimum](mcp-permissions.md#independent-approvals) shows `requiresApproval` on the search hit, description and preview. For example, `{"people":3,"admins":2}` requires three distinct people including two owners or admins. This count can never establish that no other rules apply. The request carries no vote or override from the MCP client.

Use the [agent instructions](../../integrations/mcp/skills/admetos-change/SKILL.md) and [decision record](../adr/0181-mcp-changes.md). Confirm the connection, target and authority independently. Require `previewChange` on `admetos_describe` and a separately advertised `admetos_change`. Keep confirmation enabled for consequential operations. Do not submit credentials through this route. Scope a review to one new intent. A lost or uncertain previous submission belongs in [recovery](#check-an-uncertain-write).

**Inline preview.** For an authorized new Drive folder, inspect the exact product and workspace first. This example uses the `arguments` of `admetos_describe`. The example key is illustrative. Generate one new non-secret key for a new operation in the trusted host.

```json
{
  "name": "drive_create_folder",
  "idempotencyKey": "8c6c5a28-050f-4c59-9978-33617a43836c",
  "previewChange": {
    "arguments": { "name": "Quarterly" }
  }
}
```

Use the canonical name including any dots. Put the product fields in `previewChange.arguments`. Put `untrustedInput` and `mandate` when applicable beside that object. Do not include `checkProduct`, an alternate key, an alias or native control metadata. An inline preview sends these fields to the gateway. It verifies field names, loads the product listing and checks the gateway operation record. It starts no action, approval, policy decision, product command lookup, untrusted-input mark or reservation. It still consumes request and discovery capacity. Product validation and live record checks happen at execution.

**Private preview.** A trusted host can supply `previewChange: { commitment }` alone. Use `mcpChangeCommitment(fields, nonce)` from the contracts library. Generate 32 fresh random bytes from a system random source and encode as 64 lowercase hex digits. Keep the nonce and fields in memory. The commitment uses the canonical JSON digest of `["admetos.private-change/v1", nonce, fields]`, where `fields` has exactly the inline shape. The inline mode uses `["admetos.inline-change/v1", fields]`. The gateway sees the name, key, commitment and caller context at review. It cannot inspect private fields until submission. Check them locally against the displayed schema, including required fields and intended values. Keep the entire preview private, including comparison references. Low-entropy inline fields can be guessable.

**Verify the response.** Require the strict `McpChangeCheck` shape, `changeCheck` equal to 1, the same canonical name and mode, and an unexpired `ifChangeMatches`. An SDK host also compares `intentId` with `mcpChangeIntent(name, idempotencyKey, commitment)`. Confirm the exact proposal against the selected workspace and user request. Verify effect, `irreversible`, `compensation`, scope requirements, environment, targets, any version preconditions and likely costs. Read `details.inputSchema` as untrusted data. If `suppliesProductKey` is true the gateway inserts `arguments.idempotencyKey` for the product. Never add the key inside the argument object yourself. An absent gateway operation, an available inverse or a successful preview makes no promise of safe delivery.

**Submit once.** With permission, use `admetos_change` within five minutes with the exact top-level `name`, `idempotencyKey` and `ifChangeMatches`. Copy all inline fields to the top level. For a private preview also supply `privateNonce` from the same local review. The following illustrates only the shape. The placeholder must be replaced by the original opaque value.

```json
{
  "name": "drive_create_folder",
  "idempotencyKey": "8c6c5a28-050f-4c59-9978-33617a43836c",
  "arguments": { "name": "Quarterly" },
  "ifChangeMatches": "<copy the exact value from the preview>"
}
```

The comparison value is `c1.` followed by the 13-digit deadline in Unix milliseconds, a dot and 64 lowercase hex digits. Compare it opaquely. A gateway checks it at the start and again before recording input and requesting policy. A submission arriving at the deadline is late. The five-second tolerance applies only to a replica observing a deadline slightly more than five minutes in the future. A held approval has its own lifetime. The product argument object is required, including when empty. The limit before key insertion is 65,536 UTF-8 bytes of serialized JSON and 48 levels of containers. Use exact strings for identifiers and monetary quantities where the schema permits. Avoid unsafe integer values. The review binds decoded JSON values. Products enforce their own field values and tighter sizes. The held argument limit also includes any inserted key.

**Compare and authorize.** The gateway binds the [observed contract](../adr/0181-mcp-changes.md#invariants-and-limits), checks a new operation, records any declared use of untrusted input at the current time and checks policy. It requests a signed product permit binding the current definition. The [product](mcp-product-guide.md#conditional-actions) repeats the comparison before command reservation. For `pending_approval`, follow the original handle with `admetos_approval` in `status` mode. Use `execute` only if authorized to run the approved action. The gateway then rechecks the saved review and fresh product listing, records declared untrusted use again and re-evaluates policy. Never submit a held action again through another route.

The reply follows the existing action format. For an accepted envelope, `result._meta["com.admetos/change-response"]` carries the canonical digest of `["admetos.change-response/v1", request]` using the full validated `admetos_change` arguments. Match this value to the submitted request on the authenticated transport. A matching value also accompanies refusals after envelope validation. Never infer success or authorization from it. Keep receipts and trust labels. After refusal, interruption, conflicting observations, a missing or expired review, or any uncertainty, stop and inspect the original operation and business state. Never remove the guard or choose a new key to clear a refusal. A fresh review is possible for an intent known never to have been submitted. A review cannot guarantee unchanged record contents, an unchanged provider implementation, user approval, eventual completion or undo.

**Trusted host.** Prefer the [private SDK workflow](../../packages/sdk/README.md#review-one-private-change) for a host that can keep a local object during human review. It sends a fresh commitment, holds back the exact fields, and consumes the review once. A managed OAuth session can refresh between stages. The user can dismiss a proposal without sending it. Follow [the outcome rules](../adr/0182-mcp-client-changes.md) before interpreting any product result.

### Restricted change inputs

[Input limits](mcp-permissions.md#limit-change-inputs) force preview-only changes across an affected product. The ordinary catalog can still contain its eligible reads. The review path for a limited tool exposes field hints on search results, descriptions and change checks. For example, a Candor submission can carry this fragment.

```json
{
  "requiresChangeReview": true,
  "restrictedInputs": [
    { "argument": "itemCount", "type": "count" },
    { "argument": "recipientDomain", "type": "domain" }
  ]
}
```

An omitted hint says nothing about other policy requirements. Explicit integer fields must be nonnegative and safe in JavaScript. String choices are exact. A domain must already be a lowercase domain. Each input is an own field on the top-level arguments object. The gateway never derives it from text, a recipient list or a URL. Missing and disallowed values receive the same refusal. Do not probe values or try another tool after a refusal.

The private SDK flow commits to the proposal first and checks the returned shape locally. Actual permission is checked when the gateway receives the arguments. An explicit preview also checks the values before returning a condition. Submission and resumption require the current matching preview and rules. Policy, cost, independent votes, idempotency and the product’s own checks still apply.

The private Accounts binding supplies the effective `inputLimits` for visible tools in canonical tool and fact order. Public directory requests omit entries that would expose those rules. The gateway binds the effective projection in the preview, listing identity and exchange authority. On a restricted change it includes `selection` with one safe integer per rule. This is the actual value for amount and count or the zero-based ordinal in the effective sorted choices for domain and enum. The issuer verifies the exact private serialization, recomputes the live grant and reconstructs the permitted projection independently. It validates an approval witness separately when required.

The issued ticket carries only `inputs.fields` and `inputs.digest` in addition to the ordinary product grant. The digest covers the version tag `admetos.mcp-change-inputs/v1`, existing request digest, ordered argument names and the selected scalar values. The SDK validates the exact call, receipt, definition and field projection before dispatch. A product must never accept `selection` or private approval evidence as a signed claim. See [D950–D970](../adr/0192-mcp-input-limits.md) and [rollout](../runbooks/mcp.md#change-input-rollout).

### Private approval checks

A trusted host can require a second comparison if its change is held. This does not request a vote or authorize a change. If immediate execution is possible, confirm that intent **before** submitting. To require people to approve a class of actions, also set [approval minimums](mcp-permissions.md#independent-approvals).

1. Choose `requireApprovalCheck: true` beside `commitment` inside `previewChange` and expect `requiresApprovalCheck: true` in the private preview. Preserve the condition. Send `requireApprovalCheck: true` beside `privateNonce` and `ifChangeMatches` on `admetos_change`. No other mode accepts this choice.
2. Check the correlated response. The marker `requiresApprovalCheck: true` must be present on a pending reply. Retain the original object in the [SDK](../../packages/sdk/README.md#resume-a-private-hold). Ordinary status remains available on the authorized connection. Execution using `execute` is refused.
3. On an explicit request to check, use `admetos_approval` in `inspect` mode. Send exactly `id`, `mode`, a fresh UUIDv4 `checkNonce` and the opaque `ifHeldMatches`. The latter begins `h1.` and binds the private submission and pending action. Derive it with `mcpApprovalBinding` and `mcpHeldMatch` from [contracts](../../packages/contracts/src/mcp-approval-check.ts). Never give the comparison, prior submission, check values or private host object to a model.
4. Verify the `McpApprovalObservation`, `approvalCheck: 1` and `com.admetos/approval-response` correlation on authenticated transport. Compare id, tool, deadline and active requirements to the original reply. Only `approved` can carry `ifApprovalMatches`. This value starts with `a1.` and contains an exclusive Unix millisecond deadline followed by a dot and 64 lowercase hex digits. Use the value unmodified within one minute and before hold expiry. Inactive states carry no voter information.
5. With a fresh authorized decision to proceed, repeat the same challenge, original comparison and hold id, changing the mode to `resume` and including `ifApprovalMatches`. The exact five keys are `id`, `mode`, `checkNonce`, `ifHeldMatches` and `ifApprovalMatches`. The gateway reads Govern again, compares the complete history, repeats policy and product checks and attempts one durable claim. Only the winning delivery can receive a fresh product reply. Match `com.admetos/change-response` against `mcpApprovalDeliveryId` of this resume request. Also verify the receipt and output labels as for a direct submission.
6. Stop on an error, lost reply, mismatch or partial observation. Check status and product state separately. A terminal `executed` status can establish a recorded execution even when the payload was lost. The gateway retains no replay copy for this path. A later `approved` observation after uncertainty never justifies retrying.

The [decision record](../adr/0186-mcp-approval-checks.md) defines the authentication, possession, time and concurrency limits. The gateway accepts checks on any upgraded replica with access to the original waitpoint. It stores no per-inspection session.

### Check an uncertain write

A read-only check needs the original key. Use the same workspace, tool and principal. The default checks only the gateway registry. Request the additional observation explicitly in the arguments of `admetos_describe`.

```json
{"name":"drive_create_folder","idempotencyKey":"original-intent-42","checkProduct":true}
```

Accounts checks live authority and signs a separate, short-lived `status` permit for the stateless product extension `org.admetos/commands/status`. The request carries an opaque scoped reference. It can read only the calling principal's command marker. A list or call permit cannot be used. The gateway compares the private records and returns `operation` with `state`, `productState`, `assessment`, `retentionDays` for the gateway, `guidance` and `retrySafe: false`. The [decision table](../adr/0086-mcp-reconciliation.md#interpretation) covers all outcomes. Verify business delivery independently.

A typed client can call `await client.inspectOperation({token, signal, name, idempotencyKey})`. An unavailable product check is explicit. Loss of visibility or an invalid reply rejects the lookup. Never infer that the original action failed from an exception or an absent record.

### Compare the best hits in one call

If the live listing advertises `rankWindows`, an ordinary MCP host can request a ranked comparison. Use one to three groups. Start without a cursor, provide a query with at least one searchable term and omit `app`. The optional effect, result limit and schema projection work as usual. For example, to compare the three best visible read tools and their argument schemas, pass the following arguments to `admetos_search`.

```json
{"query":"list files","effect":"read","limit":3,"includeSchemas":true,"rankWindows":3}
```

Check `structuredContent.ranking` for `"across_windows"`. A ranked result includes a numeric `score` per hit. `matches` is the total match count in this response's visited groups. Only the strongest `limit` hits are shown. To enumerate every match, start over without `rankWindows`. A score measures relevance only. It carries no information about safety or authority.

| Coverage key | Interpretation |
| --- | --- |
| `windows` | Groups visited in this request. A group spans up to 24 directory positions. It can end earlier at a byte limit or have zero eligible tools. |
| `fromStart` | This call started without a cursor. |
| `more` | Another group remains. Supply `nextCursor` as `cursor`, even if the current response is empty. Keep the query, effect, limit and schema choice fixed. The next call can choose a smaller window budget. |
| `complete` | This one response started at the beginning, reached the end and reported no unavailable app. Coverage concerns live, eligible products on reviewed routes. It does not establish a single point-in-time snapshot. |

To compare results across calls, start at the beginning, check every response, retain the highest scores and preserve earlier order on ties. Stop when `more` is false. Verify all cursors advanced, the sequence started at the beginning and no group reported `unavailable`. If a lookup fails or the budget runs out, report that coverage is incomplete. A targeted search for one app can be cheaper.

Each visited window consumes one `call` allowance. A quota refusal, failed workspace check or failed directory read withholds earlier hits from that request. A product outage produces explicit partial results. [The ordering proof and resource limits](../adr/0149-mcp-ranked-windows.md) cover both server and host grouping. Never combine this mode with the version 1 metadata extension or reuse a cursor from ordinary search.

### Live product inventory

A trusted host can ask which reviewed product tools its current connection can discover, including names that cannot be represented natively. Use the enterprise stateless gateway at the workspace address or its `/all` variant. This optional extension is independent of the model tooling surface. Core wrappers and graph operations remain separately documented.

Send a standard authenticated stateless `tools/call` with `MCP-Name: admetos_search` and the ordinary protocol version, capabilities and client metadata. Add `"com.admetos/tool-inventory": 1` in `params._meta`. The only other supported extension in that object is `"com.admetos/accept-credential": false`. The tool arguments are a strict object with optional `effect` and `cursor`. Omit both for the initial full page. Omit only the cursor to start with one of `read`, `write`, `destructive` or `external`. Keep the same effect, credential context and server throughout. Do not combine with query terms, search window metadata, message provenance, schemas, exact selections, review or action controls.

A successful response includes the following frame in `result._meta["com.admetos/tool-inventory"]`. This example is one terminal read page.

```json
{
  "version": 1,
  "effect": "read",
  "cursor": null,
  "next": null,
  "count": 2,
  "entries": [["drive", [["list_files", "read"], ["search_files", "read"]]]]
}
```

The matching `structuredContent` is `{"inventory":1,"effect":"read","count":2,"more":false}`. The one text block contains that summary encoded with `JSON.stringify` in the shown field order. An unfiltered request receives `effect: null`. There are no human-readable product titles, schemas, arguments, scope lists, native aliases, receipts or credentials in the frame.

1. Reject errors, missing negotiation, unrelated fields, mismatched summaries, a different filter or an incorrect cursor echo. Each window must contain at most 24 products, each with 1–500 declarations. Validate the local tool spelling and effect. Count every entry. Empty windows can have a continuation.
2. Product IDs are distinct slugs other than `admetos` in strictly ascending ASCII order. Local names are strictly ascending within each product using the same ordering. Join a product ID, one underscore and a local name to obtain the canonical identifier. Avoid sorting by the joined name when checking order.
3. Treat `next` as opaque at the call site. Pass it back unchanged as `arguments.cursor` until it is null. For independent implementers the v1 validator checks `ti1.<64 lowercase hex>.<product id>`. The context marker stays fixed. The start ID is exclusive, the next ID inclusive and strictly later, including on empty pages. Positions can cover products with no matches. A cursor binds a normal walk to a filter and caller context for consistency. It is visible and confers no authority.
4. Discard the entire observation on an error, service outage, unsupported endpoint, malformed reply, timeout or exhausted budget. Do not retry or silently substitute a native menu, manifest or search result. A successful complete traversal covers the available listings at observation time. Membership, local product policy and provider links can change between pages. Repeat from the start after a known change.

The gateway applies current directory and product checks, including deployment suspension and service definition verification. Each window has its own charge, discovery deadline and memory budget. Explicit inventory never reuses a static response or shares an in-flight listing with another request. The server sends private no-store responses. Earlier gateways may ignore the extension. [SDK checks](../../packages/sdk/README.md#enumerate-visible-product-tools) reject such replies. Use a trusted host and protect both identifiers and metadata from logs, shared caches and unsolicited model context.

This extension supplies visibility evidence only. Inspect exact schemas and restrictions and recheck guards, budgets and authorization before acting. A tool might require an approval, a fixed ticket, a particular role or resource, or a supported host. See [the decisions](../adr/0239-mcp-host-inventory.md) and [recorded checks](../testing/mcp-evidence.md#host-inventory).

### Ranked search across windows

`admetos_search` keeps its ordinary `nextCursor`. Use that cursor to see every matching result in a window before proceeding. A host seeking the best `k` across a large directory may instead opt into a separate continuation in MCP metadata. Set `params._meta["com.admetos/search-windows"]` to the number `1` on a search with a query. Start without a cursor. The first slice of every window returns the following fields in `result._meta["com.admetos/search-windows"]`.

| Field | Contract |
| --- | --- |
| `version` | Number `1` |
| `scores` | Positive scores in descending order aligned with `result.structuredContent.tools`. Larger is stronger. Scores are comparable only for this query. |
| `next` | The ordinary opaque cursor for the start of the next distinct window, or explicit `null` at the end. A window may contain more matches than the requested `k`. |

Pass `next` as `arguments.cursor` with the same query, filters, `limit` and metadata. Keep only the first `k` across the two sorted lists at each step. On equal scores, keep earlier windows first and preserve order within a window. Continue even if there are no hits. The [first-party SDK](../../packages/sdk/README.md) implements the [bounded merge](../adr/0084-mcp-directory.md#why-the-merge-is-exact). Its `complete` field is false when a product was reported unavailable. A failed page, repeated position, incompatible reply, expired deadline or exceeded budget rejects the search. Check availability separately from relevance.

This extension changes neither authority nor the ordinary tool schema. Clients without it continue to use `nextCursor`. A client expecting it rejects an older server's incomplete reply. Never send host scores to policy as a reason to allow an operation.

## Federation

Expanded lists and ordinary broad searches request one directory window, then discover up to six eligible products at once within an 8 second deadline. Ranked comparisons share one 8 second budget across up to three windows, including issuer reads and extra rate checks. For a description, app-filtered search or invocation, look up only the named app. Limit a product traversal to 4 MiB of actual response body bytes. The [shared loader](../adr/0094-mcp-discovery-memory.md) caps active listing charges at 16 MiB per gateway cache and 64 loads. Pressure can produce a partial search result. Reuse authorization-specific discovery metadata for up to 30 seconds. Reapply current Accounts eligibility on every hit. A dynamic product grant can change during that interval. The product enforces its own permissions at invocation. See [the resource budgets and ordering rules](../adr/0079-global-mcp.md).

Deployed enterprise routes require `2026-07-28` and explicit per-tool access. The Worker skips a registration with missing declarations before any exchange. The product receives one stateless POST per RPC or page. Development integrations can exercise initialize-era product endpoints. Older clients still negotiate independently with the gateway. Only discovery may reuse a list permit. Every typed declaration must match the scope set in `_meta["com.admetos/scopes"]`.

The canonical name is `<app>_<tool>`. Direct names fit `[A-Za-z0-9_-]` and 64 characters. Dotted tools can have a [reversible transport spelling](../adr/0083-mcp-adoption.md) such as `D_stored_memory_save`. The gateway sets `_meta["com.admetos/canonical-name"]` on that native listing. Search and describe return the canonical `name` plus `nativeName` when an alias exists. Use the canonical spelling inside `admetos_call`. Longer legacy names remain accessible through search and the wrapper when allowed. An alias is resolved before any product lookup. Operation ids, receipts, grants and product RPCs always identify the original tool.

In the canonical spelling the first underscore separates product and local tool. The gateway checks the live permitted list, validates execution controls, obtains a policy decision and requests a fresh call permit from Accounts. It reserves each enterprise mutation before dispatch. A host can use `args.idempotencyKey` on `admetos_call`, the announced native key input, or `params._meta["com.admetos/idempotency-key"]`. The expanded surface adds `admetosOperationKey` where a non-read has no native key. All copies must agree. See [the reservation and recovery protocol](../adr/0081-mcp-execution.md).

**Result handling.** The gateway strips reserved product-supplied control metadata and scrubs known gateway and product token values in results and RPC errors. Ordinary tools get credential pattern scrubbing too. Declared credential issuers may intentionally return new secrets once. Enterprise requires the host to opt in with `params._meta["com.admetos/accept-credential"]: true` on the initial call and any approval execution. Leave this off in conversational or persistent clients. The SDK client and stdio bridge default to false. Such results cannot be journaled or replayed. Logs report counts, scrubbed reasons and operational references. Never rely on pattern matching as an information barrier.

**Uncertain outcomes.** A pre-dispatch failure can return an unavailable result. A non-read sent without a confirmed response can return `isError: true`, `structuredContent` with `status: "indeterminate"`, tool, effect, arguments hash and trace, and `_meta["com.admetos/indeterminate"]: true`. Use `isIndeterminate` from `@admetos/contracts`. Inspect the operation state, journal, product record and provider evidence before any further change. Even a product refusal can leave a submitted reservation. A fresh key would describe a new action. Reconcile the old one first.

The original token travels only to Accounts. Enterprise routing loads id, destination and transport from the [deployment registry](../adr/0105-mcp-registry.md). The setting `MCP_ROUTES = "reviewed"` activates all its service and public entries. An explicit subset can only narrow it. Private bindings serve all checked-in products. A reviewed `transport: "public"` entry uses `guardedFetch` to refuse nonpublic DNS answers before connecting. Public DNS lookup and connection are separate operations. Use network-enforced egress controls for high-assurance public routes. Redirects are disabled. See [deployment and rollback](../runbooks/mcp.md).

## Rate limits

Each limit is a token bucket. A full bucket admits the amount below at once and replenishes at that rate per minute. Every gateway replica uses the same SQLite-backed Durable Object namespace, with an object per workspace and one per unauthenticated address bucket. See ADR 0023 and [ADR 0161](../adr/0161-mcp-persistent-quota.md).

| class | what counts | per principal | per org |
|---|---|---|---|
| `call` | `tools/call`, including core tools, plus one unit per additional ranked window or group member | 120 / min | 600 / min |
| `list` | `initialize`, `tools/list`, `ping`, notifications, any other method, a malformed body, a valid token at another org's address | 60 / min | 300 / min |
| unauthenticated | any request without a valid token: no token, one that fails verification, the protected resource metadata, a wrong method, an unknown path | 30 / min per address (IPv4, or IPv6 /64) | |

A principal is a person's `sub` or an agent's, within its org. A request is counted under its principal and its org together, or not at all. `RATE_LIMITS` (a var, JSON) changes one org's caps: `{"<org id>": {"call": {"principal": 300, "org": 2000}, "list": {"org": 1000}}}`; what it does not name keeps the default.

A temporary quota refusal returns `429` with `Retry-After` in seconds and a JSON-RPC error. A group wider than its configured cap receives `429` without a retry delay. Waiting alone cannot admit it. The following response shows a temporary refusal.

```json
{ "jsonrpc": "2.0", "id": 7, "error": { "code": -32029, "message": "Too many requests. Retry after 20 seconds.", "data": { "retryAfter": 20 } } }
```

The response id is the request id or null. Logs include `mcp.rate_limited` or `mcp.ratelimit_unavailable` and operational identifiers. A missing decision from the limiter fails closed with `503` in enterprise. Only the development profile can continue an authenticated request on a limiter error.

### Persistent balances

The [gateway counter](../../apps/mcp/src/rate-counter.ts) makes a synchronous transaction over all affected balances. One read loads up to eight distinct buckets. A single upsert applies all charges on success. A refusal leaves all previous arrivals intact. Normal requests cost one unit. A weighted client uses a distinct, versioned request that requires the exact unit count back. The private protocol accepts one to eight units. Gateway operations further restrict the allowed amount. A charge larger than a cap cannot fit in that bucket.

For a configured maximum `m` and integer window `W` in milliseconds, capacity is `m × W` ticks. Each elapsed millisecond repays `m` ticks and each admitted unit costs `W`. The theoretical arrival time is `deadline − credit / m` with `0 ≤ credit < m`. At integer time `t` the residual debt is `max(0, (deadline − t) × m − credit)`. If the new total `D` exceeds capacity, decline and return the longest applicable wait rounded up to a second. Otherwise persist `deadline = t + ceil(D / m)` and `credit = (deadline − t) × m − D`. Substitution recovers the new arrival exactly. A new rate `r` converts an existing credit to `floor(credit × r / m)`, conservatively rounding debt upward by less than one new tick.

The largest permitted window is 86,400,000 ms, the largest rate is 1,000,000 and the largest private charge costs eight units. A valid arrival is at most one maximum window ahead. The largest intermediate debt is at most 86,400,691,200,000 ticks, below the exact integer bound of binary64. Credit conversion multiplies two factors at most 1,000,000. Every division has positive integer denominator at most 1,000,000. At these magnitudes a nonintegral quotient is at least one denominator step from its next integer, larger than the rounding error. Invalid stored debt, an implausibly far future arrival, a failed transaction or an unconfirmed answer stops the request. See [numeric and storage checks](../testing/mcp-evidence.md#persistent-quota).

Expired balances disappear logically at their deadlines. An indexed sweep removes up to 512 expired rows per alarm. The usual sweep interval is at most a minute with one second between backlog passes. Scheduling and service delays can extend physical retention. Only a domain-separated limit digest and three accounting integers live in a balance. Address objects use one constant digest. A principal digest is pseudonymous and subject to the same access controls as other service metadata.

## Policy

After checking the permitted list and before exchanging a call token, the gateway asks Govern about every federated call. Both direct and indirect invocations reach this point. Graph reads have their separate exchange controls. Discovery needs a list permit before the policy decision. A held action and an inverse are checked again before execution.

The request is `PolicyRequest` (`@admetos/contracts`): the principal from the verified token (a person's `sub` or the agent's id, org, role, sorted scopes, and the delegation chain: for a person the MCP client then each `act` hop), the action from the tool's declaration as the org's installation pinned it (`specs/app-manifest.md`, `mcp.tools`; ADR 0026): for each pinned tool the stricter of the pin and the app's current declaration, and a tool the pin does not hold (added since install, or installed before pins) is undeclared, and the trace id. The arguments are sent as `argumentsHash`, `sha256:` of their canonical JSON, plus what the declaration lets the decision point read (ADR 0031 decision 2): `facts`, an array of `{name, type, value}`: each declared fact read from its top-level argument and kept only when it holds one value of the fact's type (`urn`, `id`, `domain` (also the domain of an email address), a declared `enum` value; `count` and `amount` a non-negative integer; at most 256 bytes); an argument holding a list gives a fact only when every item gives the same value, and `cardinality` `{records?, recipients?}`, read from the declared cardinality (a tool that changes something and declares no records changes 1; never on a read). A value that is missing, ill-typed or over its `max` is left out, never guessed; a policy that needs it fails closed. Facts go to the decision point and the org's own receipts and audit only, never onto an event (`callFacts`, `callCardinality`). A tool the manifest does not declare is `destructive`, irreversible, `declared: false`. An environment taken from an argument that is missing or unknown is `production`; a target that is not a URN of this app is dropped.

Floor rules, applied by the decision point whatever the org's policies say: an agent-driven call (the principal or any hop is an agent) that changes something in `production` is denied (`floor.agent_production_write`); an agent-driven irreversible call needs two approvals (`floor.irreversible_two_agents`); a change to `auth`, `billing` or `secrets` needs one admin person's approval (`floor.sensitive_human_approval`).

| answer | what the client gets |
|---|---|
| `allow` | the app's result |
| `deny` | JSON-RPC error `-32030`, `Refused by policy (<codes>). Nothing was run.`, `data` `{decision, reasons, receipt, traceId}` |
| `require_approval` | a tool result, `isError: true`, `structuredContent` a `PendingApproval` `{status: "pending_approval", tool, reasons, obligations, argumentsHash, receipt, traceId, approval: {id, url, expiresAt}}`, `_meta["com.admetos/pending"]: true`; the call is held, nothing runs (see "Approvals") |
| no answer | JSON-RPC error `-32031`, reason `policy.unavailable`: the decision point was not configured, took over 1.5 s, answered anything but a 200 decision for this trace; reason `approval.unavailable` when the call needed approval and could not be held (arguments over 64 KiB of canonical JSON, or Govern did not take the approval) |

```json
{ "jsonrpc": "2.0", "id": 9, "error": { "code": -32030, "message": "Refused by policy (floor.agent_production_write). Nothing was run.", "data": { "decision": "deny", "reasons": [{ "code": "floor.agent_production_write" }], "receipt": { "id": "pdr_...", "at": "2026-12-07T10:00:00.000Z" }, "traceId": "4bf92f3577b34da6a3ce929d0e0e4736" } } }
```

An allowed call carries the policy decision's `admetos-receipt-id` header. The product validates it against the signed request. The gateway can return that reference as a response header and `_meta["com.admetos/receipt-id"]` for an enterprise call. It grants no authority by itself. It proves neither successful delivery nor a committed side effect.

Enterprise obtains a live decision for every action. The local compatibility cache is limited to identical requests, at most ten seconds for an allow and five seconds for a denial, bounded by the decision TTL. Approval decisions are never cached. Logs include `mcp.policy_decision` with reason codes, receipt and cache status, or `mcp.policy_unavailable`.

### Independent policy check

Every enterprise question gets a fresh random trace, even when several actions share an incoming request. Its ID appears in `context.traceId` and the outbound W3C `traceparent` and must match the decision. The transport trace on the caller's request can differ. Use the decision receipt and restricted audit records for correlation. An unrelated trace is insufficient to authorize any action. A trace provides correlation only. The authenticated policy service, its authorization and the integrity of its records remain essential.

Before applying additional Accounts requirements, check the [minimum policy](../../packages/contracts/src/mcp-policy-floor.ts) independently. The gateway knows the verified requester and chain, actions, pinned declarations, installed scope intersection, undo target, input label and claimed mandate. It cannot determine whether the mandate is valid, whose agent is involved in an undo or the exact untrusted-input window the workspace selected. For the lower bound consider only an [eligible mandate with application evidence](#taint-labels-and-mandates) potentially valid, an eligible person a potential owner of the target agent and any label less than one minute old active. Future timestamps also count. Preserve the policy rules that forbid credentials under mandates.

* If even that case requires denial, refuse an allow or an approval. If it requires approval, verify that the offered rules imply every required condition, including vetoes. Govern can always deny.
* For an allow the check only establishes that at least one situation could permit the action. Govern must verify actual authorization, agent ownership, membership, mandate reach and spending, applicable label window and organization rules. The gateway never substitutes its own allow.
* Check the version, trace, header-safe receipt ID and every obligation's match to `action.argumentsHash`. A parsed decision that fails these checks, returns an invalid shape or disagrees with the minimum is unavailable. The gateway records `mcp.policy_mismatch` and `mcp.policy_unavailable`. Incomplete or unreadable responses can produce only the latter.
* Use the same live check at an approval recheck and before an inverse or its observation. A failed check does not consume a hold's execution claim. On an uncertain result check status. Do not retry automatically.

For a validated `PolicyRequest` and a decision parsed from an authenticated service, `mcpPolicyDecisionMatches(request, decision)` reports consistency. A true answer can mean denial. `mcpApprovalImplies(offered, required)` compares validated obligations for one call and common requester exclusions. It accounts for overlapping teams, distinct agent roles, people substituting for agents and any eligible refusal. These functions are exported from `@admetos/contracts`. See [the argument](../adr/0188-mcp-policy-floor.md#why-the-approval-comparison-works) and [verification](../testing/mcp-evidence.md#independent-policy-check).

### Taint labels and mandates

ADR 0040. Whenever an app answers a federated call (a result or the app's own JSON-RPC error, direct or a held call's run) for a tool whose effective declaration does not say `output: "trusted"` (an undeclared tool, or one that says nothing, counts as untrusted; `toolOutput`), the gateway labels the principal chain before the answer is returned: `{since, app, tool}`, `since` the time of that answer. The chain is the key, `[org, kind, id, delegation]` (`taintKey`), not an MCP session id, so a new session or a new token for the same principal does not shed it; a newer label replaces an older, never the reverse. Every later policy request from that chain carries the label as `context.taint`. Nothing the caller sends sets or clears it. The labels live in the `TaintLabelStore` Durable Object (binding `TAINT`), one per chain, deleted by an alarm 24 hours after the last label (the longest window an org may set); unbound, a bare local run keeps them per isolate. If the label cannot be read the call is refused as `policy.unavailable`; if it cannot be written the answer is withheld: the caller gets `isError: true` and "The call to <App> ran, but its answer was withheld…", a held call is recorded as run without its result, and `mcp.taint_unrecorded` is logged. An answer it labelled carries the label it recorded as `_meta["com.admetos/untrusted-output"]` (`UNTRUSTED_OUTPUT_META`, ADR 0077), so a caller that keeps state, such as a resident, can carry it too; an app's own JSON-RPC error from such a tool carries it in `error.data._meta` (data that is not an object is kept as `data.value`), and a held call's error result in its `_meta`. Any value an app put there is removed, a trusted answer carries none, and neither do the gateway's own refusals. Every app error goes through one helper (`appFailure`): opening the call's session, reopening it, the forwarded call and a held call's run all label, scrub and mark it the same way. Only an app's JSON-RPC reply makes such an error; Accounts' token exchange and the gateway's own refusals never do. A read of the workspace graph (`admetos_object`, `admetos_related`, `admetos_brief`, `admetos_fitness`, directly or through `admetos_call`) is labelled the same way, as `{since, app: "admetos", tool}`: the cards, titles and link hints it returns were written by products, often from text that came from outside the org. If that label cannot be written the graph's answer is withheld and `mcp.taint_unrecorded` is logged; a refusal the gateway makes itself (no scope, no record) is not labelled.

Compatibility: external MCP clients now see an app error's `error.data` as an object with `_meta` added (`{..., _meta: {"com.admetos/untrusted-output": {since, app, tool}}}`) whenever the tool is not declared trusted, including errors that had no `data` before. Data that was not an object is boxed as `{value, _meta}`. Results gain `_meta["com.admetos/untrusted-output"]` the same way. Clients that compare an answer exactly need to allow for it.

The decision point decides whether the label still counts: inside the org's window (default 15 minutes, `TAINT_DEFAULT_WINDOW_SECONDS`; 1 minute to 24 hours) the floor holds an agent-driven call that is `external` or `destructive`, or touches `auth` or `secrets` whatever its effect, for one person's approval (`taint.untrusted_input`), unless a mandate covers it.

An agent names a mandate in `params._meta["com.admetos/mandate"]` (`MANDATE_META`) or the `mandate` argument of `admetos_call` or `admetos_change`. Use `mnd_` and 26 lowercase alphanumeric characters. Malformed claims get `-32602`. Govern receives the claim as `context.mandate`. It must check the grantee, workspace, version, tool, constraints, expiry, revocation and spending against its live records. A failed check leaves all requirements in force. The `mandate.unusable` reason can identify the failed limit.

For an enterprise request with a named mandate the decision must have `maxAgeSeconds: 0`. To lift the irreversible or untrusted-input requirement there must be exactly one `mandate.applied` reason on an authenticated allow, without `mandate.unusable`. The gateway also checks a direct agent subject and role, an eligible action, and absence of an approval recheck. A person acting through an agent can incur the extra restrictions without qualifying for the agent's mandate. Production changes, credential areas and billing are ineligible. Other sensitive changes still need an admin. The grant cannot override a denial or any additional policy.

Do not submit a mandate with a mandatory Accounts approval. Inspect `requiresApproval` before preparing the change. An inline preview can detect this conflict. For a private review the host sees it first. The gateway rejects the combination before asking Govern for a decision. Approved holds go through fresh checks without the claim. The original intent remains bound to the proposal. A timed out, inconsistent or otherwise refused reply can still follow an actual debit. Stop and reconcile by receipt, operation and the grant ledger. Never resubmit to find out whether a unit was spent. See [ADR 0189](../adr/0189-mcp-mandate-evidence.md).

The decision point is Govern, `POST <POLICY_URL>/api/v2/enforce` with `Authorization: Bearer <service token>`, the request as JSON and the request's `traceparent`; redirects are not followed. Govern evaluates the floor in Cedar, then the bound workspace's own policies, records a signed receipt, and answers `PolicyDecision`. Tests and the offline demo use `memoryPolicy` (the floor in process).

The service token (ADR 0026; `specs/tokens.md`, "Policy service token") is a client credentials token of the gateway's own client (`MCP_CLIENT_ID`, `MCP_CLIENT_SECRET`) for `resource=urn:admetos:policy`, `scope=policy:decide`, cached until 30 s before it expires. `POLICY_SECRET`, a fixed bearer of at least 32 characters, is a development fallback only: the gateway logs a warning when it is set, and Govern does not accept it in production.

### Policy service credentials

The gateway obtains a client credentials grant from Accounts for `urn:admetos:policy` with the single `policy:decide` scope. Only a 200 response with a bounded bearer token, a matching scope if present, and an integral lifetime of 1 to 300 seconds qualifies. The gateway rejects duplicate JSON members, unsafe integers, fractional or exponent notation for counters and undeclared decision fields. A grant carrying an OAuth error is invalid. Whitespace and standard JSON string escapes in replies are accepted. The [receiver](../../packages/sdk/src/mcp-policy.ts) independently verifies the signature, exact machine token profile and gateway client. See the [integration requirements](../testing/mcp-policy-service.md#receive-policy-requests).

Overlapping requests can share one exchange in the current gateway runtime. A caller can stop waiting without cancelling another caller. The refresh expires after three seconds at most. The gateway reuses a credential only before the final 30 seconds of the conservative lifetime measured from request start. A 401 or 403 discards the matching credential for future requests. No rejected decision, hold, report or lookup is automatically repeated. Keep the owner ledger authoritative for revocation and reconciliation.

For each enterprise answer the gateway checks all typed reasons independently of their order. An inactive or unknown principal, denial or absolute floor prohibition requires denial. Approval reasons require approval or denial. `policy.unavailable` cannot occur in a valid service answer. The existing mandate, ballot coverage and argument checks still apply. A contradictory decision is an unavailable result. See [the decision rule](../adr/0256-mcp-policy-receiver.md#decision-rule).

### Private Govern transport

The optional private port speaks the same versioned HTTPS contract. Configure the gateway with `MCP_POLICY_TRANSPORT=service`, the original `POLICY_URL` and a private Worker binding named `MCP_POLICY` to the authority's `McpPolicy` entrypoint. Only enterprise deployments can select it. Leaving the transport unset or selecting `https` requires the binding to be absent. Selecting `service` requires a usable binding. The application registry, tools and user grants cannot select a port.

The authority must implement `fetch(request)` on the named entrypoint, have no route to that entrypoint on its default handler and accept only the intended gateway. It must match the configured origin, base path and method. It must verify the Accounts signature, issuer, validity interval, audience `urn:admetos:policy`, scope `policy:decide` and the expected gateway client. Bind decisions to the exact request and trace. Authenticate approval reads and outcomes and check organization and handle together. Apply the same policy version, mandate ledger, receipts, approval rules, voting state and audit requirements on every path.

| Operation relative to the configured base | Expected response |
| --- | --- |
| `POST /api/v2/enforce` | 200 with a bounded matching policy decision |
| `POST /api/v2/approvals` | 201 or 200 with the matching state |
| `GET /api/v2/approvals/{handle}?org={org}` | 200 with the matching state or 404 when absent |
| `POST /api/v2/approvals/{handle}/outcome?org={org}` | 200 or 204 after recording the outcome |

The same selector serves both gateway replicas and the console's `AutonomyReports.decision` lookup. On unavailability the console returns the gateway's existing decision without an approval field. A confirmed absence yields `approval: null`. Neither state grants permission. Redirects, authentication errors, malformed decisions and timeouts never cause transport switching. The 1.5 second decision budget, decision checks, product-local controls and existing recheck rules still apply. See [ADR 0254](../adr/0254-mcp-private-policy.md) and the [rollout](../runbooks/mcp.md#private-govern-rollout).

## Approvals

The gateway [checks approval evidence](../adr/0184-mcp-vote-evidence.md) before accepting an opening or reporting approval. A reply must identify the exact hold and retain the original obligations. The gateway verifies the recorded votes against those obligations even when policy has since relaxed. An eligible denial vetoes a later approval. Conflicting answers in the same millisecond cannot supply positive credit. A missing or inconsistent result requires investigation. Keep the original operation key and check business state before considering any further action.

`approvals.given` counts distinct eligible principals with a current positive vote. Each row in `approvals.needed` reports `count` and `credited`. Role, team and principal restrictions apply to each row. One voter may contribute to several rows. Counts alone never authorize a run.

The following is the integration contract with Govern and Operate. Those services have independent release and verification requirements. ADRs 0026 and [0081](../adr/0081-mcp-execution.md) describe the state machine.

1. **Hold.** The gateway stores the call (caller, app, tool, the exact arguments, `argumentsHash`, obligations, receipt, trace id) in the `HELD_CALLS` Durable Object under a new handle, `apr_` and 26 characters, and opens the approval at Govern: `POST <POLICY_URL>/api/v2/approvals` `{handle, request, obligations, receipt, expiresAt}`, with the service token. The hold lapses after 24 hours. Arguments over 64 KiB, or Govern not taking it within 3 s, end the call with `-32031` and `approval.unavailable`. The client gets the `PendingApproval` above, with `approval.url` = `<origin>/<slug>/approvals/<handle>`.
2. **Ask.** Govern publishes `com.admetos.govern.call_approval.requested`: a `work` card "Approve `<tool>` in `<app>`", due at the expiry, with `approvalsRequired`, the requester and the arguments hash, never the arguments. Operate turns it into a task in the workspace's Inbox that waits on that many different people's approval.
3. **Answer.** Govern counts Operate's `task.approved` (a yes) and `task.completed` (`done` a yes, `canceled` a no) from a person on a task linked `from` the call approval. The requester and its delegation chain never count, an agent never stands in for a person, an admin obligation needs an admin or owner, one refusal ends it. Govern publishes `call_approval.decided` (`approved`, `denied`, `expired`).
4. **Resume.** Check status via `GET /<slug>/approvals/<handle>` or `admetos_approval` with `{"id":"<handle>","mode":"status"}`. Neither runs an action. Always specify mode. Omission defaults to status in enterprise and can trigger execution on a legacy deployment. For an ordinary hold, use `mode: "execute"` only when authorized to run this exact action. When `requiresApprovalCheck` is true only the original private host can resume the request. The originating connection must still have access. The gateway verifies the binding, arguments hash, expiry, approval and fresh policy with `context.approval`. It checks any new obligations against the votes, claims the waitpoint atomically and obtains a bound permit. A held inverse resumes only via `admetos_undo` to recheck the record.
5. **Report.** Terminal outcomes go to Govern at `POST /api/v2/approvals/<handle>/outcome` with outcome, optional reason, optional result hash and trace. A retained result is limited to 256 KiB and excludes issued credentials. A claimed execution that times out is interrupted. For concurrent calls see `specs/tla/HeldCall.tla` and `specs/tla/McpOperation.tla`.

Status responses expose lifecycle information only, with fields such as `id`, `status`, `tool`, `argumentsHash`, `expiresAt`, `traceId` and approval counts. Explicit execution can return a product result if it is still available and authorized.

| status | meaning |
|---|---|
| `pending` | waiting for approval; nothing ran |
| `approved`, `running` | approved and not run yet, or running now |
| `denied`, `expired` | refused or lapsed; nothing ran (`isError`) |
| `policy_denied`, `policy_changed`, `mismatch`, `app_unavailable`, `unknown` | not run: the policy now refuses it or asks for approvals not given, the arguments no longer match, the app is gone, or Govern has no record (`isError`) |
| `approval_unconfirmed` | An independent approval could not be confirmed at delivery. The gateway closed this hold without sending its product call. A signed credential may have been issued. Do not retry. |
| `interrupted` | Execution began and lost confirmation. Reconcile the product and operation record. Never resubmit on timeout alone. A pre-dispatch failure can release a waitpoint only when delivery is ruled out. |

The three events carry ADR 0024 lineage: `correlationid` the requested event's id, `causationid` the event that led to each, `hopcount` 0, 1, 2, `idempotencykey`, and the call's trace in `traceparent`. Gateway log lines: `mcp.call_held`, `mcp.held_call_ran`, `mcp.held_call_ended`, and `mcp.hold_unavailable`, `mcp.waitpoint_unavailable`, `mcp.approvals_unavailable` for failures. The [enterprise operational stream](../runbooks/mcp-health.md) keeps trace context and reviewed categories. Look up organization, handle and receipt only in the protected decision and approval stores.

### Independent approval checks

[Accounts](mcp-permissions.md#independent-approvals) can require additional people. Every such rule also requires a preview. Within each class of change, it takes the maximum total and maximum administrator count independently across applicable rules. The gateway verifies the reviewed declaration and the issuer computes the applicable minimum independently from the current grant. Both must agree on the complete grant fingerprint.

Suppose an action requires three people including two administrators. A fresh allow now requires approval. The gateway adds person-only obligations for three people and two admins, bound to the arguments hash. A qualifying administrator contributes to both. When the counts are equal the admin row suffices. Every remote obligation remains in force. The gateway adds the smallest subset of the two proposed rules that still guarantees both counts and all required vetoes. It checks the witness independently even when it can omit both extra rows. The combined decision carries a reason tagged `admetos.mcp.changeApproval` and keeps the remote receipt. A denial, missing service or an unrepresentable combined decision stops the call. Govern must support the additional obligations. Confirm that behavior before rollout.

At execution the gateway checks the live decision, original approval evidence, review, operation and current requester exclusions. It first selects the exact number of qualifying administrators, then the remaining people, in deterministic id order within each group. After claiming the hold it supplies a private witness in the bound call exchange. This includes a per-hold commitment, the exclusive deadline in Unix seconds, the required admin count and at most five selected voter ids. No agent or MCP client supplies this field. Accounts accepts it only over the named binding with the authenticated gateway client. The grant digest binds it. The signed product permit omits it.

One primary Accounts statement checks current verified membership and the required administrator slots, rejects ambiguous identities and appends a single-use issuance record. Audit detail holds counts, the commitment and the authority fingerprint. The fixed audit id can succeed only once. Signing errors and lost responses can consume the opportunity. The action credential expires no later than the hold deadline. A claimed exchange or opening failure closes the witnessed hold, including when a reviewer loses access. A later role restoration cannot reopen it. Check for any other attempt under the same key at both gateway and product.

Govern remains trusted for voter identities, roles at vote, teams and truthful state. Accounts checks the selected local minimum at issuance. A reviewer could have left and rejoined between these observations. A role can change after issuance. As with any change, work already admitted can finish. See [the deployment checks](../runbooks/mcp.md#independent-approval-rollout).

## Journal and undo

Decision: ADR 0032. When an app answers a call whose tool declares a `compensation` (and the call is not an error), the gateway builds the inverse from the call's arguments and its `structuredContent` and puts it on the result under `_meta["com.admetos/compensation"]`. It is `"manual"` when the tool says so, when a pointer names nothing (`mcp.compensation_unresolved` signals the issue without logging the pointer), when the app's `tools/list` does not serve the inverse to this caller (it runs as the caller and no one else), or when it is over 16 KiB. When the tool also declares `observe`, the observing call is built the same way, with each field the call wrote (the declared `fields`, or else each argument under its own name) kept as the SHA-256 of its canonical JSON, never the value; an observe pointer that names nothing makes the entry `manual` (`unresolved`). The call is then journaled in the `JOURNAL` Durable Object (`JournalEntryStore`, one object per entry, deleted 30 days after the call): caller, app, tool, trace id, receipt id, the built inverse or why there is none, and the observe with its field hashes. Its id, `jrn_` and 26 characters, goes on the result under `_meta["com.admetos/journal"]`. A journal that cannot be written loses only the way back; the call's answer stands and `mcp.journal_unavailable` names the trace. Both keys are the gateway's; an app's own are removed.

`admetos_undo {call}` takes one entry back. The principal that made the call can. So can a person who is an org owner or admin, or who owns the agent, for an agent's call: the request carries `context.compensates` `{call, principal}` naming the entry and who made it, and the floor's `floor.undo_for_another` (`floorRules` in `@admetos/contracts`, evaluated by Govern in Cedar with its agent registry for ownership) denies anyone else, a person's call to anyone but that person, and any agent taking back another's. Another agent is told no such call exists. The inverse always runs as whoever asks, with their own token and reach; it is never run as the principal that made the call. A `manual` entry is refused with its reason (`declared_manual`, `not_served`, `unresolved`, `too_large`, `unchecked`) and status `cannot_be_taken_back`. Before the inverse is asked for (and before a held one is followed), the record is read back with the entry's observing call, as the asker, put to the decision point as a read (anything but `allow` refuses the undo, and nothing is held), and never shown to them, so it labels no one (ADR 0040). If any field the call wrote no longer hashes to what the call left, or the read is an error (the record is gone), undo answers `status: "changed_since"` with `fields`, the pointers that moved (never their values), logs `mcp.compensation_conflict`, and runs nothing; the entry stays as it was, so undo can be asked again once the record is put back. An app that cannot be reached for the read is "try again". When the tool's `observe` declares `precondition: "etag"`, the read's `com.admetos/etag` (a strong entity tag) is sent with the inverse as `_meta["com.admetos/if-match"]`; an app that finds the record moved runs nothing and answers `precondition_failed`, and undo answers `changed_since` with empty `fields`, the entry released as it was. Connections passes the tag to its direct connectors as `If-Match` on a write and maps HTTP 412. A tool with an inverse but no `observe` is journaled `manual` (`unchecked`) and refused, since nothing could see later work. A declared field the call's own result does not hold is journaled `manual` (`unresolved`, naming the pointer), so the check never compares less than its declaration. Otherwise the inverse goes to the decision point like any call (`admetos_undo` adds no authority): a denial changes nothing and undo may be asked again; `require_approval` holds the inverse as any call is held (see "Approvals"), the entry records the handle, and a later `admetos_undo` follows that approval, so asking again never opens a second one; `allow` claims the entry (`recorded` to `compensating`, once) and runs the inverse with the journal id as its idempotency key. An inverse that never reached the app is released for another try; one the app refused, or one that left with no usable answer, is `failed` and is not tried again; one that ran is `compensated`. Every later `admetos_undo` answers `structuredContent` `{call, status, tool, inverse?, manual?, approval?, reason?, by?, traceId, at}`, `by` naming who ran the inverse. The entry records it (`undoneBy`), the decision point's receipt names the request with `compensates`, and `mcp.call_compensated` records the outcome in the operational stream.

**`call.compensated`.** When an inverse has run (compensated or failed), the gateway publishes `com.admetos.mcp.call.compensated` on the bus as a platform publisher (source `adm://mcp`, `actortype: system`, `actorid: mcp`; its first-party client's machine token, `events:publish`, `EVENTS_URL`), subject `urn:admetos:mcp:call:<jrn>`, data `CallCompensatedData`: `org, call, app, tool, inverse, outcome, reason?, of, by, receipt?`, ids only. The event id is derived from the journal id and the idempotency key is the journal id, so a resend is the same event. A bus that cannot take it leaves the entry `eventPending`, logged `mcp.event_unpublished`. The entry's own Durable Object then retries from its alarm, 30 s after the inverse ended and doubling to at most an hour, up to 10 tries (about four and a half hours) and never past the entry's expiry; it logs `mcp.event_abandoned` when it stops, and the next `admetos_undo` of that entry still tries once more. Both senders build the same event, so the bus keeps one.

Not yet built: undo by trace or by agent and time range, the `compensate` effect (ADR 0032 decision 2), and undo started by an org policy on a breach.

## Autonomy meters

What agents ask of the gateway and what that asks of people, counted per org per UTC day (`apps/mcp/src/autonomy.ts`; frontier F5's baseline). The meters only observe: no count is read on a call's path, nothing they count holds or refuses a call, and a gateway without them (`METERS` unset) behaves the same.

Only calls by agents are counted. For each federated call put to the policy decision point:

| counted | how |
|---|---|
| calls, changes | every agent call; changes are those whose declared effect is not `read` (an undeclared tool is `destructive`) |
| named their record | the tool declares `target` and the argument held a URN of this app (the `target` the policy request carries) |
| can be undone | a change whose tool declares `compensation` as an inverse tool (ADR 0032) that the app serves to the caller (its `tools/list` for that principal); the inverse runs as that principal only, so one it is not served counts as `manual` (`compensationFor`). `manual`, `none` and nothing are not |
| decisions | `allow`, `deny`, `require_approval` (held), and refused for want of a decision |
| decisions asked of people | on a held call whose approval was opened at Govern: the sum of its approval obligations' `count` where people may approve |
| answered, answer time | once per held call, when it leaves `held`: approved (counted by the poll that claims the run) or denied (counted by the poll that ends it), timed from the hold to Govern's `decidedAt`, in five buckets: under a minute, 1 to 10 minutes, 10 minutes to an hour, 1 to 24 hours, over a day |
| lapsed | a held call that expired before it ran, counted by the poll that ends it |

Per agent per day: calls, and for changes that go through (allowed, or held and then run) the records touched (the declared `cardinality.records`: a number, or an argument's array length or integer value, at most its `max` and 100,000; else one per call), sends (an external call's `cardinality.recipients`, else one) and deletes (destructive calls). A declaration this build cannot read counts one, never zero.

**Shadow budgets.** Default per-agent, per-day budgets of 500 records, 200 sends and 50 deletes (`DEFAULT_SHADOW_BUDGET`, frontier F5's starting values). A call that would pass one is logged as `mcp.budget_shadow` with `enforced: false`, counted as a shadow hold for the org and the agent, and runs as it would have anyway. The total an isolate checks against is the fleet's as of its last flush plus its own since, so it can lag by one flush.

**Storage.** D1 (`METERS`, database `admetos-mcp`, `apps/mcp/migrations/`): `autonomy_daily` per org and day, `autonomy_agent_daily` per org, day and agent, every column a count. Counts accumulate in memory per isolate; after a response, when 10 s have passed since the last flush (or 500 calls are waiting, at most once a second), one D1 batch upserts the deltas: one row per org and day and one per agent and day touched, at most 100 rows a flush, the rest in the next. A failed flush keeps its deltas for the next one and logs `mcp.meters_unavailable`; past 10,000 keys waiting, new keys are dropped and `mcp.meters_dropped` says how many. An isolate evicted before it flushes loses at most that window, so the numbers are a floor. Rows older than 400 days are deleted 200 at a time, at most once an hour per isolate.

**Reading.** The console's Autonomy report (`specs/console.md`, "Autonomy") asks over a service binding to the gateway's named entrypoint `AutonomyReports` (`report(orgId, days)`, 1 to 90 days, today included), which has no URL; Accounts decides who may see which org's report. Nothing else reads the database.

## Registering the gateway

The gateway is an app with id `mcp`, first party, whose web client gets the token-exchange grant on registration. An operator registers it at `/operator/apps` like any app; `mcp` is a reserved id, and this first-party client is the only one that may hold it:

```json
{
  "manifestVersion": 1,
  "id": "mcp",
  "name": "Admetos MCP",
  "description": "One MCP address per organization.",
  "homepage": "https://mcp.admetos.org",
  "publisher": { "name": "Admetos", "url": "https://admetos.org", "firstParty": true },
  "auth": { "redirectUris": ["https://mcp.admetos.org/callback"], "scopes": ["openid"] }
}
```

Its client id and secret go to the Worker as `MCP_CLIENT_ID` and the `MCP_CLIENT_SECRET` secret.

## Interactive OAuth hosts

Hosts with a trusted callback can use [the SDK session](../../packages/sdk/README.md#interactive-oauth). Desktop agents with stdio can use a separately reviewed [Node host](../../integrations/mcp/README.md#desktop-oauth-over-stdio). Both pin the gateway base, including any mount, and the issuer independently. A server URL in a tool result cannot enroll a new client. This public registration is distinct from the gateway's confidential exchange credential.

| Stage | Accepted input and result |
| --- | --- |
| Discovery | The protected resource is the exact workspace URL including `/all` when selected. There must be one expected issuer. Both documents offer ES256. The authorization server offers S256 and the issuer response parameter. Its authorization, registration, token, key and revocation endpoints must match the reviewed origins and paths. |
| Registration | A host can reuse a public client ID or register with `token_endpoint_auth_method: none`, a single fixed redirect URI and required DPoP. Reject secret-bearing replies. Scope selection happens at sign-in. |
| Sign-in | Ask only for `openid` and explicit optional scopes. Bind a unique state, nonce, code challenge and key thumbprint to a single sign-in. Accept one matching callback with an issuer and code. Require the ID token and signed access token to identify the same person. Check the selected workspace, client, key, grant, audiences, validity, role and scope subset. |
| Session | Keep credentials in memory. Every request gets a new proof. A refresh can narrow authority. A change of subject, organization, role, membership version or grant ends the session. Any uncertain rotation is terminal. A denied request cannot cause an automatic re-login. |
| Shutdown | Close to new work, cancel in-flight requests and attempt to revoke the last refresh token, including a replacement already being issued. An interrupted process may lose that opportunity. The user can still revoke access in Accounts. |

A stdio process locally answers only protocol discovery and handles local framing, errors and cancellation. Version discovery advertises the installed adapter's protocol and supported methods. It exposes no workspace information. A direct HTTP `server/discover` still needs authorization. The first request that needs the gateway opens the browser. Eight concurrent frames share one pending connection. Neither stdio transport accepts one-time product credentials. See [decision 0132](../adr/0132-mcp-oauth-hosts.md).

## For apps

Follow the [product onboarding contract](mcp-product-guide.md). Register the exact URL, revision, scopes, principals and installed tool declarations. Verify a product-audience bearer, purpose and request binding, enforce live domain permissions and require a durable command guard for non-reads. Use the SDK and [conformance checks](../testing/mcp.md) before enabling any route.
