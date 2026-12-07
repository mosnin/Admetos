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

Scopes `events:publish`, `events:subscribe`, `events:read` or `realtime:subscribe` also link the app's clients (web and native) to the event bus's resource, `urn:admetos:events`, so a refresh token can be exchanged for a bus token (`specs/tokens.md`, "Event bus tokens"). Re-registering without them unlinks the clients, and the bus audience is refused from then on.

`objects` (optional), `[{ "kind", "is", "url", "description"? }]`, puts the app's nouns in the shared model: each record kind it owns, the universal kind it is, and an https URL template with exactly one `{id}`, on the homepage host or a redirect URI host, where a person opens one. Declared kinds can be linked to by URN and opened through Accounts' resolver (`/l/<urn>`). See `specs/shared-model.md` and ADR 0015.

`mcp` (optional), `{ "url": "https://…" }`, is the app's Streamable HTTP MCP endpoint. In every org that installs the app its tools appear at the org's one MCP address, named `<app id>_<tool>`, and the endpoint receives a token with the app's own audience, never the gateway's (`specs/mcp-gateway.md`, ADR 0012). It needs a scope an installation can grant.

`mcp.tools` (optional, default none), `[{ "name", "effect", "irreversible"?, "areas"?, "environment"?, "target"? }]`, says what each tool does, for the policy check before every call (ADR 0025; `specs/mcp-gateway.md`, "Policy"). `effect` is `read`, `write`, `destructive` or `external`; `destructive` and `external` are always irreversible, and `irreversible: true` marks a write that cannot be undone. `areas` is any of `auth`, `billing`, `secrets`. `environment` is `production`, `staging` or `development`, or `{ "argument": "<name>" }` to read it from that argument (missing or unknown counts as `production`). `target` is `{ "argument": "<name>" }`, an argument holding a URN of this app. Each tool once. The gateway trusts only this declaration, never the caller; a tool left out is treated as destructive and irreversible, so an agent's call to it waits for two approvals. An installation pins the declarations the org granted (ADR 0026): after a re-registration the gateway uses, per tool, the stricter of the pin and the new declaration, and a tool added since install is undeclared until an org owner or admin approves the new declarations on the org's apps page. Making a tool stricter takes effect at once; making it looser, or adding one, waits for that approval. Every change is in the org's audit log (`installation.tools_changed`, `installation.tools_approved`).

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

The manifest declares; an installation grants (ADR 0010). An org owner or admin installs the app at `/install?app=<id>`, which grants its declared scopes less those only a person holds (`openid`, `profile`, `email`, `offline_access`, `org:admin`); from then on the app's backend can get a machine token for that org with client credentials (`specs/tokens.md`, "Machine tokens"). Scopes added to the manifest later are not granted until the app is installed again. Admins see and remove installed apps on the org page, `/orgs/<slug>`.

Every other URL in a manifest is https, with no exception for localhost: redirects, logout, event endpoints, MCP and the homepage. A local build signs in through `auth.native`.

Validation beyond the schema (`manifestProblems`): the id is not one of the platform's (`RESERVED_APP_IDS`: `accounts`, `admetos`, `console`, `edge`, `events`, `mcp`; `mcp` is allowed only as the gateway's own first-party client); published types sit in the app's namespace; publishing needs `events:publish`; subscribing needs `events:subscribe`; the back-channel logout host matches a redirect host.

Check locally: `admetos-conformance admetos.app.json`.

## Registering an app

A platform operator (`OPERATOR_USER_IDS`) registers an app on Accounts at `/operator/apps` (`specs/console.md`, "Operators"): give the app's origin, and Accounts fetches `/.well-known/admetos-app.json` from it (https, public addresses only, no redirects), or paste the manifest. The page runs the same checks as `admetos-conformance`, shows what will be registered, and registers it on confirm. The first registration shows the web client's secret once; it goes to the app's backend as a secret and is never shown again. Registering the same id again updates the clients in place and keeps the secret; "Rotate secret" issues a new one and the old one stops working at once. Registering is not installing: an org owner or admin still installs the app at `/install?app=<id>`.
