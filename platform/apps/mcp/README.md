# Global MCP Worker

A workspace connects once at `https://mcp.admetos.org/<slug>`. The default address lists twelve tools for search, schema inspection, execution, context, approvals and undo. `/<slug>/all` adds eligible named tools in pages of up to 100. Both endpoints authorize against the same workspace and apply the same policy. An app needs a reviewed installation, an allowed route, a live grant and a valid listing before it can participate.

Start with the [system overview and decision map](../../docs/mcp.md), [wire contract](../../docs/specs/mcp-gateway.md) and [operator runbook](../../docs/runbooks/mcp.md). To connect an agent, use the [client packages](../../integrations/mcp/README.md). To build a product, follow the [onboarding guide](../../docs/specs/mcp-product-guide.md).

For [proof-bound OAuth](../../docs/specs/mcp-gateway.md#oauth-sender-proofs), `proofs.ts` verifies each presentation and reserves it once across replicas. Preserve `MCP_PROOFS` and the private `McpIssuer` service binding. Follow the [coordinated rollout](../../docs/runbooks/mcp.md#sender-proof-rollout).

## Where to make a change

| Concern | Source |
| --- | --- |
| Composition, startup checks, private destinations and origins | [index](src/index.ts), [deployment](src/deployment.ts), [routes](src/routes.ts) |
| Protected resource discovery, RPC, filtering, paging, dispatch | [gateway](src/gateway.ts), [shared wire functions](../../packages/sdk/src/mcp-wire.ts) |
| Agent guides and parameterless prompts | [Read-only resources](src/guidance.ts), [build from plugin skills](../../integrations/mcp/guides.mjs) |
| Exact authorized listings, coalescing and ranking | [catalog](src/catalog.ts), [search](src/search.ts) |
| Directory, scoped exchanges, product protocol | [accounts](src/accounts.ts), [downstream](src/downstream.ts) |
| Authorization source and permission editor | [Accounts](../accounts/src/mcp.ts), [editor](../accounts/src/mcp-permissions.ts), [permission contract](../../packages/contracts/src/mcp-access.ts) |
| Effects, source labels, policy and approvals | [policy](src/policy.ts), [taint](src/taint.ts), [Govern](src/govern.ts), [held requests](src/waitpoint.ts) |
| Dispatch reservation, reconciliation and undo | [operations](src/operations.ts), [journal](src/journal.ts), [product command claim](../../packages/sdk/src/mcp-commands.ts) |
| Events and workspace context | [bus](src/bus.ts), [graph](src/graph.ts), [brief](src/brief.ts), [fitness](src/fitness.ts) |
| Rate limits, usage and decision reporting | [limits](src/limits.ts), [autonomy](src/autonomy.ts), [decisions](src/decisions.ts) |

## Configuration

Use [wrangler.toml](wrangler.toml) as the binding inventory. Render the split deployment and fill in the client id and D1 ids before release. An incomplete enterprise configuration fails at startup or at its first required service operation. Development requires an explicit `MCP_PROFILE = "development"` on an isolated local stack with its own identities and data.

| Setting or binding | Enterprise requirement |
| --- | --- |
| `MCP_PROFILE` | `enterprise`. Omitting the variable also selects strict checks. |
| `PUBLIC_ORIGIN`, `ISSUER`, `EVENTS_URL`, `POLICY_URL` | Canonical HTTPS bases. Accounts, Accounts clients, products and issued tokens must agree on their identities. |
| `MCP_CLIENT_ID` and `MCP_CLIENT_SECRET` | Register the first-party gateway at Accounts. Store the secret with the Worker secret manager. The service credential for Govern comes from Accounts. `POLICY_SECRET` is prohibited in enterprise mode. |
| `MCP_ACCOUNTS`, `MCP_EVENTS` and `MCP_PRODUCT_*` | Private services. Use `MCP_ROUTES = "reviewed"` with the [bundled registry](definitions.json). An independent public service requires explicit review and `transport: "public"`. |
| `MCP_BROWSER_ORIGINS` | JSON list of exact HTTPS origins. Default `[]` permits server clients without an Origin header and denies direct browser origins. |
| `definitions.json` | The reviewed [metadata policy](../../docs/adr/0097-mcp-definitions.md) is compiled with the enterprise Worker. Include an entry for each enabled route and review provider-input exceptions individually. |
| `MCP_METADATA_CACHE` | `credential` reuses descriptions on repeated redemptions of the same key and unchanged claims and grants. `token` (also used if omitted) partitions by exact JWT. `off` disables reuse and coalescing across requests. Use a [versioned product list](../../docs/runbooks/mcp.md#choose-products-for-metadata-reuse) for an explicit ceiling. Key redemption, catalog checks and per-action decisions stay live. |
| `MCP_BATCH_DISCOVERY` | `on` to batch list grants in groups of up to six. Use `off` during incompatible upgrades. [`private-reads`](../../docs/runbooks/mcp.md#rolling-out-private-read-resolution) adds one-request access checks and signed listing grants for eligible private reads. |
| `MCP_DIRECTORY_ENCODING` | `json` by default. [`compact`](../../docs/runbooks/mcp.md#private-directory-rollout) negotiates smaller grant responses only on the private Accounts service. Compare transfer and tail latency separately. |
| `MCP_GROUP_GRANTS` | `separate` by default. [`private-reads`](../../docs/runbooks/mcp.md#rolling-out-private-grouped-read-grants) uses one private issuer request after all policy decisions. Each action keeps its own ticket, cost and product checks. |
| `RATE_LIMITER` and optional `RATE_LIMITS` | Durable counters. Override limits per organization with JSON such as `{"org_sample123":{"call":{"principal":90,"org":450}}}`. See [rate limits](../../docs/specs/mcp-gateway.md#rate-limits). |
| `HELD_CALLS`, `TAINT`, `JOURNAL`, `OPERATIONS` | Separate Durable Objects for held arguments, source labels, call history and operation claims. Preserve their migrations and namespaces. |
| `METERS` | D1 for autonomy and decision reporting. The `AutonomyReports` service entrypoint is for Accounts. Metering is observational. |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_TRACES_SAMPLER_ARG` | Optional restricted HTTPS trace collector, secret authentication headers and sampling fraction. Apply the organization's retention and redaction policies. |

## Work locally

Run from `platform` on Node 24 with the pinned pnpm. See [verification](../../docs/testing/mcp.md) for the complete checks and [evidence](../../docs/testing/mcp-evidence.md) for measured limits.

```sh
pnpm install --frozen-lockfile
pnpm --filter @admetos/mcp test
pnpm mcp:check
pnpm mcp:preflight --source
node apps/mcp/test/local/check.mjs
```

Unit tests use controlled clocks and service ports. End-to-end tests use the real Accounts and product handlers with local storage and controlled provider boundaries. The workerd check exercises durable state independently. A correct local run needs no production identity, model key or live product data.
