# 0062 One rate-limit contract across the products

Status: accepted (2026-12-08). Builds on ADR 0023 (rate limits at the gateway and the bus), which stays in force; this ADR extends its port and its refusal to every product an agent or a stranger can reach.

## Context

ADR 0023 limited the MCP gateway and the bus. Every product also answers callers that Admetos never sees: its own MCP endpoint, its OAuth routes (dynamic registration, token, device, revoke), webhooks and sign-in. An inventory on 2026-12-08 found a different answer in each product:

| Product | Store | What was unbounded or unclear |
|---|---|---|
| Operate | Convex table, fixed windows | Failing bearers on `/api/mcp` and failing grants on `/oauth/token`: every one a database lookup, no count. No body cap on OAuth or MCP. Registration refused with 429 but no `Retry-After`. |
| Podium | memory per node (since moved to its database, shared by every node) | Failing `Authorization` headers looked up without a count. Webhook signature failures without a count. 429 without `Retry-After`. |
| Scalar | Upstash, memory without it | Failing bearers on `/api/mcp` unbounded. Legacy `/api/oauth/token` unbounded. 429s without an exact `Retry-After`. No body caps on OAuth. |
| Symbolic | Workers rate-limit binding | Every caller without a principal shared one bucket, so one flood refused every stranger. |
| Swarms | Postgres in production | Failing API keys looked up without a count. |
| Pipes | Convex table | `/api/oauth/token` unlimited; MCP 429 without `Retry-After`. |
| stored.to | Upstash, none without it | Limits are a no-op when Upstash is not configured. |
| Accounts | D1 sliding window | `/oauth2/token` has no per-address limit. |
| Connections | none | `/mcp`, `/v1/execute` and the webhooks have no limiter. |

Three things are wrong with that. A client cannot learn one way to back off: some products say how long to wait, some do not, and the error names differ. Floods of failing credentials, the cheapest attack there is, cost a database read each and were counted nowhere. And a limit kept in an isolate's memory on a serverless platform is no limit, because the next request lands in another isolate.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **One refusal.** A request refused for rate is HTTP 429 with `Retry-After` in whole seconds, at least 1, and `Cache-Control: no-store`. The body is JSON naming the stable code `rate_limited` and the same wait as `retryAfter`: `{"error": "rate_limited", "retryAfter": n}`, or, where a product's `error` already carries a human message, `{"error": "<message>", "code": "rate_limited", "retryAfter": n}`. A JSON-RPC endpoint answers with error code -32029 and `data: {error: "rate_limited", retryAfter: n}`, the request's id or null. | One shape a client learns once. `Retry-After` is what HTTP clients and agent SDKs already read; the body repeats it for callers that only see JSON. |
| 2 | **The bus's refusal joins it.** `{error: "rate limited"}` becomes `{error: "rate_limited"}`; `retryAfter` is unchanged. | A code with a space is a message, not a code. |
| 3 | **A token bucket per principal and route class**, the port of ADR 0023 (`RateLimiter` in `@admetos/sdk/ratelimit`, GCRA). A principal is a person, an agent, an org or, for a caller with no verified identity, an address (IPv6 by its /64). A product with its own store may keep fixed windows in it, if its `Retry-After` is the honest time to the window's end. | One mental model; existing stores are not rewritten for the sake of it. |
| 4 | **Route classes**, with these defaults (a product may be stricter, never looser without an ADR): `unauthenticated` 30 a minute per address; `credential_failure` 60 failing credentials a minute per address; `oauth_register` 60 per 10 minutes per address; `oauth_token` 120 a minute per client or address; `sign_in` Accounts' existing guess limits; `call` and `api` per principal as each product has them; `webhook` 60 signature failures a minute per address; `expensive` (model calls, outbound fetches, exports) budgeted per org. Existing limits are kept: Operate's 60 a minute burst cap and daily budget, the gateway's and bus's classes. | Names make the limits comparable across products and in the audit trail. |
| 5 | **The failing-credential limit refuses only credentials that fail.** Every bearer, API key, client secret, refresh token or code that fails verification counts once under `credential_failure`, per address. Every credential is still looked up, and a valid one is always served, subject only to its own principal's limits. Past the limit a failing credential gets the 429 with `Retry-After` in place of its 401 or `invalid_grant`. A product may skip expensive work beyond the one indexed lookup once an address is spent, never the lookup itself. Where every legitimate caller arrives from a few addresses (the gateway trading tokens at Accounts, a webhook sender delivering for every customer), the failures count per client or per sender, never per address, and a valid grant or signed delivery is never refused. This holds however trustworthy the address is (the socket's, or vouched for by a proxy, such as Operate's `DEVICE_PROXY_SECRET` or Podium's `PODIUM_TRUST_PROXY`). | A trustworthy address is still a shared address: an office NAT, a university, a carrier-grade NAT, or a deployment behind a proxy it was not told to trust. Refusing every credential from a spent address lets one client looping on a revoked token lock every valid agent and person behind it out of the API, a denial of service anyone can cause by accident. The cost of serving valid credentials is one indexed hash lookup per request, which is bounded. Credentials are at least 128 random bits, so this limit bounds load and marks a flood; it is not what stops guessing. |
| 6 | **Body caps.** OAuth endpoints 16 KiB, API and MCP 1 MiB, webhooks 1 MiB, refused with 413 before the body is parsed (from `Content-Length` when present, by counting otherwise). `BODY_CAPS` in `@admetos/sdk/ratelimit` holds the numbers. | A form post is a few hundred bytes; a JSON-RPC call rarely passes a few kilobytes. Unbounded bodies are free memory for an attacker. |
| 7 | **Where the state lives.** Cloudflare Workers: a Durable Object per scope (`durableObjectLimiter`), or the Workers rate-limit binding where its fixed key space fits. Convex: a table, inside the mutation that does the work. Vercel or Node behind several instances: a shared store (Upstash, Postgres). Memory only for local runs and a single long-lived process, and said so in the product's docs. A product whose shared store is not configured in production fails its config check rather than silently not limiting. | A limit counted in one isolate of many is not a limit. |
| 8 | **Fail closed for unauthenticated and credential-failure classes, fail open for authenticated caps**, as ADR 0023 decisions 9 and 10. | Guessing paths must not open during an outage; verified callers must not be refused because a counter is slow. |
| 9 | **An audit line when a principal trips a limit repeatedly.** Three refusals of one key in ten minutes log one `ratelimit.tripped` line naming the class and the surface, then at most one per key per ten minutes. Never the address, the token or a person's id: the line says that something is flooding, not who. `TripTracker` in `@admetos/sdk/ratelimit` implements it. | One line per flood, not one per request, and nothing in it that the log should not hold. |
| 10 | **Conformance.** `rateLimitedResponseProblems(response)` in `@admetos/conformance` checks decision 1 offline, with no adapter. `rateLimitedResponse(seconds, {rpc})` in `@admetos/sdk/ratelimit` builds a response that passes it. | Each product proves its 429 in its own tests. |

## Alternatives and failure modes

- **Refuse every credential from a spent address before the lookup.** Failure mode: an address is shared, so one client looping on a revoked token (or anyone spoofing a forwarded address) locks out every valid caller behind it. Refused, even for trustworthy addresses: decision 5 refuses only credentials that fail. An earlier draft of this ADR refused trustworthy addresses before the lookup; it shipped briefly in Podium, Scalar's MCP route and Operate's proxied path and was taken out.
- **One shared limiter service every product calls.** Failure mode: a new dependency on every request of every product, and an outage that takes all of them down at once. Refused: each product keeps its limiter in its own store, behind one contract.
- **Lock an account after N failures.** Failure mode: a stranger locks out the account's owner. Refused for API keys and tokens; Accounts and Podium keep their sign-in lockouts, which are per account and short.
- **Count every failure in memory and accept the leak.** Failure mode: on serverless the count resets with every isolate and limits nothing. Refused by decision 7.

Known failure modes of the chosen option: a flood from many addresses is only bounded per address, so a botnet still costs a lookup per request until the platform's own protection (Cloudflare, Vercel's firewall) steps in. Fixed windows allow up to twice the limit across a window edge.

## Invariants, as tests

- `packages/sdk/test/ratelimit.test.ts`: `rateLimitedResponse` answers 429 with `Retry-After`, `no-store` and the body of decision 1, for HTTP and JSON-RPC; `retryAfterFromMs` never answers below 1; `TripTracker` reports once after three refusals in ten minutes and not again within ten minutes.
- `packages/conformance/test/ratelimit.test.ts`: a refusal from `rateLimitedResponse` passes; a 429 without `Retry-After`, with a wait in the body that disagrees with the header, with the wrong code, or cacheable, fails with a reason.
- `apps/events/test/events.test.ts`: the bus's refusal names `rate_limited`.
- Operate `tests/rate-limits.test.ts`, `tests/rate-limits-mcp.test.ts`: failing bearers on `/api/mcp` and failing grants on `/oauth/token` are counted per address and refused past 60 a minute with `Retry-After`; a valid key and a valid grant from an address that spent its budget, verified by the proxy secret or not, are served (`tests/oauth-token-route.test.ts`); oversized OAuth and MCP bodies are 413; registration's 429 carries `Retry-After`.
- Podium `apps/server/src/ratelimit.test.ts`, `security.test.ts` (SQLite and Postgres): a flood of failing credentials is cut off with `Retry-After` and `code: "rate_limited"`, and a valid token from that address is still served; sign-in refusals carry both. Podium counts every limit in its database (`rate_limits`, one upsert per counted request, pruned by the scheduler): two servers sharing one database reach the failing-credential limit together, and a window resets (`migrations.test.ts` covers the table's migration).
- Scalar `tests/rate-limit.test.ts`, `tests/mcp-check.test.ts`: the MCP failing-bearer gate, and a valid bearer from a spent address answered 200 on the real route; exact `Retry-After` on the OAuth routes, the legacy token route's limit, body caps.
- Scalar `tests/rate-limit-routes.test.ts`: failing AgentPhone keys and bad Clerk signatures from one address are refused past 60 a minute with the exact `Retry-After`, and a valid key or signed delivery from that address is served; x402's 429 carries the exact wait and the contract body.
- Accounts `apps/accounts/test/grant-limits.test.ts`: 120 failing grants for one client and grant type, from any addresses, are answered 400; the next is 429 with `Retry-After` and `no-store`; a valid grant for that client is still 200; a token request over 16 KiB is 413.
- Connections `apps/connections/test/ratelimit.test.ts`: failing tokens on `/v1/execute` and `/mcp` from one address are refused past 60 a minute (JSON-RPC on `/mcp`) and a valid token from that address is served; per-principal caps on `/mcp` (echoing the request id) and `/v1/execute`; failing webhook signatures are counted; an `/mcp` body over 1 MiB is 413.
- Messaging `apps/messaging/test/ratelimit.test.ts`: failing tokens on the REST routes and `/mcp` (JSON-RPC) and unsigned deliveries to `/v1/inbound` from one address are refused past 60 a minute, and a valid token or signed delivery from that address is served; the install callback is refused past 30 a minute per address before its state is read; a limiter that cannot answer refuses a failing request with 503.
- Pipes `tests/unit/rate-limits.test.ts`: failing grants at `/api/oauth/token` are refused per client past 60 a minute with `Retry-After`, and a valid grant for that client is served; failing bearers on `/api/mcp` are refused per address with the JSON-RPC body and a valid token from that address is served; a token over its own per-minute limit gets `Retry-After` and the contract body.
- Symbolic `packages/cloudflare-edge/src/adapters.test.ts`: two addresses without a principal do not share a bucket, and a signed-in caller from an address whose anonymous budget is spent is allowed.
- Swarms `tests/integration/credential-failure.test.ts`: failing API keys from one address are refused past 60 a minute with `Retry-After`; another address is not, and a valid key from the spent address is served.

## Security boundary

- A rate limit is load protection and a flood signal. It never replaces verification: every credential is still checked in full, and a refusal says nothing about whether a credential exists.
- No limit key, log line or audit row holds a raw token, a password or a person's id. Addresses are kept only as limiter keys, for the length of a window.
- A refusal is never cached by an intermediary (`no-store`), so a shared proxy cannot serve one caller's 429 to another.

## Solo account

Nothing to do. A person using one product with one agent never comes near a limit; if their agent loops, it is told how long to wait and the product keeps working for everyone else.

## Owner steps

1. Operate: set `DEVICE_PROXY_SECRET` on Convex and Vercel if it is not already set, so a caller claiming an address without coming through Operate's route counts in one shared bucket.
2. Podium: run behind a proxy you control with `PODIUM_TRUST_PROXY=true`, or the credential-failure limit counts the proxy's address.
3. Swarms: keep `RATE_LIMIT_BACKEND=postgres` in production (the config check already requires it).
4. Scalar: configure Upstash in production; without it Scalar counts per instance.
5. stored.to: configure Upstash in production. Its limits depend on it entirely: without it stored.to counts nothing.
6. Connections: deploy with the `RATE_LIMITER` Durable Object binding and its `v1` migration (`wrangler.toml`); without the binding it counts in each isolate's memory, which is no limit.
7. Deploy the events Worker; clients that matched the bus's old `"rate limited"` string must match `rate_limited`.
8. Messaging: deploy with the `RATE_LIMITER` Durable Object binding and its `v1` migration (`apps/messaging/wrangler.toml`); without it Messaging counts in each isolate's memory.

## Not yet

- Symbolic's and Swarms' 429 bodies keep their own envelopes (`{error: {code: "RATE_LIMITED"}}`) with a correct `Retry-After`; they move to decision 1 with their next API version.
- Per-org budgets for expensive work (model calls, outbound fetches, exports) exist in Operate (daily action budget), Swarms (paid execution rules) and Podium (metered usage) but not as one class across products.
- Scalar's bulk import refuses with 429 when a user has created too many records in a sliding window, without `Retry-After`: the wait depends on when the oldest record in the window was created, which the count does not read. It is a creation budget rather than a rate, and moves to the per-org budget class above.
- Connections' webhooks keep their 5 MiB body cap rather than 1 MiB, because GitHub's push payloads exceed 1 MiB; the signature is checked before the body is parsed.
- stored.to without Upstash is owner step 5, not a code change.
