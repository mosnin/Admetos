# Shared model and links

Why: ADR 0015. Types: `@admetos/contracts` `objects.ts`. SDK: `@admetos/sdk/objects`. Resolver: `apps/accounts/src/resolve.ts`.

## Words

| word | meaning |
|---|---|
| workspace | the product word for an org (ADR 0002): a person's personal workspace or a team workspace. Code, claims and events say `org` |
| record | one thing a product stores: a task, a call, a contact. It belongs to one workspace |
| noun | the product's own name for a kind of record (`task`, `action_item`), lowercase letters, digits and `_`, at most 40 characters |
| universal kind | what a noun is, one of ten: `person`, `organization`, `agent`, `work`, `document`, `thread`, `message`, `meeting`, `run`, `file`. Each has its own card shape; an `organization` card carries an optional `domain`, and a `person` card may point at its organization with `organization` (a ref) |
| URN | `urn:admetos:<app>:<noun>:<id>`, the one name for a record everywhere. `<id>` is the product's own id: letters, digits and `._~-`, at most 128 characters |
| card | what any reader may rely on for a kind (`ObjectCard`): a title and a few optional fields, never the record |
| link | a pointer to a record with a relation: `from`, `about`, `part_of`, `blocks`, `mentions`, `result_of`, `same_as` |

## Declaring nouns

In the manifest (`specs/app-manifest.md`):

```json
"objects": [
  { "kind": "task", "is": "work", "url": "https://operate.to/t/{id}" }
]
```

- `url` is an https template with exactly one `{id}`, on the homepage host or a redirect URI host. The id is URL-encoded into it.
- Each noun once, at most 50.
- Checked by `manifestProblems` wherever a manifest is validated: the conformance suite and CLI, the operator's review page (`/operator/apps/review`, which also lists the declared objects) and registration. Registration stores the declarations with the app; registering again replaces them.

## Events about a record

| attribute | rule |
|---|---|
| subject | the record's URN, a noun the publisher declares, in the publisher's own namespace |
| type | `com.admetos.<app>.<entity>.<verb>`, declared in `events.publishes` |
| orgid | the workspace the record belongs to |
| data.object | optional: the record's card as of this event; its `is` is the noun's declared kind |
| data.links | optional: at most 20 links, to records in any product |

Anything else in `data` is the product's own. `objectEvent` in the SDK builds and checks all of this; the conformance check `objects.events-name-their-record` fails any event that breaks it.

## Opening a record

- `GET https://accounts.admetos.org/l/<urn>`: 302 to the declared URL. 404 with a short page when no product opens it (unknown product, undeclared noun, not a URN, a disabled product, or a URL no longer on the product's registered hosts).
- `GET https://accounts.admetos.org/v1/resolve?urn=<urn>`: `200 {urn, app, kind, is, url}`; `400 {error: "invalid_request"}` for something that is not a URN; `404 {error: "not_found"}` otherwise. Public, no token, `access-control-allow-origin: *`.
- Neither says whether the record exists or who may see it. The product that owns it decides when the page opens, by the reader's workspace and access.
- Products link to other products' records with `openUrl(urn)` and never build each other's URLs.

## Worked example: a call's action item becomes a task

Ada runs a weekly sync in Podium inside the Acme team workspace (`org_acme`). Podium writes down an action item. Operate, installed in the same workspace, turns it into a task. Neither product knows the other's data model.

**1. Each product declares its nouns.** Podium's manifest (host shown as an example):

```json
"objects": [
  { "kind": "call", "is": "meeting", "url": "https://podium.example/app/calls/{id}" },
  { "kind": "action_item", "is": "work", "url": "https://podium.example/app/action-items/{id}" }
],
"events": { "publishes": [{ "type": "com.admetos.podium.action_item.created" }] }
```

Operate's:

```json
"objects": [{ "kind": "task", "is": "work", "url": "https://operate.to/t/{id}" }],
"events": {
  "publishes": [{ "type": "com.admetos.operate.task.created" }],
  "subscribes": [{ "filter": "com.admetos.podium.action_item.*", "endpoint": "https://operate.to/api/admetos/events" }]
}
```

**2. Podium publishes the action item**, part of the call:

```ts
import { link, objectEvent } from "@admetos/sdk";

const event = objectEvent({
  app: "podium", kind: "action_item", id: "a_3", verb: "created",
  orgid: "org_acme", actor: { type: "user", id: "usr_8Hq2LmX4" },
  object: { is: "work", title: "Send Acme the revised deck", state: "open" },
  links: [link("part_of", "urn:admetos:podium:call:c_9", { is: "meeting", title: "Weekly sync" })],
});
// event.subject === "urn:admetos:podium:action_item:a_3"
```

**3. Operate receives it** (a signed webhook, `specs/events.md`). It does not need to know what an action item is: `data.object.is` is `work`, which is what a task is, and the title and state are on the card. It creates task `t_7` in the same workspace and says where it came from:

```ts
const task = objectEvent({
  app: "operate", kind: "task", id: "t_7", verb: "created",
  orgid: incoming.orgid,
  actor: { type: "system", id: "operate" },
  object: { is: "work", title: "Send Acme the revised deck", state: "open" },
  links: [link("from", incoming.subject!, { is: "work", title: "Send Acme the revised deck" })],
  causationid: incoming.id,
});
```

The task's envelope, as every subscriber sees it:

```json
{
  "specversion": "1.0",
  "type": "com.admetos.operate.task.created",
  "source": "adm://operate",
  "subject": "urn:admetos:operate:task:t_7",
  "orgid": "org_acme",
  "actortype": "system",
  "actorid": "operate",
  "causationid": "01J...",
  "data": {
    "object": { "is": "work", "title": "Send Acme the revised deck", "state": "open" },
    "links": [{ "rel": "from", "urn": "urn:admetos:podium:action_item:a_3", "is": "work", "title": "Send Acme the revised deck" }]
  }
}
```

**4. A person follows the link.** Operate's task page shows "From: Send Acme the revised deck" pointing at `openUrl("urn:admetos:podium:action_item:a_3")`, which is `https://accounts.admetos.org/l/urn:admetos:podium:action_item:a_3`. Accounts redirects to `https://podium.example/app/action-items/a_3`, and Podium shows it if Ada is in the workspace that owns it.

**5. An agent follows the same link.** An agent working in the Acme workspace reads Operate's task (over the workspace's MCP address, ADR 0012) or its event, sees `rel: "from"` to a URN of kind `work`, and calls `GET /v1/resolve?urn=urn:admetos:podium:action_item:a_3` to learn it is Podium's, a `work` record, and where it opens. It needs no Podium-specific knowledge to understand that the task came from a meeting's action item, and Podium's own tools, under `podium_*` at the same MCP address, are how it reads more.

If Podium later moves to another domain, it re-registers its manifest with the new URL templates, and every link already written into Operate keeps working.
