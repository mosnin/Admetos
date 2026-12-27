# 0059 MCP access keys

Status: accepted (2026-12-08). Builds on ADR 0012 (the gateway), ADR 0058 (any AI connects once) and the membership versions of ADR 0042.

## Context

Some MCP clients cannot sign in. xAI's remote MCP tool takes a `server_url`, an optional `authorization` value sent verbatim as the Authorization header, extra headers and `allowed_tools`; nothing in it runs an OAuth flow. A gateway token lives 15 minutes, so a person who pastes one has a client that stops working before they finish setting it up. Grok cannot use the gateway at all without something that lasts.

A long-lived bearer is the most dangerous credential Admetos would hand out: it is pasted into another company's console, it works from anywhere, and nobody watches it. So the question is how to give one without making it a second way in.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **A person mints a key for one workspace**, on the console (`/mcp-keys`, linked from the account page as "Access keys"): a name, the workspace, an expiry of 7, 30, 60 or 90 days, and one choice of permissions: **Read** (the default: every read scope that costs nothing), **Read and write** (adds `context:write`, `drive:write`, `events:publish` and `messaging:send`) or **Custom** (the full list of gateway scopes, shown only then; never sign-in, refresh, profile, email or `org:admin`). Scopes paid from the wallet (`wallet:charge`, `cards:pay`, `research:read`, `research:run`, `catalog:call`) are in no preset: Custom only, never ticked in advance, marked "Spends money". At most 25 keys a person. | The narrowest thing that works for Grok: one workspace, chosen scopes, a fixed end. One choice instead of a wall of checkboxes, and nothing that spends money without being picked by name. |
| 2 | **Shown once, stored hashed.** The key is `amk_` and 40 random base62 characters; Accounts keeps its SHA-256 and its last four characters. It appears only in the body of the response to the form, never in a URL, a redirect or a log, with a Copy button beside it and beside the server URL. | A database read or a log never yields a usable key. |
| 3 | **The gateway trades the key on every request** at Accounts' token endpoint (`urn:admetos:params:oauth:grant-type:mcp-access-key`, the gateway's own first-party client only) for an ordinary gateway token: audience `urn:admetos:mcp`, `sub` the person, `client_id` `admetos-access-key`, `key` the key's id, the key's scopes, at most five minutes and never past the key. From there the request is any other gateway request: the catalog, the per-app exchange, the policy plane. | Products never see the key, and nothing past the gateway needs to know keys exist. No caching, so every use is checked now. |
| 4 | **Every trade is checked and audited.** A key is usable only if it is not revoked, not expired, the person is still a member of the workspace with a verified address, and the membership's version is the one the key was minted at. Every attempt with a key that exists writes `mcp_key.used` or `mcp_key.refused` (with the reason) in the workspace's audit log; minting and revoking write `mcp_key.created` and `mcp_key.revoked`. | Removal, a role or team change, and erasure each move the membership's version or end the membership, so each ends the key at once. A person whose footing changed mints a new key that matches it. |
| 5 | **A traded token stops with its key.** `resolveAuthority` checks the key again for a token whose client is `admetos-access-key`, so revoking a key stops a token already traded at its next catalog read or exchange, not when it expires. | Revocation means now. |
| 6 | **Revoke and delete on the console.** Each key is listed with its workspace, last four characters, number of permissions, expiry and last use, and "Live", "Expired" or "Revoked" as a word. A live key is revoked; a dead one is deleted from the list. | One place to see what has been handed out. |

## Alternatives and failure modes

- **A personal access token for every workspace.** Failure mode: one pasted string reaches everything the person can reach. Refused: a key is for one workspace, and a person who wants two mints two.
- **Let the key itself be the gateway's bearer downstream.** Failure mode: products would have to verify a second kind of credential, and a key leaked from a product's logs would work forever. Refused: the key is traded at the gateway and never travels further.
- **Cache the trade for the key's five minutes.** Failure mode: a revoked key keeps working for five minutes, and uses go unaudited. Refused for now: one extra call to Accounts per request is cheap at today's volume. If it is not, cache the trade for at most a minute and keep decision 5.
- **OAuth's client credentials for a client per person.** Failure mode: the person manages a client id and a secret, and Grok sends only one header. Refused.

Known failure modes of the chosen option: a key pasted somewhere careless works until it expires or is revoked, for whatever it was given; the console names last use so a person can see that. The trade costs one call to Accounts per request.

## Invariants, as tests

- `apps/accounts/test/access-keys.test.ts`: a key is shown once, stored only as a hash and its last four characters, and listed without itself; traded for a gateway token for that person and workspace, with the key's scopes, at most five minutes, which the catalog and the per-app exchange accept; every use audited and `lastUsedAt` set; traded only by the gateway's own client; revoked, it stops at once, a token already traded included, and the refusal is audited in its workspace; someone else cannot revoke it; it stops when the membership ends, when the membership's version moves, and when it expires; no permission, a person scope, `org:admin`, more than 90 days, an empty name and another's workspace are refused; a person with only a personal space mints one with the form's defaults (Read); no preset holds a scope that spends money, each such scope is marked and never ticked, and Read and write adds exactly the four write scopes; the key and the server URL have Copy buttons; a cross-site form is refused.
- `apps/mcp/test/gateway.test.ts`, "MCP access keys": the key is traded on every request and reaches Accounts' token endpoint and nothing else; a refused key is a 401 like any bad token; a bearer that is not exactly a key's shape is never traded.
- `e2e/test/mcp-clients.test.ts`: the Grok profile connects with a key minted on the real console page, pasted as `authorization: Bearer <key>`, and is refused once the key is revoked.
- `packages/contracts/test/contracts.test.ts`: the key's shape, and that a key may hold no person scope.

## Security boundary

- Only the gateway's first-party, confidential client may trade a key. A key is useless anywhere else: no product accepts it, and Accounts' other grants ignore it.
- A key never widens anything: the traded token is a person's gateway token, so the catalog, the installation's scopes, the app's own checks and the policy plane apply as for a signed-in client.
- The key's scopes are the person's choice within the gateway's scopes; `org:admin` and every person scope are refused at minting.

## Solo account

A person with only a personal space opens Access keys, names the key and creates it: the workspace select holds their personal space, already chosen, and Read is already chosen. They paste the key and `https://mcp.admetos.org/<their slug>` into Grok. Zero extra steps.

## Owner steps

1. Apply migration 0014 to Accounts' database before deploying Accounts.
2. Re-register the gateway's manifest on the operator page, so its client holds the access-key grant beside token exchange. Until then the gateway's trades are refused and keys answer 401.
3. Deploy the gateway after Accounts.
4. Mint a key on staging, paste it into Grok's remote MCP tool with the workspace's address, and run `admetos_search`; revoke it and confirm the next call is refused.

## Not yet

- Expiry warnings by email before a key ends.
- A workspace admin's view of every key minted in the workspace (the audit log shows each use today).
