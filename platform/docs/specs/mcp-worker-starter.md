# Add one private read on a Worker

For a product that already runs on Workers and D1, start here to evaluate the gateway protocol. The owner needs an app registration, a product record and an approved mapping from a signed Admetos subject to the local tenant and actor. The generator supplies a private test service and examples for each interface. Every table starts empty. Nothing is installed or deployed.

Use the [local adapter](mcp-local.md) if your own service controls record access elsewhere. Duplicating an authoritative ACL into another database would add a separate revocation problem.

## Create and inspect

Use Node.js 22.13 or later, a private directory and the matching CLI, SDK and contract packages from the [reviewed release](../../packages/conformance/README.md). Run the example with disposable hostnames. Replace the example app ID, origin and issuer with reviewed values when generating an actual candidate.

```sh
umask 077
admetos-conformance --init-mcp-worker notebooks \
  --origin https://notebooks.example.org \
  --issuer https://accounts.example.org \
  --out private-pilot
cd private-pilot
# Install the reviewed versions listed in package.json through your trusted dependency process.
npm test
npm run mcp:export -- ../private-review
admetos-conformance --mcp ../private-review/admetos.app.json \
  --listing ../private-review/tools-list.json
```

The CLI reads local templates only. It refuses a reserved product name, an existing output path, noncanonical URLs, explicit nondefault ports, shared product and issuer origins or a local destination. Keep the reviewed package lock with your product. Never paste an access token, client secret, session or database credential into these arguments. If adding a service to an existing product, retain the owner's complete reviewed identity and authentication configuration. The generated redirect and logout locations are examples. The Worker does not implement those application pages.

| File | Review |
| --- | --- |
| `admetos.app.json` | Stateless endpoint with one `get_record` read. Only a person with `context:read`, matching arguments and one-use authority may call it. Output is untrusted. |
| `records.mjs` and `product.mjs` | Shared local actor and record checks plus D1 primary access. Replace the example title and ACL with the real product projection. |
| `worker.mjs` and `issuer.mjs` | Service entry point and independent issuer pin. Change the pin only through a reviewed build. |
| `wrangler.toml` | One D1 binding, no server routes, preview URL or development subdomain. The database identifier is intentionally unset. |
| `migrations/` | Product example tables, grant revision checks and the same durable ticket ledger as the SDK. Use a fresh disposable database first. |
| `product.test.mjs` and `export.mjs` | Local signed fixtures and generation of a separate manifest, listing and authority review in a new directory. |

## What is checked on the request

1. The Worker requires its configured issuer to equal the pin in the build. It fetches only that issuer's public keys using a fixed path, no redirects, no caller headers, a three-second timeout and a 64 KiB response limit. The SDK caches verification keys. Follow [key rotation and retirement](../../packages/sdk/src/jwks.ts), including emergency response for deployed isolates.
2. The SDK checks the exact endpoint and method, rejects browser origins, verifies the delegated audience and purpose and checks the current version, ticket and fixed input. A list request never reaches the record query. A user credential for the gateway cannot replace the service delegation.
3. Match the issuer, product, organization, kind, subject and client to one active product link. Check the signed membership version and reduce the effective role to the lower of the local and remote roles. The caller has no input for tenant, role, client or actor. The [combined lookup](mcp-local.md#join-a-record-check-to-a-lookup) checks the exact record permission and the link together, with no title projection before redemption.
4. The unique ticket insert runs on a common writer. Only one instance may proceed. The product reads the projected value with the current grant, revision, actor, workspace, role and record permission in the same SQL statement. Each authorization read starts a new `first-primary` session. A later query on a reused session could observe a replica. Every response is marked `no-store`.
5. The SDK checks the source coordinates, result schema, deadline and signed lifetime. An in-flight read may spend a ticket and then return no data. An issuer debit, a product ticket and a delivered answer are different events.

## Run against workerd

From `platform` with the frozen workspace dependencies, run

```sh
pnpm mcp:verify:local
pnpm mcp:verify:worker-starter
```

The first generates the SQLite and D1 examples, runs their own offline tests and checks the review exports. The second [builds a new service](../../e2e/workerd/starter.mjs) with Wrangler in dry-run mode and applies both migrations in local D1. The [test](../../e2e/test/mcp-worker-starter.test.ts) links local Accounts and gateway code to three isolates. It routes only the fixture key endpoint, sends duplicate delegations, changes a record grant, removes a link at redemption and checks the result when another instance sees a spent ticket.

Run these checks on the exact adapted product as well. Reuse the [mixed workspace procedure](../testing/mcp-workspace.md) with your test factory. Check collisions, private routing, current tenant access and revocation using the actual owner-controlled identity source. See the [measured results](../testing/mcp-evidence.md#private-worker-starter).

## Owner and operator handoff

For an unchanged record profile, follow the [target compiler runbook](../runbooks/mcp-record-targets.md) to generate the entire Worker from reviewed inputs. The configured `PUBLIC_URL` must agree with the manifest homepage and `/mcp` path. For several private pilots, export each reviewed pair into its own app directory. Follow the [composition guide](mcp-service-composition.md) to retain a common base and separate proposal IDs. Keep operator pins outside the owner exports.

- **Product owner** — Replace the record example with a real owner-approved read. Reconcile link creation, lower roles, membership revisions, deletion, team checks, updates to record access and data retention. No caller can modify an ACL through the generated service. Keep the writer, credentials and data outside the agent surface.
- **Platform operator** — Verify the service name, D1 owner, database separation, backup status, outbound access to public keys, bindings and issuer separately. A D1 binding permits database writes even if the code uses a narrow table set. Never share a platform or unrelated product database with this example. Deny public ingress and avoid binding private issuer or policy interfaces to the product.
- **Release reviewer** — Follow the [authority diff](mcp-product-guide.md#5-produce-an-authority-diff), including the full listing, then the [installation process](mcp-product-guide.md#6-mount-approve-and-verify). The eight-product target remains unchanged. Inspect the actual Worker and route configuration with preflight. Verify the deployed bundle, ingress settings and separation of storage in an isolated target with explicit approval.
- **Workspace owner and member** — Select only the exact intended read, authorize its particular arguments through a supported [ticketed connection](mcp-permissions.md), test one result and remove the grant. Confirm that no stale confirmation or cross-tenant path can deliver data.

Stop ingress before restoring or replacing a ticket database. Coordinate issuer access, outstanding delegations and recovery with the owner. Never promote a stale copy into service while a previously spent ticket could still be valid. See [ADR 0212](../adr/0212-mcp-worker-starter.md).
