# 0058 Any AI connects once

Status: accepted (2026-12-08), amended the same day (decisions 9 to 11, after checking each client's documentation). Builds on ADR 0012 (the gateway), ADR 0025 (the policy plane) and ADR 0032 (annotations a gateway can trust).

## Context

The promise of the gateway is one address a person adds to whatever AI they use, signs in once at Accounts, and then reaches every installed product. ADR 0012 built that address against the MCP authorization specification and tested it with one generic OAuth client (MCPJam). Nothing showed that the clients people actually use connect: Claude (claude.ai, Desktop and mobile connectors), Claude Code, ChatGPT (connectors and apps, workspaces included), Grok, and browser clients such as the MCP Inspector. Each reads the specification a little differently and adds limits of its own.

An audit of the gateway and Accounts against what those clients need found:

| Requirement | Before | Now |
|---|---|---|
| A 401 whose `WWW-Authenticate` names protected resource metadata (RFC 9728), at the path form of the well-known URI | passed | passed |
| Authorization server metadata at both `/.well-known/oauth-authorization-server` and `/.well-known/openid-configuration` | passed | passed |
| Dynamic client registration (RFC 7591), unauthenticated and rate limited | passed | passed |
| PKCE S256 only, advertised | passed | passed |
| `resource` (RFC 8707) mapped to the gateway audience; the token's audience checked; a token for another org refused | passed | passed |
| `iss` on the authorization response (RFC 9207), and `authorization_response_iss_parameter_supported` advertised | passed | passed, now required by the ChatGPT profile |
| Refresh tokens under `offline_access` | passed | passed |
| Streamable HTTP, JSON answers, `initialize` echoing the version asked for | passed | passed |
| **`Origin` validated** (the transport's DNS-rebinding rule: 403 for an invalid origin) | missing | fixed |
| **CORS for browser clients** on the gateway (preflight, answers, `WWW-Authenticate` exposed) | missing | fixed |
| **CORS on Accounts' discovery, keys, registration, token and revocation** | missing | fixed |
| **A modern client's fallback**: a version the gateway does not speak answered with a 400 that is not the handshake-free revision's own error | answered as an ordinary request | fixed |
| **Tool names Claude and OpenAI accept** (`^[A-Za-z0-9_-]{1,64}$`) on `/<slug>/all` | one long federated name could fail the whole list | fixed |
| **`admetos_call` annotated as able to destroy** | annotated as a plain write | fixed |
| **Client ID metadata documents** | not built | built (decision 9) |
| The deprecated HTTP+SSE transport | not built | not built (below) |
| **A key for clients with no OAuth flow** | not built | built (ADR 0059) |

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **Each client is a profile** in the conformance kit (`CLIENT_PROFILES`): its redirect URI, whether it signs in through OAuth or is handed a token, whether it runs in a browser, the protocol version it asks for, and `source`, which says how much of it was confirmed from the client's own documentation. `checkMcpClient(profile, endpoint)` replays it. | One description of each client, used by the gateway's tests and by every product's, so a client's quirk is fixed once. Saying what is unconfirmed keeps a guess from passing as a fact. |
| 2 | **The gateway's matrix runs every profile against the real Accounts and the real gateway** (`e2e/test/mcp-clients.test.ts`): the 401, both metadata documents, registration with the client's own redirect URI, the code flow with PKCE and `resource` through the real consent page, the token's audience and org, then initialize, `tools/list` and one tool call. | The only proof that a client connects is the whole path, not each endpoint on its own. |
| 3 | **The profiles are conformance rules** (`CLIENT_PROFILE_RULES`, adapter `mcpEndpoint`), plus three rules on the tool list alone (`CLIENT_TOOL_RULES`: names, schemas, annotations) that run wherever `mcpTools` is supplied. Kit 0.7.0. | A product's own endpoint (Operate's `/api/mcp`) is checked the same way as the gateway; a product reached only through the gateway still has its tools held to what the clients accept, since the gateway lists them. |
| 4 | **CORS for any web origin, never with credentials**, on the gateway and on Accounts' discovery, keys, registration, token and revocation endpoints. Nothing that reads a cookie answers CORS. | Every one of these calls is authorized by a bearer token, a PKCE verifier or nothing at all, so a page gains nothing by calling from its own origin. An allowlist would lock out every browser client not on it. |
| 5 | **An invalid `Origin` is refused with 403** before the token is read: `null`, anything with a path, any scheme but http and https. No `Origin` (a server-side client) is unaffected. | The transport specification requires it, and an opaque origin is the one a sandboxed page or a local file presents. |
| 6 | **A version the gateway does not speak gets 400 with `-32600`**, naming the versions and `initialize`, never `-32022`. | A client of the handshake-free revision tries that first and falls back to `initialize` only on a 400 that is not one of its own errors. Answering `-32022` would tell it the gateway speaks the new revision. |
| 7 | **A federated tool whose name a client refuses is left off the list**, logged as `mcp.tool_name_unlisted`, and stays reachable through `admetos_search` and `admetos_call`. | Claude and ChatGPT reject the whole list over one bad name; leaving one tool off is better than every tool failing. |
| 8 | **`admetos_call` is annotated `destructiveHint: true`, `openWorldHint: true`.** | It can run any tool, so a client that asks before destructive calls must ask before it. The policy plane still decides what runs (ADR 0025); the annotation only tells the client to ask the person too. |

## Alternatives and failure modes

- **Test against the live clients only.** Failure mode: no test in CI, so a regression is found by a person whose connector stopped working. The live check stays an owner step, after the offline matrix passes.
- **A CORS allowlist of known client origins.** Failure mode: every new browser client, and every self-hosted inspector on another port, is locked out, for no security gain on bearer-only endpoints.
- **Client ID metadata documents later.** First deferred; reversed in decision 9. The failure mode that deferred them is why they are built as they are: Accounts fetches a URL the client names before anyone has signed in, so the fetch is the SSRF-guarded one (ADR 0028) with a deadline, a size cap and a cache, and the document's redirect URIs get the same trust as a registered client's: the person sees them on the consent page.
- **Serve the HTTP+SSE transport for older clients.** Failure mode: a second transport to secure and test for clients that have moved to Streamable HTTP. Not built; `GET` stays 405.
- **Protected resource metadata at the root well-known URI as well.** Failure mode: one origin holds one resource per workspace, so a root document could name only one of them. Clients find the per-workspace document from the 401, which every profile here does.
- **Drop a long name everywhere, including `admetos_search`.** Failure mode: a product's tool becomes unreachable because of its name. Hiding it from the list only keeps the list valid.

Known failure modes of the chosen option: a client whose real behaviour differs from its profile still fails live, and the matrix says so only once the profile is corrected; a client that cannot run OAuth (Grok) holds a key that lasts up to 90 days (ADR 0059).

Amendment, after reading each client's documentation:

| # | Decision | Reason |
|---|---|---|
| 9 | **Accounts reads client ID metadata documents** (`apps/accounts/src/cimd.ts`), advertised as `client_id_metadata_document_supported` in both discovery documents. A client id that is an https URL with a path is fetched through the guarded fetch (https only, every resolved address public, redirects refused), within 5 seconds and 5 KB, cached by ETag for the document's `max-age` (5 minutes to a day), then revalidated. The document must name itself (`client_id` equal to its URL) and may choose only a name and 1 to 10 redirect URIs; the client is public, PKCE only, holds `MCP_CLIENT_SCOPES` and reaches the gateway's audience alone, exactly as a registered one. A known client survives a document that cannot be read for a day after its last good read; a new one fails closed. | ChatGPT submissions name themselves this way (OpenAI's plugin authentication guide, and community reports), so deferring them would leave ChatGPT on a path its own documentation is moving away from. |
| 10 | **ChatGPT is three profiles.** `chatgpt` signs in on `https://chatgpt.com/connector_platform_oauth_redirect`, which ChatGPT uses only when the server advertises `authorization_response_iss_parameter_supported: true` and returns a matching `iss`, and refuses a server that advertises it and then omits or mismatches it (`authorizationResponseProblems`); `chatgpt-callback` signs in on `https://chatgpt.com/connector/oauth/{callback_id}`, which a server without issuer identification gets; `chatgpt-cimd` names itself by a metadata document. Claude's hosted callback and Claude Code's loopback are confirmed from Anthropic's connector documentation. | OpenAI's documentation makes the redirect depend on issuer identification; a matrix with one ChatGPT profile could not tell a server that gets the stable callback from one that does not. |
| 11 | **Grok is a pasted key**: xAI's remote MCP tool takes `server_url`, an optional `authorization` sent verbatim as the Authorization header, extra headers and `allowed_tools`, over Streamable HTTP or SSE. A 15-minute token is useless there, so ADR 0059 adds workspace-scoped MCP access keys, and the Grok profile pastes `Bearer <key>`. | Confirmed from xAI's documentation; without a key Grok cannot use the gateway at all. |

## Invariants, as tests

- `e2e/test/mcp-clients.test.ts`: each of the eight profiles connects, signs in, lists and calls with no problem reported; an OAuth profile consents once, gets a token whose audience is `urn:admetos:mcp`, whose org is the address's workspace, and a refresh token; ChatGPT also connects at `/<slug>/all`; a person with only a personal space connects at that space's address; a token for one workspace is refused at another's. `chatgpt-cimd` signs in by a metadata document Accounts reads once from a fake chatgpt.com host; `chatgpt` refuses a redirect whose `iss` was stripped; Grok connects with a key minted on the console page, and is refused once the key is revoked.
- `apps/accounts/test/cimd.test.ts`: metadata documents and issuer identification advertised in both discovery documents; a sign-in through a document's client, which chooses only a name and redirects; refused when the document names another client, asks for a secret, passes 5 KB (declared or streamed), resolves to a private address or redirects; revalidated with `If-None-Match` once stale.
- `apps/mcp/test/gateway.test.ts`, "any AI connects once": a preflight answers without a token and never allows credentials; a 401 and a 200 are readable from a browser; `null`, a path, `file:` and a non-URL origin are refused with 403 and nothing downstream is called; no `Origin` behaves as before; an unknown `MCP-Protocol-Version` gets 400 with `-32600`, not `-32022`, and each supported version still answers; every listed name fits `CLIENT_TOOL_NAME` and a dotted or overlong one is logged; `admetos_call` is destructive and open world.
- `apps/accounts/test/mcp.test.ts`, "MCP clients in a browser": preflights for discovery, keys, registration, token and revocation; a browser reads discovery and registers, never with credentials; the authorize page, sign-in, the session endpoint and the catalog answer no CORS; an invalid origin is refused.
- `packages/conformance/test/kit.test.ts`: `authorizationResponseProblems` accepts ChatGPT's stable callback only with a matching `iss`, and its per-connector callback without one; an authorization server without issuer identification fails `chatgpt` and without metadata documents fails `chatgpt-cimd`. The reference desk passes every client rule, and each flaw fails exactly its rules: a long tool name, a top-level `oneOf`, an unannotated write, no CORS (the browser profile only), no `resource_metadata` (every OAuth profile), the modern error (the modern profile only), an endpoint that speaks only the newest version (every profile that asks for an older one).
- Drive's and Cards' conformance tests pass the three tool-list rules unchanged.

## Security boundary

- CORS is never a credential. The gateway and Accounts allow any web origin and never `Access-Control-Allow-Credentials`; no endpoint that reads the Accounts session cookie answers CORS, so a page cannot act as the signed-in person.
- The `Origin` rule refuses opaque and non-web origins before any token is read or any app is called.
- Tokens: the gateway still accepts only `urn:admetos:mcp` tokens for the workspace in the address, and the inbound token still goes only to Accounts (ADR 0012). A dynamically registered client is still public, PKCE-only, and linked to the gateway's audience alone, whatever it asks for.
- Registration stays limited to 20 an hour per address. Annotations inform the client; they never widen what the policy plane lets run.

## Solo account

A person who has not started a company has a personal space with its own slug, and its address works exactly like a team's: they add `https://mcp.admetos.org/<their slug>` to their AI and sign in. The matrix tests it. Zero extra steps.

## Owner steps

1. Each profile's `source` now cites the client's documentation (Anthropic's connector authentication page, OpenAI's plugin authentication guide, xAI's remote MCP tools page). ChatGPT's use of metadata documents is from community reports: confirm it on a live connection.
2. Connect each client live, once, to a staging workspace's address: claude.ai (Settings, Connectors, add custom connector), Claude Code (`claude mcp add --transport http admetos https://mcp.admetos.org/<slug>`), ChatGPT (a custom connector, and in an Enterprise or Business workspace, one an admin publishes; each member still signs in as themselves), the MCP Inspector in a browser, and Grok's API with an access key from the console (`authorization: Bearer amk_...`). Sign in, list tools, run `admetos_search`.
3. Deploy Accounts with migration 0014 (`clientMetadataCache`, `mcpAccessKey`), then the gateway. Re-register the gateway's manifest on the operator page so its client holds the access-key grant (ADR 0059).

## Not yet

- The deprecated HTTP+SSE transport. Grok also speaks Streamable HTTP, which the gateway serves.
