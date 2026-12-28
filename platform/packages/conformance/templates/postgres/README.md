# PostgreSQL product command store

Apply `commands.sql` once as a dedicated migration owner on the product's UTF-8 database. The schema name must be unused. Keep the schema off GraphQL, REST, change feeds and exposed schemas. Configure least privilege for dedicated roles with no inherited owner rights, superuser privileges or `BYPASSRLS`. Substitute the two role names under deployment review.

```sql
grant usage on schema admetos_mcp to product, cleanup;
grant select, insert (org_id, operation, input_digest), update (completed_at)
  on admetos_mcp.commands to product;
grant select, delete on admetos_mcp.commands to cleanup;
```

The row policies restrict non-owner inserts to new, pending work. A completion may advance a pending row only at the database statement timestamp. Deletion requires an old completion. Keep these policies in sync with SDK retention when rolling out changes. PostgreSQL combines permissive policies with OR, so review additions and role inheritance. Schedule one cleanup worker per database to avoid overlapping batches.

Use an authenticated primary connection with verified transport and bounded timeouts. Each statement must run in autocommit mode at READ COMMITTED. A return from the driver must confirm commit. Do not wrap the handler or the SDK reservation in a transaction your caller may roll back. A losing insert needs a fresh statement snapshot to see the winner. Disable transparent retries and query caching. Use a separate connection pool and deployment identity for cleanup.

```ts
import { postgresMcpCommands, prunePostgresMcpCommands } from "@admetos/sdk/mcp-commands";

// With node-postgres Pool. Keep statement text and bound parameters separate.
const commands = postgresMcpCommands(async (text, values) =>
  (await productPool.query(text, values)).rows);
// Pass commands to createMcpProduct. Only in the maintenance job:
const expired = await prunePostgresMcpCommands(async (text, values) =>
  (await cleanupPool.query(text, values)).rows);
```

The SDK returns fixed SQL with `$1`, `$2` and `$3` placeholders. The adapter must preserve exact strings, native boolean values and returned rows. It must reject on failure. No automatic takeover after loss of a reply. The role grants restrict columns. They do not constrain which workspaces a trusted service can address. Restrict membership in these roles to the product service and job respectively.

## Check before connecting the product

With the kit packages installed, use a disposable database running the same schema and driver settings as your product. Run the following in an isolated test harness. Each handle must reach the same primary. The harness owns connection cleanup.

```ts
import { verifyMcpCommands, verifyMcpCommandOrder } from "@admetos/conformance";

const report = await verifyMcpCommands({ open: i => openTestStore(i) });
if (!report.ok) throw Error("Command store check failed at " + report.stage);
const sequence = await verifyMcpCommandOrder({ open: i => openTestStore(i) });
if (!sequence.ok) throw Error("Overlapping calls did not match the state machine");
```

Supply `openTestStore` in the test project. The check makes real writes for synthetic tenants. The first check leaves one completed and two unresolved operations. The mixed check leaves one additional completion. Drop the disposable database afterwards. Passing the test confers no access or approval.

## Effect boundary

Authenticate the caller, recheck product permissions, validate input and use the verified tenant, operation id and digest from the SDK. Only a confirmed `start` may enter the handler. A duplicate, conflict, exception, timeout or missing receipt never permits another attempt. Keep the same operation id as the downstream idempotency key. Where possible, commit the domain update and an outbox entry atomically and use an idempotent consumer. Record completion after durable acceptance.

A submitted operation may or may not have reached the business system. Reconcile it against product records before any intervention. No expiry resets pending work. Keep completed rows beyond the gateway's 30-day recovery window. The example maintenance function removes up to 1,000 completions older than 35 days per call. Extend retention when a provider, restore procedure or regulation needs longer. A restore or failover that can discard committed guards must stop writes until reconciliation. Never expose this table as a public tool or put arguments, tokens or results in it.

## Single-use reads

Apply `redemptions.sql` after the optional command migration, under the migration owner. Grant the non-owner runtime role only `USAGE` on schema `admetos_mcp` and `SELECT, INSERT, DELETE` on `admetos_mcp.read_redemptions`. Require row security. Pass `redemptions: postgresMcpReadRedemptions(query)`. Use a parameterized autocommit driver to the primary.

Configure `createMcpProduct` from `@admetos/sdk/mcp` before accepting keys with lifetime read grants. Run `verifyMcpReadRedemptions({ open })` from `@admetos/conformance` on an isolated primary first. Each call to `open` should return an independent adapter on that same store. No business data is needed.

A positive reply must mean a committed first use. Missing storage, unknown outcomes, duplicates and expiry stop dispatch. Keep accepted tickets for at least ten minutes past expiry. A grant is spent even if delivery fails. Never retry an uncertain claim or reinitialize the table during failover.
