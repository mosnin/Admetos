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
  "mcp": {
    "url": "https://operate.to/api/mcp",
    "protocolVersion": "2026-07-28",
    "tools": [
      { "name": "list_tasks", "effect": "read", "output": "untrusted",
        "access": { "scopes": ["org:read"], "principals": ["person"] } }
    ]
  },
  "links": [{ "pattern": "https://operate.to/t/*" }],
  "onboarding": { "intentUrl": "https://operate.to/api/admetos/intent" }
}
```

`auth.native` (optional) registers a second, public client for the app's CLI, desktop app or agents: RFC 8252 loopback redirects (`http://127.0.0.1/<path>` or `http://[::1]/<path>`, no port; any port matches at runtime) and the device authorization grant. Same scopes and audience as the web client; no secret, no back-channel logout. See `specs/sign-in.md`.

`auth.agents` (optional), `{ "scopes": [...] }`, says the app accepts agent tokens and what they may carry: scopes from `auth.scopes`, never a person's (`openid`, `profile`, `email`, `offline_access`, `org:admin`). Absent, Accounts mints no agent token for the app and the app must refuse them everywhere (`specs/tokens.md`, "Agent tokens"; ADR 0011).

Scopes `events:publish`, `events:subscribe`, `events:read` or `realtime:subscribe` also link the app's clients (web and native) to the event bus's resource, `urn:admetos:events`, so a refresh token can be exchanged for a bus token (`specs/tokens.md`, "Event bus tokens"). Re-registering without them unlinks the clients, and the bus audience is refused from then on.

Scopes `connections:read` or `connections:use` link the clients to the connections service's resource, `urn:admetos:connections`, the same way (`specs/tokens.md`, "Connections tokens"; `specs/connections.md`). They let the app use the workspace's connected apps as far as each connection's grants allow; the connect flow itself stays in Accounts.

`objects` (optional), `[{ "kind", "is", "url", "description"? }]`, puts the app's nouns in the shared model: each record kind it owns, the universal kind it is, and an https URL template with exactly one `{id}`, on the homepage host or a redirect URI host, where a person opens one. Declared kinds can be linked to by URN and opened through Accounts' resolver (`/l/<urn>`). See `specs/shared-model.md` and ADR 0015.

`mcp` is optional for an app. An enterprise MCP product supplies a canonical HTTPS `url`, `protocolVersion: "2026-07-28"` and a nonempty `tools` array of up to 500 reviewed declarations. Omit the protocol only for a legacy initialize-era product. Use the [product guide](mcp-product-guide.md) and the [wire contract](mcp-gateway.md). Tools use the name `<app id>_<local name>` at the gateway. The endpoint receives a purpose-bound token for its own audience. The configured route, reviewed installation and principal's live permissions must all match.

Declare a unique local `name`, `effect`, `access` and `output` on each new tool. Every `access.scopes` entry must be granted together. An agent needs the same scopes in `auth.agents.scopes`. `access.principals` names the accepted kinds. The live schema reports the same scopes in `_meta["com.admetos/scopes"]`. Keep user, message and provider text untrusted. Sensitive `areas` are `auth`, `billing` and `secrets`. An effect is `read`, `write`, `destructive` or `external`. The last two imply irreversibility. `irreversible: true` marks a write that cannot be undone. A fixed `environment` names production, staging or development. Use `{"argument":"env"}` for a dynamic one. The safe default is production. A `target` argument holds a URN of this app.

Accounts pins each reviewed tool, protocol, endpoint and agent ceiling. Tightening applies immediately. A newly declared tool awaits approval. The enterprise gateway removes unregistered, withdrawn or out-of-scope tools. A legacy gateway may treat an undeclared action as destructive. Only the reviewed enterprise path is covered by these controls. The following example additionally requires `context:read` and `context:write` in `auth.scopes`.

```json
{
  "mcp": {
    "url": "https://operate.to/api/mcp",
    "protocolVersion": "2026-07-28",
    "tools": [
      { "name": "list_tasks", "effect": "read", "output": "untrusted",
        "access": { "scopes": ["context:read"], "principals": ["person"] } },
      { "name": "complete_task", "effect": "write", "target": { "argument": "urn" },
        "output": "untrusted", "compensation": "manual",
        "access": { "scopes": ["context:write"], "principals": ["person"] } }
    ]
  }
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

`manifestProblems` checks reserved ids against [the current first-party service registry](../../packages/contracts/src/manifest.ts). Only a reviewed platform client can hold a reserved service id listed there. Published types must be in the app's namespace. Publishing requires `events:publish` and subscribing requires `events:subscribe`. The back-channel logout host must match a redirect host. Tool declarations must reference a valid inverse or observing tool, name facts uniquely and omit cardinality and compensation for reads. Only the noun `claim` can have kind `claim` and publishing `claim.made` or `claim.graded` requires this declaration (ADR 0030).

Check locally: `admetos-conformance admetos.app.json`.

## Registering an app

A platform operator (`OPERATOR_USER_IDS`) registers an app on Accounts at `/operator/apps` (`specs/console.md`, "Operators"): give the app's origin, and Accounts fetches `/.well-known/admetos-app.json` from it (https, public addresses only, no redirects), or paste the manifest. The page runs the same checks as `admetos-conformance`, shows what will be registered, and registers it on confirm. The first registration shows the web client's secret once; it goes to the app's backend as a secret and is never shown again. Registering the same id again updates the clients in place and keeps the secret; "Rotate secret" issues a new one and the old one stops working at once. Registering is not installing: an org owner or admin still installs the app at `/install?app=<id>`.
