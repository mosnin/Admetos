# @admetos/sdk

Helpers for products on Admetos: OIDC relying-party helpers (`/auth`), event
creation and publishing (`/events`), webhook signing (`/webhooks`), the
realtime port (`/realtime`), manifest checks (`/manifest`), shared-model
records and links (`/objects`), the outbound URL guard (`/ssrf`) and logs with
a trace id (`/trace`). Standard protocols underneath; nothing here is required
to integrate.

## Verifying tokens

```ts
import { admetosVerifier, appAudience } from "@admetos/sdk/auth";

const admetos = admetosVerifier({ audience: appAudience("operate"), clientId: process.env.ADMETOS_CLIENT_ID });
const claims = await admetos.verifyAccessToken(bearer, ["org:read"]);
```

`audience` is what Accounts puts in an access token's `aud`:
`urn:admetos:app:<manifest id>`. A bare manifest id is read the same way.
Back-channel logout tokens are addressed to the OAuth client id instead, so
pass `clientId` to verify them with `verifyLogoutToken`.

## Reading a Files request

The Web and Files Workers use `@admetos/sdk/body` when a service call needs a
complete upload part or a small JSON value. Pass a trusted maximum in bytes.
A declared length that exceeds it is rejected before reading. With or without
a length, the reader stops at the first oversized chunk.

```ts
import { DRIVE_PART_BYTES } from "@admetos/contracts";
import { readBodyBytes } from "@admetos/sdk/body";

const part = await readBodyBytes(request, DRIVE_PART_BYTES);
if (!part.ok) {
  return Response.json({ error: part.error }, { status: part.error === "too_large" ? 413 : 400 });
}
await savePart(part.value);
```

`readBodyJson(request, limit)` checks the encoded size and UTF-8 before parsing.
Validate its successful value against the route schema. Pass `{ allowEmpty: true }`
as the third argument only where a zero-byte body means `null`. Both functions
consume the body once and return `invalid` for an incomplete or malformed body.
Keep file downloads and large objects streaming.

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
import { appAudience, appToken, EVENTS_AUDIENCE, verifyAgentToken } from "@admetos/sdk/auth";
import { createEvent, eventsClient } from "@admetos/sdk/events";
import { urn } from "@admetos/sdk/objects";

/** An agent called `POST /tasks/:id/complete` with its agent token as the bearer. */
export async function completeTask(request: Request, taskId: string): Promise<Response> {
  const agentAccessToken = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  const agent = await verifyAgentToken(agentAccessToken, { audience: appAudience("operate") });

  // ...complete the task in the app's own store, for agent.org.id...

  // The app's own machine token for the agent's org (see above).
  const { access_token } = await appToken({
    clientId: process.env.ADMETOS_CLIENT_ID!,
    clientSecret: process.env.ADMETOS_CLIENT_SECRET!,
    org: agent.org.id,
    resource: EVENTS_AUDIENCE,
    scopes: ["events:publish"],
  });
  const events = eventsClient({ baseUrl: "https://events.admetos.org", token: access_token });

  await events.publish(
    createEvent({
      source: "adm://operate",
      type: "com.admetos.operate.task.completed",
      subject: urn("operate", "task", taskId),
      orgid: agent.org.id,
      actortype: "agent",
      actorid: agentIdFromSubject(agent.sub)!, // agt_..., never the agent: subject
    }),
    { agentToken: agentAccessToken },
  );
  return new Response(null, { status: 204 });
}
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
trace id. Events built inside it with `createEvent` or `objectEvent` carry the
current span as the envelope's `traceparent` (the same value for every event in
that span), unless the event sets its own; outside a trace they carry none. The
bus sends it on with each webhook. Workers need
`compatibility_flags = ["nodejs_compat"]`.

## Spans

Set `OTEL_EXPORTER_OTLP_ENDPOINT` (and, for the collector's credentials,
`OTEL_EXPORTER_OTLP_HEADERS`) as secrets, and the same wrappers record spans
and send them over OTLP/HTTP JSON to any collector. Unset, nothing is recorded
or sent.

```ts
import { flushSpans, tracingFromEnv } from "@admetos/sdk/spans";
import { inTrace, setSpanAttributes, withTrace } from "@admetos/sdk/trace";

const handle = withTrace("operate", async (request: Request, env: Env, ctx: ExecutionContext) => {
  setSpanAttributes({ "admetos.org": orgId, "admetos.app": "operate" });
  return new Response("ok");
});

export default {
  fetch(request, env, ctx) {
    tracingFromEnv(env); // once per configuration; cheap to repeat
    return handle(request, env, ctx); // spans go out through ctx.waitUntil
  },
  async scheduled(_c, env, ctx) {
    tracingFromEnv(env);
    try {
      await inTrace("operate", () => digest(env), undefined, { name: "operate.digest" });
    } finally {
      ctx.waitUntil(flushSpans());
    }
  },
};
```

A caller's sampled flag is kept; new traces are sampled at
`OTEL_TRACES_SAMPLER_ARG` (0 to 1, default 1). Only the attributes in
`SPAN_ATTRIBUTES` leave, and values that look like an email, a JWT or a
credential are redacted. Without AsyncLocalStorage, `openSpan(context, {...})`
and `end()` record a span by hand. ADR 0029 has the contract.

Log lines can go to a store as well as the console. With `AXIOM_TOKEN` and
`AXIOM_DATASET` set, `tracingFromEnv(env)` installs an Axiom sink and
`flushSpans()` flushes it; secrets, emails and tokens are redacted first.
Anything else implements `LogSink` from `@admetos/sdk/logs`:

```ts
import { installLogSink, memorySink } from "@admetos/sdk/logs";

const sink = memorySink();
installLogSink(sink); // tests read sink.records
```
