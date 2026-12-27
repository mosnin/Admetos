# D1 product command store

Review `commands.sql` and include it in a numbered product migration. Use D1's native primary binding for the product Worker. Only trusted code in the product and its maintenance job should have this binding. Keep each product's command namespace separate.

```ts
import { d1McpCommands, pruneMcpCommands } from "@admetos/sdk/mcp-commands";

const commands = d1McpCommands(env.DB);
// Pass commands to createMcpProduct. In a separate scheduled handler:
const expired = await pruneMcpCommands(env.DB);
```

Use a primary read for every observation and follow-up read. Avoid read replicas with unspecified consistency. The local test can open `d1McpCommands(testDb)` for each handle. Ensure the test binding is disposable. Review the actual schema and index even when the migration reports an existing table.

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
