# Select webhook subscribers

[Run a pull worker](consumers.md) · [Pilot and operations](operations.md) · [Protocol](protocol.md)

A person or an agent saves a note. The workspace has thousands of subscriptions, but only one application asked for this change. The bus can look up six strings in that workspace and find the matching endpoints. The number of subscriptions it must **deliver to** is still open-ended.

Most products only need a narrow manifest filter and `webhookInbox` from `@admetos/sdk/inbox`. Use `npm run demo:inbox` from the installed Field Notes project to try a lost acknowledgement. The rest of this chapter is for teams building a local dispatcher or operating Events.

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
| 4,108 mixed subscriptions | 4,107 → 9 | 4,108 → 21 | Six sends, one pause, two disabled |
| 32 matching endpoints | 32 → 32 | 33 → 39 | 32 sends |
| Restricted type | 4,098 → 2 | 4,099 → 10 | One permitted app |
| Removal with active and disabled matches | 4,101 → 4 | 4,104 → 19 | Two final notices and one ordinary send |
| 4,096 matching historical rows plus one current | 4,097 → 4,097 | 4,098 → 4,110 | One final notice |

Compare [the original](evidence/webhooks-before-d1-node22.json), [the indexed query](evidence/webhooks-current-d1-node22.json), [the old schema](evidence/webhooks-fallback-d1-node22.json) and [one index only](evidence/webhooks-rolling-d1-node22.json). The query plans in these reports come from a parallel Node SQLite store with identical migrations. Only the worker reports contain D1 read counters. JSON bytes measure the selected fields in these ASCII fixtures, excluding protocol overhead.

The local test with 32 matches made 130 successful database calls across the whole handler. Genuine broadcasts, grant lookups and retained histories remain capacity concerns. The service limits active subscriptions to 50 per app in a workspace. Many apps can still subscribe to one type. Use [pull delivery](consumers.md) where workers need to claim bounded batches.

### Alternative indexes

An independent [SQLite comparison](evidence/webhooks-sql.json) kept one, 32, 4,096 or 65,536 active rows in one workspace. The two additional partial indexes occupied 8,192 bytes in the smallest fixture and 3,477,504 bytes in the 65,536-row single-match fixture with 4 KiB pages. The inputs included a foreign workspace. Real sizes depend on key lengths, occupancy, churn and page size.

| 65,536 active rows | Original VM steps | New VM steps |
|---|---:|---:|
| No match | 720,910 | 80 |
| One match | 720,910 | 90 |
| All match | 720,910 | 720,975 |

A global sort took 1,900,629 steps for the dense case. The bus already orders each subscription's backlog independently. A single combined index scanned historical rows from unrelated apps. After `ANALYZE` on one repetitive history, the planner took 53,429 steps automatically and 187 with both targeted indexes selected. A [second SQLite build](evidence/webhooks-sql-346.json) took 53,409 and 187. SQLite VM steps count instructions. They cannot predict latency, D1 billing, replication cost or wall-clock throughput.

## Verify the decision

From the kit root after installing Job Desk, run these commands.

```sh
node checks/sdk-filter-keys.mjs job-desk
python3 -IBS checks/sdk-fanout-evidence.py
python3 -IBS checks/sdk-fanout-sql.py --check
```

The [installed contract check](evidence/webhooks-keys.json) compares 27 events with 17,657 accepted filter strings. Only the full six-key subset passed for each event. It also tries every positive division of the 200-character limit among the three segments with a fixed alphabet, then appends one character. This finite check supplements the grammar argument. The Python checks reconstruct all 17 expected outcomes from the fixtures and rerun the six query variants. See [verification](verification.md) for the live local harness and [operations](operations.md) for a database upgrade.
