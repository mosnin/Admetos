# Testing MCP servers

Use these gates together. [Evidence and limitations](mcp-evidence.md) records what was measured. For setup, see the [system overview](../mcp.md) and [operator runbook](../runbooks/mcp.md). Keep production keys, accounts, data and remote write targets out of all fixtures.

Use the [target procedure](../runbooks/mcp-targets.md) to reproduce a reviewed overlay and compare stage isolation or rollout changes. The local tests below exercise synthetic inputs only.

## Release verification

Start at `platform` with Node.js 24, pnpm 10.28.0, Python 3.11+, Java 11+ and the frozen lockfile. Installation, package smoke tests and the first TLC download require dependency access or a trusted cache. The tests themselves use local fixtures. Run the entire sequence on a clean candidate.

```sh
export DO_NOT_TRACK=1 MCPJAM_TELEMETRY_DISABLED=1 WRANGLER_SEND_METRICS=false
pnpm install --frozen-lockfile
pnpm -r --workspace-concurrency=1 typecheck
pnpm -r --workspace-concurrency=1 --no-bail test
pnpm -r --workspace-concurrency=1 --if-present mcp:check
pnpm mcp:clients:test
pnpm mcp:rehearse
pnpm mcp:preflight --source
pnpm mcp:preflight:test
pnpm mcp:target:test
pnpm mcp:target:rehearse
pnpm mcp:target:rehearse --store "$(pnpm store path)"
pnpm mcp:schema --source
pnpm mcp:schema:test
pnpm mcp:schema:local
node apps/mcp/bench/search.mjs --check
node apps/mcp/test/local/check.mjs
pnpm mcp:workerd
bash specs/tla/run.sh
```

| Layer | Test and decision |
| --- | --- |
| Contracts | [Permission algebra](../../packages/contracts/test/mcp-access.test.ts) checks intersections, revocation, disabled entries and custom subsets. [Authority decisions](../../apps/mcp/test/decision-grid.test.ts) exercise a finite set of independent conditions. |
| Sender proofs | [OAuth](../../e2e/test/mcp-dpop.test.ts), [lifetime, replay and cleanup](../../apps/mcp/test/proofs.test.ts), [SDK keys](../../packages/sdk/test/mcp-proof.test.ts), [authority](../../packages/contracts/test/mcp-client-proof.test.ts) and [client registration queries](../../apps/accounts/test/mcp-registration-scale.test.ts) cover setup, enforcement, cleanup and transitions. |
| Identity and administration | [Accounts tests](../../apps/accounts/test/) use signed identities, installation changes, grant boundaries, revision checks and actual database statements. [Migration tests](../../e2e/test/mcp-migrations.test.ts) upgrade empty and populated SQLite databases. |
| Product surface | [Inventory](../../packages/conformance/test/mcp-inventory.test.ts) compares the generated reference to the source declarations. [Listing tests](../../e2e/test/mcp-listings.test.ts) use the service adapters. [Signed discovery](../../e2e/test/mcp-discovery.test.ts) checks the same tool definitions through actual product HTTP handlers, including narrower scope sets and role-specific views. Set `MCP_EVIDENCE=1` to record local report digests and counts. An intentional change requires a declaration and owner review. Review the registration, individual definition and case changes against the [tracked record](../../integrations/mcp/discovery.lock.json). Follow the [inventory and candidate procedure](../specs/mcp-product-guide.md#review-changes-to-a-built-in-product). |
| Built-in application calls | [Local invocation checks](mcp-evidence.md#application-calls-by-role) compare all four roles, require policy refusals before execution and return authorized reads from each installed product. Use `pnpm mcp:verify:invocations` for this gate alone. |
| Signed pilot | [SDK read checks](../../packages/conformance/test/mcp-reads.test.ts) verify person and agent responses, exact scopes, record denials and a fresh call after revocation. [Scaffold and packed consumer](../../../.github/scripts/consumer-smoke.sh) exercise the same API from built packages. |
| Pilot isolation | [Every eligible role](../../packages/conformance/test/mcp-isolation.test.ts) uses the same synthetic subject and request in two workspaces. [Collab](../../apps/collab/test/mcp-isolation.test.ts) exercises the actual projections with colliding record IDs. See the [limits](mcp-evidence.md#pilot-isolation). |
| Execution | [Product integration](../../e2e/test/mcp-products.test.ts) runs the real Accounts, gateway and product handlers, including a separate SDK example. External providers and policy decisions are controlled. [Local workerd](../../apps/mcp/test/local/check.mjs) races 32 reservations against one Durable Object key. |
| Protocol | [MCPJam](../../apps/mcp/test/mcpjam.test.ts) checks the gateway and snapshots. [OAuth](../../e2e/test/mcp-oauth.test.ts) and [client profiles](../../e2e/test/mcp-clients.test.ts) use the Accounts consent flow. The [official MCP SDK](../../e2e/test/mcp-sdk.test.ts) exercises Streamable HTTP and the generated stdio bridge. |
| Delivery | [Client tests](../../integrations/mcp/test/) generate isolated packages, validate local files, bridge behavior and release configuration. The [installation matrix](../../integrations/mcp/README.md) lists host-specific limits and validation steps. |
| Formal checks | [TLA+ instructions](../../specs/tla/README.md) explain the positive checks, intentional invariant failures and reachability witnesses. |

`pnpm mcp:check` from this workspace runs targeted gateway and end-to-end tests. It does not run the entire workspace, build packages, validate rendered production configuration, log in to vendors or release artifacts. An offline profile represents a client's observed or documented behavior. A real host pilot is a separate release gate.

## Continuous integration

[Platform CI](../../../.github/workflows/platform-ci.yml) uses Node 22. The existing `Typecheck, test, build, conformance` result depends on seven suites. A failed, cancelled or skipped verification matrix cannot satisfy it. Independent failures remain visible because sibling jobs run to completion. Run the full release sequence above for local sign-off.

| Suite | Responsibility |
| --- | --- |
| `packages` | Workspace typechecking, licence check, Candor inventory, builds and an isolated consumer installing the actual tarballs |
| `workspace` | Tests for every package except the root, Accounts and end-to-end tests. New packages enter this set by default. |
| `accounts` | Account, authentication and authorization tests, then exhaustive key transitions |
| `e2e` | Tests crossing application boundaries |
| `clients` | Host kits, agent skills, discovery, catalog and deployment inputs |
| `stores` | The Python wheel, paired PostgreSQL readers, generated D1 reader and pinned services |
| `workers` | Worker reservation races, local multi-service rehearsal and its software inventory |

Each suite installs the same frozen lockfile. The two inventories are uploaded by the jobs that built them. Workers, disposable databases and browser measurements can contend for CPU. The 35-minute limits bound each suite independently. TLC and the production dependency audit have their own checks. Browser measurements run in the separate [benchmark workflow](../../../.github/workflows/platform-benchmark.yml). The workflows use read-only repository access and never deploy.

### Dependency checks

Run `pnpm audit --prod` and `pnpm audit --dev` against the frozen workspace. Platform CI rejects high and critical findings in either dependency set. The second check matters for the tools that host the local Worker and database rehearsals. The audit queries the configured package registry. Review the dependency inventory before running in a restricted network.

The workspace uses Hono 4.13.28. Miniflare and Convex both pin `ws` 8.23.1, so the workspace overrides that exact release with 8.23.4. Remove the override when both packages select a patched version themselves. For a change, inspect the lockfile diff and registry integrity, rebuild from a frozen install, rerun the local Worker and Convex tests and regenerate the software inventory. An advisory scan alone cannot verify the behavior of the built deployment.

## Bundled Worker rehearsal

`pnpm mcp:workerd` builds eleven [dry-run bundles](../../e2e/workerd/check.mjs) into a temporary directory, then starts [Miniflare](../../e2e/workerd/stack.mjs) on loopback. It reads the checked-in service bindings and migration directories. D1, R2 and SQLite Durable Objects are local. The test creates its own issuer, first-party registrations, organization, person, keys and agent. It uses a fake Cards provider, a schema-only connection fixture and an in-process Govern decision point. The fixture checks the service token. Other network requests from the Workers are denied. Bundles are removed on exit. Run only from a trusted source revision.

The health reader tests run with `pnpm mcp:clients:test`. See [the fixed trial procedure](../runbooks/mcp-health.md#plan-a-fixed-trial) for predeclared rate decisions and [the finite validation grid](mcp-evidence.md#fixed-sample-verification) for the arithmetic checks.

The functional run prints `MCP_WORKER_SBOM`. Use `pnpm mcp:workerd --sbom /tmp/new-workers.cdx.json` for the [component inventory](../runbooks/mcp.md#build-materials). The optional `--expect-sbom sha256:…` argument pins an approved build. [Local evidence](mcp-evidence.md#build-reproduction) includes the measured byte counts and hashes.

The [test](../../e2e/test/mcp-workers.test.ts) gives the person all 32 team memberships. A [local OAuth host](../../e2e/workerd/oauth.ts) registers, obtains consent through a member session, checks the callback and exchanges its code with S256 PKCE. The fixture compares the listing from that token with an equally scoped key. It checks the actual Drive response and removal of access following a change to the last team. It also verifies two downloaded selections against the corresponding D1 audit events. No authorization code reaches a listening service.

The same test compares live discovery for separate identities, checks a removed connection grant, races one operation between two gateway instances and checks authoritative Drive rows. It tests a policy outage and an individual permission change while the gateway is warm. The ordinary unit command skips this test. The release command uses `MCP_LOCAL_BUNDLES` internally to load the compiled code. Never set this variable to a path from an untrusted source. Reinstall native dependencies if changing Node major versions.

### Fixed local traffic

The [runtime observer](../../e2e/workerd/observations.mjs) compares each gateway dispatch on both replicas to its actual console record, tests projected fields and runs the [health reader](../runbooks/mcp-health.md). In load mode `MCP_HEALTH` includes warmups. The four `MCP_LOAD` lines report the timed phases only. Keep request duration at the server separate from elapsed time measured from the intended client send.

`pnpm mcp:bench:workers` schedules the same workload in shared and separate workspaces. `pnpm mcp:bench:capacity` runs a separate mixed-workspace rate sweep on the local stack. Run on an otherwise idle machine. Record the hardware, driver lag, every dropped arrival and each phase’s drain time. Neither test contacts a production Worker. [Interpretation and local results](mcp-evidence.md#stepped-arrival-rates).

`pnpm mcp:bench:reads` compares sequential and concurrent `admetos_read` requests for the same Drive, Candor and Messaging results. Keep the local run and the synthetic 25 ms per-request wait separate. This comparison requires the same three directory checks, exchanges, policy decisions and product calls in each measured group. It never weakens authorization to save work.

Use `pnpm mcp:bench:views` to compare full and projected directory bytes for the same authorized app list. `pnpm mcp:bench:effects` measures downstream requests across empty, sparse and dense effect matches.

Use `pnpm mcp:bench:windows` to compare six searches with and without server grouping. Inspect [the byte counts and downstream work](mcp-evidence.md#ranked-directory-requests).

Use `pnpm mcp:bench:ranking` for four clean processes over the built-in tools, long queries, misses, an expanded set, two 10,000-entry catalogs and first-use costs. The [recorded trials and comparison procedure](mcp-evidence.md#field-comparisons-in-search) include same-code controls. Only set `MCP_RANK_BASELINE` to a trusted local module. That option executes its code.

Use `pnpm mcp:bench:checks` for one exact selection versus six parallel descriptions on six registered services. Compare scope, audience, input and output fields, list grants, body sizes and latency with and without metadata reuse. See [paired results](mcp-evidence.md#exact-read-checks).

Use `pnpm mcp:bench:details` for a one-request search versus three parallel descriptions after a search. Use `pnpm mcp:bench:static` to compare rendering and serializing the fixed Drive and Cards inputs with and without reuse. Run `pnpm mcp:bench:authority` to count prepared statements at the issuer. Use `pnpm mcp:bench:issuer` to compare private lookups and signed exchanges with the exact live public key check. Use `pnpm mcp:bench:keys` to compare personal key redemption on stable and changing records. Use `pnpm mcp:bench:links` for the Connections query plan and a controlled comparison against loading full link and grant records. Run `pnpm mcp:bench:workers` on an idle machine to run the compiled rehearsal and the [scheduled workload](../../e2e/test/mcp-load.test.ts). Allow a few minutes. Only the synthetic fixture participates. It uses eight fresh read-only keys for four people in a common workspace and four separate workspaces. Each fixture contains a specific Drive marker. The workload checks the response for every request and compares the count of key uses to the audit table. Application requests use the public SDK through local dispatch. A dropped arrival counts as a failure.

Capture the four `MCP_LOAD` summaries. The [measurements](mcp-evidence.md#identity-and-issuer-work) explain the profile. Avoid recording full request traces in public build artifacts. Compare like-for-like distributions. A local run cannot replace an approved regional capacity test.

## Personal read tickets

Run `pnpm mcp:verify:key-slots` to exercise every stored subset and next read across 1–12 tools in SQLite. Run `pnpm mcp:verify:agent-spend` for the parallel Govern checks and `pnpm mcp:workerd` to race separate gateways against local D1. Check both [read authorization modes](../specs/mcp-permissions.md#limit-read-grants), the [evidence and scope](mcp-evidence.md#per-tool-key-tickets) and the [release drill](../runbooks/mcp.md#per-tool-key-rollout).

## One-time OAuth verification

Run `pnpm mcp:verify:oauth-tickets` for the [complete local SQLite sweep](mcp-evidence.md#one-time-oauth-tickets). The ordinary Accounts suite covers every prior balance with a rotating group and each independent release condition. The longer command applies the real reservation query to all 298 distinct nonempty groups within the three-position limit against all 4,096 prior balances, then injects 65,536 release conditions. Run on a quiet test machine. The test uses ephemeral data and a fixed SQLite clock during replay.

Use `pnpm mcp:workerd` for two sender-bound gateway instances and the durable Drive store. Include `mcp-permissions-browser.test.ts` in [browser verification](#browser-verification), `mcp-python.test.ts` in [Python verification](#python-product-reads) and the packaged CLI in [package testing](#package-testing). Retain the evidence, environment and release identity with the change approval. No one of these tests certifies a particular deployed client.

## Browser verification

Run `pnpm mcp:check:browser` with the benchmark runner's Playwright and Chromium installation. The check explicitly fails if the browser cannot launch. Set `PLAYWRIGHT_MODULE` to a trusted Playwright package path and `CHROMIUM_PATH` to the installed executable if needed. It is also exercised in the existing browser benchmark workflow. The platform unit run skips this case unless `MCP_BROWSER_TEST=1`.

The [offline client builder](../../integrations/mcp/test/console.test.mjs) uses Chromium with networking disabled. It renders the generated document from memory in a secure context at widths of 390 and 1,440 pixels in light and dark mode. It exercises validation, the real browser download and ZIP contents, catalog filters, product worksheets, original-source matching, candidate and report downloads, the decision index and checklist reset. Local `file://` access and downloads still depend on browser policy. Set `MCP_CONSOLE_PROOFS` to a new empty directory to retain screenshots of the synthetic example. The independent Node check compares each extracted file on both surfaces.

The [Accounts test](../../e2e/test/mcp-permissions-browser.test.ts) uses a fresh synthetic Accounts session. It routes every request to the test adapter, blocks service workers and runs the public fallback CSS without client JavaScript. It submits a real consent form, exchanges the code with PKCE, previews a limit on a mobile viewport, checks that the existing token is unchanged, saves the limit, then uses the same token again. A conflicting desktop tab must receive `409`. Enabling the individual requirement must empty the same token's directory until the member chooses the one remaining permitted tool for the OAuth client. The mobile tab then enforces an empty workspace list, compares the fingerprint shown to the member, admits the approved client and removes the review. All 13 form submissions must have the issuer Origin and asset requests must omit referrers. Verify the private production skin and other browsers separately.

The mobile session also downloads a private permission receipt with a different unsaved checkbox state. It checks the saved rule and file digest, and opens the independent settings audit view. The [receipt tests](../../apps/accounts/test/mcp-receipts.test.ts) cover a 256-app selection, paged settings mixed with 225 key events, denied and stale requests, client changes, a marker mismatch and failed audit writes. The bundled Workers check the D1 trigger against a file returned through the Accounts Worker.

The [MCP Apps test](../../e2e/test/mcp-app.test.ts) bundles an official AppBridge only for its synthetic host. It renders the exact bytes served by a gateway in an opaque sandbox at 640 and 320 pixels. It checks the Drive listing, keyboard navigation, both themes, local paging, effect filters, incomplete results, input replacement, cancellation, teardown and outgoing messages. The browser test fails on any external URL, page error or registered service worker. The same file checks negotiation, the disabled profile and parity with plain search in every ordinary test run.

## Package testing

From a frozen workspace install, run the [source command](../../packages/conformance/workspace.mjs) before building packages. These invocations should both return a JSON review for one Notes tool with `listingChecked: true`. The first resolves the CLI from `platform`. The second exercises an actual workspace bin link.

```sh
pnpm --silent mcp:conformance --mcp packages/conformance/test/fixtures/mcp-app.json \
  --listing packages/conformance/test/fixtures/mcp-listing.json
pnpm --silent --filter @admetos/e2e exec admetos-conformance \
  --mcp ../packages/conformance/test/fixtures/mcp-app.json \
  --listing ../packages/conformance/test/fixtures/mcp-listing.json
```

The [process tests](../../packages/conformance/test/workspace-cli.test.ts) check the bin target from a separate working directory, relative paths, template reads, overwrite refusal and exit status. Source packages point at TypeScript. Their development bin uses the locked `tsx` loader with automatic project config and its disk cache disabled. The workspace launcher and dependencies must come from the trusted checkout. Published packages use the compiled entry selected by `publishConfig`.

Build the three packages from the same checkout. A packed install catches errors hidden by TypeScript source exports, including missing executable entry points and unresolved workspace dependencies.

```sh
pnpm build:packages
packs="$(mktemp -d)"
for p in contracts sdk conformance
do
  (cd "packages/$p" && pnpm pack --pack-destination "$packs")
done
bash ../.github/scripts/consumer-smoke.sh "$packs" packages/conformance/test/fixtures
```

The consumer test installs the packages into an empty npm project without install scripts, type-checks public entry points, runs valid and invalid examples, generates a new MCP product, exercises its tests and reviews its listing. To keep the generated example for development, follow the [product guide](../specs/mcp-product-guide.md) and install `npm install --ignore-scripts "$packs"/*.tgz` inside the new project. Use an isolated directory and exactly one trusted release per package.

## Python product reads

Run `pnpm mcp:check:python --out /tmp/verified-python` from the platform checkout. The [runner](../../integrations/mcp/python/check.py) builds an isolated wheel, installs only hash-locked test dependencies, runs the Python tests and invokes the [signed TypeScript integration test](../../e2e/test/mcp-python.test.ts) with the absolute path of the test interpreter. A new output directory is optional. Check the release verifier against 13 changed copies with `python3 -I -B integrations/mcp/test/wheel_test.py /tmp/verified-python/*.whl`. Use `--postgres` for the [mixed PostgreSQL test](mcp-evidence.md#python-postgresql-tickets) as in CI. For offline dependency installation use `--wheelhouse /trusted/wheels`. The [Python guide](../../integrations/mcp/python/README.md) lists the contract and rollout checks.

The [local identity checks](mcp-evidence.md#python-local-grants) cover signed role subsets, concurrent requests and assignment changes at the primary. Set `MCP_EVIDENCE=1` for the ordered role observations. The signed test uses a local database, temporary issuer and a pipe to a synthetic ASGI service. No hosted service, credentials or real notes are involved. Only this test harness starts a subprocess. Point `MCP_PYTHON` only at a trusted isolated interpreter with the current wheel installed when directly running the test. Ordinary test runs skip this file if no interpreter was selected. The [ticket suite](mcp-evidence.md#python-ticket-checks) includes a signed differential check and a mixed-version rehearsal on SQLite. For another store, repeat [the Python conformance check](../../integrations/mcp/python/README.md#test-the-shared-store) with independent clients against a disposable primary.

## Product command stores

Run from `platform` with the matching frozen lockfile. The [field guide](../specs/mcp-product-guide.md#choose-a-command-store) describes the application integration. These checks run real mutations on disposable test databases. Do not provide a production client, cluster or credential.

```sh
pnpm --filter @admetos/sdk exec vitest run test/mcp-commands.test.ts
pnpm --filter @admetos/conformance exec vitest run test/mcp-store.test.ts test/mcp-command-order.test.ts test/mcp-convex.test.ts
pnpm --filter @admetos/e2e exec vitest run test/mcp-products.test.ts
pnpm mcp:workerd
pnpm mcp:check:postgres
MCP_CONVEX_BIN=/absolute/path/to/convex-local-backend pnpm mcp:check:convex
```

- PostgreSQL requires an unprivileged Linux user, private Unix sockets and a matching `initdb`, `pg_ctl` and `postgres` from `pg_config --bindir` or the absolute directory in `MCP_PG_BIN`. The CI PostgreSQL job requires these tools. The test creates its own UTF-8 database, runs the migration as a separate owner, creates two restricted roles and checks both the SDK and the database's row protections. It opens no TCP listener.
- The same check builds the [PostgreSQL product](../specs/mcp-postgres-read.md) from the CLI. Without a Python installation it races two Node handlers. `pnpm mcp:check:python --postgres` supplies an isolated installed wheel and asyncpg for the mixed run. To use an existing verified installation set `MCP_PYTHON_POSTGRES` to the absolute interpreter path. Use `MCP_EVIDENCE=1 pnpm mcp:check:postgres --silent=false --reporter=verbose` to see the ordered admission, claim and projection checks.
- Convex's ordinary unit test executes the distributed template through `convex-test`. To run the separate native check on an isolated test worker, install a trusted local backend with the official `keygen admin-key` subcommand. Verify the artifact against the vendor release. The [candidate Linux x86-64 build](https://github.com/convex/convex-backend/releases/tag/precompiled-2026-12-21-26984c6) used zip SHA-256 `8020335d94d53b349d02deacf1e1e40e8789609f8daf8454822f5e5cfd61773e`. The test starts a new local deployment on two loopback ports with a temporary home, no inherited account settings and beacon disabled. The CLI loads the starter and internal fixture action into this ephemeral instance and type-checks the generated references. The local engine accepts test-only initialization arguments. Use a dedicated, unprivileged runner. No backend binary is distributed with the project.
- When the binary paths are absent, ordinary `pnpm test` skips the corresponding native tests. The two dedicated commands require their tools. Check the [evidence](mcp-evidence.md#product-command-stores) for the engines actually exercised. A passing unit fixture is insufficient to qualify a new database driver or a production failover policy.

For the exact finite comparison run `MCP_EVIDENCE=1 pnpm --filter @admetos/conformance exec vitest run test/mcp-command-order.test.ts --silent=false --reporter=verbose`. The `MCP_ORDER_GRID` record contains 15 interval shapes, 17 action/reply pairs and a least-significant-bit-first acceptance vector. Iterate shapes in the emitted order and three pairs in nested order, last pair fastest. `MCP_EVIDENCE=1` on the native checks with the same Vitest output options emits only abstract event positions and two synthetic input slots.

## MCPJam harness

The shared [MCPJam](https://www.mcpjam.com) harness is [@admetos/mcp-check](../../packages/mcp-check/). It runs without a model key or an account. Other repositories can vendor its one file.

## What the check does

`runMcpCheck` connects through MCPJam's SDK and leaves one result per rule.

| Rule | What passes |
| --- | --- |
| `initialize` | The handshake completes and the server declares `tools`. |
| `tools/list` | At least one tool, every page, no name twice. |
| `read-tool.<name>` | Every read tool is called once with its fixture and answers without a protocol error or `isError`. A read is a tool the manifest declares `effect: "read"` (`readToolsFromManifest`), or else one annotated `readOnlyHint`. A read with required arguments and no fixture fails. |
| `surface.snapshot` | The tool surface equals the committed snapshot: MCPJam's stable snapshot (names, descriptions, input and output schemas, resources, prompts, capabilities) plus each tool's annotations, plus a SHA-256 and the length of the server's `instructions` (never the text), so a change to the instructions fails the check. |
| `auth.missing-token-401` | A request with no token gets 401 with a `Bearer` challenge. |
| `auth.invalid-token-401` | A token that is not one gets 401. |
| `auth.forbidden-403` | A valid token the server must refuse gets 403: one without the scope the request needs, or, where the server's line is the org (the gateway), another org's. |
| `protocol.<check>` | MCPJam's protocol conformance suite (`MCPConformanceTest`): handshake, ping, `tools-input-schemas-valid` (every input schema is valid JSON Schema), invalid methods, content types, notifications, sessions, the wire schema. HTTP only. |
| `oauth.<step>` | For servers that do OAuth: MCPJam's OAuth conformance flow (`OAuthConformanceTest`), from the 401 through protected resource metadata, the authorization server's metadata, registration, PKCE and the code to a call with the token. |

The manifest side is not repeated here. The conformance kit already holds a product's tools against its manifest (`policy.tools-declared`, `policy.declarations-match-tools`, `policy.irreversible-declared`); a product that has a manifest runs those rules too, against the same `tools/list`. Together: a tool added without a declaration fails the kit, and a tool added or changed without updating the snapshot fails this check.

## The clients people connect with

The [profile definitions](../../packages/conformance/src/clients.ts) cover Claude, Claude Code, three ChatGPT registration and callback variants, Grok remote API, Cursor desktop and Grok Build, Cursor web and Grok Build Agents, Gemini CLI, a browser and a stateless client. The profile records the evidence for its requirements. Use `checkMcpClient(profile, endpoint)` or `CLIENT_PROFILE_RULES` with the `mcpEndpoint` adapter for a directly connected server. A product reached only through the gateway can mark direct connection rules inapplicable with its reason. The [gateway matrix](../../e2e/test/mcp-clients.test.ts) exercises registration, PKCE, issuer checks and revocation of a Grok MCP access key. See ADRs 0058 and 0059.

## Adding it to a product

1. Vendor the harness, from an Admetos checkout: `node platform/packages/mcp-check/vendor.mjs <repo>/tests/support/mcp-check.ts`. It imports only `@mcpjam/sdk` and needs no Node types, so it typechecks in Worker, Next and Node projects alike. `--check` compares a copy with its source.
2. Add `@mcpjam/sdk` (pinned, `12.2.0`) as a dev dependency.
3. Write one test that serves the real MCP handler in process (a Worker's `fetch`, a Next route's `POST`, an Express app behind a fetch adapter) or starts a stdio server, with fakes only at the edges (the database in its mock mode, the issuer's keys from the conformance kit's mock issuer):

```ts
const report = await runMcpCheck({
  name: "operate",
  target: { url: "https://operate.test/api/mcp", fetch: handler, token },
  readTools: readToolsFromManifest(manifest),
  fixtures: { get_task: { id: "tsk_1" } },
  snapshot: { path: new URL("./mcp-surface.json", import.meta.url).pathname },
  auth: { forbidden: { token: readOnlyToken, why: "a token without context:write", method: "tools/call", params: { name: "create_task", arguments: { title: "x" } } } },
});
expect(report.failures, formatMcpCheck(report)).toEqual([]);
```

4. Add a script: `"mcp:check": "MCP_CHECK_VERBOSE=1 vitest run <that test>"`. It prints every rule, not only the failures.
5. Run it once with `MCP_CHECK_UPDATE=1` and commit the snapshot. In CI a missing snapshot fails.

A rule that cannot apply says why in the options (`auth.notApplicable`, `skipCalls`, `toolErrorsExpected`, `protocol.allowFailures`); nothing is skipped silently.

## Updating the snapshot

A change to the tool surface fails `surface.snapshot` with what changed. When the change is on purpose, run `MCP_CHECK_UPDATE=1 pnpm mcp:check` (or the repository's equivalent) and commit the snapshot with the change, so review sees the surface move. `npx @mcpjam/cli@7.1.0 server diff --left <old> --right <new>` reads the same files.

## Opening the inspector

Use a reviewed, version-pinned inspector against a disposable local stack with an isolated test issuer and product data. The checked-in Worker configuration is for an enterprise deployment. A standalone `wrangler dev` process needs its service bindings, local secrets, storage and test identities configured. Keep live tokens out of inspector history.

## Evals (optional, never in default CI)

`runMcpEvals` asks a model which tool it would pick for each prompt (the tool is stubbed, not run) and returns each case's accuracy. It runs only with `MCP_EVALS=1`, `MCP_EVAL_MODEL` (`provider/model`, for example `anthropic/<model>`) and `MCP_EVAL_API_KEY`; without them the eval tests pass without calling anything. To run them in CI, add a separate, manually dispatched job with the key as a secret.

## MCPJam, offline and with keys

| Package | Offline, no key | Needs a key or account | Telemetry |
| --- | --- | --- | --- |
| `@mcpjam/sdk` (used here) | `MCPClientManager` (stdio and HTTP, with an injectable `fetch`), the protocol, OAuth, Apps, Tasks and Events conformance suites, server snapshots and diffs, `runServerDoctor` | `HostRunner`, `EvalTest`, `EvalSuite`: a provider key, or an MCPJam key for `mcpjam/` models; uploading results to MCPJam Cloud | Anonymous events for evals, conformance runs and doctor runs. Off with `DO_NOT_TRACK=1` or `MCPJAM_TELEMETRY_DISABLED=1`; the harness sets both before it runs. |
| `@mcpjam/cli` | `server probe/doctor/export/diff`, `tools`, `protocol conformance`, `oauth conformance` against a running server | `mcpjam test` with a model, `mcpjam cloud` | Anonymous command events, on by default. Off with `--no-telemetry`, `mcpjam telemetry disable`, or the same two variables. |
| `@mcpjam/inspector` | The UI against any local server | The chat playground (MCPJam's hosted models or your key) | Ships PostHog and Sentry clients; it is a person's tool, not used in CI. |
| `@mcpjam/vitest` | Not used: it runs hosted eval suites (`MCPJAM_API_KEY`) and declares vitest `>=3.2 <4`, while the platform runs vitest 5. | | |

The check never needs the CLI: everything it runs comes from the SDK in process. CI sets `DO_NOT_TRACK=1` as well, for anything else that reads it.
