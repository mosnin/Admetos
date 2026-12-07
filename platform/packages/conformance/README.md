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
        acceptsToken: (t) => verifier.verifyAccessToken(t).then(() => true, () => false),
        receiveLogout: (t) => app.logout(t),
        receiveWebhook: (body, headers) => app.webhook(body, headers), // resolves the HTTP status
        snapshot: () => app.dump(), // everything the app holds, as JSON
        inboundEvent: async () => app.fixtures.taskCreated(TEST_ORG.id), // a subscribed event it acts on
        members: {
          seed: (m) => app.fixtures.member(m), // a member with one work record of theirs
          role: (org, userId) => app.roleOf(org, userId), // null once access has ended
          workRecords: (org) => app.countWork(org),
        },
        // Publish the reaction through platform.fetch to platform.eventsUrl.
        react: (body, headers, platform) => app.webhook(body, headers, { fetch: platform.fetch, eventsUrl: platform.eventsUrl }),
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

## Rules

| id | what passes |
|---|---|
| `manifest.valid` | The manifest parses and has no registration problems. |
| `token.*`, `mcp.gateway-token-refused` | Valid tokens accepted; expired, unsigned, wrong audience or issuer, no org, ID tokens, the gateway's own token and agent tokens where agents are not declared are refused. |
| `webhook.signed-accepted`, `webhook.unsigned-refused`, `webhook.tampered-refused`, `webhook.stale-refused` | Signature basics. |
| `webhook.bad-signature-refused` | A wrong secret, a malformed header and a header without its timestamp are refused. |
| `webhook.replay-outside-window-refused` | A delivery signed 10 minutes ago or 10 minutes ahead is refused (the window is 5 minutes). |
| `webhook.redelivery-idempotent` | The same (org, event id) delivered again is acknowledged and changes nothing. |
| `webhook.out-of-order-converges` | With `ordering`: a record's events out of order, one of them twice, end where they end in order. |
| `lifecycle.member-removed-ends-access` | After `member.removed` the person has no role. |
| `lifecycle.role-change-never-widens` | `member.role_changed` sets exactly the named role and never adds a member the app did not hold. |
| `lifecycle.person-erased-replaces-names` | After `person.erased` the name and email are gone from the snapshot and the person's work records remain. |
| `lifecycle.cross-org-ignored` | A lifecycle payload whose `data.org` differs from the envelope's org changes nothing. |
| `events.idempotency-key-stable` | A reaction carries an idempotency key, the same one after a failed publish and a redelivered trigger, and is stored. |
| `events.cause-carried` | A reaction names the trigger as `causationid` and keeps its `correlationid`. |
| `events.hop-not-lowered` | A reaction's `hopcount` is above the trigger's. |
| `trace.outbound-traceparent` | Every outbound call carries a valid W3C `traceparent`. |
| `trace.inbound-continued` | Outbound calls and published events continue the delivery's trace id under a new span. |
| `policy.tools-declared` | Every tool the MCP endpoint lists is declared in `mcp.tools`. |
| `policy.irreversible-declared` | No destructive or external tool says `irreversible: false`; a tool annotated `destructiveHint` is declared destructive, external or irreversible. |
| `policy.spend-declared` | Each tool in `spendingTools` is declared `external` with the `billing` area. |
| `objects.*`, `logout.backchannel-accepted` | Shared-model events and URLs, back-channel logout. |

## The manifest alone

`npx admetos-conformance admetos.app.json` (or an app origin) checks only the manifest, for a pipeline step before the tests run.
