# Packages: `@admetos/contracts`, `@admetos/sdk`, `@admetos/conformance`

Start with the [v1 application SDK](../sdk/v1/README.md) and choose [one existing-product read](../sdk/v1/first-read.md) or [a full application](../sdk/v1/quickstart.md). The packages below remain the shared product interfaces. The 0.10.0-rc.1 preview adds typed app and gateway contracts, a bounded agent host, user sign-in, versioned records, storage, installation lifecycle, event delivery and placement. [ADR 0079](../adr/0079-application-sdk.md) records the proposal.

Build the local kit from `platform/` with `pnpm install --frozen-lockfile` and `pnpm sdk:kit ../../admetos-kit` on a recent Node 22 or 24 installation with Python 3.11+ and `venv`. Choose a new directory. The kit includes a testable project, documentation, JSON Schemas and matching tarballs. [Create a portable app](../sdk/v1/project.md) directly from the kit, with an optional machine-readable plan. It needs no access to GitHub Packages. Try the generated service with a [local test agent](../sdk/v1/local.md) in a terminal or MCP client.

Use [a verified agent read](../sdk/v1/residents.md) to keep product identifiers with the host and compare the result before projection. The same contract works with an independent agent or the private resident runtime.

The optional [Python caller](../sdk/v1/python.md) uses a reviewed private application build. It shares the record address, durable caller claims, approval handoff and receipt comparison with TypeScript. It ships as a private wheel in the kit.

The [MCP revisions guide](../sdk/v1/mcp.md) describes the optional per-request tools profile, compatibility and rollout. The handshake remains the default.

For a new signed receiver, use [webhook registration v1](../sdk/v1/registration.md) from `@admetos/sdk/subscriptions` on the backend. Pair it with the existing durable inbox. The [rollout](../sdk/v1/operations.md) requires updated Accounts and Events services.

For a labelled cross-product read, use [`workspaceGraph`](../sdk/v1/shared.md) with one authenticated gateway. A host can pin one optional Graph brief before offering a tool. The linked example also publishes an owner-ordered record view. Check the audience of the original event as well as the Graph.

For deployment geometry, see [prefix groups](../sdk/v1/geometry.md), [membership placement](../sdk/v1/directory.md), [ordered records within a home](../sdk/v1/ranges.md) and [reviewed writer migration](../sdk/v1/owners.md). The mixed reader supports v1 and v2 writer decisions on the same v1 coordinate system. For two independent destinations use [writer transfer v1](../sdk/v1/transfer.md) after reviewing its [availability and cost](../sdk/v1/transfer-checks.md). The SDK's optional Node page index belongs in a maintenance worker.

For a confidential site, [`@admetos/sdk/web`](../sdk/v1/web.md) adds a short person session around Sign in with Admetos, a form guard and a signed Accounts logout recipient. The host provides current local permission checks and durable cleanup. Use `@admetos/sdk/signin` alone when the host already owns the subsequent browser session.

For product portability, [`@admetos/sdk/archive`](../sdk/v1/portability.md) carries current records and deletions into a separately approved, empty workspace. This optional offline Node profile preserves logical names, recomputes placement and keeps access, operations and events private to their original installation.

For account files and app attachments see [the Files picker and server client](files.md#integration-for-linked-products) in `@admetos/sdk/files`.

If your Worker accepts a Files upload part or JSON command, see [reading a Files request](../../packages/sdk/README.md#reading-a-files-request) in `@admetos/sdk/body`. Choose the [route’s byte budget](../design/files-gateway.md#pick-a-body-budget) before reading. The [package consumer check](../../../.github/scripts/consumer-smoke.sh) compiles and exercises both subpaths from packed releases.

| Package | What it is |
|---|---|
| `@admetos/contracts` | The shared types and zod schemas: ids, scopes, tokens, events, the app manifest, the shared model. |
| `@admetos/sdk` | Sign in with Admetos and token verification (`/auth`), events (`/events`), webhooks (`/webhooks`), realtime (`/realtime`), manifests (`/manifest`), shared objects (`/objects`), the outbound URL guard (`/ssrf`), structured logs with a trace id (`/trace`), log shipping behind one port (`/logs`), spans exported over OTLP (`/spans`), the security headers every Worker answers with (`/headers`), rate limits behind one port (`/ratelimit`), the agent's half of a card payment (`/cards`: `sendCheckout`, `readCheckout`, `waitForCheckout`; `specs/cards.md`). Depends on contracts. |
| `@admetos/conformance` | The mock issuer, the offline suite an app passes before listing (`runConformance`), and the `admetos-conformance` CLI. |

All three are ESM with TypeScript types, need Node 20 or later, and are released together at one version.

## Install

For a released version available in GitHub Packages, point the `@admetos` scope at it in the product's `.npmrc`. Reading requires `read:packages`. The local preview can run before a registry release.

```ini
@admetos:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
```

```sh
pnpm add @admetos/sdk @admetos/contracts
pnpm add -D @admetos/conformance
```

In GitHub Actions, `NODE_AUTH_TOKEN: ${{ secrets.GITHUB_TOKEN }}` works when the job has `permissions: packages: read` and the product's repository has been granted access to the packages.

## Use

```ts
import { admetosVerifier, appAudience } from "@admetos/sdk/auth";
import { verifyWebhook } from "@admetos/sdk/webhooks";

const admetos = admetosVerifier({ audience: appAudience("operate"), clientId: process.env.ADMETOS_CLIENT_ID });
const claims = await admetos.verifyAccessToken(bearer);
const logout = await admetos.verifyLogoutToken(logoutToken);
```

- `audience` is the app's access-token audience, `appAudience(<manifest id>)` = `urn:admetos:app:<id>`, which is what Accounts puts in `aud`. A bare manifest id (`"operate"`) is read as `appAudience("operate")`, the same in `verifyAgentToken`; any other value (`EVENTS_AUDIENCE`, a URL) is used as given.
- `clientId` is the app's OAuth client id. Back-channel logout tokens are addressed to it (`aud` = client id, OIDC), not to the audience, so `verifyLogoutToken` checks `clientId`, or `audience` as given when there is none.
- Keys come from the issuer's JWKS through `issuerKeys`: one set per issuer shared by every verifier built without `jwks`, refetched when older than 2 minutes, and at once (at most every 30 seconds) for an unknown kid. When an operator retires a key that may be stolen, Accounts publishes `com.admetos.accounts.signing_key.retired`; pass it to `forgetRetiredKey(event, ...verifiers)` and the kid is refused from then on. A verifier built with your own `issuerKeys` set takes `verifier.forget(kid)` the same way.

`packages/sdk/README.md` covers sign-in, bus tokens and publishing events; `sign-in.md`, `tokens.md` and `events.md` are the contracts behind them.

## Rate limits

`@admetos/sdk/ratelimit` is the port the gateway, the bus and billing limit through (ADR 0023). `RateLimiter.take(scope, limits)` counts one request under every `{ key, max, windowSeconds }` or under none, and answers `{ ok: true }` or `{ ok: false, key, retryAfterSeconds }`; it rejects when it cannot answer, and the caller decides whether that fails open or closed. Each limit is a token bucket: `max` at once, refilled at `max` per window. Keys must be whole on their own (an adapter may ignore `scope`) and never hold a secret.

- `memoryLimiter({ now?, maxKeys? })` keeps process-local counters for tests and local runs.
- `durableObjectLimiter(namespace, { timeoutMs? })`: one Durable Object per scope, with a deadline (default 1 s). The Worker re-exports `RateLimitCounter` and binds it.
- `tierFor(policy, class, orgId)` and `parseOrgOverrides(json, classes)`: per-class caps per principal and per org, with per-org overrides from configuration.
- `addressBucket(ip)`: the bucket an unauthenticated caller counts in, an IPv4 address as is and an IPv6 address by its /64.

The [preview counter rules](../sdk/v1/protocol.md) retain all active keys. A decision with one through eight limits must fit every named bucket and have room for every distinct key. Storage pressure waits for the required unrequested keys to refill. The first absent or refilled requested key names that wait. A quota wins an exact tie. A table too small for the batch, conflicting settings for the same key and an invalid limit are configuration errors. The default bound is 50,000 keys per table. Keep a shared decision on one owner through partition changes. See [operations](../sdk/v1/operations.md) for outage and restart behavior.

## Product files

Use [attachments](../sdk/v1/attachments.md) on the backend for an installed product's Drive space. `ATTACHMENT_GRANT` gives the exact resource and scope for `appToken`. `prepareAttachment` verifies a fixed source. `attachmentSpace` can reserve, inspect, advance, cancel or read a version. Save a reservation in a private workflow before advancing. The installed examples recover an accepted part, check a download and withhold it on a permission change.

## Application charges

Use [`@admetos/sdk/meter`](../sdk/v1/meter.md) on a product backend with its own approved work journal. `METER_GRANT` requests only the Billing audience and `wallet:charge`. `productMeter` binds a client to the service, app, organization, verified agent or explicit null, and local installation revision. `prepare` and `restore` are local. Authorize and persist the exact action before `submit`. `inspect` only reads. Check the [protocol](../sdk/v1/protocol.md) before implementing the same client elsewhere. The optional `@admetos/residents/meter` wallet port uses this protocol for one agent.

## Pull workers

Use [`@admetos/sdk/consumers`](../sdk/v1/consumers.md) for a named position. `consumerRegistry` provisions or inspects the binding. `pullConsumer` controls leases, explicit settlements and dead letters. `consumerWorker` checks the owner's current grant and binding, commits the local change with a durable event marker and then requests settlement. It can share that marker with `webhookInbox`. An unknown acknowledgement remains unknown. See [the service checks](../sdk/v1/pull-checks.md) and [Events](events.md).

## Event safety

`@admetos/sdk/safety` is what an app that reacts to events uses so its reactions cannot storm or loop (ADR 0024). The bus enforces the hop limit, cycles, idempotency keys and per-subject numbering itself; these helpers make the rest one call each.

- `deriveEvent(trigger, input, { hopLimit?, key? })`: the reaction to `trigger`, with `causationid`, `hopcount`, `correlationid`, `originchain`, a derived `idempotencykey` and the trace stamped, or `{ ok: false, code: "hop_limit" | "cycle" }` for what the bus would refuse.
- `DedupeStore` (`begin`, `complete`, `abandon`) with `memoryDedupeStore()` and `durableObjectDedupeStore(namespace, scope)` over the `DedupeLedger` Durable Object; `processOnce(store, deliveryKey(event), work)` runs the work once per delivery key, and a crash in the work frees the key for the redelivery.
- `Coalescer` and `debouncer({ windowMs, maxWaitMs, merge?, maxKeys?, onFlush })`: per subject, the last event wins once the subject is quiet for `windowMs`, and never later than `maxWaitMs` after its first event.
- `FanInBarrier`: wait for a known set of members (or a count) and fire once, or report what is missing at the timeout.
- `reactionBudget(limiter, policy?)`: per agent pair (20 an hour) and per org (600 an hour) on the `RateLimiter` port, failing closed by default.
- `FlapGuard`, `conditionHolds`, `deadBand`: a condition with a dead band of `max(1, |threshold| x 0.1)`, so a value on its threshold does not flap.
- `checkLoop(state, triggerFingerprint(e), now)`: the loop breaker, tripping on a third identical trigger in 10 minutes or a 31st in an hour. A limit above `MAX_LOOP_LIMIT` (199, what the kept state can count) is read as 199, so it still trips.
- `SubjectSequencer`: releases a subject's webhook events in `subjectseq` order, holding one ahead of a gap until the gap fills or a timeout passes.

## Service measurements

Use [`@admetos/sdk/metrics`](../sdk/v1/metrics.md) for optional local OTLP observations. `serviceMetrics` supplies `onService` to applications and routers, `onRequest` to clients, and a cumulative OTLP JSON request body when collected. It distinguishes the time to reply from the time a reservation is held. `measureAdmission` observes a bounded cut of local pressure, including refused placements. Keep this second view private. No SDK shipment or automatic scaling is enabled.

## Logs and traces

`@admetos/sdk/trace` is the one log and trace helper every platform Worker uses (Accounts, the bus, the MCP gateway, billing, the edge router); no vendor SDK.

**Where a trace begins.** On a brand host, at the edge router (`apps/edge`, ADR 0021): it continues a valid `traceparent` from the client (judged by `parseTraceparent`; a malformed one is ignored, and the client's `tracestate` with it) or starts a new trace (sampled at `OTEL_TRACES_SAMPLER_ARG`, so the services behind it record the share the operator chose), sends each upstream call a child span, answers with its own span as `traceparent`, and logs one line per request (method, host, path without the query string, upstream, status, duration). On a platform host (Accounts, the bus, the gateway, billing), the trace begins in that Worker's `withTrace`. A cron or queue message begins one in `inTrace`, or continues the one its message carries. A client that wants its own id on the whole path sends `traceparent`; otherwise it reads the trace id from the response's `traceparent`.

- `withTrace(service, handler)` wraps a fetch handler: it continues the caller's W3C `traceparent` with a new span, or starts a trace when there is none, answers with `traceparent`, and logs one JSON line per request (method, path without the query string, status, duration, and any fields the handler adds with `setLogFields`).
- `inTrace(service, fn, traceparent?)` does the same for a cron or a queue message.
- `createLogger(service)` writes one JSON object per line: time, level, service, message, `traceId`, `spanId`, then the fields given. Never log a secret, token, code or email body.
- `tracedFetch(fetch)` sends `traceparent` (a child span of the current trace) on every outbound call.
- `createEvent` and `objectEvent` (`/events`, `/objects`) set the envelope's `traceparent` to the current span when a trace is active (inside `withTrace`, `inTrace` or `runWithTrace`), so every event built in one span carries the same value. An explicit `traceparent` wins; outside a trace the envelope has none. The bus sends it on with each webhook. `/events` reads the trace through a global the trace module registers, so importing `/events` alone never loads `node:async_hooks`.

The current trace lives in an `AsyncLocalStorage`, so a Worker needs `compatibility_flags = ["nodejs_compat"]`.

### Spans (ADR 0029)

`@admetos/sdk/spans` records spans and sends them over OTLP/HTTP (JSON) to any collector. Off unless configured: with no recorder installed nothing is recorded, queued or sent.

- `tracingFromEnv(env)` installs a recorder from `OTEL_EXPORTER_OTLP_ENDPOINT` (base URL; `/v1/traces` is appended) or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` (as given), `OTEL_EXPORTER_OTLP_HEADERS` (`name=value,...`) and `OTEL_TRACES_SAMPLER_ARG` (share of new root traces, 0 to 1, default 1; it decides new roots even with no endpoint), or removes it when there is no usable https endpoint. Call it at the top of every handler; the same configuration keeps the same recorder.
- With a recorder installed, `withTrace` records a server span (method, `url.path` without the query, status), `tracedFetch` a client span under it (method, `server.address`, status; never the path or query of the URL called), and `inTrace(service, fn, traceparent, { name, kind, attributes })` a span for named background work. `setSpanAttributes` and `setSpanStatus` add to the span being recorded.
- Sampling: a caller's sampled flag is kept and passed on; a new root is sampled at the configured rate (every one when none is configured), decided from the trace id.
- Attributes are the closed list `SPAN_ATTRIBUTES` (`admetos.org`, `admetos.app`, `admetos.event.type`, `admetos.event.id`, `admetos.delivery.attempt`, `admetos.scrubbed`, `http.request.method`, `http.response.status_code`, `url.path`, `server.address`, `error.type`); anything else is dropped, and values that look like an email, a JWT, a `Bearer`/`Basic` credential or start with a prefix in `CREDENTIAL_PREFIXES` (`@admetos/contracts`) become `[redacted]`.
- The queue holds 2048 spans and drops the oldest when full (`tracingStats().dropped`, and a warning on the next flush). `withTrace` flushes through the Worker's `ctx.waitUntil`; queue and cron handlers call `ctx.waitUntil(flushSpans())`. A full batch (512) goes without being asked. Recording and export never throw.
- `openSpan(context, { service, name, kind, attributes })` and `end()` record a span by hand where there is no AsyncLocalStorage (Convex, a browser).

### Log shipping

`@admetos/sdk/logs` sends the lines `createLogger` writes to a log store as well as the console. Off unless configured: with no sink installed nothing is queued or sent, and the console line is unchanged.

- `LogSink` is the port (`write(record)`, `flush()`). Adapters: `axiomSink({ token, dataset, url? })` (Axiom's ingest API, batched, 1000 records held at most, the oldest dropped past that, a refused batch kept for the next flush), `memorySink()` for tests, `consoleSink()` for local runs.
- `tracingFromEnv(env)` also installs the sink from `AXIOM_TOKEN` and `AXIOM_DATASET` (`AXIOM_URL` for an edge host, `AXIOM_LOG_LEVEL` for the lowest level sent, default `info`), and when no OTLP endpoint is set and `AXIOM_TRACES_DATASET` is, sends spans to Axiom's OTLP endpoint. `flushSpans()` flushes logs too, so every Worker's existing `ctx.waitUntil(flushSpans())` and `withTrace` cover both.
- Each record is sanitized before it leaves: fields named like a token, secret, password, cookie, authorization, API key or one-time code become `[redacted]`, and so do values that look like an email, a JWT, a credential or start with a prefix in `CREDENTIAL_PREFIXES`. Objects are flattened to JSON of at most 1 KB and strings capped at 2 KB. Shipping never throws.
- `installLogSink(sink)` sets the sink by hand (Convex, Node services, tests).

## Security headers

`@admetos/sdk/headers` is the one set of response headers every platform Worker sends (Accounts, the bus, the MCP gateway, billing), on HTML and JSON alike: `Strict-Transport-Security` (two years, subdomains), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, a `Permissions-Policy` that turns off camera, microphone, geolocation, payment and the other powerful features, and a `Content-Security-Policy`.

- `withSecurityHeaders(response)` adds whichever of them the response does not already carry, so a page keeps its own CSP and referrer policy. It copies a response whose headers are immutable and leaves a 101 alone. Hono apps call it from one `app.use("*")`; the gateway wraps its `fetch`.
- `DEFAULT_CSP` (`default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`) is what a response without its own CSP gets: JSON, redirects, errors, Better Auth's endpoints. Accounts pages send their own, which allows same-origin styles, fonts and images (and, on the activity page, its one script).
- The edge router (ADR 0021) sends the full set on the responses it writes itself (unknown host, `www` redirect, upstream unreachable). On a product's response it never overwrites a header and never adds a CSP or a `Permissions-Policy`; it fills only a missing `nosniff`, HSTS, `Referrer-Policy: strict-origin-when-cross-origin`, and `X-Frame-Options: DENY` when the product set no `X-Frame-Options` and no CSP `frame-ancestors`.
- Accounts' static assets are served before the Worker runs, so `apps/accounts/public/_headers` declares the same set; a test fails when the two differ.

## Conformance in CI

The CLI checks a manifest the way registration does (`checkManifest`: the schema and `manifestProblems`). It takes a file, an app origin (it fetches `/.well-known/admetos-app.json`) or the full URL of a manifest:

```sh
npx admetos-conformance admetos.app.json
npx admetos-conformance https://operate.to
```

Without the package installed, `npx @admetos/conformance <manifest>` does the same. It exits 0 when the manifest is valid, 1 with one `err` line per problem when it is not, and 2 when the manifest could not be read.

For a generated app, use `npx --no-install admetos-conformance --compare ../reviewed-v1.json .admetos/contract.v1.json --json` to [compare private build descriptions](../sdk/v1/versions.md). This offline check returns 0 for identical declarations, 1 for any change and 2 for invalid comparisons. Keep the unfiltered catalog private. Review installation policy and actual behavior separately.

The token, webhook, logout, object, lifecycle, event safety, trace and policy checks need the app's own handlers, so they run in the product's tests, offline: the suite signs the deliveries, mints tokens with the scopes the manifest declares, and hands the app a recording fake of the bus and Accounts' token endpoint (`recordingBus`) to publish, subscribe and mint machine tokens through. Each rule has an id and passes or fails on its own; a rule the manifest promises (back-channel logout, an MCP endpoint, a subscription to Accounts lifecycle events) fails when its adapter is missing. An app names the rules that do not apply to it in `notApplicable`, each with its reason, or a family of them by group (`REACTION_RULES`, `AGENT_TOKEN_RULES` and the rest in `RULE_GROUPS`) with one reason (`expandNotApplicable` gives the same reading, one reason per rule); each then shows as `n/a` in the results, and every other rule must run. Each event delivered has its own trace, so the reaction rules can leave out outbox rows an earlier delivery queued and drained on their own traces; with `attribute`, a token minted on the trace of a row the attribution left out is left out with it. `webhookSecret` may answer per delivery, for apps that verify with the secret of the subscription a delivery arrives under (`recordingBus().secretFor`). The adapters and every rule id are in `packages/conformance/README.md`.

```ts
import { mockIssuer, runConformance } from "@admetos/conformance";

const iss = await mockIssuer();
const { ok, results } = await runConformance(
  { manifest, acceptsToken, receiveWebhook, receiveLogout, webhookSecret },
  { issuer: iss },
);
expect(results.filter((r) => !r.ok)).toEqual([]);
```

## Provenance

The publish workflow attests its release tarballs. Verify a published tarball against the actual publishing repository before trusting it. Local preview packs carry only a checksum inventory.

```sh
npm pack @admetos/sdk
gh attestation verify admetos-sdk-*.tgz --repo "$PUBLISHING_REPOSITORY"
```

## Releasing

Inside this repository the packages resolve to their TypeScript sources, so the apps need no build step; `publishConfig` swaps in `dist/` when a package is packed. `pnpm build:packages` builds all three in dependency order.

Complete the [compatibility review](../sdk/v1/versions.md), run `pnpm sdk:check` and confirm the repository is authorized to publish this scope. For an approved release, align package and instrumentation versions, merge to main and push a tag `v<version>`. `.github/workflows/platform-release.yml` typechecks, tests, audits, builds, packs, installs the tarballs into an empty project, attests them and publishes contracts, then sdk, then conformance. Run by hand it is a dry run unless `publish` is ticked, and it never publishes from a branch other than main. GitHub Packages accepts a scope only from a repository owned by the account of the same name, so `@admetos/*` publishes from a repository under the `admetos` account; the workflow stops with that message anywhere else.
