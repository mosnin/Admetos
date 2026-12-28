# Measure a running app

[Build an application](quickstart.md) · [Geometry](geometry.md) · [Operations](operations.md) · [Version history](versions.md)

A caller gets a timeout. The delay chart recovers, yet the next caller gets a busy reply. The first handler may still be writing. **Count requests waiting for a response separately from reservations still doing work.** Then look at where the gate turned work away. This page shows both views in the installed Field Notes app.

For [a gate count](demand.md), obtain one complete, simultaneous private observation with workspace and placement. This meter deliberately omits workspace identifiers. It cannot reconstruct that observation from cumulative totals or independent peaks.

## Add one observer

Start with one gate and one meter per long-lived app instance. Keep the same principal verifier, installation, product policy and store. These excerpts compile together as `src/metrics.ts` in the generated project. Only the first two belong in a service. The third is an offline test.

```ts
import { admission } from "@admetos/sdk/geometry";
import { serviceMetrics, measureAdmission } from "@admetos/sdk/metrics";
import { createService, type Host } from "./server.js";

export function measuredNotes(host: Omit<Host, "onService" | "admission">) {
  const meter = serviceMetrics("field-notes");
  const base = admission({ total: 64, perWorkspace: 16, perCell: 64 });
  const pressure = measureAdmission(base, 3);
  const service = createService({
    ...host, admission: pressure, onService: meter.onService,
  });
  return { service, meter, pressure, base };
}
```

`base` retains the service's single active cell. `pressure` independently observes eight groups by the first three home bits. Neither the measurements nor an export changes a budget. Pass that same wrapper to every request sharing this gate. Apply any reviewed regrouping to `base`. A private owner with its own limit needs its own wrapper. If already using an admission, range or fleet controller, wrap its current port and keep its limits.

Attach the client observer to record each transport attempt. Collect outside a request. Keep the bodies private. Never add a metrics URL to product discovery.

```ts
import { connectGateway, type GatewayOptions } from "@admetos/sdk/gateway";
import type { ServiceMetrics } from "@admetos/sdk/metrics";

export function observedGateway(meter: ServiceMetrics,
                                options: Omit<GatewayOptions, "onRequest">) {
  return connectGateway({ ...options, onRequest: meter.onRequest });
}

export function collect(meter: ServiceMetrics) {
  return new TextEncoder().encode(JSON.stringify(meter.otlp()));
}
```

The SDK makes no export request and registers no global meter, interval or background task. Give the resulting bytes to the host's approved [OTLP/HTTP](https://opentelemetry.io/docs/specs/otlp/) exporter as a JSON `ExportMetricsServiceRequest`. Use a fixed private destination, the metrics path (normally `/v1/metrics`), authenticated transport, `application/json`, a size limit and a bounded queue. Inspect the response, including partial rejection. A successful HTTP status alone cannot establish ingestion. Track exporter failures independently. Keep collection ordered per writer. Skip or coalesce stale snapshots if export cannot keep up. Avoid observing the export itself through the same client.

## Verify the installation

In a disposable project, add this third excerpt. Run `npm run build` and `node dist/metrics.js`. Two independently signed principals read the same synthetic note. An absent credential consumes a slot during verification and never reaches placement.

```ts
import { TEST_ORG, TEST_AGENT, mockIssuer } from "@admetos/conformance";
import { formatUrn } from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import { memoryStore } from "@admetos/sdk/storage";
import { registry } from "./server.js";
import { notes } from "./contract.js";

function check(condition: unknown) {
  if (!condition) throw new Error("Unexpected service observation");
}
const authority = await mockIssuer();
const store = memoryStore();
const orgId = TEST_ORG.id;
store.transaction(tx => {
  registry.install(tx, {
    orgId, accountsId: "ins_metricstest", expectedRevision: 0,
    scopes: notes.manifest.auth.scopes,
  });
  registry.enroll(tx, { orgId, userId: "usr_test0001", role: "admin" });
  registry.admitAgent(tx, orgId, TEST_AGENT.id);
});
const { service, meter, pressure } = measuredNotes({
  issuer: authority.issuer, jwks: authority.jwks, store,
  lookup: () => null,
  permit: (_, request) => request.principal.org.id === orgId
    && request.action?.effect === "read",
});
const grant = { audience: appAudience(notes.manifest.id), scope: "context:read" };
const urn = formatUrn(notes.manifest.id, "note", "welcome");
for (const token of [await authority.accessToken(grant),
                     await authority.agentToken(grant), null]) {
  const headers = new Headers({ "content-type": "application/json" });
  if (token) headers.set("authorization", "Bearer " + token);
  const response = await service.fetch(new Request(notes.manifest.mcp.url, {
    method: "POST", headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "get", arguments: { urn } } }),
  }));
  check(response.status === (token ? 200 : 401));
  if (token) check((await response.json() as {
    result?: { structuredContent?: unknown }
  }).result?.structuredContent);
}
check(meter.stats().received === 3);
check(meter.stats().reserved === 0);
check(meter.stats().dropped === 0);
check(pressure.snapshot().unplaced === 1);
check(pressure.snapshot(0).cells[0]!.accepted === 2);
check(pressure.snapshot().cells.filter(c => c.accepted).length === 1);
check(!new TextDecoder().decode(collect(meter)).includes(urn));
```

## Read one boundary at a time

`serveApp` and `routeApp` call `onService` only for requests at the MCP URL. This excludes manifest reads, login, webhook, Graph, background jobs, journal transactions and the network time after the response is constructed. A front proxy can reject a request before the SDK sees it. Use ordinary HTTP instrumentation there. Measure the product outcome separately, including uncertain changes and reconciliation.

| Observation | When it happens | What to inspect |
|---|---|---|
| `request` | Once at the matched endpoint before transport checks | One role. `app` serves directly, `ingress` is the router and `owner` runs the private handler. A forwarded call typically produces two observations across roles. |
| `reserve` | A local reservation begins, before verifying the credential | Includes time waiting for credentials, input and access. A missing total slot generates no reserve event. |
| `response` | The endpoint has an answer for its caller | Actor and operation only when known. `reserved` says whether the reservation is still held at this moment. Count one answer even on local deadline or caller cancellation. |
| `release` | The reservation ends | Duration from reservation to release. `afterResponse` captures work that ended after the answer. It can remain open across many collections. |

The default observer is absent. Keep a custom callback synchronous and fast. The SDK isolates exceptions and rejected promises. Blocking the event loop still delays application work. Report the entire lifetime to one meter. Its balance checks detect invalid labels, negative times and impossible aggregate transitions. They cannot identify a lost observation or a duplicate that fits another request's place.

### Interpret a response

An HTTP 200 can carry an accepted result, a JSON-RPC error or a known tool refusal. `ok` includes accepted controls and notification acknowledgement, which can run no tool. `invalid` covers malformed, unsupported or unmatched requests and ordinary RPC errors. `denied` means HTTP 401 or 403. `refused` means the endpoint returned a known tool refusal. `busy` means HTTP 429, possibly from the owner. `upstream` includes 502, forwarded 504 and a nested SDK timeout that left the local deadline running. `deadline` and `cancelled` refer to this boundary's timer and caller. `error` covers other server errors.

Use the existing [receipt procedure](approvals.md) after uncertainty. Neither a metric nor the release of a slot proves whether a mutation committed. Do not retry a write on this evidence.

### Export contract for the SDK preview

All names below start with `admetos.sdk.`. Attribute names start with `admetos.`. Resource attributes are a fixed deployment `service.name` (2–40 lowercase letters, digits or hyphens, starting with a letter), `service.namespace=admetos` and a fresh random UUID for `service.instance.id`. Use one writer per process instance and service. Reuse the meter throughout the instance. The scope is `@admetos/sdk` and its package version.

| Name | Type and unit | Attributes | Maximum points |
|---|---|---|---:|
| `mcp.requests` | Counter · `{request}` | role | 3 |
| `mcp.outstanding` | Gauge · `{request}` | role | 3 |
| `mcp.reserved` | Gauge · `{request}` | role | 3 |
| `mcp.after_response` | Gauge · `{request}` | role | 3 |
| `mcp.responses` | Counter · `{response}` | role, actor, operation, outcome | 324 |
| `mcp.response.duration` | Histogram · `s` | role, outcome | 27 |
| `mcp.reservation.duration` | Histogram · `s` | role, release | 6 |
| `client.attempt.duration` | Histogram · `s` | operation, outcome | 48 |
| `client.retries` | Counter · `{attempt}` | operation | 8 |
| `metrics.dropped` | Counter · `{observation}` | none | 1 |

- Server actors are `unknown`, `person` and `agent`. Operations are `unknown`, `control`, `read` and `change`. The nine response outcomes above and `before` or `after` for release complete the vocabulary.
- Client operations are `initialize`, `initialized`, `list`, `call`, `approval`, `events`, `publish` and `token`. Outcomes are `ok`, `busy`, `rejected`, `cancelled`, `deadline` and `error`. A reported attempt includes token acquisition and can end before any send. The client sees transport results, including a possible `ok` for a 200 refusal. A retry is an observed attempt with number above one. Operations need not have the same retry policy.
- Sums are monotone, durations and sums are cumulative, and gauges are current levels. All points in a read have a common end timestamp. Start time for cumulative points stays fixed. The local timestamp advances by at least one nanosecond even if the wall clock repeats or goes backwards. This preserves local order only. Server duration uses the monotonic timer when available. Client durations use the existing client clock. Negative or non-finite samples are dropped.
- Durations are **seconds**, with inclusive upper bounds at 1, 2.5, 5, 10, 25, 50, 100, 250 and 500 ms and 1, 2.5, 5, 10, 30, 60 and 120 seconds. The last bucket contains all larger values. No exemplars. Nanosecond timestamps, integer observations and bucket counts use decimal strings. Counters are exact through the JavaScript safe integer limit. Duration sums are floating point.
- Points appear on first observation. At most **426** per collection for this version, including the drop counter. This upper bound includes syntactically valid combinations that the service does not normally produce. Collector translation to explicit bucket series, process churn and extra resource labels can multiply storage. The SDK never sends trace ids, keys, tool names, inputs, labels supplied by a caller, credentials or positions through this meter. Custom callbacks and the existing raw client event can see a trace id. Keep those paths protected.

## Read a placement snapshot

At observation depth `d` from 0 to 12 the wrapper stores `2^d` terminal cells. It also tracks simultaneous occupancy at each ancestor. A leaf is chosen by the first `d` bits of the verified target's home. Control traffic can use the principal's partition. Two records can have the same home. No per-person history is retained. A pending slot can hold its workspace until released. Numeric arrays use `48 × 2^d` bytes (48 bytes at the root, 192 KiB at 12), excluding wrappers, snapshots and live requests. Each placement updates at most 13 levels plus the cost of deriving the home. A snapshot scans the fixed array, even for a coarser cut. Sample away from the request path.

| Field | Interpretation |
|---|---|
| `offered` | Each call to `prepare` after preliminary transport checks |
| `totalDenied` | No slot, including a retired gate |
| `workspaceDenied` | Slot refused at verified workspace binding |
| `pending` | Held without an established target, including an inconsistent custom ticket until release |
| `unplaced` | Finished without a verified placement or a classified capacity refusal. Includes failed authentication and early exceptions. |
| `cells[i]` | Accepted and refused placements, currently held placements and peak simultaneous held placements in numeric prefix order |
| `active` and `peak` | All live reservations and maximum simultaneous reservations, including work awaiting a target |

For the built-in gates the following equalities hold at each completed operation, including during a regroup.

```text
offered = totalDenied + workspaceDenied + pending + unplaced
        + sum(accepted + refused)
active  = pending + sum(active placements)
```

**Joint peaks cannot be reconstructed by adding leaf peaks.** Let A and B occupy different cells. Start A, then B, then release A. Now repeat with A released before B starts. Both leaves have the same counts, final occupancy and peak of one in the two runs. The actual joint peak is two in the first and one in the second. Ask for `pressure.snapshot(0).cells[0].peak` to see that distinction. The top-level `peak` can be higher again because it includes pending reservations.

Keep snapshots local and private. A small prefix can reveal that one person is active. Never include these coordinates in public labels. Review access, retention and minimum cohort sizes before sharing any aggregate. The SDK exports none of this geometry through `otlp()`.

### Decide what to do next

1. Read the change in cumulative values for the **same instance** and interval. Check for restarts, clock errors and dropped observations first. Avoid adding successive cumulative exports. Combine histogram counts only after converting to equal intervals with the same units and bounds. Compute quantiles after merging. Do not average per-instance percentiles.
2. Look at held and late work by role. A falling outstanding gauge with rising late work calls for inspecting handler cancellation, persistence time and owner health. Check drains before reducing concurrency or moving a writer. A failed exporter alone leaves the state unknown.
3. Inspect changes in `totalDenied` and `workspaceDenied` **before** sizing from placement. A caller refused there has no known target. For placed attempts include busy replies. One million distinct sequential profiles in the [installed sample](evidence/pressure-node22.json) used every 12-bit prefix, at most 296 visits each. One repeated target used one prefix. In the mixed trial, 343,849 refusals would have disappeared from a count of only accepted requests.
4. Local gauges can miss brief spikes. The maximum of separate peaks is a lower bound and their sum an upper bound on a joint peak over aligned, complete, disjoint contributors. Matching a shape or the timestamp on a scrape does not establish alignment. A lifetime peak cannot be differenced into a window peak. Collect a separate closed workload with complete control totals before [reviewing a layout](history.md). A pressure snapshot cannot authorize or price a regroup, provision owners, distinguish every record or forecast traffic.

See [verification](verification.md) for the independent recount and [the kit](kit.md) for offline checks.
