# Convex product command store

Merge only the `mcpCommands` table and both indexes from `schema.ts` into the product's existing schema. Copy `mcpCommands.ts` and `mcpAdapter.ts` next to it. Use matching versions of `@admetos/contracts` and `@admetos/sdk`. Regenerate the product's Convex types and verify the deployment build on a disposable development instance first. Leave the query, both write mutations and the maintenance mutation internal.

```ts
import { internal } from "./_generated/api";
import { convexMcpCommands } from "./mcpAdapter";

// Inside the authenticated product action, using its own ctx:
const commands = convexMcpCommands(ctx, internal.mcpCommands);
// Pass commands to createMcpProduct.
```

A reservation reads the exact indexed tenant and operation inside the mutation that inserts it. Convex can retry that mutation if another writer wins. Keep all external calls and business effects in the action after a confirmed reservation. A duplicate row stops the operation. Investigate data inconsistencies before resuming. Schedule `internal.mcpCommands.prune` separately with an internal cron. Do not allow writes to this table through generic document editing or imports.

For a local harness, each handle can call `convexMcpCommands(testContext, internal.mcpCommands)` in a test action context wired to the same development instance. Run the conformance package from Node outside the production functions bundle. Do not ship development administrative access to the product.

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

Merge the private `mcpReadRedemptions` table and both indexes from `schema.ts`. Keep `redeem` internal. In the authenticated action supply `redemptions: convexMcpReadRedemptions(ctx, internal.mcpCommands)` from `mcpAdapter.ts`. Only the mutation touches the ticket table. One insertion can remove eight expired records in the same bucket as the new ticket. The first fingerprint digit spreads cleanup over sixteen ranges.

Configure `createMcpProduct` from `@admetos/sdk/mcp` before accepting keys with lifetime read grants. Run `verifyMcpReadRedemptions({ open })` from `@admetos/conformance` on an isolated primary first. Each call to `open` should return an independent adapter on that same store. No business data is needed.

A positive reply must mean a committed first use. Missing storage, unknown outcomes, duplicates and expiry stop dispatch. Keep accepted tickets for at least ten minutes past expiry. A grant is spent even if delivery fails. Never retry an uncertain claim or reinitialize the table during failover.
