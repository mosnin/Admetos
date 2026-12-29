# Global MCP for Admetos

One workspace address connects an AI host to the products installed there. Accounts decides who is asking and which tools may be offered. Govern reviews what the caller wants to do. Each product checks the actual record, connection or balance it owns. A product can always refuse.

**Release status, 29 December 2026.** This is an implementation and local verification package. It requires databases, production service identities, reviewed installations, policy configuration and a controlled rollout. The domains in this guide describe the intended deployment. The [operator runbook](runbooks/mcp.md) lists the work that establishes readiness.

| I need to… | Start here |
| --- | --- |
| Try discovery without a tenant or credentials | [Offline practice server](../integrations/mcp/practice/README.md) and [its dedicated agent skill](../integrations/mcp/practice/SKILL.md) |
| Connect ChatGPT, Claude, Grok, Cursor, Gemini or another host | [Offline builder](../integrations/mcp/README.md#build-an-offline-toolkit) and [client packages](../integrations/mcp/README.md) |
| Include local skills for independently maintained products | [Owner export](../packages/conformance/README.md#prepare-a-private-client-guide) and [private client packages](../integrations/mcp/README.md#private-product-guides) |
| Pick the permissions a host receives at sign-in | [Choose OAuth permissions](specs/mcp-permissions.md#choose-oauth-permissions) |
| Use only guarded personal reads with tickets | [Dedicated host packages](../integrations/mcp/README.md#personal-ticket-clients), [four-tool menu](specs/mcp-permissions.md#use-a-guarded-personal-connection) and [deployment guide](runbooks/mcp.md#guarded-menu-rollout) |
| Connect a desktop agent without a personal key | [Standard OAuth](../integrations/mcp/README.md#desktop-oauth-over-stdio) and [personal tickets](../integrations/mcp/README.md#guarded-desktop-oauth) |
| Let a team, person, client, key or agent use only selected tools | [Set permission limits in Accounts](specs/mcp-permissions.md) |
| Cap a price, restrict a destination or allow exact choices | [Limit change inputs](specs/mcp-permissions.md#limit-change-inputs) and [require independent approvals](specs/mcp-permissions.md#independent-approvals) |
| Test the policy and approval service | [Disposable owner profile](testing/mcp-policy-service.md) |
| Check if a group of reads fits its remaining tickets | [User guide](specs/mcp-permissions.md#check-remaining-read-tickets) and [host API](../packages/sdk/README.md#check-read-tickets) |
| Make two or three tickets usable only together | [Owner choices](specs/mcp-permissions.md#require-all-tickets-in-one-request) and [safe rollout](runbooks/mcp.md#required-ticket-group-rollout) |
| Run a larger ticketed plan | [Check the limits](specs/mcp-permissions.md#review-several-ticketed-groups) and [review a plan](../packages/sdk/README.md#review-a-ticketed-plan) |
| Inspect seven to twelve tickets in a single request | [Protocol](specs/mcp-gateway.md#one-ticket-decision), [SDK example](../packages/sdk/README.md#check-a-whole-ticket-plan) and [rollout](runbooks/mcp.md#ticket-plan-rollout) |
| Verify every declared tool against a local role | [Invocation tests](testing/mcp-evidence.md#application-calls-by-role) and [tool inventory](specs/mcp-products.md) |
| Check which tools a saved connection can reach | [Check current access](specs/mcp-permissions.md#check-current-access) |
| Stop new access without losing saved choices | [Pause or limit access](specs/mcp-permissions.md#pause-or-limit-access) |
| End one OAuth authorization across devices | [Disconnect a client](specs/mcp-permissions.md#disconnect-an-oauth-client) |
| Compare two full settings or require that a change only reduces access | [Review a change across all pages](specs/mcp-permissions.md#compare-two-saved-revisions) |
| Verify exactly which settings were saved | [Download and check a private revision receipt](specs/mcp-permissions.md#verify-a-saved-revision) |
| Restrict a key to a file, query or other fixed selector | [Review exact arguments](specs/mcp-permissions.md#restrict-the-read-arguments) and [verify privately](specs/mcp-permissions.md#check-one-receipt) |
| Authorize one exact read per tool in an OAuth host | [Review a task](specs/mcp-permissions.md#choose-one-time-oauth-reads), [verify the receipt](../packages/conformance/README.md#verify-a-one-time-oauth-task), [test it](testing/mcp-evidence.md#one-time-oauth-tickets) |
| Give one connection a few specific reads | [Choose on first OAuth sign-in](specs/mcp-permissions.md#choose-specific-reads-at-sign-in), [preview a list](specs/mcp-permissions.md#prepare-a-read-list) or [create a fixed read key](specs/mcp-permissions.md#create-a-fixed-read-key) |
| Find out what can be used today | [Generated product inventory](specs/mcp-products.md) and [twelve built-in tools](specs/mcp-gateway.md#tools) |
| Inspect search results in a supported chat host | [Optional search view](specs/mcp-gateway.md#optional-search-view) |
| Select product-specific instructions and verify the files | [Eight product guides](../integrations/mcp/README.md#product-guides) and [host approval](specs/mcp-gateway.md#approved-product-guides) |
| Compare evidence across two applications | [Six workflows](specs/mcp-workflows.md), [agent instructions](../integrations/mcp/skills/admetos-workflows/SKILL.md) and [SDK checks](../packages/sdk/README.md#check-a-reviewed-workflow) |
| Pin only the skills chosen for a local host | [Inspect, install and verify](../integrations/mcp/README.md#verify-a-skill-selection) |
| Load a verified skill on a compatible host | [Skills over MCP](specs/mcp-gateway.md#skills-over-mcp) |
| Read a guide from a host without a plugin | [MCP resources and prompts](specs/mcp-gateway.md#agent-guides-and-prompts) |
| Operate the system as an agent | [Setup](../integrations/mcp/skills/admetos-setup/SKILL.md), [discover](../integrations/mcp/skills/admetos-discover/SKILL.md), [context](../integrations/mcp/skills/admetos-context/SKILL.md), [operate](../integrations/mcp/skills/admetos-operate/SKILL.md), [change](../integrations/mcp/skills/admetos-change/SKILL.md), [recover](../integrations/mcp/skills/admetos-recover/SKILL.md) |
| Add a Python product read | [ASGI guide](../integrations/mcp/python/README.md) and [typed example](../integrations/mcp/python/examples/notes.py) |
| Add a private Worker with D1 | [Generate, test and review a ticketed read](specs/mcp-worker-starter.md) |
| Add an app or change its authority | [Product guide](specs/mcp-product-guide.md), [engineering skill](../integrations/mcp/engineering/admetos-onboard/SKILL.md) and [manifest contract](specs/app-manifest.md) |
| Review several private services against one base | [Composition guide](specs/mcp-service-composition.md) and [finite checks](testing/mcp-evidence.md#private-service-composition) |
| Include private D1 services in the target | [Target preparation](runbooks/mcp-record-targets.md) and [activation checks](testing/mcp-evidence.md#record-service-targets) |
| Inspect a protocol detail or a design choice | [Wire contract](specs/mcp-gateway.md) and [decision map](#decision-map) |
| Measure a specific release | [Canary report and operator targets](runbooks/mcp-health.md) |
| Verify, roll out or contain an incident | [Test guide](testing/mcp.md), [evidence and limits](testing/mcp-evidence.md), [release skill](../integrations/mcp/engineering/admetos-mcp-release/SKILL.md) and [runbook](runbooks/mcp.md) |

## A first session

For an offline rehearsal with Node.js, run `pnpm mcp:practice --out /tmp/admetos-practice` from `platform`. Try `node /tmp/admetos-practice/admetos-practice.mjs --role member --reads --summary`, then connect the [practice server](../integrations/mcp/practice/README.md) through stdio. It contains the reviewed sample definitions. It cannot reach a workspace or run a product operation. The live names below are separate.

Use `https://mcp.admetos.org/<workspace-slug>` or the exact resource URL the operator supplied. Confirm the issuer and workspace before connecting. The default address exposes twelve tools. [Governed agents](specs/mcp-gateway.md#gateway-behavior) and [guarded personal connections](specs/mcp-gateway.md#guarded-personal-ticket-menu) each have a smaller menu. A standard host that requires individually named tools can use `/<workspace-slug>/all` on the same base and follow every `nextCursor`. Both addresses apply the same permissions.

A useful first test is a Drive lookup. On a new connection, [choose specific reads](specs/mcp-permissions.md#choose-specific-reads-at-sign-in), select `drive_list_files` and verify `drive:read`, the UTC deadline and refresh choice. For an existing connection, restrict the client to `drive:read` and `list_files` in Accounts and leave graph access off. After signing in, make these tool calls through the host. Each line is a name with its arguments, in order.

```json
[
  {"name":"admetos_search","arguments":{"app":"drive","query":"list files","effect":"read"}},
  {"name":"admetos_describe","arguments":{"name":"drive_list_files"}},
  {"name":"admetos_read","arguments":{"name":"drive_list_files","arguments":{}}}
]
```

Only run the last call when a user asked to see files and the returned schema allows those arguments. A call can read private data. If a result says a product was unavailable, do not conclude that the workspace has no such records.

A read-only host can expose just `admetos_search`, `admetos_describe` and `admetos_read`. For compact independent comparisons, a host can additionally allow [`admetos_read_group`](specs/mcp-gateway.md#run-a-guarded-read-group). Also restrict its actual grant in Accounts. A host filter controls what the assistant is offered. A grant controls what its bearer can do. For multiple independent reads the [SDK client](../packages/sdk/README.md#independent-product-reads) keeps each result separate. If a read is refused, stop. Never retry through a more powerful tool.

When comparing a few tools, use `{"query":"file","app":"drive","includeSchemas":true}` with `admetos_search`. The [short-list option](specs/mcp-gateway.md#inspect-the-best-matches) can save three separate description requests.

For hosts that manage their own signing key, Accounts and the gateway also support [DPoP](specs/mcp-gateway.md#oauth-sender-proofs). Check client compatibility before [requiring proof on every public OAuth connection](specs/mcp-permissions.md#require-oauth-sender-proofs). Use the [interactive SDK](../packages/sdk/README.md#interactive-oauth) for a custom OAuth host or build the [standalone desktop adapter](../integrations/mcp/README.md#desktop-oauth-over-stdio) for a trusted agent with stdio. Both keep tokens in process memory and require a new authorization after restart. The [signer example](../packages/sdk/README.md#proof-bound-oauth) covers hosts with existing OAuth handling.

When the best match may be in another group of apps, send `{"query":"list files","effect":"read","rankWindows":3}`. [Ranked search](specs/mcp-gateway.md#compare-the-best-hits-in-one-call) returns only the leading tools and says how much of the catalog it covered.

## Request path

```mermaid
flowchart LR
    H[AI host or SDK] -->|OAuth with PKCE| A[Accounts]
    H -->|workspace URL| G[Global MCP Worker]
    G -->|proof reservation| Q[(Replay store)]
    G -->|private directory and bound exchange| A
    A -->|membership, installations and limits| D[(Accounts D1)]
    G -->|decision and approval| P[Govern]
    G -->|read-only graph grant| E[Events]
    G -->|per-app JWT via service binding| S[Product Worker]
    G -->|reviewed HTTPS route| X[External product]
    G --> B[(Rate limits, taint, holds, operations and journal)]
    G --> M[(Autonomy meters)]
    S -->|current ACL and command claim| R[(Product data)]
    S -->|product-owned connection| V[External provider]
```

1. **Authenticate.** The gateway verifies the exact issuer, type, audience, expiry and workspace. A host without OAuth can exchange an individually revocable MCP access key through Accounts. Browser access requires an explicitly admitted origin in enterprise mode.
2. **Find the tool.** A core list fetches no product data. A directory lookup sees current installations and subject limits. By default a broad search visits one bounded window. A ranked comparison can visit up to three. An app filter or a direct name selects one app. The gateway checks the exact route and intersects live listings with the reviewed declarations. It never forwards the original gateway credential.
3. **Decide.** Use the effective effect, sensitive areas, cost, principal, source labels and target to consult Govern. A held action waits for a separate decision. Status checks cannot cast votes. In enterprise mode, execution is explicit.
4. **Delegate.** Accounts rechecks the live subject and installation. A list grant pins [the selected names](specs/mcp-gateway.md#signed-product-list-selection) and cannot call a tool. An action grant covers one product, destination, tool, effect, parameter digest and receipt. Every action uses a new exchange. List misses in the same wave can share one exchange while retaining separate signed product tokens.
5. **Execute.** Record an intent key for each mutation. The gateway reserves it before dispatch. The product checks the request binding, actual data permissions and its independent claim for that operation. Business writes remain inside the owning service.
6. **Recover.** Record the outcome without logging payloads or credentials. Follow a held handle with `admetos_approval`. Check a lost write with `admetos_describe` and its original key. Use `checkProduct: true` to [compare the command records](adr/0086-mcp-reconciliation.md#interpretation). A submitted operation needs reconciliation. Undo is possible only for a journaled inverse that still passes live checks.

## What is connected

Eight product Workers in this checkout declare **125 tools**. This is an inventory across grants. An individual caller will usually see far fewer. The [generated table](specs/mcp-products.md) records exact names, scopes, effects and eligible principals. The [integration test](../e2e/test/mcp-products.test.ts) loads the reviewed service routes and sends signed requests into the app handlers.

| Service | MCP surface and boundary |
| --- | --- |
| Billing | Two aggregate reads for owners and admins with `billing:summary`. Wallet balance and workspace budget totals only. |
| Candor | Evidence, reviews and associated actions. The product owns access to the underlying records and attachments. |
| Cards | Card grants and payment workflows. Issued credentials require explicit host acceptance and dedicated handling. |
| Collab | Room discussions and the caller's thread notifications. Live room or Drive file access controls each read. No realtime token, room creation, custom notification or document dump. |
| Connections | Provider tools depend on a live link, tool grant and usable schema. An unknown provider parameter cannot become an ambient passthrough. |
| Drive | File operations within the caller's actual file and sharing permissions. |
| Messaging | Consent-aware messaging. Inbox operations have effects. Peeking at messages and consuming messages are separate actions. |
| Research | Research and web tools. A request with spend is an external effect with an explicit cost limit. |

The remaining Workers have different roles. **Accounts** issues tokens and hosts administration. **Events** supplies the shared graph and activity. **Web** hosts the dashboard and agent clients. **Edge** routes traffic. **MCP** coordinates the above. Giving an agent access to the gateway does not expose arbitrary admin, deployment, database or identity APIs. Govern is a separately operated authority.

The [ecosystem map and offline rehearsal](specs/mcp-ecosystem.md) identify who owns the next integration. The [product map](product-map.md) and [site catalog](../../content/products.json) also name products whose application servers are maintained elsewhere. A marketing page, agent integration, repository reference or event card is insufficient to assert live tool support. Examples include Company OS, Stored, Operate, Cadre and Scalar. Treat a separate deployment as pending until the owner supplies a reviewed manifest, working service, route, installation, authorization tests and release evidence. Apply the [same admission procedure](specs/mcp-product-guide.md) to every such product. The SDK Notes example demonstrates a separately hosted app without editing gateway code.

Run the [mixed workspace gate](testing/mcp-workspace.md) with one through twelve independent handlers and all eight installed products. It checks the owner, member and agent separately and tests withdrawal inside a product query.

## Decision map

| Decisions | Question | Implementation and evidence |
| --- | --- | --- |
| [D01–D05](adr/0079-global-mcp.md) | Where is the trust boundary and which transport is used? | [Deployment](../apps/mcp/src/deployment.ts), [routes](../apps/mcp/src/routes.ts), [wire adapter](../packages/sdk/src/mcp-wire.ts), [client matrix](../e2e/test/mcp-clients.test.ts) |
| [D06–D10](adr/0079-global-mcp.md) | How does discovery scale across services and hosts? | [Gateway](../apps/mcp/src/gateway.ts), [ranking](../apps/mcp/src/search.ts), [bounded pages](../apps/mcp/test/directory.test.ts), [client generator](../integrations/mcp/build.mjs) |
| [D11–D16](adr/0080-mcp-authority.md) | Which tools can this connection reach right now? | [Permission algebra](../packages/contracts/src/mcp-access.ts), [issuer](../apps/accounts/src/mcp.ts), [editor](../apps/accounts/src/mcp-permissions.ts), [exhaustive cases](../packages/contracts/test/mcp-access.test.ts) |
| [D17–D20](adr/0080-mcp-authority.md) | What can cross a service boundary? | [Product checks](../packages/sdk/src/mcp-authorization.ts), [approval and output handling](../apps/mcp/src/gateway.ts), [decision grid](../apps/mcp/test/decision-grid.test.ts) |
| [D21–D26](adr/0081-mcp-execution.md) | What if the same action arrives twice, is held, or loses its response? | [Operations](../apps/mcp/src/operations.ts), [product claims](../packages/sdk/src/mcp-commands.ts), [undo](../apps/mcp/test/undo.test.ts), [TLA+ model](../specs/tla/McpOperation.tla) |
| [D27–D29](adr/0081-mcp-execution.md) | How are new capabilities tested? | [Product SDK](../packages/sdk/src/mcp.ts), [reviewer](../packages/conformance/src/mcp-review.ts), [rendered listings](../e2e/test/mcp-listings.test.ts) |
| [D30–D36](adr/0082-mcp-federation.md) | What can be grouped, cached or added without weakening isolation? | [Discovery exchange](../apps/mcp/src/accounts.ts), [schema loading](../apps/connections/src/mcp-schemas.ts), [Billing](../apps/billing/src/mcp.ts), [Collab](../apps/collab/src/mcp.ts), [field measurements](testing/mcp-evidence.md) |
| [D37–D41](adr/0083-mcp-adoption.md) | How can existing services join without changing tool identity or guessing grants? | [Names](../packages/contracts/src/mcp.ts), [owner worksheet](../packages/conformance/src/mcp-adoption.ts), [route checks](../apps/mcp/test/routes.test.ts), [combined rehearsal](../e2e/test/mcp-rehearsal.test.ts) |
| [D42–D48](adr/0084-mcp-directory.md) | How do we rank across windows and check distributed behavior? | [Storage](../apps/accounts/migrations/0020_mcp_directory.sql), [search client](../packages/sdk/src/mcp-client.ts), [cross-window tests](../apps/mcp/test/directory.test.ts), [Worker stack](../e2e/test/mcp-workers.test.ts) |
| [D49–D52](adr/0085-mcp-expiry.md) | How does access end across a workspace, team, person and connection? | [Rules](../packages/contracts/src/mcp-access.ts), [editor](../apps/accounts/src/mcp-permissions.ts), [deadline tests](../apps/accounts/test/mcp.test.ts), [Events](../apps/events/src/app.ts) |
| [D53–D57](adr/0086-mcp-reconciliation.md) | What can we establish after a lost reply? | [Decision table](../packages/contracts/src/mcp-reconciliation.ts), [strict status grants](../packages/sdk/src/mcp-authorization.ts), [product tests](../e2e/test/mcp-products.test.ts) |
| [D58–D61](adr/0087-mcp-key-metadata.md) | Which descriptions can be reused across access-key redemptions? | [Partitions](../apps/mcp/src/catalog.ts), [configuration](../apps/mcp/wrangler.toml), [tests](../apps/mcp/test/catalog.test.ts) |
| [D62–D65](adr/0088-mcp-connections.md) | How can a member find the right connection and an admin plan a change? | [Connection editor](../apps/accounts/src/mcp-connections.ts) and [enrollment guide](specs/mcp-permissions.md) |
| [D66–D69](adr/0089-mcp-identities.md) | How much issuer work is necessary on each request? | [Current identities](../apps/accounts/src/mcp-identity.ts), [exchange](../apps/accounts/src/mcp.ts) and [workload](../e2e/test/mcp-load.test.ts) |
| [D70–D74](adr/0090-mcp-teams.md) | How do overlapping teams affect permissions and cost? | [Compiler](../packages/contracts/src/mcp-access.ts), [storage](../apps/accounts/src/mcp-boundaries.ts) and [measurements](testing/mcp-evidence.md#team-permission-cost) |
| [D75–D78](adr/0091-mcp-worksheets.md) | How can owners review a product privately and resume a draft? | [Schema](../schemas/mcp-plan.schema.json), [review](../integrations/mcp/console/review.mjs) and [tests](../packages/conformance/test/mcp-adoption.test.ts) |
| [D79–D83](adr/0092-mcp-product-discovery.md) | How does an owner test the product handler with real discovery grants in CI? | [Runner](../packages/conformance/src/mcp-discovery.ts), [shared transport](../packages/sdk/src/mcp-downstream.ts) and [matrix](../e2e/test/mcp-discovery.test.ts) |
| [D84–D87](adr/0093-mcp-links.md) | Which provider account can a principal discover and use? | [Queries](../apps/connections/src/store.ts), [authorization](../packages/contracts/src/connections.ts) and [comparison](../apps/connections/test/mcp-visibility.test.ts) |
| [D88–D91](adr/0094-mcp-discovery-memory.md) | How much product metadata can be under construction at once? | [Load accounting](../apps/mcp/src/catalog.ts), [body measurement](../packages/sdk/src/mcp-wire.ts) and [schema reuse](../packages/sdk/src/mcp.ts) |
| [D92–D95](adr/0095-mcp-portability.md) | Which connection records belong in a person's account download? | [Data rights](../apps/accounts/src/rights.ts) and [privacy tests](../apps/accounts/test/rights.test.ts) |
| [D96–D98](adr/0096-mcp-listing-record.md) | How do we detect a schema change shared by a product and its tests? | [Discovery record](../integrations/mcp/discovery.lock.json), [CI check](../e2e/test/mcp-discovery.test.ts) and [update guide](specs/mcp-product-guide.md#review-changes-to-a-built-in-product) |
| [D99–D103](adr/0097-mcp-definitions.md) | What stops a product from replacing a reviewed description or schema? | [Operator policy](../apps/mcp/definitions.json), [runtime checks](../apps/mcp/src/definitions.ts) and [release diff](../packages/conformance/src/mcp-review.ts) |
| [D104–D107](adr/0098-mcp-search-details.md) | Can an agent inspect several matches without a round trip for each one? | [Wire limits](../packages/contracts/src/mcp.ts), [field projection](../apps/mcp/src/tool-details.ts) and [SDK](../packages/sdk/src/mcp-client.ts) |
| [D108–D111](adr/0099-mcp-registration-read.md) | How does Accounts pair a review with the right registered client? | [Directory query](../apps/accounts/src/mcp-directory.ts) and [scale tests](../apps/accounts/test/mcp-scale.test.ts) |
| [D112–D117](adr/0100-mcp-client-admission.md) | Can administrators require the exact reviewed OAuth registration? | [Client rules](../apps/accounts/src/mcp-clients.ts), [issuer checks](../apps/accounts/src/mcp-registration.ts) and [verification](testing/mcp-evidence.md#independent-client-admission-check) |
| [D118–D121](adr/0101-mcp-request-access.md) | How can a product avoid repeated lookups while rechecking each tool? | [Implementation](../packages/sdk/src/mcp.ts), [SDK tests](../packages/sdk/test/mcp.test.ts) and [signed comparison](../e2e/test/mcp-access-load.test.ts) |
| [D122–D125](adr/0102-mcp-pilot.md) | How can an owner review a first release without granting the whole product? | [Pilot preparation](../packages/conformance/src/mcp-adoption.ts), [CLI tests](../packages/conformance/test/mcp-adoption.test.ts) and [operator checks](../integrations/mcp/test/console.test.mjs) |
| [D126–D130](adr/0103-mcp-telemetry.md) | How can we check service health without copying customer records? | [Projection](../apps/mcp/src/telemetry.ts) and [health report](../integrations/mcp/health/aggregate.mjs) |
| [D131–D135](adr/0104-mcp-reads.md) | How can a host read across apps without exposing the action dispatcher? | [Gateway](../apps/mcp/src/gateway.ts), [SDK](../packages/sdk/src/mcp-reads.ts) and [tests](../apps/mcp/test/guarded-reads.test.ts) |
| [D136–D140](adr/0105-mcp-registry.md) | Who can activate a product and choose how the gateway reaches it? | [Contract](../packages/contracts/src/mcp-definitions.ts), [staging command](../packages/conformance/src/mcp-stage.ts) and [runtime](../apps/mcp/src/routes.ts) |
| [D141–D145](adr/0106-mcp-key-selection.md) | How can someone issue one restricted key without changing every linked client? | [Key creation](../apps/accounts/src/access-keys.ts) and [migration](../apps/accounts/migrations/0023_mcp_key_selection.sql) |
| [D146–D149](adr/0107-mcp-sparse.md) | How can a key or agent skip installations it cannot reach? | [SQL and live evaluation](../apps/accounts/src/mcp-directory.ts), [measurements](testing/mcp-evidence.md#sparse-authorization) |
| [D150–D153](adr/0108-mcp-key-activity.md) | How do concurrent uses keep the audit and key activity consistent? | [Issuer](../apps/accounts/src/mcp-identity.ts) and [compiled test](../e2e/test/mcp-load.test.ts) |
| [D154–D158](adr/0109-mcp-read-list.md) | How can someone prepare a minimal list across applications? | [Read list](specs/mcp-permissions.md#prepare-a-read-list) and [contract](../packages/contracts/src/mcp-read-list.ts) |
| [D159–D162](adr/0110-mcp-runtime.md) | When can a warm gateway be reused? | [Deployment](../apps/mcp/src/deployment.ts) and [binding tests](../apps/mcp/test/deployment.test.ts) |
| [D163–D167](adr/0111-mcp-authority-snapshot.md) | How are identity and limits read together? | [Live rules](../apps/accounts/src/mcp-boundaries.ts) and [statement checks](../apps/accounts/test/mcp.test.ts) |
| [D168–D171](adr/0112-mcp-package-verification.md) | How can an operator verify a client ZIP without opening it? | [Offline verifier](../integrations/mcp/verify.py) and [steps](../integrations/mcp/README.md#verify-before-installing) |
| [D172–D176](adr/0113-mcp-read-bindings.md) | Bind reviewed reads to the existing product service | [SDK and CI](specs/mcp-product-guide.md#bind-a-reviewed-read) |
| [D177–D181](adr/0114-mcp-product-upgrades.md) | Check previous release and prepare an upgrade | [Product review](specs/mcp-product-guide.md#upgrade-an-existing-product) |
| [D182–D185](adr/0115-mcp-declarations.md) | Reuse byte-identical first-party declarations | [Cache checks](../apps/accounts/test/mcp-declarations.test.ts) |
| [D186–D191](adr/0116-mcp-exchange-snapshot.md) | Verify named products and live account state together | [Authority model](../specs/tla/McpAuthority.tla) |
| [D192–D196](adr/0117-mcp-revision-receipts.md) | How can a reviewer match a private settings file to a committed revision? | [File and edit](../apps/accounts/src/mcp-boundaries.ts), [audit upgrade](../apps/accounts/migrations/0025_mcp_revision_receipts.sql) and [tests](../apps/accounts/test/mcp-receipts.test.ts) |
| [D197–D201](adr/0118-mcp-native-pages.md) | How much of the directory must the expanded client list on each page? | [Ordering and scheduling](../apps/mcp/src/native-page.ts), [finite checks](../apps/mcp/test/native-page.test.ts) and [request counts](testing/mcp-evidence.md#native-tool-pages) |
| [D202–D206](adr/0119-mcp-permission-comparison.md) | Did a permission change potentially allow more, even at the same tool count? | [Comparator](../packages/contracts/src/mcp-comparison.ts) · [Receipt check](../packages/conformance/src/mcp-receipts.ts) |
| [D207–D211](adr/0120-mcp-database-checks.md) | Do the actual database definitions and migration ledgers match the release? | [Verifier](../integrations/mcp/schema_check.py) · [Runbook](runbooks/mcp.md#database-comparison) |
| [D212–D216](adr/0121-mcp-directory-views.md) | Which payloads and product listings can a filtered search omit? | [Projection](../packages/contracts/src/mcp-directory.ts) · [Measurements](testing/mcp-evidence.md#directory-views) |
| [D217–D220](adr/0122-mcp-directory-workspace.md) | How is each directory response matched to the verified workspace? | [Reader](../apps/mcp/src/accounts.ts) · [Integration](../e2e/test/mcp-products.test.ts) |
| [D221–D225](adr/0123-mcp-pilot-reads.md) | How can a product owner check an actual read and a live refusal locally? | [Fixture](../packages/conformance/src/mcp-reads.ts) · [Guide](specs/mcp-product-guide.md#test-a-signed-read-and-revocation) |
| [D226–D230](adr/0124-mcp-agent-resources.md) | How can a host use the agent guides without installing a plugin? | [Wire contract](specs/mcp-gateway.md#agent-guides-and-prompts) · [Tests](../apps/mcp/test/guidance.test.ts) |
| [D231–D235](adr/0125-mcp-current-access.md) | What do a connection’s current limits allow across every level? | [Projection](../apps/accounts/src/mcp-effective.ts) · [Controls](specs/mcp-permissions.md#check-current-access) |
| [D236–D240](adr/0126-mcp-skill-extension.md) | How can hosts select and verify a remote skill? | [Official clients](../e2e/test/mcp-sdk.test.ts) |
| [D241–D245](adr/0127-mcp-search-view.md) | Can a user compare tools directly in a supported chat host? | [Search view](specs/mcp-gateway.md#optional-search-view) |
| [D246–D250](adr/0128-mcp-graph-bindings.md) | What can a gateway graph credential read? | [Signed HTTP flow](../e2e/test/mcp-graph.test.ts) |
| [D251–D256](adr/0129-mcp-graph-permissions.md) | Which graph reads can each connection perform? | [Selection checks](../packages/contracts/test/mcp-graph-limits.test.ts) |
| [D257–D262](adr/0130-mcp-consent.md) | Which permissions does the host receive at sign-in? | [Grant checks](../apps/accounts/test/mcp-consent.test.ts) |
| [D263–D270](adr/0131-mcp-sender-proofs.md) | How can a workspace require proof-bound OAuth? | [Proof checks](../e2e/test/mcp-dpop.test.ts) |
| [D271–D277](adr/0132-mcp-oauth-hosts.md) | How does a host register, sign in, renew and disconnect? | [SDK and desktop sign-in](../e2e/test/mcp-oauth-client.test.ts) |
| [D278–D282](adr/0133-mcp-key-comparison.md) | When can Accounts combine a live check and the audit write? | [Key histories](../apps/accounts/test/mcp-key-recheck.test.ts) |
| [D283–D290](adr/0134-mcp-product-audience.md) | Which operations can each verified role discover and use? | [Signed product discovery](../e2e/test/mcp-discovery.test.ts) |
| [D291–D296](adr/0135-mcp-product-guides.md) | How does a host load just the guides its operator reviewed? | [Client guide checks](../packages/sdk/test/mcp-client.test.ts) |
| [D297–D300](adr/0136-mcp-proposal-check.md) | How can CI reproduce a reviewed addition or upgrade? | [Promotion check](../packages/conformance/test/mcp-stage.test.ts) |
| [D301–D304](adr/0137-mcp-scope-coverage.md) | What else could the combined scopes cover? | [Coverage checks](../integrations/mcp/test/coverage.test.mjs) |
| [D305–D310](adr/0138-mcp-public-key.md) | How does Accounts confirm an issuer key on a warm request? | [Private Worker comparison](../e2e/test/mcp-public-load.test.ts) |
| [D311–D316](adr/0139-mcp-command-stores.md) | How do products protect writes on D1, PostgreSQL and Convex? | [Storage checks](testing/mcp-evidence.md#product-command-stores) |
| [D317–D322](adr/0140-mcp-python-products.md) | How can a Python service offer a reviewed read? | [Signed ASGI test](../e2e/test/mcp-python.test.ts) |
| [D323–D326](adr/0141-mcp-key-redaction.md) | How do product output and diagnostics handle personal keys? | [Redaction tests](../packages/contracts/test/scrub.test.ts) |
| [D327–D332](adr/0142-mcp-list-selection.md) | How does the product enforce an exact name selection when scopes overlap? | [Selection tests](../packages/contracts/test/mcp-list-selection.test.ts) and [product evidence](testing/mcp-evidence.md#signed-product-list-selection) |
| [D333–D337](adr/0143-mcp-discovery-work.md) | How can Accounts authorize six products without repeating signing lookups or audit statements? | [Issuer counts](testing/mcp-evidence.md#grouped-discovery-at-the-issuer) and [storage](../apps/accounts/src/audit.ts) |
| [D338–D347](adr/0144-mcp-guide-releases.md) | How can teams package a new guide and verify that it matches the release? | [Product workflow](specs/mcp-product-guide.md#optional-product-instructions) and [guide evidence](testing/mcp-evidence.md#product-guide-reproduction) |
| [D348–D353](adr/0145-mcp-search-filter.md) | Which comparisons can search skip without changing the rank or pages? | [Ranking tests](../e2e/test/mcp-ranking.test.ts) and [filter trials](testing/mcp-evidence.md#field-comparisons-in-search) |
| [D354–D360](adr/0146-mcp-practice.md) | How can an agent try discovery before a workspace is provisioned? | [Standalone server](../integrations/mcp/practice/README.md) and [client checks](testing/mcp-evidence.md#offline-discovery-practice) |
| [D361–D368](adr/0147-mcp-build-materials.md) | How can we identify the exact Worker bundles and reproduce the Python wheel? | [Release checks](runbooks/mcp.md#build-materials) and [measurements](testing/mcp-evidence.md#build-reproduction) |
| [D369–D376](adr/0148-mcp-fixed-sample.md) | When is an error-rate sample large enough for a release check? | [Fixed trials](runbooks/mcp-health.md#plan-a-fixed-trial) and [independent checks](testing/mcp-evidence.md#fixed-sample-verification) |
| [D377–D384](adr/0149-mcp-ranked-windows.md) | How can ordinary hosts compare the strongest matches across more apps in one call? | [Ranked search](specs/mcp-gateway.md#compare-the-best-hits-in-one-call) and [measurements](testing/mcp-evidence.md#ranked-directory-requests) |
| [D385–D394](adr/0150-mcp-targets.md) | How can an operator reproduce a deployment or detect shared state before a rollout? | [Target procedure](runbooks/mcp-targets.md) and [local Worker checks](testing/mcp-evidence.md#compiled-deployment-targets) |
| [D395–D401](adr/0151-mcp-scope-preview.md) | How can someone check the smallest scope set for their selected tools? | [Preview](specs/mcp-permissions.md#use-just-the-required-scopes) and [scope checks](testing/mcp-evidence.md#scope-preview-verification) |
| [D402–D413](adr/0152-mcp-fixed-reads.md) | Can a key-only host start with a few immutable reads and a short lifetime? | [Key review](specs/mcp-permissions.md#create-a-fixed-read-key), [rollout](runbooks/mcp.md#fixed-read-key-rollout) and [evidence](testing/mcp-evidence.md#fixed-read-key-verification) |
| [D414–D423](adr/0153-mcp-read-checks.md) | Can a host inspect several exact reads in one request without opening records? | [Wire format](specs/mcp-gateway.md#check-exact-product-reads), [SDK](../packages/sdk/README.md#check-exact-read-schemas) and [paired results](testing/mcp-evidence.md#exact-read-checks) |
| [D424–D433](adr/0154-mcp-workflows.md) | How can a host compare across apps with the fewest permissions? | [Workflows](specs/mcp-workflows.md) and [verification](testing/mcp-evidence.md#read-workflow-verification) |
| [D434–D445](adr/0155-mcp-selected-discovery.md) | How little listing authority can each discovery request use? | [Private exchange](specs/mcp-gateway.md#limit-a-product-listing-to-selected-reads) and [measurements](testing/mcp-evidence.md#selected-discovery) |
| [D446–D457](adr/0156-mcp-conditional-reads.md) | How can a host stop a read if its inspected contract changes? | [Version 2 checks](specs/mcp-gateway.md#condition-a-read-on-an-earlier-check), [SDK](../packages/sdk/README.md#condition-a-read-on-a-previous-check) and [evidence](testing/mcp-evidence.md#conditional-read-verification) |
| [D458–D468](adr/0157-mcp-read-plans.md) | How can a host inspect a whole read list with the fewest requests and product listings? | [Read list checks](specs/mcp-permissions.md#check-a-read-list-after-setup), [SDK](../packages/sdk/README.md#inspect-a-complete-read-list) and [verification](testing/mcp-evidence.md#read-plan-verification) |
| [D469–D479](adr/0158-mcp-pilot-isolation.md) | Can a product distinguish two workspaces when identical read requests overlap? | [Two-workspace fixture](specs/mcp-product-guide.md#check-two-workspaces-on-one-handler) and [evidence](testing/mcp-evidence.md#pilot-isolation) |
| [D480–D488](adr/0159-mcp-target-materials.md) | Which JavaScript was built for these exact routes and registrations? | [Target inventory](runbooks/mcp-targets.md#measure-the-target-build) and [checks](testing/mcp-evidence.md#target-build-materials) |
| [D489–D501](adr/0160-mcp-release-evidence.md) | Do all independent reviewers still support this measured build? | [Evidence procedure](runbooks/mcp-release-evidence.md) and [model checks](testing/mcp-evidence.md#signed-release-evidence) |
| [D502–D511](adr/0161-mcp-persistent-quota.md) | How does a burst count across replicas and restarts? | [Rate limits](specs/mcp-gateway.md#rate-limits) and [arithmetic checks](testing/mcp-evidence.md#persistent-quota) |
| [D512–D529](adr/0162-mcp-read-group.md) | Which permissions must clear before two or three reads can run together? | [Gateway rules](specs/mcp-gateway.md#run-a-guarded-read-group), [SDK](../packages/sdk/README.md#guarded-read-groups) and [trials](testing/mcp-evidence.md#guarded-read-groups) |
| [D530–D543](adr/0163-mcp-local-reads.md) | How does a signed caller reach exactly one current product account and an authorized record? | [Local adapter](specs/mcp-local.md), [worked example](../packages/conformance/templates/local-read/README.md) and [checks](testing/mcp-evidence.md#local-record-access) |
| [D544–D550](adr/0164-mcp-read-selection.md) | How can a host reuse a complete review across smaller requests? | [SDK selection](../packages/sdk/README.md#select-reviewed-reads) and [adapter withdrawal](testing/mcp-evidence.md#adapter-withdrawal) |
| [D551–D562](adr/0165-mcp-group-plans.md) | How can a host limit mixed-app requests and count delivery work? | [Planning](../packages/sdk/README.md#compare-group-plans) and [verification](testing/mcp-evidence.md#group-plan-verification) |
| [D563–D575](adr/0166-mcp-private-resolution.md) | Can we check current access and obtain narrow listing grants with one private request? | [Protocol](specs/mcp-gateway.md#private-read-resolution), [rollout](runbooks/mcp.md#rolling-out-private-read-resolution) and [measurements](testing/mcp-evidence.md#private-read-resolution) |
| [D576–D589](adr/0167-mcp-read-grants.md) | How can one fixed key stop after a user-selected number of read grants? | [Set the limit](specs/mcp-permissions.md#limit-read-grants), [upgrade](runbooks/mcp.md#read-grant-rollout) and [verify](testing/mcp-evidence.md#read-grant-verification) |
| [D590–D603](adr/0168-mcp-exact-receipts.md) | How can a reviewer verify one saved approval and its per-tool scopes offline? | [Operator](specs/mcp-permissions.md#check-one-receipt), [CLI](../packages/conformance/README.md#verify-one-private-receipt) and [tests](testing/mcp-evidence.md#one-receipt) |
| [D604–D619](adr/0169-mcp-fixed-inputs.md) | How can a person restrict a key to exact read arguments and independently verify them? | [Setup](specs/mcp-permissions.md#restrict-the-read-arguments) and [evidence](testing/mcp-evidence.md#fixed-argument-verification) |
| [D620–D648](adr/0170-mcp-consent-reads.md) | How can a person review specific tools before a new OAuth client gets its first token? | [First connection](specs/mcp-permissions.md#choose-specific-reads-at-sign-in) and [verification](testing/mcp-evidence.md#first-oauth-read-selection) |
| [D649–D655](adr/0171-mcp-schema-v2.md) | How can a growing schema still be compared in one bounded statement? | [Comparison](runbooks/mcp.md#database-comparison) and [local results](testing/mcp-evidence.md#schema-query-version-2) |
| [D656–D663](adr/0172-mcp-approval-work.md) | When can two OAuth limits share a single verified document? | [First sign-in](specs/mcp-permissions.md#choose-specific-reads-at-sign-in) and [measurements](testing/mcp-evidence.md#oauth-approval-work) |
| [D664–D683](adr/0173-mcp-safety.md) | How can a user or manager stop new access and keep every saved setting? | [Review](specs/mcp-permissions.md#pause-or-limit-access), [rollout](runbooks/mcp.md#safety-limit-rollout) and [checks](testing/mcp-evidence.md#safety-limits) |
| [D684–D694](adr/0174-mcp-binding.md) | How do repeated access checks reuse public declarations and still catch every installation change? | [Catalog](specs/mcp-gateway.md#catalog) and [issuer timing](testing/mcp-evidence.md#repeated-installation-bindings) |
| [D695–D710](adr/0175-mcp-redemptions.md) | How can a product admit at most one read for a budgeted grant? | [Product contract](specs/mcp-product-guide.md#single-use-reads), [rollout](runbooks/mcp.md#single-use-read-rollout) and [verification](testing/mcp-evidence.md#single-use-read-evidence) |
| [D711–D719](adr/0176-mcp-waves.md) | How few waves can dispatch a fixed set of pairs and triples under two concurrency limits? | [Scheduling](specs/mcp-workflows.md#schedule-independent-groups) and [independent solver](testing/mcp-evidence.md#read-wave-schedules) |
| [D720–D734](adr/0177-mcp-run.md) | How can a host review every argument and consume a plan once with bounded parallelism? | [Host guide](specs/mcp-workflows.md#review-and-run) and [execution model](testing/mcp-evidence.md#read-plan-execution) |
| [D735–D748](adr/0178-mcp-joint.md) | When can more requests reduce the number of waves while respecting every limit? | [Compare plans](specs/mcp-workflows.md#compare-schedules) and [verification](testing/mcp-evidence.md#combined-read-planning) |
| [D749–D756](adr/0179-mcp-parallel.md) | What did one, two or three simultaneous groups cost in matched local runs? | [Measurements](testing/mcp-evidence.md#read-wave-timings) and [operator controls](specs/mcp-workflows.md#compare-schedules) |
| [D757–D767](adr/0180-mcp-definitions.md) | How does a product reject a changed definition before command reservation? | [Product contract](specs/mcp-product-guide.md#conditional-actions) and [port checks](testing/mcp-evidence.md#product-definition-checks) |
| [D768–D788](adr/0181-mcp-changes.md) | How can a client review one change and stop on drift, including after approval? | [Wire protocol](specs/mcp-gateway.md#review-one-change), [skill](../integrations/mcp/skills/admetos-change/SKILL.md) and [admission tests](testing/mcp-evidence.md#reviewed-change-admission) |
| [D789–D800](adr/0182-mcp-client-changes.md) | How does a trusted host withhold private fields, spend a review once and handle uncertain replies? | [Client workflow](../packages/sdk/README.md#review-one-private-change) and [reply checks](testing/mcp-evidence.md#private-change-replies) |
| [D801–D818](adr/0183-mcp-review-limit.md) | How can users and administrators require reviewed changes without losing eligible reads? | [Setting](specs/mcp-permissions.md#require-a-preview-for-changes) and [evidence](testing/mcp-evidence.md#preview-requirement) |
| [D819–D827](adr/0184-mcp-vote-evidence.md) | Which votes count when an approval is opened, polled and used? | [Protocol](specs/mcp-gateway.md#approvals) and [finite tests](testing/mcp-evidence.md#approval-evidence) |
| [D828–D851](adr/0185-mcp-approval-minimums.md) | How can a user require independent approval and keep it effective through issuance? | [Settings](specs/mcp-permissions.md#independent-approvals), [rollout](runbooks/mcp.md#independent-approval-rollout) and [evidence](testing/mcp-evidence.md#approval-minimums) |
| [D852–D867](adr/0186-mcp-approval-checks.md) | How can the original host inspect a hold, verify the votes have stayed the same and resume once? | [Protocol](specs/mcp-gateway.md#private-approval-checks), [SDK](../packages/sdk/README.md#resume-a-private-hold) and [evidence](testing/mcp-evidence.md#private-approval-replies) |
| [D868–D886](adr/0187-mcp-group-grants.md) | How can two or three approved reads share an issuer request and keep independent authority, accounting and replay limits? | [Protocol](specs/mcp-gateway.md#private-grouped-read-grants), [measurements](testing/mcp-evidence.md#private-grouped-read-grants) and [rollout](runbooks/mcp.md#rolling-out-private-grouped-read-grants) |
| [D887–D905](adr/0188-mcp-policy-floor.md) | How does the gateway independently reject inconsistent decisions and preserve everyone’s veto? | [Minimum rules](specs/mcp-gateway.md#independent-policy-check), [proof and tests](testing/mcp-evidence.md#independent-policy-check) and [operator checks](runbooks/mcp.md#verify-the-policy-service) |
| [D906–D919](adr/0189-mcp-mandate-evidence.md) | When can a mandate lift an approval requirement? | [gateway rules](specs/mcp-gateway.md#taint-labels-and-mandates) and [verification](testing/mcp-evidence.md#independent-policy-check) |
| [D920–D934](adr/0190-mcp-policy-service.md) | How do service owners test decisions, actual spending and approval lifecycles? | [disposable service profile](testing/mcp-policy-service.md) and [rollout](runbooks/mcp.md#verify-the-policy-service) |
| [D935–D949](adr/0191-mcp-spending-history.md) | Can the committed counters explain every concurrent decision? | [history format and test](testing/mcp-policy-service.md#verify-a-spending-history) and [proof](adr/0191-mcp-spending-history.md#why-the-check-is-exact) |
| [D950–D970](adr/0192-mcp-input-limits.md) | Which fields may a connection change, and who checks the values? | [Set limits](specs/mcp-permissions.md#limit-change-inputs) and [enforcement](specs/mcp-gateway.md#restricted-change-inputs) |
| [D971–D988](adr/0193-mcp-input-editor.md) | How can editors narrow, replace or retire limits while other settings change? | [Rollout](runbooks/mcp.md#change-input-rollout) and [verification](testing/mcp-evidence.md#change-input-limits) |
| [D989–D994](adr/0194-mcp-review-view.md) | How can a host display connection-specific requirements without acquiring authority? | [Search view](specs/mcp-gateway.md#optional-search-view) and [browser checks](testing/mcp-evidence.md#review-requirements-in-search) |
| [D995–D1016](adr/0195-mcp-agent-reads.md) | How can Govern give one agent a short list of exact reads and optional input commitments? | [Agent reads](specs/mcp-gateway.md#govern-agent-reads) and [verification](testing/mcp-evidence.md#agent-read-grants) |
| [D1017–D1036](adr/0196-mcp-agent-policy.md) | How can a workspace require a read list or fixed inputs for every MCP agent? | [Workspace rules](specs/mcp-permissions.md#choose-which-agent-runs-to-allow) and [verification](testing/mcp-evidence.md#agent-client-policy) |
| [D1037–D1041](adr/0197-mcp-decision-browser.md) | How can operators search the entire decision history on a phone? | [Toolkit](../integrations/mcp/README.md#build-an-offline-toolkit) and [measurements](testing/mcp-evidence.md#offline-decision-browser) |
| [D1042–D1060](adr/0198-mcp-agent-spend.md) | How can Govern cap each exact read at one ticket per run? | [Rules](specs/mcp-gateway.md#one-ticket-per-selected-tool) and [verification](testing/mcp-evidence.md#one-time-agent-reads) |
| [D1061–D1078](adr/0199-mcp-agent-requirements.md) | How do workspace and individual agent requirements combine? | [Controls](specs/mcp-permissions.md#require-a-credential-for-one-agent) and [checks](testing/mcp-evidence.md#named-agent-requirements) |
| [D1079–D1088](adr/0200-mcp-agent-receipts.md) | Do the two saved revisions require the expected credential? | [Offline review](specs/mcp-permissions.md#check-an-agent-and-its-workspace) and [checks](testing/mcp-evidence.md#agent-receipt-pairs) |
| [D1089–D1105](adr/0201-mcp-product-tickets.md) | Can the product require single use and exact arguments for individual reads? | [Product choices](specs/mcp-product-guide.md#require-read-tickets), [users](specs/mcp-permissions.md#when-a-product-requires-a-ticket) and [checks](testing/mcp-evidence.md#product-ticket-minimum) |
| [D1106–D1117](adr/0202-mcp-python-tickets.md) | How do Python products verify Govern reads, ticket minima and mixed deployments? | [ASGI setup](../integrations/mcp/python/README.md#ticket-requirements) and [signed cases](testing/mcp-evidence.md#python-ticket-checks) |
| [D1118–D1136](adr/0203-mcp-key-slots.md) | Can a person reserve one read per selected tool? | [User steps](specs/mcp-permissions.md#one-ticket-per-selected-tool), [rollout](runbooks/mcp.md#per-tool-key-rollout) and [checks](testing/mcp-evidence.md#per-tool-key-tickets) |
| [D1137–D1160](adr/0204-mcp-oauth-tickets.md) | Can a person give an OAuth host one exact opportunity per tool across all sign-ins and refreshes? | [Review steps](specs/mcp-permissions.md#choose-one-time-oauth-reads) and [checks](testing/mcp-evidence.md#one-time-oauth-tickets) |
| [D1161–D1180](adr/0205-mcp-personal-tickets.md) | Can an owner require separate tickets for personal OAuth clients and keys, including existing sessions? | [User steps](specs/mcp-permissions.md#require-one-ticket-per-personal-tool) and [checks](testing/mcp-evidence.md#personal-ticket-rules) |
| [D1181–D1198](adr/0206-mcp-disconnect.md) | How can one member terminate an MCP authorization without changing any sibling grants? | [Disconnect](specs/mcp-permissions.md#disconnect-an-oauth-client) and [checks](testing/mcp-evidence.md#oauth-disconnection) |
| [D1199–D1218](adr/0207-mcp-read-budget.md) | Can the current credential cover this exact group of reads without first spending a ticket? | [Host contract](specs/mcp-gateway.md#check-tickets-before-a-read) and [finite checks](testing/mcp-evidence.md#read-ticket-availability) |
| [D1219–D1234](adr/0208-mcp-budget-resolution.md) | When can an exact ticket check and private schema discovery share one issuer request? | [Selection rules](specs/mcp-gateway.md#combine-a-cold-budget-check) and [paired local trials](testing/mcp-evidence.md#budget-discovery-cost) |
| [D1235–D1254](adr/0209-mcp-group-tickets.md) | How can a host prevent a competing request from leaving a partial debit? | [Member guide](specs/mcp-permissions.md#require-every-ticket-in-a-group) and [tests](testing/mcp-evidence.md#whole-group-ticket-tests) |
| [D1255–D1268](adr/0210-mcp-pool-authority.md) | What happens if membership, permissions or a product changes just before a pooled debit? | [Deployment guidance](runbooks/mcp.md#pooled-key-authority) and [late-change tests](testing/mcp-evidence.md#pooled-key-authority-tests) |
| [D1269–D1288](adr/0211-mcp-workspace-rehearsal.md) | Can an added service share a workspace with installed products without inheriting their authority? | [Rehearsal](testing/mcp-workspace.md) and [checks](testing/mcp-evidence.md#mixed-workspace) |
| [D1289–D1306](adr/0212-mcp-worker-starter.md) | How can a team test a private record read with D1, signed requests and no deployment? | [Worker starter](specs/mcp-worker-starter.md) and [local results](testing/mcp-evidence.md#private-worker-starter) |
| [D1307–D1322](adr/0213-mcp-record-lookup.md) | Which record check can share the identity lookup and which must wait until delivery? | [SDK contract](specs/mcp-local.md#join-a-record-check-to-a-lookup) and [trials](testing/mcp-evidence.md#record-lookup) |
| [D1323–D1340](adr/0214-mcp-service-composition.md) | How can independent product reviews share one deployment proposal? | [Operator workflow](specs/mcp-service-composition.md) and [finite checks](testing/mcp-evidence.md#private-service-composition) |
| [D1341–D1362](adr/0215-mcp-record-targets.md) | How do new services join a target without loading product submissions? | [Operator runbook](runbooks/mcp-record-targets.md) and [runtime checks](testing/mcp-evidence.md#record-service-targets) |
| [D1363–D1384](adr/0216-mcp-owner-targets.md) | How can an application with its own backend join a target? | [Owner workflow](runbooks/mcp-owner-targets.md) and [checks](testing/mcp-evidence.md#independent-service-targets) |
| [D1385–D1398](adr/0217-mcp-owner-runtime.md) | Can two private services with different contracts complete a real gateway read? | [Rehearsal](runbooks/mcp-owner-targets.md#local-runtime-check) and [evidence](testing/mcp-evidence.md#independent-worker-runtime) |
| [D1399–D1408](adr/0218-mcp-pilot-outputs.md) | How do legacy read pilots meet the explicit output rule? | [Pilot preparation](specs/mcp-product-guide.md#prepare-a-fixed-ticket-pilot) and [checks](testing/mcp-evidence.md#pilot-output-labels) |
| [D1409–D1416](adr/0219-mcp-target-payload.md) | How are large local registration requests read safely? | [Compiler inputs](runbooks/mcp-targets.md#local-registration-streams) and [tests](testing/mcp-evidence.md#registration-streams) |
| [D1417–D1430](adr/0220-mcp-fixture-modules.md) | What does a complete local workspace run prove? | [Trusted test setup](runbooks/mcp-owner-targets.md#trusted-test-modules) and [observations](testing/mcp-evidence.md#compiled-workspace) |
| [D1431–D1448](adr/0221-mcp-service-package.md) | How can one product package a private Worker for admission? | [Scoped handoff](runbooks/mcp-service-package.md) and [verification](testing/mcp-evidence.md#private-service-packaging) |
| [D1449–D1463](adr/0222-mcp-ticket-plans.md) | How can a host require every ticket in each group of a larger read plan? | [Inspection](specs/mcp-gateway.md#check-tickets-across-a-plan) and [verification](testing/mcp-evidence.md#ticketed-read-plans) |
| [D1464–D1484](adr/0223-mcp-issue-together.md) | How can an owner require one debit for all approved reads? | [Permissions](specs/mcp-permissions.md#require-all-tickets-in-one-request) and [checks](testing/mcp-evidence.md#required-ticket-groups) |
| [D1485–D1495](adr/0224-mcp-schema-packing.md) | How can a growing database fit a single read-only metadata check? | [Runbook](runbooks/mcp.md#database-comparison) and [schema tests](testing/mcp-evidence.md#schema-query-version-3) |
| [D1496–D1514](adr/0225-mcp-client-guides.md) | How can a workspace ship reviewed skills for independent apps? | [Client instructions](../integrations/mcp/README.md#private-product-guides) and [tests](testing/mcp-evidence.md#private-client-guides) |
| [D1515–D1538](adr/0226-mcp-ticket-snapshot.md) | How can a host check seven to twelve tickets at once? | [Host API](../packages/sdk/README.md#check-a-whole-ticket-plan) and [verification](testing/mcp-evidence.md#one-ticket-decision) |
| [D1539–D1550](adr/0227-mcp-ticket-evidence.md) | How much issuer work and latency did a single ticket check save, and what can a missing response mean? | [Measurements and model](testing/mcp-evidence.md#ticket-inspection-latency) |
| [D1551–D1558](adr/0228-mcp-ticket-view.md) | What can an in-chat display say about a ticket check? | [Display checks](testing/mcp-evidence.md#ticket-display) |
| [D1559–D1573](adr/0229-mcp-concurrent-inspections.md) | How much repeated signing can a gateway avoid without waiting on another caller? | [Cold bursts](testing/mcp-evidence.md#simultaneous-ticket-checks) |
| [D1574–D1587](adr/0230-mcp-skill-installation.md) | How can a host verify its approved local instructions and exclude other skills? | [Installer](../integrations/mcp/README.md#verify-a-skill-selection) |
| [D1588–D1609](adr/0231-mcp-personal-ticket-menu.md) | How can a deployment enforce guarded reads on personal tickets and keep older hosts working by default? | [Protocol](specs/mcp-gateway.md#guarded-personal-ticket-menu) · [Checks](testing/mcp-evidence.md#guarded-ticket-tools) |
| [D1610–D1629](adr/0232-mcp-ticket-clients.md) | How do we install just the personal ticket skill and verify a compatible host? | [Client build](../integrations/mcp/README.md#personal-ticket-clients) and [results](testing/mcp-evidence.md#personal-ticket-clients) |
| [D1630–D1649](adr/0233-mcp-ticket-desktop.md) | How can a local host require proof-bound personal tickets and restrict names before transmission? | [OAuth host](../integrations/mcp/README.md#guarded-desktop-oauth) and [tests](testing/mcp-evidence.md#desktop-ticket-authorization) |
| [D1650–D1669](adr/0234-mcp-application-invocations.md) | Which role and tool pairs can reach policy and which reads return actual product data? | [Invocation tests](testing/mcp-evidence.md#application-calls-by-role) and [inventory](specs/mcp-products.md) |
| [D1670–D1689](adr/0235-mcp-private-directory.md) | When does a smaller private directory save bytes, and what does that cost on Workers? | [Directory protocol](specs/mcp-gateway.md#private-directory-transfer), [rollout](runbooks/mcp.md#private-directory-rollout) and [measurements](testing/mcp-evidence.md#directory-transfer) |

## Limits that affect a rollout

- A globally reachable Worker still depends on the location and availability of the issuer, Durable Objects, D1, Govern and the product. The measurements in this repository are local. Establish production objectives on a controlled deployment.
- The platform rechecks access before signing an operation. A signed in-flight action can finish after revocation. Cancel or contain it at the product or provider when required.
- Preventing a second dispatch under a key does not prove that a provider committed the first. User-visible reconciliation is part of the protocol.
- Dynamic metadata can be temporarily stale. A live product check is required at execution. Ordinary search ranks one directory window at a time. Ranked mode combines up to three per request. [SDK search](specs/mcp-gateway.md#ranked-search-across-windows) merges the observed windows under a total budget. A changing catalog can affect all three.
- The graph has its own workspace-wide visibility. Disable it when a connection must see only selected product records.
- Public DNS validation and network connection are separate. Prefer service bindings. Enforce external destination policy at the network boundary before admitting public routes.
