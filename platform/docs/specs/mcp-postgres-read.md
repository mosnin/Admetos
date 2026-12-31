# Add a PostgreSQL product read

Use this path for a product with a PostgreSQL primary, current identity mappings and a read restricted to one person's assigned record. The [generator](../../packages/conformance/src/scaffold.ts) writes two equivalent servers. Mount the Node handler, the Python ASGI application, or both behind the same private service. They must use the same current authority and ticket ledger. This setup does not enable agents, writes, background jobs, implicit marking or arbitrary SQL.

## Generate and review

Install the [matching conformance release](../../packages/conformance/README.md) on a controlled build host. Use the real app ID and two distinct, trusted public HTTPS origins. Keep the output private. The generator does no network work and refuses an existing destination.

```sh
admetos-conformance --init-mcp-postgres notebooks \
  --origin https://notebooks.example.org \
  --issuer https://accounts.example.org --out notebooks
cd notebooks
# Install the reviewed packages using the organization's lockfile and approved registry.
npm test
npm run mcp:export -- review-1
python -I -B check.py review-1
admetos-conformance --mcp review-1/admetos.app.json --listing review-1/tools-list.json
```

Use Node 22.13 or later and [the verified Python adapter](../../integrations/mcp/python/README.md). The example local tool is `get_record`. The exported name in this workspace would be `notebooks_get_record`. It requires `context:read`, a person and a [fixed single-use grant](mcp-product-guide.md#prepare-a-fixed-ticket-pilot). The title is untrusted data. A regular connection may see no tool at all.

Compare the candidate manifest, product listing, service identity and ten file hashes on an independent build. `postgres-review.json` contains the candidate digest. Store the reviewed value outside the product image. Protect changes with deployment review. Pass the independently retained string as `expected` at startup. Pin and verify the image, database migration history, SDK releases, dependency lockfiles and key source separately. An attacker who can replace the program before import could also replace its checks.

## Keep each identity separate

| Identity | Required access | Boundary to verify |
| --- | --- | --- |
| Read schema owner | Owns the private schema, three functions and private views. Minimal source column grants. | Non-login, no superuser, no row-security bypass, no additional role memberships. Review product row policies for this identity. |
| Ledger owner | Owns the redemption schema and its policies. | Separate from every runtime and the read owner. |
| Grant publisher | Explicit, restricted writes to the mapping and ACL state, including updates needed by revision triggers. | Only a trusted lifecycle and permission service. No access from the MCP handlers. Define this role to match the real product. |
| Reader | Schema usage and execute on three named functions. | Cannot select source tables, views or the ledger, publish grants, change ownership or create objects in the schema. |
| Ticket writer | Schema usage and select, insert and expiry-limited delete on the redemption table. | No product reads, updates or broad deletion. Verify row security with this exact non-owner. |
| Caller | A workspace credential subject to Accounts, Govern and installation policy. | Receives no database access, SQL, internal identifiers or membership records. |

Use a protected socket or authenticated TLS, short-lived service credentials, restrictive network policies and a separate secret for each runtime role. Restrict database connect, temporary objects, schema creation, default privileges and role inheritance. A function can run with its owner's privileges. Its SQL must be static and schema-qualified, with `pg_catalog` first and `pg_temp` last. Anyone who can replace that function, its views or the owner is inside the trust boundary. Do not expose these functions through a generic data API.

## Adapt the joins before creating any grant

[01-links.sql](../../packages/conformance/templates/postgres_read/01-links.sql) enables a single application per database and an explicit mapping for every workspace, subject and client. The sample uses globally unique record IDs. Many existing products use tenant-local IDs. In that case, change the target key, constraints, indexes and queries together and test the same ID across workspaces. Never derive a link from a display name or an email address. Several personal keys can share one client identifier. Keep individual key policy in Accounts.

Replace the sample records table and views in [02-product.sql](../../packages/conformance/templates/postgres_read/02-product.sql). Do not adapt by widening database privileges until the queries work.

1. `active_links` must prove exactly one current local person under the configured issuer and app. Validate native tenant membership, suspension state, membership watermark and active client grant. Reject ambiguity, including two local accounts claiming one subject. Keep all fields needed by the private API.
2. `assigned_records` joins the active link, assignment, actual owner and target lifecycle in the same statement. Check teams, visibility and field-level restrictions where applicable. The returned row must contain no record payload. The sample requires explicit assignments with an explicit minimum role. Titles use the JSON Schema limit of 160 Unicode code points in both services and the example table. Enforce the [exact ID rule](mcp-local.md#look-up-one-record-by-id).
3. `projected_records` repeats the authorization and returns a closed JSON object with only approved fields from that snapshot. Use indexed predicates on the actual foreign keys. Bound every text field before serialization. The SQL envelope has a 65,536-byte document ceiling. Maintain the stricter application schema too.

Keep identifiers and grant revisions immutable to callers. Link updates must advance the revision. Assignment inserts and deletes advance each affected link once per statement. To change a minimum, replace the assignment in a transaction. A restored assignment invalidates work under the earlier revision. A product with additional access sources must advance associated revisions atomically with relevant changes. Grant links are tombstoned on revocation. Plan any legally required erasure under separate authority without recycling grant IDs.

## Operate and test

Follow the [generated runbook](../../packages/conformance/templates/postgres_read/README.md#provision-a-disposable-database-first) for role provisioning and migration order. Install the links, product views and [function API](../../packages/conformance/templates/postgres_read/03-api.sql) in one transaction. Install the [ticket ledger](../../packages/sdk/src/mcp-redemptions.ts) separately. Inspect the [runtime grants](../../packages/conformance/templates/postgres_read/05-grants.sql) before applying them. Each product owns its database. These scripts are outside the eight platform application migrations.

- [Node](../../packages/conformance/templates/postgres_read/product.mjs) accepts two pg-compatible pools using their standard result codecs and a trusted `jwks` resolver. Mount the returned `fetch` handler.
- [Python](../../packages/conformance/templates/postgres_read/product.py) accepts two asyncpg-compatible pools using their default codecs and an asynchronous `keys` resolver. Import the product from a valid Python package directory and mount the returned application.
- The reader must use current primary snapshots. The writer must return committed results from individual autocommit statements. A connection inside another transaction, a read replica, a resetting ledger, or an uncertain failover can break the guarantee. Require a single writer and durable acknowledged commits across promotions. Stop traffic during uncertain recovery.
- Budget pool acquisition, statement, lock and transport deadlines separately. Use bounded queues. Size pools from measured concurrent demand, leaving room for the publisher, maintenance and failure recovery. For `R` replicas with reader and writer pool ceilings `a` and `b`, reserve up to `R × (a + b)` connections plus all other workloads and overlap during rollout. Keep admission below the measured saturation point.
- Compare `EXPLAIN (ANALYZE, BUFFERS)` on the three actual functions and the corresponding reviewed SQL under their owner on a disposable database. A function scan can hide the inner plan. Include a busy account, many unrelated tenants, a missing record, delayed authorization changes and cancellation. Watch scanned rows, buffers, tail latency and pool wait. Keep requests, service secrets and identifiers out of metrics.

From `platform`, run `pnpm mcp:check:python --postgres --out /tmp/verified-pg` with a new destination and [local database tools](../testing/mcp.md#product-command-stores). The [generated-product test](../../packages/conformance/test/mcp-postgres-read.test.ts) holds the ledger lock until both runtimes are waiting, then checks one winner. It also withdraws and restores access while each runtime waits. Repeat the test against the product's actual schema and release dependencies. Review [the evidence](../testing/mcp-evidence.md#generated-postgresql-product) and [decision record](../adr/0248-mcp-postgres-starter.md).

Stage the reviewed release using the [product guide](mcp-product-guide.md#6-mount-approve-and-verify). Verify the registered issuer, destination, exact wire definitions, fresh selection and fixed input through both gateways. Start with one restricted test person and one synthetic assignment. To withdraw access, disable routing and revoke grants. Drain in-flight work. Keep spent tickets, revisions and revocation state across rollback. Re-enable only a known compatible version after repeating the checks.
