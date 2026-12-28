# Select webhook subscribers

[Set up a webhook](registration.md) · [Run a pull worker](consumers.md) · [Pilot and operations](operations.md) · [Protocol](protocol.md)

A person or an agent saves a note. The workspace has thousands of subscriptions, but only one application asked for this change. The bus can look up six strings in that workspace and find the matching endpoints. The number of subscriptions it must **deliver to** is still open-ended.

Begin with a narrow manifest filter and `webhookInbox` from `@admetos/sdk/inbox`. For new registrations [prepare and save the key](registration.md) before activating delivery. Use `npm run demo:inbox` from the installed Field Notes project to try a lost acknowledgement. The rest of this chapter is for teams building a local dispatcher or operating Events.

## Verify one delivery

For an application, prefer `webhookInbox`. It limits the request to 512 KiB and checks the signature field before reading a key. It checks the time again when verifying the original body. The header must contain one `t=<seconds>,v1=<tag>` in that order. The timestamp is a nonnegative safe integer in decimal, with no redundant zeroes. The tag is 64 lowercase hexadecimal digits. Header names are case insensitive. A comma joining repeated header values makes this field invalid. Configure the HTTP edge to reject duplicate fields if the framework keeps only the first or last.

If you own a lower-level HTTP adapter, read the body exactly once with `readUtf8` from `@admetos/sdk/http`. Supply a byte limit and the request's abort signal. Preserve whitespace, line endings and Unicode. Reject invalid UTF-8 and a byte order mark on a JSON envelope. A replacement character is valid when actually sent. A decoder that inserts one on error can change which text gets authenticated.

Pass the same text, the key for the subscription and the original header to `verifyWebhook` from `@admetos/sdk/webhooks`. The key is the complete secret string. Use a local trusted clock in whole seconds. The default window includes both edges at ±300 seconds. An explicit `toleranceSeconds` can be any whole number from 0 to 300. Never take `nowSeconds` or the tolerance from the delivery. Use the runtime's clock in service code.

Only after verification, validate the envelope, publisher, type, audience, workspace and current installation. Treat the subscription header as an [untrusted selector](registration.md). During rotation keep the set of matching keys small and bound to that subscription. Record the event id and effect atomically within the workspace and consumer. A fresh signature can accompany an already committed event. A signature alone cannot authorize a tool call.

## Six names for one event

For `com.admetos.notes.note.changed` the complete v1 lookup is as follows.

| Subscription filter | What it selects |
|---|---|
| `com.admetos.notes.note.changed` | This exact change |
| `com.admetos.notes.note.*` | Every verb for the publisher's note entity |
| `com.admetos.notes.*` | All events from this publisher |
| `com.admetos.*.note.changed` | A note change from any publisher |
| `com.admetos.*.note.*` | Any verb on a note from any publisher |
| `com.admetos.*` | Every type, still subject to audience restrictions |

The event has exactly three variable segments. One exact filter can match it. A trailing wildcard can begin at three boundaries after the namespace. A publisher wildcard paired with the entity can name this verb or any verb. That exhausts the forms the v1 forward matcher accepts for a valid type. Each form can belong to a different subscriber. A longer prefix such as `com.admetos.notes.note.changed.*` would need another dot. The schema accepts `com.admetos.*.*`, but it matches none of these event types.

Keep the workspace in the lookup. Keep **every** matching subscription, even when several endpoints use the same filter. The example only selects potential handlers for an already admitted event. Each store operation should read one consistent snapshot.

```ts
import { filtersForEventType, matchesFilter } from "@admetos/contracts";

type Handler = { id: string; orgId: string; filter: string };
interface Subscriptions {
  byFilter(orgId: string, keys: readonly string[]): Promise<Handler[]>;
  all(orgId: string): Promise<Handler[]>;
}

export async function candidates(
  db: Subscriptions, orgId: string, storedType: string,
) {
  const keys = filtersForEventType(storedType);
  const rows = keys === null
    ? await db.all(orgId)
    : await db.byFilter(orgId, keys);
  return rows.filter(row =>
    row.orgId === orgId && matchesFilter(row.filter, storedType));
}
```

Use a separate validated `TypeFilter` for each stored subscription. Validate new events with `EventEnvelope`. A type outside that grammar or longer than 200 characters yields `null`. For existing history the example then uses the original matcher. On the wire, reject invalid new events. No subscription or event format changed.

## From a name to a delivery

1. **Select in one workspace.** The Events worker uses exact keys against the active subscription index. On a verified installation removal from Accounts it also reads disabled rows for the removed app whose reason is `uninstalled`. These sets cannot overlap. A single SQL statement binds 7 or 15 parameters.
2. **Check the actual request.** The bus checks the type again, enforces restricted audiences and resolves current installations. A missing installation and a narrower grant have separate disable reasons. An unavailable directory retries the message before sending anything.
3. **Check the last notice separately.** Only Accounts can establish that this is the exact workspace, app and removed installation. The removed grant must cover the filter. A disabled endpoint must have been disabled for uninstallation at or after the recorded removal. Earlier history stays out of the queue.
4. **Keep endpoint state independent.** Timers, pauses, held deliveries and in-flight limits belong to each subscription. First attempts leave its backlog oldest first. Arrivals can repeat or arrive out of order. The bus rechecks the grant at delivery. No ordering between endpoints is promised.
5. **Commit locally.** Verify the webhook over its original bytes, bind the key to a current installation and reduce it with the inbox marker in one transaction. Share a logical consumer across overlapping paths implementing the same change. Never send an external effect inside the transaction.

An event type identifies possible work. It never authorizes an agent to act as its publisher, subscriber or original actor. A follow-up tool call uses its own principal and the target product's current authorization.

## What happened in a local worker

These are **selection reads** reported by local D1, before admission or delivery. The rows column counts candidates crossing into the worker. The stored reports include the installation checks, timers, retry outcome and a digest of the queue decisions. The worker used a synthetic directory and transport.

| Fixture | Rows before → after | Reads before → after | Result |
|---|---:|---:|---|
| One matching subscription | 1 → 1 | 2 → 8 | One delivery |
| One match among 33 | 33 → 1 | 34 → 8 | One delivery |
| No matches among 4,096 | 4,096 → 0 | 4,097 → 6 | Empty queue |
| One match among 4,097 | 4,097 → 1 | 4,098 → 8 | 681,503 → 172 bytes of candidate JSON |
| 4,108 mixed subscriptions | 4,107 → 9 | 4,108 → 21 | Six deliveries, one pause, two disabled |
| 32 matching endpoints | 32 → 32 | 33 → 39 | 32 deliveries |
| Restricted type | 4,098 → 2 | 4,099 → 10 | One permitted app |
| Removal with active and disabled matches | 4,101 → 4 | 4,104 → 19 | Two final notices and one ordinary send |
| 4,096 matching historical rows plus one current | 4,097 → 4,097 | 4,098 → 4,110 | One final notice |

Compare [the original](evidence/webhooks-before-d1-node22.json), [the indexed query](evidence/webhooks-current-d1-node22.json), [the old schema](evidence/webhooks-fallback-d1-node22.json) and [one index only](evidence/webhooks-rolling-d1-node22.json). The query plans in these reports come from a parallel Node SQLite store with identical migrations. Only the worker reports contain D1 read counters. JSON bytes measure the selected fields in these ASCII fixtures, excluding protocol overhead.

Before the admission change in revision 1.18, the local test with 32 matches made 130 successful database calls across the whole handler. Genuine broadcasts, grant lookups and retained histories remain capacity concerns. The service limits active subscriptions to 50 per app in a workspace. Many apps can still subscribe to one type. Use [pull delivery](consumers.md) where workers need to claim bounded batches.

### Alternative indexes

An independent [SQLite comparison](evidence/webhooks-sql.json) kept one, 32, 4,096 or 65,536 active rows in one workspace. The two additional partial indexes occupied 8,192 bytes in the smallest fixture and 3,477,504 bytes in the 65,536-row single-match fixture with 4 KiB pages. The inputs included a foreign workspace. Real sizes depend on key lengths, occupancy, churn and page size.

| 65,536 active rows | Original VM steps | New VM steps |
|---|---:|---:|
| No match | 720,910 | 80 |
| One match | 720,910 | 90 |
| All match | 720,910 | 720,975 |

A global sort took 1,900,629 steps for the dense case. The bus already orders each subscription's backlog independently. A single combined index scanned historical rows from unrelated apps. After `ANALYZE` on one repetitive history, the planner took 53,429 steps automatically and 187 with both targeted indexes selected. A [second SQLite build](evidence/webhooks-sql-346.json) took 53,409 and 187. SQLite VM steps count instructions. They cannot predict latency, D1 billing, replication cost or wall-clock throughput.

## When a delivery can leave the queue

Each workspace sets an in-flight ceiling per subscription, ten by default. A retry still occupies its place. At the ceiling, the bus retains new events in order. Pausing stops ordinary sends. A recovery probe tests the oldest waiting event. A successful probe lets the endpoint take work again. The ceiling bounds reserved deliveries. Actual HTTP attempts can overlap after a retry or an uncertain transport result.

Consider a limit of one. Offer A, then B, then A twice more before the first request finishes.

| Step | Sent so far | Active | Waiting |
|---|---|---|---|
| A arrives | A | A | Empty |
| B arrives | A | A | B |
| A arrives again, twice | A | A | B |
| A meets a pause | A | Empty | A then B |
| The recovery probe delivers A | A, probe A, B | B | Empty |

The bus identifies an ordinary send by workspace, subscription, event and a private claim value. The same page may share one value because the first three fields still distinguish the rows. The claim survives retries. It changes when a waiting row is sent again, even if the clock stayed still. A probe belongs to the specific pause that issued it. No internal claim appears in the event, its signature, an SDK receipt or an agent invocation.

Two copies can reach HTTP before either replies. The first valid terminal transaction settles the work. The bus still logs each attempt and retains receipts for actual successful deliveries. A late result cannot clear or create a dead letter, release a newer claim or change the failure count. **The receiver must still deduplicate.** A repeat after settlement can become a fresh delivery.

### How much work does a send require?

Compare [the original admission code](evidence/slots-before-d1-node22.json), [the old code after migration](evidence/slots-upgrade-d1-node22.json) and [the new code](evidence/slots-current-d1-node22.json). The figures below cover admission, excluding subscription lookup, directory calls and HTTP. They count binding calls, local D1 rows and calls to send a queue batch. A call can run several SQL statements. These numbers depend on the fixture and database build.

| Offers | DB calls before → after | Reads | Writes | Batch sends |
|---|---:|---:|---:|---:|
| One empty endpoint | 4 → 1 | 9 → 4 | 6 → 6 | 1 → 1 |
| 32 empty endpoints | 128 → 1 | 350 → 97 | 192 → 161 | 32 → 1 |
| 1,024 empty endpoints | 4,096 → 11 | 11,264 → 3,083 | 6,144 → 5,131 | 1,024 → 11 |
| 32 mixed, limit one | 128 → 3 | 344 → 350 | 160 → 194 | 16 → 2 |
| 32 mixed, limit 100 | 128 → 3 | 2,088 → 1,382 | 208 → 290 | 16 → 2 |
| 100 events for one, limit 100 | 301 → 4 | 5,851 → 1,727 | 600 → 903 | 1 → 1 |
| Full, paused endpoint | 5 → 3 | 20,007 → 14 | 4 → 4 | 0 → 0 |

In the 1,024-endpoint case the new messages totalled 151,477 serialized bytes, up from 104,362. The largest single batch was 14,209 bytes. The payload is a reference to an event. It carries no endpoint URL or signing material. A confirming response from the queue still says nothing about the eventual HTTP result.

The [whole handler](evidence/slots-handlers-current-d1-node22.json) now makes three successful database calls for 32 matches. It looks up the event, selects the subscriptions and admits the deliveries. A newly registered app should still request the narrowest useful filter. The [rollout](operations.md) covers deployments with waiting work.

### Why the physical order matters

The new index groups a workspace and subscription by delivery state. The rows waiting together retain their sequence order. An active count reads the occupied suffix. On a migrated subscription the waiting count can be unknown, so a read falls back to counting real rows. The first change in waiting work measures the queue. Later arrivals and releases maintain that count inside their transaction.

For a queue with 10,000 waiting and a cap of one, the [storage comparison](evidence/slots-pressure-node22.json) held the new program fixed and changed only the layout. Each cell gives local D1 **reads / writes**. The 32 completions include freeing the previous position and sending the next. All six trials ended with 9,968 waiting, one active and one overflow.

| Layout | First send | Full arrival | 32 completions |
|---|---:|---:|---:|
| Prior sequence index | 4 / 5 | 20,016 / 4 | 319,760 / 96 |
| Add active-only index | 4 / 6 | 10,016 / 4 | 288 / 128 |
| Group by state | 4 / 5 | 10,016 / 4 | 288 / 128 |
| Retain both indexes | 4 / 6 | 10,016 / 4 | 288 / 128 |
| Group and maintain count | 4 / 5 | 15 / 4 | 320 / 160 |
| Both indexes and count | 4 / 6 | 15 / 4 | 320 / 160 |

The preview keeps the original index for compatibility. Maintaining the count trades extra writes for bounded work on an already measured queue. Check migration cost and query plans with actual data. A scan of old waiting rows can still occur during recovery, expiry and reporting.

## What a receiver can rely on

In the [installed replay](evidence/slots-inbox-node22.json) two workspaces used the same URN and first event id. A human created a note. An agent responded to that event in the first workspace using `deriveEvent`. Seven signed POSTs produced three committed effects. The same two effects in the first workspace shared one address. The second workspace had its own copy.

| Receiver or transport event | Service observation | Committed effects so far |
|---|---|---:|
| User creation commits, HTTP acknowledgement lost | No status, retry in 30 seconds | 1 |
| Receiver reopens SQLite and sees the same id | 204 | 1 |
| Fan-out repeats after completion | 204 | 1 |
| Agent reply reaches a withdrawn local grant | 403, dead letter | 1 |
| Authorized replay, reducer fails after writing | 503, local transaction rolls back | 1 |
| Retry after reopening the database | 204 | 2 |
| Same first id in another workspace | 204 | 3 |

Verify the exact signed bytes before routing. Use the same durable store for the same logical consumer and record, including across push and pull. Check the installation lifetime in the transaction that writes the marker and product change. Keep receipts for the full replay horizon. Send external effects through a durable outbox with provider idempotency. Recover ambiguous outcomes before retrying irreversible work.

The replay used the installed Field Notes libraries and one extra local test subscription. Workerd ran the Events handlers and local D1. A service binding handed the request to the SDK. The account directory, actor verification, DNS, queue and faults were fixtures. [Repeat the checks](verification.md) to inspect the migration case, including outstanding deliveries and a probe from the previous Worker.

## Verify the decision

From the kit root after installing Job Desk, run these commands.

```sh
node checks/sdk-filter-keys.mjs job-desk
python3 -IBS checks/sdk-fanout-evidence.py
python3 -IBS checks/sdk-fanout-sql.py --check
python3 -IBS checks/sdk-slot-evidence.py
```

The [installed contract check](evidence/webhooks-keys.json) compares 27 events with 17,657 accepted filter strings. Only the full six-key subset passed for each event. It also tries every positive division of the 200-character limit among the three segments with a fixed alphabet, then appends one character. This finite check supplements the grammar argument. The Python checks reconstruct all 17 expected outcomes from the fixtures and rerun the six query variants. See [verification](verification.md) for the live local harness and [operations](operations.md) for a database upgrade.
