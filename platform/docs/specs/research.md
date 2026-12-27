# Research and the tool catalog

Why: ADR 0033. Types: `@admetos/contracts` `research.ts`. Service: `apps/research` (`research.admetos.org`).

## Global MCP

The [Research inventory](mcp-products.md#research) separates free reads from external operations. The word `read` in `research:read` does not make a paid search free. The [gateway](mcp-gateway.md) applies billing policy to external calls. Use a stable operation key and the declared spend ceiling. The product enforces its own limits, provider access and command claim. Catalog tools are for people only.

## Two ways in

| caller | token | how |
|---|---|---|
| an agent or person through the MCP gateway | research's app audience, exchanged by the gateway | tools `research_<name>`, listed by scope |
| a product's backend (its in-app agents) | `urn:admetos:research`, the product's machine token | the REST routes below, naming `agentId` |

Scopes: `research:read` (search, extract, entities, read a task), `research:run` (start a task), `catalog:call` (search, describe and call catalog tools). Research's manifest gives agents `research:read` and `research:run`; only products whose manifest asks for `catalog:call`, and whose installation granted it, reach the catalog.

## Routes

| route | scope | body or query | answer |
|---|---|---|---|
| `POST /v1/search` | `research:read` | `{objective, queries[1..5], mode? fast or advanced, maxResults? 1..20, agentId?, maxCostMicros?}` | `{result: {results: [{url, title?, publishedAt?, excerpts}]}, receipt}` |
| `POST /v1/extract` | `research:read` | `{urls[1..10], objective?, fullContent?, agentId?, maxCostMicros?}` | `{result: {results: [{url, title?, excerpts, content?}], failed}, receipt}` |
| `POST /v1/entities` | `research:read` | `{entityType: companies or people, objective, limit? 5..100, agentId?, maxCostMicros?}` | `{result: {entities: [{name, url?, description?}]}, receipt}` |
| `POST /v1/tasks` | `research:run` | `{input, processor? lite..ultra8x (default base), outputSchema?, agentId?, maxCostMicros?}` | 201 `ResearchTask`, `state: running` |
| `GET /v1/tasks/:id` | `research:read` | | `ResearchTask`; once completed, `output` and `basis` (`[{field, citations, reasoning?, confidence?}]`) |
| `GET /v1/catalog/search?q=&limit=` | `catalog:call` | | `{tools: [CatalogEntry & {callable, refusal?}]}`, free |
| `GET /v1/catalog/tools/:id` | `catalog:call` | | one entry |
| `POST /v1/catalog/call` | `catalog:call` | `{tool, arguments?, agentId?, maxCostMicros?}` | `{result: {tool, output}, receipt}` |
| `POST /mcp` | any research scope | JSON-RPC | the same operations as tools |
| `POST /v1/webhooks/parallel` | Standard Webhooks signature | | `{ok, finished}` |

Every result is untrusted web content. Every answer that cost something carries a `receipt` `{id rsr_…, at, kind, provider, providerRef, costMicros, resultHash, traceId}`, kept append-only without the content.

## Money

Integer micro-dollars at cost (`RESEARCH_PRICES`, overridable with the `RESEARCH_PRICES` var). A call holds its ceiling at billing (`meter` `research.<kind>[.<detail>]`, the agent named, the calling app in the description), runs, captures what it cost and releases the rest; a provider failure releases everything. Hold and capture keys derive from the receipt id. A task holds its processor's price for up to a day and captures it only when the run completes. The billed app is `research`, so an app budget on `research` caps research across every product. Billing's refusals come back unchanged: 402 with the x402 challenge, 403 `budget_exceeded`.

## Catalog rules

A tool is called only when its entry's kind is `routed`, `data` or `utility`, its scope is empty or `any_account`, its method is `GET` or `POST`, and it is not a slow job. Ids are lowercase slug segments joined by dots, never a path. Calls send `X-Treg-Route-Max-Cost` (the ceiling), `Idempotency-Key` (the receipt id) and `X-Treg-Meta` (org, app, agent, trace), never `X-Treg-End-User`.

## Events

`com.admetos.research.task.completed` and `.failed`, from the outbox, subject the task id, `data` `{taskId, app, agentId, processor, state, receiptId, costMicros}`, on the trace that started the task. Never the output.

## Errors

`{error, message}` with `invalid_request` 400, `unauthorized` 401, `forbidden` 403, `catalog_tool_not_allowed` 403, `catalog_tool_unknown` 404, `not_found` 404, `url_not_allowed` 400, `over_cost_ceiling` 400, `rate_limited` 429, `provider_failed` 502, `provider_unconfigured` 503, `billing_unavailable` 503.

## Limits

Per minute, per caller and per workspace: `lookup` 60 and 120, `run` 15 and 30, `catalog` 60 and 120, `read` 150 and 300; without a token 30 per address, the webhook 600 per address. Overrides per workspace with `RATE_LIMITS`.
