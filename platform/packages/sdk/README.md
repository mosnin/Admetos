# @admetos/sdk

**0.10.0-rc.1 preview.** Build an installed product, serve typed tools and let people and authorized agents use them through the workspace gateway. The ESM package runs on Fetch and Web Crypto. Pair it with the same versions of `@admetos/contracts` and `@admetos/conformance`.

To add one tool to an existing product, start with [one read](../../docs/sdk/v1/first-read.md) in the repository or `architecture/first-read.md` in the kit. `admetos-create --template read` generates a status lookup, signed access updates, a typed caller and a test for a person and an admitted agent.

For [one agent read](../../docs/sdk/v1/residents.md), keep the job with the host. Pass a private `{ idempotencyKey, accept }` to `turn.read(name, input, binding)` or `offer.respond(calls, binding)` to check the exact returned record before exposing selected fields. The key travels with the request. Persist attempt and recovery decisions in the host when reads can have consequences.

For a working app, start with the [Field Notes quickstart](../../docs/sdk/v1/quickstart.md) in the source repository or `architecture/quickstart.md` in the local developer kit. The kit installs the three tarballs together. Its generated project runs after dependency installation without a workspace or credentials. Use `npm run dev` to try the [local agent](../../docs/sdk/v1/local.md) from a terminal.

## Choose a surface

| Import under `@admetos/sdk` | What to use |
|---|---|
| `/app` | Define the product contract once with `defineApp`. Install handlers with `serveApp`. Use `routeApp` for private owner bindings. |
| `/ratelimit` | Check the caller and the [workspace allowance](../../docs/sdk/v1/protocol.md) together. Keep one authority per shared decision when scaling. |
| `/meter` | [Charge for a report](../../docs/sdk/v1/meter.md) from an authorized backend. Save the request, submit once and inspect a lost reply separately. |
| `/attachments` | [Add a product file](../../docs/sdk/v1/attachments.md) with `attachmentSpace`. Persist a private reservation, resume only missing parts and serve a reviewed version from the app's Drive space. |
| `/reads` | [Read one busy job](../../docs/sdk/v1/reads.md) with `groupReads`. Share a common product observation across concurrent requests. Keep each caller's access checks independent. |
| `/mcp` | Opt into [MCP 2026-07-28](../../docs/sdk/v1/mcp.md) with `mcp: mcp20260728`. The three handshake revisions remain the default. |
| `/gateway` | Use `connectGateway` for discovery and typed calls. Handle pending, refused, failed and uncertain outcomes explicitly. |
| `/graph` | Use `workspaceGraph` for a labelled card, a bounded brief or a page of relationships. See [Share a record](../../docs/sdk/v1/shared.md) and try `npm run demo:graph`. |
| `/http` | Count streamed bytes with `readUtf8` and handle typed `AdmetosError` failures. |
| `/discovery` | Use `installedApps`, `searchAppTools` and `describeAppTool` on the default connection. `requireCatalogMatch` compares a reviewed selection with one visible page. |
| `/agent` | Use `openAgentTurn` for a verified agent or `openModelTurn` for a limited model interface. Review exact calls privately and submit at most one record change. Only a separate host uses [`resumeAgentChange`](../../docs/sdk/v1/approvals.md). |
| `/metrics` | [Observe a running app](../../docs/sdk/v1/metrics.md), separate late work from replies and collect bounded OTLP metrics. |
| `/web` | [Run short browser sessions](../../docs/sdk/v1/web.md) with application authorization, form checks and Accounts logout. Try `npm run demo:web`. |
| `/signin` · `/auth` | Complete user sign-in with PKCE. Validate tokens and obtain server credentials. |
| `/lifecycle` | Maintain current installation and enrollment. Keep [membership](../../docs/sdk/v1/directory.md) local or use a private directory. Group only independent checks and enforce product rules again in the transaction. |
| `/storage` · `/records` | Commit one ordered record with receipt and outbox. Optionally publish a complete view. Use `commitLog` in a separate trusted caller to recover uncertain replies. |
| `/consumers` | [Run a pull worker](../../docs/sdk/v1/consumers.md), pin the exact position and share a durable inbox with webhooks. Try `npm run demo:worker`. |
| `/subscriptions` | [Set up a webhook](../../docs/sdk/v1/registration.md). Save one private key, activate the exact binding and inspect it after an interrupted reply. |
| `/outbox` · `/inbox` | Publish on a durable schedule and apply verified deliveries atomically at the consumer. |
| `/alarms` | Cover local producers with one durable timer per active actor. Use `wake` for bounded maintenance and `repair` after a move. The host must deliver alarms and monitor exhausted retries. |
| `/archive` | [Move product records](../../docs/sdk/v1/portability.md) between approved workspaces with a canonical file, streaming checks and isolated SQLite import. Offline Node host only. |
| `/owners` | Initialize, verify and subdivide a dedicated SQLite record writer. [Price and recover a return to fewer writers](../../docs/sdk/v1/contraction.md) during a maintenance window. |
| `/writer-transfer` | [Move one writer to two independent destinations](../../docs/sdk/v1/transfer.md). Private Node maintenance calls with durable checkpoints, cancellation before commitment and verified activation. |
| `/ranges` | Route by exact key inside a home. Review boundary accuracy, peak load, migration budgets and local concurrency against [ordered ranges](../../docs/sdk/v1/ranges.md). |
| `/range-pages` | Index an immutable dense activity source in a private Node maintenance worker. Keep this synchronous import off the request path. |
| `/fleet` | [Size a batch](../../docs/sdk/v1/demand.md) of unassigned work across identical gates. Use [`planGatePair`](../../docs/sdk/v1/gate-pair.md) during a rollout to check two prefix layouts and explicit side restrictions. Only a single surviving gate can stand for a running request. Use `verifyGateConflict` to check the decision behind a shortfall. Review one hard budget across independent deployments. Plan an intermediate cut or hold the change, then bind and retire an inventoried gate. See [fleet admission](../../docs/sdk/v1/fleet.md). |
| `/geometry` · `/capacity` · `/layouts` | Choose a permanent address, review resource ceilings across disjoint ranges, [compare costs over time](../../docs/sdk/v1/history.md), check admission and retain reviewed changes. |

```ts
import { geometry, homeName } from "@admetos/sdk/geometry";

const small = geometry();
const note = "urn:admetos:field-notes:note:42";
const before = small.route("org_example1", note);
const after = small.split(before.cell).route("org_example1", note);
console.log(homeName(before.home), after.home === before.home); // same owner address
```

Use the full workspace and URN at storage and authorization boundaries. Many records share a home. A cell split changes local load control. Use `ownerFor` and `ownsRecord` together when different private writers share a home. Moving a physical writer requires a separate migration.

Existing helpers remain available for events (`/events`), webhook signing (`/webhooks`), realtime (`/realtime`), manifests (`/manifest`), records and links (`/objects`), the outbound URL guard (`/ssrf`), traces (`/trace`), agent administration (`/agents`) and other platform services.

## Record evidence

A normal record operation retains its receipt. Use `collection.prepare(ctx)` in an authorized read to obtain a unique `operationKey` with the version and value. The key binds one caller, grant and record position. Keep it stable across the entire operation. Setting `retainPreparedForMs` on `records` schedules only these receipts. A trusted maintenance task may use `retireReceipts` to remove eligible evidence in bounded pages.

Reserve the `adm.r1.` prefix. Every writer must enforce its binding even if cleanup is later disabled. Preserve increasing versions across deletion, fresh installation lifetimes and the durable caller log. Never roll back to a writer without this check. An absent receipt still leaves the outcome unresolved. Review the [operating rules](../../docs/sdk/v1/operations.md) before enabling cleanup.

## Upgrading

Adopt the three packages together. Token and event requests require the final endpoint and avoid ambient credentials and redirects. The gateway changes in the same source tree retain validated operation keys for new held calls. Reconcile old held work with the product before relying on that behavior. Review the [version history](../../docs/sdk/v1/versions.md) and [operating guide](../../docs/sdk/v1/operations.md) before a pilot.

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
Pin the issuer and its keys in the host. Route verified Accounts retirements to `forgetRetiredKey(event, admetos)` and to every independent resolver. A verifier with injected keys records retirements on the resolver function even without a cache hook. Bind each key to its identifier, keep hooks synchronous and use one resolver per issuer. Replay durable retirements before opening a fresh instance. See the [retirement procedure](../../docs/sdk/v1/assurance.md#keep-signing-key-retirements-effective).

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
