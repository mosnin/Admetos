# Run a pull worker

[Build an app](quickstart.md) · [Protocol](protocol.md) · [Operations](operations.md) · [Verify delivery](pull-checks.md)

A customer can complete a task through the website. An authorized agent can complete it through a tool. A second product may need to update a local count in either case. The agent does not have to stay connected, and a second delivery must leave the count alone.

**Try it from the installed Field Notes directory.**

```sh
npm run demo:worker
```

The example commits a count, loses the acknowledgement, closes the SQLite file and opens it again. The next lease has a new id. The count stays at one. Finally the owner withdraws the position and the old worker can make no further changes. The example runs offline and simulates Events. The [service checks](pull-checks.md) use the same worker with Accounts, a gateway and Events, then check the HTTP protocol separately on local D1.

## Choose how to receive events

| Need | Use | Who manages progress |
|---|---|---|
| Deliver a notification to an existing HTTPS service | `webhookInbox` from `@admetos/sdk/inbox` | Events [selects recipients](webhooks.md) and retries. The app verifies a signature and commits an inbox marker with its work. |
| Read a filtered history, export a window or rebuild a view | `eventReader` from `@admetos/sdk/inbox` | The reader saves a cursor after each durable page. |
| Let one or more workers claim a bounded amount of work | `consumerWorker` from `@admetos/sdk/consumers` | The bus owns the named position and leases. The host owns the schedule and durable reductions. |
| Control renewal, individual settlements or dead letters | `pullConsumer` from the same package | The application coordinates its own leases and local effects. |

Workers on the **same position** divide deliveries. Two positions with the same filter each receive their own stream. Use different logical `consumer` names for independent reductions. Use the same logical name, exact app and workspace, store and reducer when two paths implement the same change. This works during a transition from webhooks to pull. Neither path establishes a total order across transports.

## 1. Review the filter

The optional `src/worker.ts` example keeps Field Notes' existing access notifications on signed webhooks. It adds one receive filter to an alternative manifest. The default build still publishes the original manifest. Compare and review the alternative before registering it.

```ts
import { defineApp } from "@admetos/sdk/app";
import { notes } from "./contract.js";

const base = notes.manifest;
const completed = "com.admetos.operate.task.completed";
const followingNotes = defineApp({
  manifest: {
    ...base,
    mcp: { url: base.mcp.url },
    events: { ...base.events, consumes: [completed] },
  },
  tools: notes.tools,
});
```

`events.consumes` asks to receive event types without declaring a webhook URL for those types. It creates no position or URL. Admetos still requires normal app registration, including the web redirect. Keep the lifecycle channels the product needs for offboarding. A worker that has lost its installation cannot pull its own final removal notification.

Accounts grants `events:subscribe` and a reviewed allowlist. The combined distinct filters from `subscribes` and `consumes` must fit 50 entries. It is one type grant over the existing service. A web subscription inside that grant can also receive the type. A narrower registration can cut off a filter. A wider one requires a new installation decision. A legacy row with no stored filter list continues to use only the legacy declarations until reviewed. A pull worker uses the effective permission for the complete filter. A grant on one exact type cannot authorize a wildcard position.

An event about an agent carries information about a completed action. It does not delegate the agent's credentials. Authenticate the worker as the installed product. Require a fresh authorized caller for any new action. Treat event data, links and operator diagnostics as untrusted. Review selected fields before supplying any to a model.

## 2. Provision one position

Use a current, narrowly scoped Events machine token for the installed workspace and app. The host can supply a token function which refreshes and caches by exact installation, audience and scopes. Keep the client secret on the server. Never put the token in the saved binding.

```ts
import { consumerRegistry, type RegistryOptions } from "@admetos/sdk/consumers";

async function provision(connection: RegistryOptions) {
  const registry = consumerRegistry(connection);
  return registry.ensure("task-counts", {
    filter: "com.admetos.operate.task.completed",
    start: "now",
    leaseSeconds: 60,
    maxAttempts: 3,
  });
}
```

- `start: "now"` chooses the workspace log head at insertion. `"beginning"` includes retained history. An existing position keeps its progress. Repeating `ensure` does not rewind the log. A lost creation response calls for `inspect(name)` and review.
- Compare `created` and **all** the returned `binding` fields with the intended deployment and previous binding. Pin the returned id. `registry.list()` gives current covered bindings without one lag query per name. A name can be reused after deletion. An existing position with a different policy returns a conflict.
- Record the reviewed binding, effective filters and current local `GrantRevision` on each responsible owner. Use the product's current installation lifetime and revision. A row id in Accounts can survive reinstall. The local lifetime changes. Update and withdraw this policy through a trusted path.
- Start the worker from durable state. Do not auto-create a position when a poll fails, a position disappears or a newer deployment begins. Require an explicit decision about any gap, overlap or replay.

## 3. Commit the local change

The generated worker's `approvePosition` runs on the trusted setup path. `openTaskWorker` reads its saved position. Its `current` callback reads the approval and `taskAccess.grant(tx, orgId, "events:subscribe")` again **inside** the transaction for each delivery. It returns `null` if the local installation or approval has changed.

```ts
import { openTaskWorker, type TaskConnection } from "./worker.js";
import type { AtomicStore } from "@admetos/sdk/storage";

export async function handleWake(
  connection: TaskConnection, store: AtomicStore, signal: AbortSignal,
) {
  const worker = openTaskWorker(connection, store);
  return worker.run({ max: 10, timeoutMs: 8_000, signal });
}
```

A custom `consumerWorker` takes the same connection, a manifest, an exact binding, a grant, one `store` or `ownerFor`, a synchronous `current` and a synchronous `apply`. Its local access check matches the installation lifetime, revision, full position and an effective filter that covers the entire requested stream. Keep the projection fresh. Fail closed if you cannot establish current access. A stale copy can remain stale even after a remote change.

`apply(tx, event)` gets a frozen, validated envelope. Check domain-specific schema, subject and version rules before changing product state. Store an outgoing intent in the same transaction if another service must be contacted. Calling a network service inside a transaction would put its effect outside the rollback boundary.

The product state and a digest of the original event commit together. The marker key includes the app, logical consumer (default `"app"`), workspace and event id. A different lease, rotated webhook secret or recreated bus position leaves this key unchanged. A repeated id with a different authenticated envelope is a conflict on that owner. Missing defaults and explicit defaults can differ in the original. Preserve the exact stored event across transports.

## 4. Interpret a pass

A pass makes one pull, zero or one acknowledgement and zero or one negative acknowledgement. Local transactions run sequentially. No hidden timer keeps the process alive. An invalid batch fails before any event reaches an owner. `AdmetosError.sent` means the request reached fetch. Even a failed pull may have acquired leases.

| Local outcome | What to do |
|---|---|
| `applied` or `duplicate` | A new commit or a matching marker was found. Check the acknowledgement result. |
| `conflict` | The same id carried a different envelope. Inspect the origin and retention history. A delayed negative acknowledgement is requested. |
| `failed` | The reducer, store or alarm could not confirm a result. A commit may already exist. Expect a retry or a dead letter. |
| `withdrawn` | Stop this deployment and reconcile local grants. The worker leaves this lease alone. |
| `not_attempted` | The pass stopped before starting that item. Let the bus recover the lease. |

Each result also has an `action` and a `settlement`. Only `accepted` confirms that Events changed the lease in that request. `stale` means this handle no longer qualifies. `not_sent` leaves the work unsettled by this worker. `unconfirmed` includes an acknowledgement accepted just before the reply was lost. The second settlement group is skipped if the first failed. Inspect `error` and `retryAfterMs` when present. A cancellation or deadline after pull yields a frozen partial report with `stopped`. The bus and local database cannot commit atomically together.

The report omits raw errors, payloads, access tokens and lease handles. Treat event ids and timing as sensitive. Collect bounded outcome counts, oldest age, retry reasons and grouped durations. Keep identifiers out of metric labels.

## 5. Schedule and recover

Use a finite worker pool. Respect `Retry-After`, add jitter to idle or contended polls and cap retries. `full` means the outstanding limit was reached. `contended` means the observed position changed before the claim. An empty batch can also mean a blocked subject, a delayed item or an exhausted scan window. Check the next pass. The report's lag was measured at pull time, before settlement. Read `status()` for a later observation.

Choose batch size from measured processing time, the service's payload limits and owner pressure. The default pass takes up to 10 events and 10 seconds. A call can set 1–100 events and at most 120 seconds. Raw pull responses have a byte limit of 32 KiB plus 512 KiB per requested item, capped at 12 MiB. The shared parser also bounds nesting and node count. Use smaller batches for complex envelopes. A synchronous callback cannot be preempted. Bound it separately. Provide margin before the lease expires.

For longer work, use `pullConsumer({ binding, token, ... })` and explicitly `extend` live handles. `ack`, `nack` and `extend` return disjoint `accepted` and `stale` arrays covering every selected handle. An expired, unreassigned handle can still acknowledge an event. It cannot recreate an active lease by extending or delaying it. A worker can lose the lease while still executing. Keep the durable commit guard.

`deadLetters({ after, limit })` returns failures oldest first. Review the cause, fix the receiver and check the current grant. `redeliver(id)` includes earlier eligible failures for that subject, up to 100. `redeliverBatch()` selects up to 100 oldest eligible events across subjects. Another operator can win. Inspect the returned ids and the audit. A replay rejoins in log order for future leases and starts with fresh attempts. It cannot undo a later effect that has already happened. Require product revision checks or rebuild deliberately. `remove()` deletes this consumer's pending deliveries and failures. Archive and reconcile first.

## 6. Place the inbox

A small deployment can use one dedicated transactional store. To select an owner per delivery, supply the **same** `ownerFor` to the worker and webhook inbox. Resolve it synchronously after authentication and validation.

| Event subject | Trusted placement input |
|---|---|
| Valid Admetos URN | `kind: "record"` and the full `{ orgId, subject, home }` from [geometry v1](geometry.md) |
| Opaque value including the empty string | `kind: "subject"` with the exact workspace and subject |
| Absent | `kind: "event"` with the workspace and event id |

Choose one consistent mapping. A home is only a coordinate. Keep the exact keys. Store one marker and its effects on the same owner, including after a move. A changed subject for the same event id can select another owner. Routed deduplication therefore depends on immutable event identity at the source. Use one store or a durable event directory if subject stability cannot be guaranteed. No cross-owner uniqueness check runs in the SDK.

The resolver returns `{ store, alarms? }`. Use the producer guard of that owner if the transaction can schedule work. The dedicated [record split adapter](owners.md) rejects mixed rows. Use a separate inbox store and a reviewed migration for any markers, product state and schedules it owns. Decide retention from the longest allowed replay, backup and recovery window. Deleting a marker can enable a second reduction. Implement withdrawal and erasure for both product rows and markers.

## Wire contract

Use the portable [request](../../../schemas/consumer-request.v1.schema.json), [binding](../../../schemas/consumer-binding.v1.schema.json) and [batch](../../../schemas/consumer-batch.v1.schema.json) schemas and the semantic checks in the [wire cases](interop.json). For the request, `consumerVersion` is 1. A saved binding includes `id`, `createdAt`, `name`, `orgId`, `appId`, `filter`, `maxAttempts` and `leaseSeconds`. Only creation carries `start`.

```text
GET     /v1/consumers?view=bindings
PUT     /v1/consumers/{name}/instance
GET     /v1/consumers/{name}/instance

GET     /v1/consumers/{name}/instance/{id}
DELETE  /v1/consumers/{name}/instance/{id}
POST    /v1/consumers/{name}/instance/{id}/pull
POST    /v1/consumers/{name}/instance/{id}/ack
POST    /v1/consumers/{name}/instance/{id}/nack
POST    /v1/consumers/{name}/instance/{id}/extend
GET     /v1/consumers/{name}/instance/{id}/dead-letters
POST    /v1/consumers/{name}/instance/{id}/dead-letters/{dl_id}/redeliver
POST    /v1/consumers/{name}/instance/{id}/redeliver
```

Every exact reply echoes the binding, except deletion which returns it under `removed`. Require the matching workspace, app, name, instance, policy and creation timestamp. Verify the request cap, increasing lease sequences, distinct event ids, one entry per present subject, attempt bounds, source, type, allowed recipient, body sizes and exact settlement partition. Older handlers cannot interpret the new paths. Never retry a failed action through the old name-only route.
