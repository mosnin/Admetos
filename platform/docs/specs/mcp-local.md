# Connect an existing product account

Use this guide when a product already has its own workspace, actor identities, role hierarchy and per-record permissions. The [local read adapter](../../packages/sdk/src/mcp-local.ts) binds a reviewed read to a product-owned query. The product keeps control of its storage. The adapter never calls an old MCP endpoint, forwards an incoming credential or asks the caller to choose a local account.

## Run the reference product

The [D1 starter](mcp-worker-starter.md) shares this record query and adds a pinned issuer, private Worker and ticket ledger. Use `--init-mcp-local` below for a Node SQLite project.

For PostgreSQL, [generate Node and Python implementations](mcp-postgres-read.md) with a shared identity mapping and durable ledger. The generated reader can execute only three fixed database functions.

With the [matching packages](../../packages/conformance/README.md) available and Node 22.13 or later, use a new directory.

```sh
admetos-conformance --init-mcp-local notebooks --origin https://notebooks.example.org --out local-pilot
cd local-pilot
# Install the reviewed, matching packages in this private project.
npm test
npm run mcp:export -- review-1
admetos-conformance --mcp review-1/admetos.app.json --listing review-1/tools-list.json
```

The generator only writes files. It never installs a package, runs product code, creates accounts or modifies storage. The tests use an ephemeral issuer and in-memory databases. They include a person, an agent and two tenants for coverage. The schema starts empty. Never import the example grants. The exported declaration is a review candidate.

| File | What to examine |
| --- | --- |
| [schema.sql](../../packages/conformance/templates/local-read/schema.sql) | Explicit tenant and actor links, stable grant identity, current role, membership stamp, revision and per-record access. |
| [product.mjs](../../packages/conformance/templates/local-read/product.mjs) | One account lookup, one permission query and one data query that repeats the authorization checks. |
| [product.test.mjs](../../packages/conformance/templates/local-read/checks.mjs) | Signed listing, concurrent calls, wrong record, revocation, restored grants, join plans and the finite permission model. |
| [export.mjs](../../packages/conformance/templates/local-read/export.mjs) | Private manifest and schema export without live access. |

Use `pnpm mcp:verify:local` from `platform` to run the generated project against this checkout. The [evidence](../testing/mcp-evidence.md#local-record-access) covers both the generated example and SDK tests.

## Bind the smallest useful read

Start with one product-local name, one independently reviewed role and the minimum necessary read scopes. For an existing manifest, [prepare a read-only pilot](mcp-product-guide.md#start-with-a-read-only-pilot). Use the product's actual HTTPS endpoint and issuer from trusted deployment configuration. Keep an old route isolated during migration. Never infer local authority from its manifest or call it with the gateway bearer.

```ts
import { z } from "zod";
import {
  createMcpReadAdapter, defineMcpLocalRead,
  type McpLocalGrant, type McpLocalKey,
} from "@admetos/sdk/mcp-local";

const title = defineMcpLocalRead({
  name: "get_record",
  description: "Read the title of an accessible record.",
  input: z.strictObject({ id: z.string().min(1).max(80) }),
  output: z.strictObject({ title: z.string().min(1).max(200) }),
  authorize: (context, input) => records.canReadTitle(context, input.id),
  query: (context, input) => records.authorizedTitle(context, input.id),
});
const adapter = createMcpReadAdapter({
  appId: "notebooks", url: "https://notebooks.example.org/mcp", reads: [title],
});
const lookup = (key: McpLocalKey, signal: AbortSignal): Promise<McpLocalGrant | null> =>
  accounts.uniqueActiveLink(key, signal);

const product = adapter.open({ manifest: reviewed, lookup, issuer, version: "1.0.0" });
// Mount product.fetch at the exact reviewed URL with the product's request limits.
```

Here `accounts` and `records` are product functions. The SQLite example supplies concrete implementations. Keep test identities and verification keys outside production.

- In CI pass `adapter.bindings` to `buildMcpPilotListing`. This renders the reviewed wire schemas without execution authority. Compare every published input, result, effect, principal and scope with the live code.
- For `verifyMcpDiscovery` call `adapter.open({ ...keys, manifest, lookup, version })` using fixture data. For `verifyMcpPilotIsolation` spread `adapter.connect({ manifest, lookup })` into the fixture subject and add `revoke`. Keep all returned properties together. Do not replace the loader or recompile its catalog.
- Mount only a reviewed manifest with exactly this set of reads. The adapter reuses `bindMcpReadCatalog`. All published names must be portable and individually approved for a read pilot. An omitted output trust label becomes untrusted. A declared trusted output, credential, mixed-use scope or write fails startup.

## Resolve an identity

The SDK first verifies the product audience, issuer, permit, token lifetime, scope, principal, role and signed request or listing selection. For a page with eligible entries it performs at most one product lookup. Calls get their own fresh lookup. The callback receives the following six exact values and a separate signal. It receives no raw request, bearer, receipt or token ID.

| Key | Product rule |
| --- | --- |
| `issuer` | Match the configured issuer exactly. Separate production, staging and private deployments. |
| `appId` | Match the verified audience's app slug. |
| `orgId` | Resolve the stable organization ID to one active local workspace. Do not use its display name or slug. |
| `kind` | Use a separate account namespace for `person` and `agent`. |
| `subject` | Match a person's subject or the verified agent ID without the agent prefix. Never guess from an email address. |
| `clientId` | Match the signed client ID. This alone cannot identify a connection, device or individual key. Enforce product-specific connection constraints separately. |

Return `null` on missing or ambiguous access. A positive `McpLocalGrant` must contain all six independently stored values, `active: true`, a nonempty explicit list of permitted local tool names, and the local fields below. Query a current source. Never construct the answer by copying the lookup key into the first matching user.

- `workspaceId` and `actorId` identify the local data boundary. Exactly one active link may satisfy the key. Validate both sides of the join.
- `grantId` is a stable ID for this link. Never recycle it. `revision` is an opaque, nonempty string for its current authorization state. Change it atomically with any permission, identity, lifecycle, team, connection or local policy change. Record content can change independently.
- People provide their current local `role` and `membershipVersion`. Versions must match exactly. Return `null` for the version only when local state is genuinely unstamped. The other side must also be unstamped. A stale local replica can cause a denial until it catches up. Never advance a watermark from a read.
- The effective role is the lesser of the signed and local roles under `member < admin < owner`. Both the signed and effective role must pass the tool's declared role filter. For role systems that do not form this order, map conservatively and enforce the remaining capabilities in the product.
- Agents use `role: "agent"` with no person membership field. Resolve active agent status, delegation and local tool restrictions independently.
- The tool list is an exact set with 1–500 names. No aliases, unknown tools, duplicates or wildcards. Intersect with the current pilot before returning it. A malformed row or unfamiliar tool closes the entire grant. A lookup error stops the request.

## Look up one record by ID

For a read of one record, the two adapters can check both the active membership and the assignment in a single query before claiming a ticket. The resolver receives just the verified identity key, local tool name and one exact string ID. In TypeScript it also receives the request signal. No other argument is disclosed to that callback. Treat the ID as sensitive and keep it out of logs. Listings and other reads still use the ordinary identity callback.

Use the earlier TypeScript example with the following changes. Supply one resolver for the product. Route on the exact local tool name using a fixed set of statements. Do not combine this mode with `includeReadTarget`.

```ts
import type { McpRecordTarget, McpRecordGrant } from "@admetos/sdk/mcp-local";

const get = defineMcpLocalRead({
  name: "get_record",
  description: "Read the title of an accessible record.",
  input: z.strictObject({ id: z.string().regex(/^[a-z0-9_-]{1,80}$/) }),
  recordIdField: "id",
  output: z.strictObject({ title: z.string().min(1).max(200) }),
  authorize: (ctx, input) => records.checkRemainingPolicy(ctx, input.id),
  query: (ctx, input) => records.currentTitleAndSource(ctx, input.id),
});
const productReads = createMcpReadAdapter({
  appId: "notebooks", url: "https://notebooks.example.org/mcp", reads: [get],
});
async function lookupRecord(key: McpLocalKey, signal: AbortSignal, target: McpRecordTarget):
    Promise<McpRecordGrant | null> {
  if (target.tool !== "get_record") return null;
  return records.activeLinkAndAssignment(key, target.recordId, signal);
}
const service = productReads.open({
  manifest: reviewed, lookup, lookupRecord, issuer, version: "1.1.0",
});
```

Use `record_id_field` and `resolve_record` for Python. The [SQLite example](../../integrations/mcp/python/examples/local_notes.py) contains both statements and a [test](../../integrations/mcp/python/tests/test_local_notes.py) traces them against the product tables.

1. Choose a required, top-level string input. Use an ASCII field name starting with a letter and at most 63 additional letters, digits or underscores. Constrain the ID to the product's own canonical format. The adapters compare the signed and parsed scalar exactly. Do not use aliases, coercion or normalization. Use deterministic equality for ID columns and unique tenant-qualified indexes.
2. Return a `McpRecordGrant` or `LocalRecordGrant` from one current, unambiguous row. Include the same active `grant` as in the identity lookup, the tool, the assigned record ID, its minimum role and literal `granted: true`. Use the authoritative row for each field. Avoid fetching the result payload here. Return no grant on uncertainty. The adapter never falls back to the identity callback for that call.
3. The adapter verifies the grant and tool exactly as in discovery. Both person roles must also reach the record minimum. An agent can qualify only for an explicit agent assignment. Use `authorize` for all remaining policy checks before a ticket can be claimed. A minimum role alone cannot express teams or non-hierarchical permissions.
4. At execution rejoin the active link, record and permission. Return `recordId` and `minimumRole` on the TypeScript `source` or `record_id` and `minimum_role` on the Python `LocalResult`, alongside the fields in [Read inside the product](#read-inside-the-product). Both must still match the assignment. A changed revision, missing row or different minimum withholds the result even when the new minimum is lower. A committed ticket stays spent.

The check ends at the fresh projection's database snapshot. A later revocation cannot recall data already read. For a compound key or several independent records, use full product authorization with a separately checked query. See [ADR 0247](../adr/0247-mcp-record-lookups.md).

## Join a record check to a lookup

When product grants and record permissions share one authority, the owner may explicitly set `includeReadTarget: true` on `adapter.open` or `adapter.connect`. This gives `lookup(key, signal, target)` a third argument only for a validated read. The frozen `target` has the local `tool` and `arguments`, including parsed defaults. The same argument object is passed to `authorize` and `query`. Ordinary lookups and listings receive exactly the original two arguments.

Handle the two-argument call explicitly. Look up the active identity and permitted operations without reading any record payload. Return only authorized tool names. A caller who is allowed to list one operation may still be denied a particular record. Requiring a record argument for discovery would hide every tool. Exercise both the signed listing and the exact read through the gateway before a release.

Treat this option as an increase in the data available to the lookup code. Keep it disabled for generic identity services, external directory calls and callbacks that log their parameters. The signed key remains the only source of remote identity. Never use an argument to select an organization, actor, role or database. Each query still has to verify that the chosen record belongs to that caller.

The [Worker example](../../packages/conformance/templates/worker-read/product.mjs) uses one indexed query to match the identity, active link, tool permission and record grant. It selects the record ID and ACL flag without reading the title. A private weak map ties the one-time check to the validated object, request signal, actor, grant, revision and workspace. It consumes the check even on a role denial. The SDK evaluates the returned grant, membership, requested tool and effective role as usual. Never let a missing record check fall back to broad visibility.

This optimization cannot authorize delivery. After the ticket insert the [record query](../../packages/conformance/templates/local-read/records.mjs) checks current access again and reads the projected title in the same snapshot. The example's test includes a sealed grant that loses access between those steps. See [ADR 0213](../adr/0213-mcp-record-lookup.md).

## Read inside the product

1. The request loader resolves the current link. A page advertises only approved, selected and authorized reads. Object-level authorization still runs at invocation.
2. `authorize` receives a frozen, narrow local context and the parsed input, including defaults. The context contains `kind`, effective `role`, `tool`, `workspaceId`, `actorId`, `grantId`, `revision` and `signal`. Verify every relevant object, field, purpose and domain capability. Only literal `true` admits execution. Use exact object checks and parameterized queries.
3. `query` receives the same objects after authorization. Recheck active access, current grant ID and revision, tenant, actor, tool, effective role and record in a single authorized statement or equivalent consistent transaction. Use indexed predicates. For a list, apply row authorization before sorting, aggregating or paginating. Do not load a workspace-wide result and filter it in the caller.
4. Return `null` on denial, disappearance or an uncertain read. Otherwise return `{ source, value }`. Read `workspaceId`, `actorId`, `grantId` and `revision` from the joined row. Include `tool` and `granted: true` only for the specific permission proved by that query. The SDK compares all of these before releasing the schema-checked value. A missing or mismatched source produces a generic failure. Ignore cancellation only long enough to clean up resources.
5. Keep access and source data outside `value`. Avoid rich error bodies and credentials. A product's source projection is a local consistency check. A missing row predicate, dishonest projection, stale database or incorrectly mapped account requires correction inside the product. The SDK cannot establish those facts remotely.

The adapter opts into `includeReadContext: true` on its own `loadAuthorization`. Ordinary loaders still get the previous request shape. A wrapper around `McpTool.prepare` must pass through its optional validation callback. The SDK uses a fresh, immutable principal object for each invocation. Its local handoff is consumed before calling the query. A second request must authorize again, including a repeated signed presentation. This mechanism provides no single-use token or database transaction by itself.

## Deploy and withdraw

Keep the read service on a database identity limited to the required reads. The separate writer that manages links must preserve tombstones, advance revisions transactionally and apply stamped lifecycle events in order. For SQLite enable foreign keys and recursive triggers on **every** connection. Review query plans and replica consistency before rollout. The reference schema models direct grants only. Add and test every applicable product-specific constraint, including teams, account restrictions and retention policy.

Run the [product release checks](mcp-product-guide.md#6-mount-approve-and-verify) and [target rehearsal](../runbooks/mcp-targets.md) with the chosen product. Test withdrawal by disabling the exact permission, advancing the revision, repeating both discovery and a prior call and confirming that an unrelated tenant remains available. Disable the service in the gateway during an unresolved mismatch. Never fall back to another identity, legacy route or wider set of scopes.

## Verify a group of local adapters

Run `pnpm mcp:verify:adapters` from `platform` under Node 22.13 or newer. To exercise your own trusted adapters in a private Vitest suite, follow the [two through twelve product example](../../e2e/test/mcp-adapters.test.ts). Supply one factory per product to [`exerciseMcpReadAdapters`](../../e2e/test/mcp-adapter-fixture.ts).

- Each factory receives a fresh test identity, including issuer and public signing keys. Use it only in the local test environment. Return one person-eligible, untrusted, explicitly scoped pilot read with a unique product ID and inert service URL. Keep credentials and remote systems disconnected. Run trusted code only. This harness provides no process or network sandbox.
- Give each factory an independent disposable data store. Supply synthetic arguments, expected output, a query counter and a hook that removes access **inside** the next query before it can release a value. Subsequent link lookups must observe the withdrawal. Clean up via `dispose` if needed.
- Rotate the fixture order to exercise the survivor's withdrawal too. The harness deliberately repeats stale requests to exercise server enforcement. Production agents must stop and discard a failed review.

Check the [expected counts and limits](../testing/mcp-evidence.md#adapter-withdrawal). Continue to require product isolation, live authorization evidence and owner approval separately. See [D530–D543](../adr/0163-mcp-local-reads.md) and [D544–D550](../adr/0164-mcp-read-selection.md).

## Test ticketed adapters

For products requiring exact arguments and a single-use ticket, supply 2–12 factories to [`exerciseMcpTicketAdapters`](../../e2e/test/mcp-ticket-fixture.ts). The [example](../../e2e/test/mcp-adapters.test.ts) runs alongside the ordinary adapters. Use Node 22.24 or a compatible newer release with `node:sqlite` transaction state available.

Each factory takes a test network identity and a redemption adapter. Pass both the public keys and the supplied `redemptions` into a new service with one person read declared `readTicket: "fixed-single-use"`. Return a fresh ACL fixture with the same query counter and withdrawal hook as above. A factory can be called several times for the same product. Its local fixture must begin authorized every time. A fresh link alone must never allow a spent ticket. Use synthetic arguments that fit the exact-input format and round-trip through Accounts.

The harness signs local requests, runs two services against separate connections to one SQLite file per product, waits for both ACL checks, then exercises success, a lost commit acknowledgment, and withdrawal inside a query. A new service with a new handle repeats each request. Those repeats belong **only in this disposable test**. Do not replay real traffic. Run provider-specific storage and failover checks separately. See [results](../testing/mcp-evidence.md#product-ticket-minimum).

Then pass one to twelve of the same factories to [`exerciseMcpWorkspace`](../testing/mcp-workspace.md). This tests one workspace with the installed handlers, separate identities, user-reviewed keys, all-ticket admission, local withdrawal and an older guard on another valid key. A ticketed grant forces live product discovery. The product still has to recheck each record, including after asynchronous work.
