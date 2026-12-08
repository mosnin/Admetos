# @admetos/conformance

The offline suite an Admetos app passes before it is listed, first party or third party alike. It runs in your own CI, against your own handlers and manifest, with no network and no Admetos account: a mock issuer signs the tokens, the suite signs the webhooks, and a recording fake of the bus answers your publishes.

## Run it in your tests

Give `runConformance` your manifest and thin adapters over your real handlers. Every rule the adapters let it run gives one result, `ok` or a failure that says what to fix. A rule your manifest promises (a back-channel logout URI, an MCP endpoint, a subscription to Accounts lifecycle events) fails when its adapter is missing; anything else without an adapter is skipped.

```ts
import { describe, expect, it } from "vitest";
import { admetosVerifier, appAudience } from "@admetos/sdk";
import { formatResults, mockIssuer, runConformance, TEST_ORG } from "@admetos/conformance";
import manifest from "../admetos.app.json" with { type: "json" };
import { createApp } from "../src/app.js"; // your product, built with injectable fetch and storage

describe("Admetos conformance", () => {
  it("passes every rule", async () => {
    const iss = await mockIssuer();
    const verifier = admetosVerifier({ audience: appAudience(manifest.id), clientId: manifest.id, jwks: iss.jwks });
    const webhookSecret = "whsec_test_only";
    const app = createApp({ verifier, webhookSecret });

    const { ok, results } = await runConformance(
      {
        manifest,
        webhookSecret,
        acceptsToken: (t) => verifier.verifyAccessToken(t, ["context:read"]).then(() => true, () => false),
        requiredScopes: ["context:read"], // the scopes that call needs, at least one of them
        receiveLogout: (t) => app.logout(t),
        receiveWebhook: (body, headers) => app.webhook(body, headers), // resolves the HTTP status
        snapshot: () => app.dump(), // everything the app holds, as JSON
        bookkeeping: ["receivedEvents"], // snapshot keys that are only a dedupe ledger
        inboundEvent: async () => app.fixtures.taskCreated(TEST_ORG.id), // a subscribed event it acts on
        members: {
          seed: (m) => app.fixtures.member(m), // a member with one work record of theirs
          role: (org, userId) => app.roleOf(org, userId), // null once access has ended
          workRecords: (org) => app.countWork(org),
        },
        // Publish the reaction through platform.fetch to platform.eventsUrl.
        react: (body, headers, platform) => app.webhook(body, headers, { fetch: platform.fetch, eventsUrl: platform.eventsUrl, issuer: platform.issuer }),
        // What the app calls on its own: mint a bus token, ensure subscriptions, publish a record's event.
        publish: (platform) => app.cron.publishPending({ fetch: platform.fetch, eventsUrl: platform.eventsUrl, issuer: platform.issuer }),
        mcpTools: () => app.mcp.listTools(),
        spendingTools: ["buy_credits"],
      },
      { issuer: iss },
    );

    console.log(formatResults(results));
    expect(ok).toBe(true);
  });
});
```

Add `ordering: { events(key), state(subject) }` when your app handles a record's events in order. `recordingBus({ app })` is exported for your own tests of what you publish.

### Tokens and scopes

Every token a check expects accepted carries the scopes Accounts would grant your app: a person's token every scope in `auth.scopes`, an agent's token `auth.agents.scopes`. The hostile tokens carry them too, so each is refused for the flaw it has, not for a missing scope. Name the scopes your protected call needs in `requiredScopes` (and `requiredAgentScopes` for agents) and the suite also sends a token that grants every declared scope but those, which must be refused. The call needs at least one of the scopes you name; name one to check it alone.

### Snapshots and bookkeeping

`snapshot` is everything the app holds. The redelivery and cross-org checks compare it before and after a delivery, so a ledger of the (org, event id) pairs the app received would count as a change, though recording an ignored event is right. Put that ledger under its own top-level key and name it in `bookkeeping`; those checks then compare the snapshot without it. Only delivery bookkeeping may be listed: memberships, profiles, sessions, tokens and work records are the state those checks exist to watch. The erasure check still searches the whole snapshot, bookkeeping included, for the erased person's name, each part of it and their email.

`members.seed` gets the person's `name` and also `givenName` and `familyName`; store them as your sign-in does. The seeded names are distinctive, so a search for one part never finds another person or a word of your own.

### The fake platform

`recordingBus({ app, issuer?, scopes? })` stands in for the bus and Accounts. It stores published events as the bus does, answers `POST <issuer>/oauth2/token` with a 5 minute token for the client credentials and refresh token grants (scopes: the requested ones among `scopes`, by default the bus scopes), and lists, creates and deletes `/v1/subscriptions`, returning the signing secret once. An app's own publish path runs against it unwrapped. In a run the suite hands it to `react` and `publish` as `platform`.

## Rules

| id | what passes |
|---|---|
| `manifest.valid` | The manifest parses and has no registration problems. |
| `token.*`, `mcp.gateway-token-refused` | Valid tokens, carrying the declared scopes, accepted; expired, unsigned, wrong audience or issuer, no org, ID tokens, the gateway's own token and agent tokens where agents are not declared are refused. |
| `token.missing-scope-refused`, `token.agent-missing-scope-refused` | With `requiredScopes` (`requiredAgentScopes`): a token granting every declared scope except those is refused. |
| `webhook.signed-accepted`, `webhook.unsigned-refused`, `webhook.tampered-refused`, `webhook.stale-refused` | Signature basics. |
| `webhook.bad-signature-refused` | A wrong secret, a malformed header and a header without its timestamp are refused. |
| `webhook.replay-outside-window-refused` | A delivery signed 10 minutes ago or 10 minutes ahead is refused (the window is 5 minutes). |
| `webhook.redelivery-idempotent` | The same (org, event id) delivered again is acknowledged and changes nothing. |
| `webhook.out-of-order-converges` | With `ordering`: a record's events out of order, one of them twice, end where they end in order. |
| `lifecycle.member-removed-ends-access` | After `member.removed` the person has no role. |
| `lifecycle.role-change-never-widens` | `member.role_changed` sets exactly the named role and never adds a member the app did not hold. |
| `lifecycle.person-erased-replaces-names` | After `person.erased` the full name, the given and family names on their own and the email are gone from the snapshot, and the person's work records remain. The snapshot must show the name before. |
| `lifecycle.cross-org-ignored` | A lifecycle payload whose `data.org` differs from the envelope's org changes nothing outside `bookkeeping`. |
| `events.idempotency-key-stable` | A reaction carries an idempotency key, the same one after a failed publish and a redelivered trigger, and is stored. |
| `events.cause-carried` | A reaction names the trigger as `causationid` and keeps its `correlationid`. |
| `events.hop-not-lowered` | A reaction's `hopcount` is above the trigger's. |
| `trace.outbound-traceparent` | Every outbound call a reaction makes carries a valid W3C `traceparent`. |
| `trace.inbound-continued` | Outbound calls and published events continue the delivery's trace id under a new span. |
| `trace.self-initiated-traceparent` | With `publish`: every call the app makes on its own (token, subscriptions, publish) carries a valid `traceparent`, of a trace no delivery started. |
| `policy.tools-declared` | Every tool the MCP endpoint lists is declared in `mcp.tools`. |
| `policy.irreversible-declared` | No destructive or external tool says `irreversible: false`; a tool annotated `destructiveHint` is declared destructive, external or irreversible. |
| `policy.spend-declared` | Each tool in `spendingTools` is declared `external` with the `billing` area. |
| `objects.*`, `logout.backchannel-accepted` | Shared-model events and URLs, back-channel logout. |

## The manifest alone

`npx admetos-conformance admetos.app.json` (or an app origin) checks only the manifest, for a pipeline step before the tests run.

## Changes

0.2.0

- Tokens the suite expects accepted, and the hostile ones, carry the scopes the manifest declares. New: `requiredScopes`, `requiredAgentScopes` and the rules `token.missing-scope-refused` and `token.agent-missing-scope-refused`.
- `bookkeeping` names the snapshot keys the redelivery and cross-org checks leave out.
- The erasure check seeds distinctive names, searches each part of the name as well as the whole, and fails unless the snapshot shows the name before. `SeededMember` gains `givenName` and `familyName`.
- `recordingBus` answers the token endpoint and the subscriptions API. `FakePlatform` gains `issuer`.
- `publish` and the rule `trace.self-initiated-traceparent` cover calls an app makes on its own.
