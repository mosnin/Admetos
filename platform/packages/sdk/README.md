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

const events = eventsClient({ baseUrl: "https://events.admetos.com", token: bus.access_token });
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
