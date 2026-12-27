# Read one busy job

[Start with one read](first-read.md) · [Check a resident’s result](residents.md) · [Place membership checks](directory.md) · [Divide a busy home](ranges.md)

A forecast finishes. Sixty-four people and agents ask for the same job. Each needs its own permission decision. If all permitted readers can see exactly the same status, one database observation can answer several requests.

**Leave Job Desk on direct reads until exact jobs receive overlapping requests.** Grouping adds waiting and keeps admission slots occupied. A busy workspace can have no overlap at all. The gain depends on the work a product does after checking each caller.

## Enable it in Job Desk

In the [generated project](project.md), put this in a server module beside `src/server.ts`. Keep the existing host, row reader and access checks.

```ts
import { groupReads } from "@admetos/sdk/reads";
import { createService, type Host } from "./server.js";

export function sharedStatus(host: Host) {
  return createService({
    ...host,
    grouping: { groupReads, capacity: 64, size: 8, waitMs: 2 },
  });
}
```

Each service instance owns a queue. Mount the resulting `fetch` as before. `service.reads?.stats()` reports waiting callers, pending groups, callers inside captures and whether the queue is closed. When stopping this instance, stop routing requests to it and call `service.reads?.close()`. Waiting calls receive `capacity_exhausted`. Closing the queue does not shut down the host or revoke an installation.

Omit `grouping` to return to direct reads. The default application has no timer or queue. No manifest, credential, event, protocol or database change is needed. Both modes can operate at once at different hosts with the usual single owner per record. Never clone a writer to add a reader.

## Check whether the view is common

Use one declared read with exactly one required target string. Its output includes the exact `urn`. Both the source and projection must be synchronous. The source returns its **own** workspace, installation id and URN. The handler verifies all three, projects the same fields for every eligible caller and validates the output against the declared schema. `null` means absent.

A job with a common state and version qualifies. A private salary band, “my unread count”, permission-specific fields or personalized redactions can produce different answers for authorized readers. Use separate handlers for those. Keep reads that acknowledge work, issue a credential, mint a prepared position, interpret an entity tag or look up a receipt on their own paths. The SDK can check a declaration and an identity echo. It cannot tell whether a callback has side effects or chooses fields using external state.

For another application, use the same pattern as Job Desk. The following module compiles in the generated project and supplies the local tool handler. Keep the original `serveApp` authorization, installation lifecycle, inbox and erasure wiring.

```ts
import { groupReads } from "@admetos/sdk/reads";
import { jobs } from "./contract.js";
import { access, type Host } from "./server.js";

export function statusHandler({ store, permit, read }: Host) {
  const group = groupReads({
    app: jobs, tool: "status", kind: "job", store,
    capacity: 64, size: 8, waitMs: 2,
    current(tx, ctx) {
      const grant = access.authorize(tx, ctx);
      return grant && permit(tx, ctx) === true ? grant : null;
    },
    load: read,
    project: row => ({ urn: row.urn, state: row.state, version: row.version }),
  });
  return { handlers: { status: group.read }, close: group.close };
}
```

Use only a `ToolContext` from the verified local `serveApp` handler. No submitted object proves identity. Keep this handler on the owner side of a private route. Use an `AtomicStore` or a function choosing that local store by exact address at capture. A stale route must still fail the owner's transaction check.

## One capture, separate decisions

1. Authenticate, admit and authorize **each** request normally. Derive its subject from the declared action. The queue checks the application, read effect, subject, kind, home, scope and agent opt-in. It takes a private copy of the call details and retains the live cancellation signal.
2. Join only an open group for this tool, workspace, full URN, installation lifetime and grant revision. Equal homes, prefixes or workspace roles confer no eligibility. A completed group holds no result for a later arrival.
3. Close the group before invoking the owner. In one serializable transaction, check each active caller against current installation, membership and product policy. Return `null` from `current` for a denial. An exception can fail the whole observation. The owner must invoke the transaction body synchronously and once.
4. Recheck cancellation and expiry before loading. If nobody qualifies, skip the job. Otherwise read once. Check the row, project and detach a frozen reply. Release no value until the transaction succeeds.
5. Recheck each caller before handing the answer back. An earlier access refusal remains a refusal even if a permitted caller's load failed. Missing records produce `not_found` only for permitted callers. A mismatched record, bad output or failed transaction yields no value. Later changes require a fresh observation. A completed observation cannot be recalled.

A [bound agent](residents.md) can send its own valid operation key. It remains on the caller's context during `current`. It never enters the source key, projection or response. The resident host still records the attempt, checks the exact returned record and decides what a model may see. This common observation creates no receipt or replay guarantee.

## Set limits before adding a wait

| Setting | Behavior |
|---|---|
| `capacity` | Required 1–4,096. Count every waiting and active caller across the instance. At capacity refuse new work with `capacity_exhausted`. |
| `size` | 1–32, bounded by capacity. Defaults to the smaller of 16 and capacity. Reaching it closes the group and schedules a microtask. |
| `waitMs` | Required 0–10. Zero schedules a microtask. A positive value requests a timer from the first caller. The runtime can run it late. |
| Upstream admission | Additional limits still apply. The default app holds at most 64 in total and 16 per workspace. A refused upstream request never enters this queue. |

While waiting, cancellation frees one position immediately. An empty group drops its timer. During capture, all positions remain charged until the synchronous transaction returns. A new arrival during a load cannot use that result. Never count a disconnected caller as reclaimed execution capacity while its work is still running. Keep transaction costs bounded, including all of the independent authorization checks.

## Compare the work

The installed Job Desk used synthetic person and agent credentials, individual agent attempt keys and a real application endpoint. In this **controlled** run we advanced timers only after all requests in one wave had arrived or settled. For this experiment the outer gate and the queue each had room for 256. Occupancy on the default gate is smaller.

| Arrivals | Direct loads | Groups of up to 8 | Groups of up to 32 |
|---|---:|---:|---:|
| One person | 1 | 1 | 1 |
| 128 calls for one job together | 128 | 16 | 4 |
| 64 calls, two different jobs at the same home | 64 | 8 | 2 |
| 64 calls, 32 for one job and 32 distinct others | 64 | 36 | 33 |
| 64 calls for 64 jobs | 64 | 64 | 64 |
| 32 calls for one job, waiting for each reply | 32 | 32 | 32 |
| 32 calls for one job in eight waves of four | 32 | 8 | 8 |

For 128 simultaneous calls, the largest groups brought transactions from 256 to 132, product bytes loaded from 154,880 to 4,840 and total store gets from 1,408 to 1,284. The two checks per caller still accounted for 1,280 gets. All 128 replies had to be delivered. Moving a hot job to another writer cannot divide that work. [Directory grouping](directory.md) addresses a different cost and keeps its own checks.

## Compare real waits

The elapsed study used the same local server and signed requests with real timers. Ten repetitions per combination followed one warm-up each. The table shows the median time in milliseconds until all answers arrived, with a 64 KiB private field in each job. Only three short fields were public. Here the grouping limit was 32 and the requested timer 2 ms.

| Runtime and source | One direct | One grouped | Eight direct | Eight grouped | 64 direct | 64 grouped |
|---|---:|---:|---:|---:|---:|---:|
| Node 22 · memory | 1.1 | 3.2 | 4.6 | 6.1 | 34.5 | 32.7 |
| Node 22 · SQLite | 1.0 | 3.4 | 5.1 | 5.6 | 46.0 | 36.4 |
| Node 24 · memory | 0.9 | 3.2 | 4.3 | 5.9 | 31.9 | 24.7 |
| Node 24 · SQLite | 1.1 | 3.9 | 5.0 | 5.8 | 40.8 | 37.1 |

With 64 simultaneous callers this setting needed two or three loads. Arrival at the product depends on the time each request spends being verified. With just a 1 KiB private field, Node 22 memory took 45.0 ms directly and 49.3 ms grouped. Fewer loads do not guarantee lower delay. A microtask alone often collected just one verified request. See the [measurement design and all five policies](verification.md).

The trial deliberately decodes a full stored row. Selecting fewer columns, improving a product index or moving the log elsewhere may save more. It measures one local process and file. It omits live networking, remote policy, deployment costs and other competing work.

## Why use one wait per queue?

For a cost model, give request `i` an interval from its arrival to the latest acceptable start of its load. One instantaneous observation can serve up to `k` overlapping intervals for the same key. Assume no cancellations, no competing work and equal costs. The objective is the fewest loads.

Take the earliest outstanding deadline. Every earlier group can move to that point since none of its members expires sooner. Use available calls with the earliest deadlines first. Fill empty places by moving eligible calls forward. If a later-deadline call is chosen ahead of an available earlier one, swap them. The displaced call is available now and can use the later slot before its deadline. This gives an optimal first group. Apply the same argument to the remaining requests.

With equal waits, arrival order is deadline order. A full group can move earlier to its final member's arrival. With different waits this shortcut fails. At capacity two, take intervals `[0,1]`, `[0,2]`, `[1,1]` and `[2,2]`. Leaving full at zero needs two later loads. Pairing the first and third at one, then the second and fourth at two, needs only two loads in all.

The independent check enumerates 176,004 small inputs and 9,599,692 feasible partitions. Leaving full with deadline priority cost one extra load in 2,919 cases. Using arrival order at the deadline cost one in 20,215. Neither difference occurred in the 1,300 equal-wait cases. This result covers the model. Cancellations, expiring access, timer jitter, scarce admission slots and transaction time break those assumptions.

## Repeat the checks

Install and build `job-desk` as in the [kit](kit.md). From the kit root run these checks. The time study writes local observations. The Python commands use the standard library.

```sh
node checks/sdk-group-guide.mjs job-desk
node checks/sdk-group-read.mjs job-desk > controlled.json
node checks/sdk-agent-read.mjs job-desk --grouped
node checks/sdk-group-read.mjs job-desk --clock > elapsed.json
python3 -IBS checks/sdk-group-evidence.py controlled.json elapsed.json
python3 -IBS checks/sdk-group-evidence.py --schedules
python3 -IBS checks/sdk-group-evidence.py --times
```

The final command shows the retained comparison. Compare your own data under direct service before deciding to wait. Track group occupancy, transaction time, oldest request, denied work, aborted calls and end-to-end delay. Keep record names and operation keys out of metric labels. Reduce the wait or disable grouping if latency or refusals rise. One writer must still serialize changes to this record.
