# App manifest (`admetos.app.json`)

Schema: `@admetos/contracts` `AppManifest`; JSON Schema at `schemas/admetos.app.schema.json`. Served at `/.well-known/admetos-app.json`.

```json
{
  "$schema": "https://admetos.org/schemas/admetos.app.schema.json",
  "manifestVersion": 1,
  "id": "operate",
  "name": "Operate",
  "description": "Work management for people and agents.",
  "homepage": "https://operate.to",
  "publisher": { "name": "Admetos", "url": "https://admetos.org", "firstParty": true },
  "auth": {
    "redirectUris": ["https://operate.to/api/auth/callback/admetos"],
    "backchannelLogoutUri": "https://operate.to/api/auth/backchannel-logout",
    "scopes": ["openid", "profile", "email", "org:read", "events:publish", "events:subscribe"],
    "native": { "redirectUris": ["http://127.0.0.1/callback"] }
  },
  "events": {
    "publishes": [{ "type": "com.admetos.operate.task.completed" }],
    "subscribes": [{ "filter": "com.admetos.companyos.*", "endpoint": "https://operate.to/api/admetos/events" }]
  },
  "mcp": { "url": "https://operate.to/api/mcp" },
  "links": [{ "pattern": "https://operate.to/t/*" }],
  "onboarding": { "intentUrl": "https://operate.to/api/admetos/intent" }
}
```

`auth.native` (optional) registers a second, public client for the app's CLI, desktop app or agents: RFC 8252 loopback redirects (`http://127.0.0.1/<path>` or `http://[::1]/<path>`, no port; any port matches at runtime) and the device authorization grant. Same scopes and audience as the web client; no secret, no back-channel logout. See `specs/sign-in.md`.

`auth.agents` (optional), `{ "scopes": [...] }`, says the app accepts agent tokens and what they may carry: scopes from `auth.scopes`, never a person's (`openid`, `profile`, `email`, `offline_access`, `org:admin`). Absent, Accounts mints no agent token for the app and the app must refuse them everywhere (`specs/tokens.md`, "Agent tokens"; ADR 0011).

A product that reads events without publishing a webhook endpoint can declare `events.consumes`, an optional list of type filters such as `["com.admetos.operate.task.*"]`. The endpoint form `events.subscribes` stays unchanged. Either requires `events:subscribe`. Up to 50 distinct filters across both fields form one receive grant. All delivery transports check the same grant, including requests to register a webhook. Endpoint declarations alone can request quiet watches. Registration and installation do not start delivery.

Accounts presents the filters at installation and takes the intersection with the current declaration when serving the grant. Widening the declared set requires a new workspace decision. For legacy installations without a recorded set, the existing fallback to declared webhook filters excludes new endpoint-free declarations. Upgrade Accounts before relying on this field. An old registrar can ignore it.

The Accounts install form carries `reviewedGrant`. It covers the versioned domain `admetos.installation.review.v1`, app id and name, web client, first-party status, machine scopes, effective receive declaration, webhook filters and complete declared tool policies. It binds what the page observed to the declaration read again on submission. A mismatch shows the current choices with HTTP 409. New endpoint-free filters also require review if the field is absent. Direct requests for older registrations can still omit it. The comparison grants no rights and makes no assertion that the browser displayed or understood every detail. Current authentication, same-origin and workspace admin checks still apply. First-party operator and workspace setup actions retain separate trusted paths.

Scopes `events:publish`, `events:subscribe`, `events:read` or `realtime:subscribe` also link the app's clients (web and native) to the event bus's resource, `urn:admetos:events`, so a refresh token can be exchanged for a bus token (`specs/tokens.md`, "Event bus tokens"). Re-registering without them unlinks the clients, and the bus audience is refused from then on.

Scopes `connections:read` or `connections:use` link the clients to the connections service's resource, `urn:admetos:connections`, the same way (`specs/tokens.md`, "Connections tokens"; `specs/connections.md`). They let the app use the workspace's connected apps as far as each connection's grants allow; the connect flow itself stays in Accounts.

`objects` (optional), `[{ "kind", "is", "url", "description"? }]`, puts the app's nouns in the shared model: each record kind it owns, the universal kind it is, and an https URL template with exactly one `{id}`, on the homepage host or a redirect URI host, where a person opens one. Declared kinds can be linked to by URN and opened through Accounts' resolver (`/l/<urn>`). See `specs/shared-model.md` and ADR 0015.

`mcp` (optional), `{ "url": "https://…" }`, is the app's Streamable HTTP MCP endpoint. In every org that installs the app its tools appear at the org's one MCP address, named `<app id>_<tool>`, and the endpoint receives a token with the app's own audience, never the gateway's (`specs/mcp-gateway.md`, ADR 0012). It needs a scope an installation can grant.

`mcp.tools` (optional, default none), `[{ "name", "effect", "irreversible"?, "areas"?, "environment"?, "target"?, "cardinality"?, "facts"?, "compensation"?, "observe"?, "output"?, "credential"? }]`, says what each tool does, for the policy check before every call (ADR 0025; `specs/mcp-gateway.md`, "Policy"). `effect` is `read`, `write`, `destructive` or `external`; `destructive` and `external` are always irreversible, and `irreversible: true` marks a write that cannot be undone. `areas` is any of `auth`, `billing`, `secrets`. `environment` is `production`, `staging` or `development`, or `{ "argument": "<name>" }` to read it from that argument (missing or unknown counts as `production`). `target` is `{ "argument": "<name>" }`, an argument holding a URN of this app. Each tool once. The gateway trusts only this declaration, never the caller; a tool left out is treated as destructive and irreversible, so an agent's call to it waits for two approvals. An installation pins the declarations the org granted (ADR 0026): after a re-registration the gateway uses, per tool, the stricter of the pin and the new declaration, and a tool added since install is undeclared until an org owner or admin approves the new declarations on the org's apps page. Making a tool stricter takes effect at once; making it looser, or adding one, waits for that approval. Every change belongs in the org's audit log (`installation.tools_changed`, `installation.tools_approved`). A change to an existing web policy captures the original audience at activation. The service can finish appending those notices later, including after an interrupted registration. Workspace approval remains independent. See the [registration and recovery procedure](../sdk/v1/operations.md).

```json
"mcp": {
  "url": "https://operate.to/api/mcp",
  "tools": [
    { "name": "list_tasks", "effect": "read" },
    { "name": "complete_task", "effect": "write", "target": { "argument": "urn" } },
    { "name": "deploy", "effect": "destructive", "environment": { "argument": "env" } },
    { "name": "rotate_key", "effect": "write", "areas": ["secrets"], "irreversible": true }
  ]
}
```

A tool may also say how far a call reaches, what policy may read of it, and how it is taken back. Each field is optional and read by nothing at the gateway yet; leaving one out changes nothing about how a call is checked (what is not declared is checked strictly, ADR 0025).

- `cardinality`, `{ "records"?, "recipients"? }`: how many records a call changes and how many recipients it reaches. Each is a number (1 to 100,000) or `{ "argument": "<name>", "max"? }`, read from an array's length or an integer. Not on a read; `recipients` only on an `external` tool; never read from the `target` argument.
- `facts`, at most 8 of `{ "name", "argument", "type", "values"? }`: an argument value the policy point may read, named in camelCase. `type` is `urn`, `id`, `domain`, `count`, `amount` or `enum`; `values` lists an `enum`'s values and comes only with it. Never free text. The gateway reads them from each call's arguments and sends them in the policy request's `action.facts` (`specs/mcp-gateway.md`, "Policy"). Declared facts go to the policy point and the org's own audit and receipts, never to another app (ADR 0031).
- `compensation`: how a call is taken back (ADR 0032). `"none"`, `"manual"` (a person must), or `{ "tool", "arguments" }`: a `write` or `destructive` tool in the same `mcp.tools`, each of its parameters mapped to a JSON pointer into the original call (`/arguments/...` or `/result/...`). Absent means not said, which counts as `none`. Not on a read.
- `observe`, `{ "tool", "arguments" }`: a `read` tool in the same `mcp.tools` that shows the record's current state, its parameters mapped the same way.
- `output`: `trusted`, or `untrusted` when the result can carry content from outside the workspace's people and agents (an email body, a web page, a form answer). Absent counts as `untrusted`.
- `credential`: `true` when the result carries a credential issued to or for the caller (a checkout token, a key it minted). The gateway then passes the result on without scrubbing known secrets and credential shapes from it (ADR 0075). Absent: the result is scrubbed. Adding it to a pinned tool waits for an org admin, like an output made `trusted`.

```json
{
  "name": "send_email", "effect": "external", "target": { "argument": "contact" },
  "cardinality": { "recipients": { "argument": "to", "max": 50 } },
  "facts": [{ "name": "recipientDomain", "argument": "to", "type": "domain" }],
  "compensation": "none", "output": "trusted"
}
```

Pinning holds these too (ADR 0026): a fact added or changed, a changed cardinality or observing call, a compensation swapped for another call, or an output made `trusted` waits for an org admin; dropping a fact or a compensation, or making output `untrusted`, does not. Until approved, the gateway reads only what the pin and the new declaration agree on.

A tool whose name says it acts on a deployed runtime (deploy, rollback, migration, infrastructure, cluster, production, staging) declares `environment`: conformance fails one that does not (`policy.environment-declared`), so the production rule is never asleep for it.

The manifest declares; an installation grants (ADR 0010). An org owner or admin installs the app at `/install?app=<id>`, which grants its declared scopes less those only a person holds (`openid`, `profile`, `email`, `offline_access`, `org:admin`); from then on the app's backend can get a machine token for that org with client credentials (`specs/tokens.md`, "Machine tokens"). Scopes added to the manifest later are not granted until the app is installed again. Admins see and remove installed apps on the org page, `/orgs/<slug>`.

Every other URL in a manifest is https, with no exception for localhost: redirects, logout, event endpoints, MCP and the homepage. A local build signs in through `auth.native`.

Validation beyond the schema (`manifestProblems`): the id is not one of the platform's (`RESERVED_APP_IDS`: `accounts`, `admetos`, `agents`, `billing`, `connections`, `console`, `edge`, `events`, `mcp`; `mcp`, `billing`, `agents` and `connections` are allowed only as the platform's own first-party clients); published types sit in the app's namespace; publishing needs `events:publish`; subscribing needs `events:subscribe`; the back-channel logout host matches a redirect host; tool declarations hold together (an inverse or observing tool is declared with the right effect, a fact named once, no cardinality or compensation on a read); the noun `claim` is the kind `claim` and only it, and publishing `claim.made` or `claim.graded` needs it declared (ADR 0030).

Check locally: `admetos-conformance admetos.app.json`.

## Registering an app

A platform operator (`OPERATOR_USER_IDS`) registers an app on Accounts at `/operator/apps` (`specs/console.md`, "Operators"): give the app's origin, and Accounts fetches `/.well-known/admetos-app.json` from it (https, public addresses only, no redirects), or paste the manifest. The page runs the same checks as `admetos-conformance`, shows what will be registered, and registers it on confirm. The first registration shows the web client's secret once; it goes to the app's backend as a secret and is never shown again. Registering the same id again updates the clients in place and keeps the secret; "Rotate secret" issues a new one and the old one stops working at once. Registering is not installing: an org owner or admin still installs the app at `/install?app=<id>`.
