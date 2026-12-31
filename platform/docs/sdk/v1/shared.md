# Share a record across products

[Architecture](README.md) · [Agent setup](quickstart.md) · [Graph measurements](graph-checks.md) · [Rollout](operations.md)

A task belongs to Operate. A follow-up note belongs to Field Notes. The workspace can show how the two relate without keeping a copy of the note. A host can also ask an agent to draft the follow-up from a single task title.

Run these commands inside a generated Field Notes project on Node 22.20 or later after [installing it](kit.md).

```sh
npm run demo:graph
npm run demo:agent
```

The first command uses a test issuer, a fixture for the gateway and a recording event bus. The installed SDK runs the host, application, proposal review, transaction, delivery and typed read. The second exercises an interrupted change and recovery. No model account is required. A separate repository test connects the same app to real Accounts, gateway and Events handlers on local stores.

## Decide where each field belongs

| Data | Where it goes in the example | Who makes the decision |
|---|---|---|
| Workspace, agent, exact source and destination URNs | Trusted host and app configuration | Product operator |
| Task kind and title | A labelled, untrusted JSON value | Host checks the source and selects fields |
| Draft text | The provider's proposal, then the app's private record and the approved workflow's private state | Host review, gateway policy and product authorization |
| Note existence, fixed title, two URNs and `from` relationship | Event, permitted subscribers and the workspace Graph | Publisher after review of all recipients |
| Current version and request key | Host, authorized call, record and receipt bookkeeping | Host, before the model is invoked |

**Check what a title can contain.** A field selection drops structured identifiers from the model context. It cannot remove a name, link, instruction or account number someone typed in a selected title. Only send text the provider may receive. Render it as untrusted text. Keep credentials, action choices and access decisions out of it.

**Check who can receive an event.** A restricted Graph audience governs Graph reads. The original event, link hints, audience identifiers and previous events can reach subscribers under separate grants. Even a deletion is another event. Keep private fields out of all such payloads. If the existence of the relationship is private, leave it in the product store.

## Read through one authenticated workspace

Use the matching SDK packages from the kit. The following TypeScript blocks can be combined in `src/shared.ts` in the generated example. No block contacts a service at import time.

```ts
import { formatUrn, GRAPH_LIMITS } from "@admetos/contracts";
import { connectGateway, type GatewayOptions } from "@admetos/sdk/gateway";
import { workspaceGraph } from "@admetos/sdk/graph";

export async function taskPanel(
  options: GatewayOptions, issuer: string, taskId: string, signal: AbortSignal,
) {
  const gateway = await connectGateway(options, { signal });
  const graph = workspaceGraph(gateway, { issuer });
  const task = formatUrn("operate", "task", taskId);
  const exact = await graph.object(task, { signal });
  const brief = await graph.brief(task, { signal });
  const page = await graph.related(task, { direction: "incoming", limit: 10, signal });
  return { exact, brief, page };
}
```

Use a trusted Accounts issuer and gateway base. The defaults target the public service. Pass the private origins explicitly when applicable. Use one credential provider for one workspace and principal throughout a client's lifetime. `events:read` is required. A signed agent scope also needs a currently installed agent grant. The gateway uses a machine credential for the workspace. A user or agent cannot assume the Graph at this endpoint will include their personal or team-only cards.

Each response exposes `value` and `untrusted`. Preserve the label with the data. If a later tool call uses the data, pass the label as `untrusted` in the invocation options. The gateway also records its own label before releasing the result. Never turn a returned URL into a service endpoint.

| Method | Meaning | Boundaries |
|---|---|---|
| `object(urn)` | The exact live card, app, kind, updated time and resolver URL | No alias resolution |
| `brief(urn)` | The requested `urn`, its visible canonical `id`, other names, selected card, neighbours, edges, activity and open claims | At most 60 nodes including the root, two steps, ten events, ten claims and 16,000 UTF-16 code units of serialized JSON |
| `related(urn, options)` | One page of incoming and/or outgoing relationships for the exact name | Default 25, maximum 100 per direction. Incoming order is source then relation. Outgoing order is relation then destination. |

Each continuation is optional. It closes over the original client, record, direction, last key and page size. Retain the labels even if the table displays only the titles.

```ts
type Panel = Awaited<ReturnType<typeof taskPanel>>;

export async function moreIncoming(panel: Panel, signal: AbortSignal) {
  const next = panel.page.more.incoming;
  return next ? await next({ signal }) : undefined;
}
```

A continuation reads current data again. An insertion before the cursor can be missed, and a changed audience can change the next page. Use the authorized log and product reconciliation for durable synchronization. A core tool error can mean missing, restricted or unavailable data. The SDK reports `unavailable` without guessing from message text. Do not infer absence or access from that failure.

### Exact names, identity and cuts

A record is identified by the workspace and a complete `urn:admetos:<app>:<kind>:<id>`. Each app speaks for its own names. A `same_as` link is a statement about identity. It can traverse either direction among visible names. The Graph prefers a Govern name, then an Agents name, then lexical order. The canonical name may change with visibility, edits or a cut at 32 names. **Keep the original URN for mutations, receipts, access checks and placement.** Never follow an alias to choose a write target.

For a brief the gateway reads the node and neighbourhood separately. It checks the root names before combining them. These reads do not share a snapshot. A change that preserves the names can still affect the answer. A `truncated` result can omit an alias, neighbour, link, event or claim. To fit the final limit the gateway removes the farthest neighbours and incident links, then older events, claims and other names. It preserves the requested name and can shorten or remove the card. `GRAPH_LIMITS` records service ceilings. A byte limit can reject a reply before a brief exists.

## Publish an owner-ordered view

A normal `records` change can announce a version without publishing a card. The optional `publishView` callback publishes a complete replacement. Pick an event type whose consumers agree to this schema. Declare both the save and deletion types in the manifest. `src/graph.ts` defines `linkedNotes` with these declarations. This is a separate teaching build of the same app. Its wider agent grant and its host-managed lifecycle require their own review. The default manifest stays unchanged.

```ts
import { RECORD_VIEW_SCHEMA, records, type PublishView } from "@admetos/sdk/records";
import type { AtomicStore } from "@admetos/sdk/storage";
import { Note } from "./contract.js";
import { linkedNotes, linkedAccess, type Pair } from "./graph.js";

export function noteProjection(task: string): PublishView<{ text: string }> {
  return () => ({
    visibility: "workspace",
    object: { is: "document", title: "Task follow-up" },
    links: [{ rel: "from", urn: task }],
  });
}

export function sharingStore(store: AtomicStore, selection: Pair) {
  const { orgId, note, task, agentId } = selection;
  const declarations = linkedNotes.manifest.events.publishes;
  if (!declarations.every(d => d.schema === RECORD_VIEW_SCHEMA)) {
    throw new Error("Review event declarations");
  }
  return records({
    app: linkedNotes, kind: "note", schema: Note, schemaVersion: 1,
    store, event: "changed", publishView: noteProjection(task),
    current(tx, request) {
      const { principal, action } = request;
      if (principal.org.id !== orgId || principal.kind !== "agent" ||
          principal.id !== agentId || action?.target !== note) return null;
      return linkedAccess.authorize(tx, request);
    },
  });
}
```

This store is dedicated to a reviewed pair in one organization. Apply the same access conditions at ingress. See `linkedService` for the complete handlers. Use a pure, synchronous projection of the saved value and fixed configuration. The SDK freezes the input, validates the result, checks the declared universal kind and binds the projection to the operation. Do not change the projection for an unresolved intent.

1. On a change the owner commits the record, receipt, publication position and outbox entry together. A save returns a receipt before remote publication. A deletion needs a declared destructive tool. The example exposes no such tool.
2. The publisher rechecks the live installation and uses `events:publish`. It submits marked events separately to `POST /v1/record-views`. A successful response must acknowledge the ordered event IDs and `viewVersion: 1`. A lost acknowledgement is recoverable using the same event. Never downgrade a marked event to the ordinary endpoint.
3. The bus authenticates the publisher and commits a new log row and its Graph effects together. The greatest accepted owner `revision` wins. Its card, visibility and outgoing links replace the previous set. An empty list removes every outgoing link. Another owner's incoming links remain that owner's statements.
4. A lower revision can arrive later and still appear in activity. Its old card cannot restore a deleted view. A higher live revision can. A conflicting reuse of a position or event returns 422 and the whole batch rolls back. Resolve the disagreement before redrive.

| Order | Scope | What it measures |
|---|---|---|
| `version` | Installation and record | Local optimistic concurrency, including tombstones |
| `revision` | Permanent workspace and exact record | Order of complete views across installations and deletions |
| `subject_seq` | Events log for that subject | Arrival order for replay |
| Event time | Writer clock | Display and diagnostics, including skew |

A handler consuming these events should distinguish the four. The following reducer is for one authorized subscription and one exact subject. Verify the signed delivery and its subscription first. Store the returned state and duplicate marker in the same local transaction. Do not expose a subscriber's copy to another principal without a separate product access check.

```ts
import { EventEnvelope, recordViewOf, type RecordView } from "@admetos/contracts";

type Last = { id: string; view: RecordView };
type Stream = { app: string; orgId: string; subject: string };

export function applyView(stream: Stream, prior: Last | undefined, input: unknown): Last {
  const event = EventEnvelope.parse(input);
  const view = recordViewOf(event, stream.app, stream.orgId);
  if (!view || event.subject !== stream.subject) throw new Error("Unexpected stream");
  if (prior && view.revision === prior.view.revision && event.id !== prior.id) {
    throw new Error("Conflicting owner revision");
  }
  return prior && prior.view.revision >= view.revision ? prior : { id: event.id, view };
}
```

For `visibility: "restricted"` send both sorted, distinct audience lists. The Graph permits the owner app and named principals or teams. A tombstone has both lists empty, no card and no outgoing links. History stays in the log. Widening the audience later can make earlier activity visible in the Graph. See the [schema](../../../schemas/record-view.v1.schema.json) and [rollout sequence](operations.md) before changing a publisher.

## Offer one reviewed action

In `src/graph.ts` the host selects an exact source task and destination note. It pins the version, request key, operation and maximum number of calls. The provider sees a title and kind and can propose only a new note value. It never receives a callable gateway or the offer's `respond` function.

```ts
import { draftFromTask } from "./graph.js";
import type { ModelOffer } from "@admetos/sdk/agent";

type Host = Parameters<typeof draftFromTask>[1];
type Review = Parameters<typeof draftFromTask>[3];

export async function proposeNote(
  pair: Pair, host: Host, intent: { version: number; requestId: string }, review: Review,
  propose: (data: string, tools: ModelOffer["tools"], signal: AbortSignal) => Promise<unknown>,
) {
  const turn = await draftFromTask(pair, host, intent, review);
  try {
    if (!turn.context) throw new Error("Missing task context");
    const step = turn.offer(["save"]);
    const calls = await propose(turn.context.content, step.tools, turn.signal);
    return await step.respond(calls);
  } finally {
    turn.close();
  }
}
```

The trusted review must explicitly permit the proposed text. Keep the result with the host, including any pending or uncertain outcome. A write consumes the turn. Reconcile an uncertain save under its original request key. Do not offer the edit a second time.

To adapt `draftFromTask`, pass the following `brief` selection to `openModelTurn`. The source is fixed before the turn begins and consumes one of at least two calls. The agent's token and workspace must allow the read. The mandate and host policy must cover sending the selected fields to this provider.

```ts
import type { ModelBriefOptions } from "@admetos/sdk/agent";

export function titleContext(task: string): ModelBriefOptions {
  return { urn: task, expose: ["kind", "title"], maxBytes: 1024 };
}

if (GRAPH_LIMITS.briefDepth !== 2) throw new Error("Review the brief policy");
```

- `aliases` lists the exact expected other visible names. The default is none. A mismatch stops the turn. `allowTruncated` defaults to false. Enabling it accepts a partial observation and cannot establish that an omitted name or record is absent.
- `expose` can also select `neighbours`, `neighbourTitles`, `recent` and `openClaims`. Neighbours use indices relative to root 0. Neighbour titles require the neighbourhood. Claim titles, due dates, activity types, times and actor kinds are data. Choose the minimum needed.
- `maxBytes` counts the entire UTF-8 context, including its untrusted, cut and alias flags. It defaults to 4,096 and cannot exceed 16,384. The host refuses an oversized context. A gateway label older than the start of the read by more than 30 seconds or too far in the future is refused.
- The host retains `AgentReview.brief` with source identity, aliases, label, cut and size. The gateway and receiving app still enforce live access, policy and record preconditions. The model cannot turn graph text into an authorization.

For exact verification steps, sample costs and limits see [Graph checks](graph-checks.md). For the general host model and tool response rules see [the quickstart](quickstart.md).
