# @admetos/sdk

Helpers for products on Admetos: OIDC relying-party helpers (`/auth`), event
creation and publishing (`/events`), webhook signing (`/webhooks`), the
realtime port (`/realtime`) and manifest checks (`/manifest`). Standard
protocols underneath; nothing here is required to integrate.

## Publishing an event

The bus accepts only tokens for its own audience (`EVENTS_AUDIENCE`,
`urn:admetos:events`). A product that signed the user in with `offline_access`
and a manifest that requests `events:publish` exchanges its refresh token for
one, with no browser round trip. The token keeps the user's org and session
and carries only bus scopes.

```ts
import { busToken } from "@admetos/sdk/auth";
import { createEvent, eventsClient } from "@admetos/sdk/events";

const bus = await busToken({
  clientId: process.env.ADMETOS_CLIENT_ID!,
  clientSecret: process.env.ADMETOS_CLIENT_SECRET, // omit for a native (public) client
  refreshToken: session.refreshToken,
});
// Refresh tokens rotate: store the new one before anything else.
await saveRefreshToken(session.id, bus.refresh_token);

const events = eventsClient({ baseUrl: "https://events.admetos.org", token: bus.access_token });
await events.publish(
  createEvent({
    source: "adm://operate",
    type: "com.admetos.operate.task.completed",
    subject: task.id,
    orgid: claims.org.id, // the org of the signed-in user's token
    actortype: "user",
    actorid: claims.sub,
    data: { title: task.title },
  }),
);
```

The bus knows the publisher by the token's `app` claim (the manifest id), so
`type` and `source` must sit in that app's namespace, and the actor must be
the token's principal (`specs/events.md`, "Actor"). Bus tokens last 15
minutes; `token` also takes an async function, so a long-lived publisher can
mint one per batch. Errors from the issuer throw `TokenRequestError` with the
OAuth `code` (`invalid_target`: the app's manifest does not request a bus
scope; `invalid_scope`: the user's consent did not include one).

### From a backend, with no user

A cron, queue consumer or webhook handler has no refresh token. Once an org
owner or admin has installed the app, its web client gets a machine token for
that org with client credentials. It publishes as the app itself
(`actortype: "system"`, `actorid`: the manifest id), lasts 5 minutes and has
no refresh token, so mint one per job.

```ts
import { appToken, EVENTS_AUDIENCE } from "@admetos/sdk/auth";
import { createEvent, eventsClient } from "@admetos/sdk/events";

const { access_token } = await appToken({
  clientId: process.env.ADMETOS_CLIENT_ID!,
  clientSecret: process.env.ADMETOS_CLIENT_SECRET!,
  org: workspace.admetosOrgId, // the org's id or slug
  resource: EVENTS_AUDIENCE,
  scopes: ["events:publish"],
});

const events = eventsClient({ baseUrl: "https://events.admetos.org", token: access_token });
await events.publish(
  createEvent({
    source: "adm://operate",
    type: "com.admetos.operate.digest.sent",
    subject: digest.id,
    orgid: workspace.admetosOrgId, // the org id: the token's org
    actortype: "system",
    actorid: "operate", // the app's own manifest id
    data: { recipients: digest.recipients.length },
  }),
);
```

`invalid_grant` means the org has not installed the app (or removed it);
`invalid_scope` that the installation did not grant what was asked.

### Reporting what an agent did

When an agent called the app with its agent token, the backend can publish
the event as that agent: attach the agent token, unchanged, and the bus
verifies it for the app's own audience and the org (ADR 0019). Do it while
the token is valid (5 minutes), one agent per call.

```ts
import { agentIdFromSubject } from "@admetos/contracts";

const agent = await verifyAgentToken(agentAccessToken, { audience: appAudience("operate") });
await events.publish(
  createEvent({
    source: "adm://operate",
    type: "com.admetos.operate.task.completed",
    subject: task.urn,
    orgid: agent.org.id,
    actortype: "agent",
    actorid: agentIdFromSubject(agent.sub)!, // agt_..., never the agent: subject
  }),
  { agentToken: agentAccessToken },
);
```

The bus answers 401 for a token that does not verify and 403 for another
agent or workspace; it never falls back to `system`.

## Logs and traces

```ts
import { createLogger, tracedFetch, withTrace } from "@admetos/sdk/trace";

const log = createLogger("operate");
const outbound = tracedFetch(fetch);

export default {
  fetch: withTrace("operate", async (request: Request) => {
    log.info("digest queued", { recipients: 3 });
    return outbound("https://events.admetos.org/v1/events", { method: "POST" });
  }),
};
```

Each request continues the caller's `traceparent` or starts a trace, logs one
JSON line, and every log line and outbound call made inside it names the same
trace id. Workers need `compatibility_flags = ["nodejs_compat"]`.
