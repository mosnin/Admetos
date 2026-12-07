# App manifest (`admetos.app.json`)

Schema: `@admetos/contracts` `AppManifest`; JSON Schema at `schemas/admetos.app.schema.json`. Served at `/.well-known/admetos-app.json`.

```json
{
  "$schema": "https://admetos.com/schemas/admetos.app.schema.json",
  "manifestVersion": 1,
  "id": "operate",
  "name": "Operate",
  "description": "Work management for people and agents.",
  "homepage": "https://operate.to",
  "publisher": { "name": "Admetos", "url": "https://admetos.com", "firstParty": true },
  "auth": {
    "redirectUris": ["https://operate.to/api/auth/callback/admetos"],
    "backchannelLogoutUri": "https://operate.to/api/auth/backchannel-logout",
    "scopes": ["openid", "profile", "email", "org:read", "events:publish", "events:subscribe"]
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

Validation beyond the schema (`manifestProblems`): published types sit in the app's namespace; publishing needs `events:publish`; subscribing needs `events:subscribe`; the back-channel logout host matches a redirect host.

Check locally: `admetos-conformance admetos.app.json`.
