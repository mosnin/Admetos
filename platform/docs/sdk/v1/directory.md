# Place membership checks

[Architecture](README.md) · [Geometry](geometry.md) · [Protocol](protocol.md) · [Replay the tests](range-checks.md)

Keep a small team's membership next to its records. One current transaction on a single writer is simpler and closes the gap between checking a permission and using it. Add a directory only if the cost of refreshing the same roster on many owners justifies a separate private lookup.

An application has two different reasons to route a request. The **record** needs one order for every person or agent changing it. The **principal** needs one authoritative membership check across many records. Choosing the same number of groups for both does little to keep those lookups local.

## Choose the placement

| Situation | Starting point | What to measure |
|---|---|---|
| Five people and one agent | Keep enrollment in the same store as the product. Use `registry.authorize` at the service and in the transaction. | Local grant changes, transaction time, recovery |
| A large roster on many record owners | Use `principalHome`, an authenticated directory and fresh installation observations. | Active owners, roster rows and updates, lookup latency, source lag |
| A busy agent requesting many records | Limit the agent's concurrency. Consider grouping overlapping queries at its directory owner. | Fresh questions, requests, bytes, per-call delay, denied and abandoned checks |
| Unrelated people on many owners | Keep one lookup per request unless a replay shows enough overlap. | Distinct workspace and destination pairs in one short window |
| A workflow cannot tolerate withdrawal lag | Put the relevant mutation of access and the product commit under one ordering authority. | Demonstrate the actual order across withdrawal and use |

Each verified principal has an application-specific [home](protocol.md) in a separate private namespace. The full workspace, kind and id are still the key. The two coordinates below are independent.

```ts
import { geometry } from "@admetos/sdk/geometry";
import { principalHome } from "@admetos/sdk/lifecycle";
import { notes } from "./contract.js";

const appId = notes.manifest.id;
const orgId = "org_example1";
const subject = "urn:admetos:" + appId + ":note:42";
const actor = { kind: "person", id: "usr_example1" } as const;
const note = geometry().route(orgId, subject);
const home = principalHome(appId, orgId, actor);
if (!home.startsWith("v1/") || note.cell !== "") {
  throw Error("Unexpected placement");
}
```

### Can pairing machines avoid remote checks?

In the [paired replay](verification.md), every person reads their own profile and an agent reads the same profile once. One agent covers up to 100 records. All belong to a single workspace. Fix record groups on separate machines. Give each machine room for one directory group. Compare putting matching prefixes together with the best one-to-one assignment for **this** read pattern. Each question counts once.

| People | Groups on each side | Checks | Local by prefix | Most local by pairing | Directory groups moved |
|---|---:|---:|---:|---:|---:|
| 5 | 1 | 10 | 10 | 10 | 0 |
| 5 | 4,096 | 10 | 0 | 5 | 10 |
| 1,000,000 | 4,096 | 2,000,000 | 494 | 10,598 | 4,087 |
| 1,000,000,000 | 64 | 2,000,000,000 | 31,250,201 | 31,349,602 | 61 |
| 1,000,000,000 | 4,096 | 2,000,000,000 | 489,357 | 652,556 | 4,096 |

With 4,096 groups and a billion people, every directory group contacted every record group. Even the best assignment kept only **0.0326%** of those checks local. Moving all 4,096 groups to save 163,199 contacts over this pass is a poor reason to change ownership. Price links, storage, replica freshness and movement independently for the actual traffic. Real teams may share records far more often than this sample. These counts assume a single directory copy and equal positions. They are no bound on a design with additional replicas.

## Send several questions together

The private transport can combine up to 32 independent checks for one application, workspace, layout revision and destination. It cannot extend the age of an answer. A denial stays with its own position. Different arrivals from one agent still need different nonces and fresh authority.

The next two snippets run after the first in the generated Field Notes app. They put two local stores behind one process so the directory boundary can be tested without a network. The roster enrolls a person and admits an agent. The record store receives only an installation snapshot.

```ts
import { batchPrincipalChecks, bindPrincipalBatch } from "@admetos/sdk/lifecycle";
import { memoryStore } from "@admetos/sdk/storage";
import { registry, noteHandlers } from "./server.js";
import { mockIssuer, TEST_AGENT, orgClaim } from "@admetos/conformance";
import { appAudience } from "@admetos/sdk/auth";
import { serveApp } from "@admetos/sdk/app";

const source = memoryStore(), store = memoryStore();
const snapshot = source.transaction(tx => {
  registry.install(tx, {
    orgId, accountsId: "ins_example", expectedRevision: 0,
    scopes: notes.manifest.auth.scopes,
  });
  registry.enroll(tx, { orgId, userId: actor.id, role: "admin" });
  registry.admitAgent(tx, orgId, TEST_AGENT.id);
  return registry.snapshot(tx, orgId, 60_000);
});
if (!snapshot || !store.transaction(tx => registry.applySnapshot(tx, orgId, snapshot))) {
  throw Error("No current installation");
}
const binding = { appId, layout: geometry().layout };
const receive = bindPrincipalBatch({
  ...binding, cell: "",
  check: (name, q, signal) => registry.checkPrincipal(source, name, q, signal),
});
const transport = batchPrincipalChecks({
  ...binding, capacity: 64, size: 32, waitMs: 2, timeoutMs: 500,
  send: (batch, signal) => receive(structuredClone(batch), signal),
});
const access = registry.directory({
  store, maxAgeMs: 500, check: transport.check,
  permit: (_tx, request) => request.principal.org.id === orgId &&
    request.action?.tool === "get" && request.action.target === subject,
});
```

Use the directory at **both** checks. The service obtains a fresh answer. The record transaction verifies the current local rules and the lifetime of that exact answer again. This fixture permits a single read on one note. It rejects any other action, including discovery. Design separate policies for each operation in a deployed application.

```ts
const issuer = await mockIssuer();
const service = serveApp(notes, {
  issuer: issuer.issuer, jwks: issuer.jwks,
  authorize: access.authorize, handlers: noteHandlers({ store, current: access.current }),
});
const scope = { audience: appAudience(appId), scope: "context:read" };
const person = (sub: string) => issuer.accessToken({
  ...scope, sub, org: orgClaim(orgId, "admin"),
});
const tokens = await Promise.all([
  person(actor.id), issuer.agentToken({ ...scope, org: orgId }), person("usr_missing1"),
]);
try {
  const statuses = await Promise.all(tokens.map(async (token, id) => {
    const answer = await service.fetch(new Request(notes.manifest.mcp.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify({
        jsonrpc: "2.0", id, method: "tools/call",
        params: { name: "get", arguments: { urn: subject } },
      }),
    }));
    await answer.text();
    return answer.status;
  }));
  if (statuses.join(",") !== "200,200,403") throw Error("Check the three enrollments");
} finally {
  transport.close();
}
```

A real receiver obtains the app, layout and leaf from a trusted local binding. At a non-root cut the private client routes the packet to the authenticated service for that leaf. An owner that holds several homes can resolve each exact name locally. If each name already implies a separate remote call, an extra forwarding service can cost more than it saves.

## Decide whether the wait pays

The [installed service trial](verification.md) limited the local connection pool to eight simultaneous requests. It added eight milliseconds per private envelope for this comparison. Each row shows the median across twelve local trials on two stores and two Node versions. The third column assumes a scheduler that knows the wave in advance. The fourth uses the actual timer.

| Field Notes calls | Directory groups | Minimum requests | With a 2 ms timer | Elapsed individually | Elapsed grouped |
|---|---:|---:|---:|---:|---:|
| Five people | 1 | 1 | 1 | 17 ms | 20 ms |
| 256 people | 1 | 8 | 8.5 | 594 ms | 427 ms |
| 256 people | 64 | 110 | 132 | 551 ms | 562 ms |
| 256 people | 4,096 | 251 | 252 | 611 ms | 654 ms |
| 256 calls from one agent | 4,096 | 8 | 8 | 553 ms | 399 ms |

A fractional median lies between the two middle integer observations. Grouping adds metadata and waiting. A two-millisecond timer can also fire late when a process is busy. More requests can be faster if their owners already run in parallel. Even the repeated agent sent **more body bytes** with grouping. Rehearse the actual transport, client deadlines and writer load before enabling it.

## Bound each side

- **Place.** Use one client per authenticated destination set and trust domain. Only share between requests when the runtime permits cross-request I/O. In a request-scoped worker, keep unrelated invocations separate. Keep a dedicated path for withdrawals and emergency stops.
- **Wire.** Use the [private request](../../../schemas/principal-batch.v1.schema.json) and [result](../../../schemas/principal-batch-result.v1.schema.json) schemas. Bound both bodies before parsing, for example to 256 KiB each. Enforce the [semantic checks](protocol.md) in addition to shape. Never expose the batch port to user or model input. Exclude bodies, timings by identity, ids and decisions from public telemetry.
- **Queue.** Choose a capacity of 1 through 4,096 questions, covering both pending and dispatched work. Choose a batch size of 1 through 32. Zero wait schedules a microtask. A positive wait uses a timer of 1 through 10 ms shorter than the adapter deadline. A full batch leaves immediately. The transport must limit concurrent connections and enforce its own resource budgets.
- **Age.** Choose separate local deadlines of 1 through 5,000 ms. The outer directory charges authentication evidence preparation, queueing and use from the start of its check. The adapter starts a separate budget when it receives the question. A positive answer must be checked no earlier than that instant. Clock skew can deny valid work. The first expiry wins.
- **Cancellation.** Stopping a queued call frees its slot. Stopping an active caller ends only that wait. The shared signal aborts after the last waiter leaves. Resolve the host's `send` promise only after its work settles. A deadline cannot prove remote completion. There is no automatic replay. A stuck transport retains capacity. Monitor `stats()` and isolate or drain the owning process.
- **Upgrade.** Install and test the receiver before the opt-in client. Pin one layout on each side. For a cut change, stop accepting new batches on the old binding, drain all calls and fence the old authority. Then establish the new map and refresh the roster before admitting work. `close()` cancels outstanding callers. To drain without cancellation, stop intake and wait for `waiting` and `inFlight` to reach zero first. Reverting to the single-check port requires no record or enrollment migration.
