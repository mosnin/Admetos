# @admetos/conformance

The offline suite an Admetos app passes before it is listed, first party or third party alike. It runs in your own CI, against your own handlers and manifest, with no network and no Admetos account: a mock issuer signs the tokens, the suite signs the webhooks, and a recording fake of the bus answers your publishes.

## Start or review a global MCP product

Install matching versions of `@admetos/contracts`, `@admetos/sdk` and `@admetos/conformance`. This CLI builds a local starter in a new directory. All example endpoints must be replaced before use.

```sh
admetos-conformance --init-mcp notebooks --origin https://notebooks.example.org --out starter
cd starter
npm install
npm test
npm run mcp:export -- review-1
npx --no-install admetos-conformance --mcp review-1/admetos.app.json \
  --listing review-1/tools-list.json
```

The starter includes `verifyMcpDiscovery({ manifest, listing, create })`. Supply your in-process product via `create({ issuer, jwks }, caseIndex, signal)`. The fixture compares actual signed, paginated product listings with the reviewed JSON and exercises every declared principal and tool. Supply explicit `cases` for narrower domain ACLs. With at least two visible tools, the test also walks two complementary selections with the same scopes. Nonempty cases require a refusal for a missing selection and a catalog mismatch. Return an empty HTTP 401 or 403, or an HTTP 200 or 400 JSON-RPC error with code `-32001` and a message, no extra fields or result. Do not connect the test issuer or handler to a live service. This test makes no calls to business tools and grants no deployment approval.

For read-only SDK pilots the starter also runs `verifyMcpPilotReads({ manifest, listing, cases, create })`. Use only a local SDK catalog backed by synthetic data. Cover every tool and declared principal. A case supplies `tool`, `principal`, the person's `role` when applicable, `arguments`, the expected structured object in `expected`, optional `etag` and optional `deniedArguments` for a different record. Return `{ catalog, authorize, revoke }` or `{ catalog, loadAuthorization, revoke }` from `create(caseIndex, signal)`. The helper checks the reviewed policy and schema, invokes one signed read, checks the optional record denial, then calls `revoke()` and verifies that another live request is denied without entering the handler. The [product guide](../../docs/specs/mcp-product-guide.md#test-a-signed-read-and-revocation) describes the isolation requirements and result checks.

Run `verifyMcpPilotIsolation` with the same shape plus an `other` observation per case to [check two local workspaces](../../docs/specs/mcp-product-guide.md#check-two-workspaces-on-one-handler). Use `other: { access: "allow", expected: { title: "Second" } }` for a distinct result or `other: { access: "deny" }` for an authorization refusal. Supply every eligible person role and agent per tool. Seed the same subject and record ID in `TEST_ORG.id` and `TEST_MCP_OTHER_ORG_ID`. Revoke only the first workspace. The helper exercises paired requests before and after the change, counts handler entries by signed request and never grants production approval.

For versioned person links supply a positive integer `membershipVersion` and choose `connection: "access-key"` or `connection: "oauth"` on each case. These select `MCP_ACCESS_KEY_CLIENT` or the synthetic client `local-conformance`. Isolation cases can additionally use `otherMembershipVersion` for the second workspace. Omit it to inherit the primary version. Agent cases reject these fields. Discovery and ordinary reads default to the test OAuth client, ticketed reads to a key. For an ASGI discovery fixture use the separate copy of the local public keys at `create({ issuer, publicJwks }, index, signal)`. See [testing current, stale and absent memberships](../../docs/specs/mcp-product-guide.md#test-a-versioned-membership).

For a product with existing account and workspace IDs, run `admetos-conformance --init-mcp-local notebooks --origin https://notebooks.example.org --out local-pilot`. The [local adapter](../../docs/specs/mcp-local.md) includes an empty SQLite schema, two-tenant tests, signed discovery and a record query that checks the current grant revision. Use Node 22.13+ for the example and the matching packed packages. Install them inside the new directory and run `npm test`, then `npm run mcp:export -- review-1`.

For PostgreSQL use `admetos-conformance --init-mcp-postgres notebooks --origin https://notebooks.example.org --issuer https://accounts.example.org --out pg-pilot`. The [PostgreSQL starter](../../docs/specs/mcp-postgres-read.md) generates a Node handler, a Python ASGI package, SQL migrations and review tools. It permits one person-only read with fixed input and a committed ticket. No grants are seeded. Replace the sample product joins, review the separate role privileges and check both implementations against one primary before enabling access.

For a private D1 service, use `admetos-conformance --init-mcp-worker notebooks --origin https://notebooks.example.org --issuer https://accounts.example.org --out private-pilot`. The project includes one person read with fixed arguments and a one-use ticket. Use a new directory and Node 22.13+. Inspect the generated README, run its private tests and export a separate review. Product grant writers, a real database identifier and installation require an owner. From the matching platform checkout run `pnpm mcp:verify:worker-starter` to compile the sample and exercise three local isolates.

Existing manifests can use a local worksheet. The equivalent APIs are `planMcpAdoption(manifest)`, `resumeMcpAdoption(plan, manifest?)` and `prepareMcpAdoption(manifest, plan, listing)`.

```sh
admetos-conformance --plan-mcp current.json > review-plan.json
# Have the owner fill only missing access objects and implement the protocol.
admetos-conformance --prepare-mcp current.json --plan review-plan.json \
  --listing combined.json --out next.json
admetos-conformance --mcp next.json --previous current.json --listing combined.json
```

The worksheet commits to one source revision and exposes the actual principal and scope ceilings. A dotted name can have a separate client spelling. Keep the original name in the product. Rehearse with the owner's combined listing and a new output path. The CLI never infers a grant, overwrites a manifest, approves an installation or verifies the deployment. Confirm that the handler enforces the declared effect, signed permit, durable operation and domain permissions.

For a smaller first release use `prepareMcpPilot(manifest, plan, pilotListing, ["get.note"])` or the following separate command. Supply the **local** names of a nonempty, strict subset of reviewed reads. The source must have no tool access declarations and no protocol version. The pilot listing must contain only the selected reads, with `readOnlyHint: true` and matching scopes. Spending scopes, trusted output, credential tools, irreversible actions, writes and conflicting hints fail. The report lists all selected and deferred names. Review those deferrals and run the standard checks on the actual handler.

```sh
admetos-conformance --pilot-mcp current.json --plan review-plan.json \
  --only get.note --listing pilot-listing.json --out pilot.json
admetos-conformance --mcp pilot.json --previous current.json --listing pilot-listing.json
```

Use `--previous-listing` only when the previous product already passed a complete release review. A legacy manifest cannot supply that baseline.

For a new private service pilot, pass `--read-ticket fixed-single-use` and review `explicitUntrusted`. This names the selected reads whose existing untrusted default became an explicit output label. Use the same ticket mode for `buildMcpPilotListing` and `prepareMcpPilot`. A trusted read remains ineligible. Rebuild the pilot, review the bytes and renew pins for any earlier unlabeled proposals.

When a complete listing passes, `definitions` is the metadata proposal for the gateway operator. Choosing network transport requires a separate deployment decision. Default digests cover the entire canonical tool. The API allows a separately approved `providerInputs` array only for individually named, non-credential tools with provider-supplied inputs. All other metadata remains covered. Neither a successful local report nor a digest approves an installation. With both full listings and manifests, `definitionChanges` reports the changed field categories as well as added and removed names.

For a subsequent review add `--previous review-1/admetos.app.json` to the check on the new files. Require a successful exit and `ok` and `listingChecked` in the JSON. The equivalent API is `reviewMcpProduct(manifest, { listing, previous })`. Supply the complete deduplicated tool union under controlled identities, without live credentials or result payloads. Test each narrower caller under its own grants too.

The report checks declarations, scopes, principals, destination, protocol and portability. It compares the authority-bearing fields used at registration. Also compare schemas, product logic and data access. A static pass cannot establish current user rights, actual routing, correct provider behavior or installation approval. The platform checkout includes `docs/specs/mcp-product-guide.md`, its release checklist and the approval procedure.

### Compare source revisions before adoption

When the source changes during review, obtain the `source` field of each independently reviewed worksheet. The worksheet id uses canonical JSON. Verify the actual repository commit, artifact bytes and deployed service separately. Use two complete local manifests of the same product. Both can predate per-tool scope declarations.

For a local visual comparison, open **App onboarding → Compare two product manifests** in the [offline toolkit](../../integrations/mcp/README.md#build-an-offline-toolkit). It accepts the same manifests and source ids. Use **Save private report** before leaving the page.

```sh
admetos-conformance --compare-mcp-sources before.json --from "$EARLIER_SOURCE" \
  --later after.json --to "$LATER_SOURCE" --out private-changes.json
```

- Standard output gives counts and change flags only. `authChanged` includes callback settings, scopes and authentication extensions. `registrationChanged` covers every top-level field outside `auth` and `mcp`. `retainedOrderChanged` considers only names present on both sides.
- Omit `--out` for counts alone. The optional new file contains the two pins, product id, scope additions and removals for the app and agents separately, and local names with effect transitions and changed field categories. Keep it private. It excludes source text, destination values, extension names, schemas, user data and approval decisions.
- Add `--check` last to require identical canonical sources. Exit 0 passes the requested check. Exit 1 rejects an invalid pair or a verified difference under `--check`. A valid difference still produces the requested report. Exit 2 indicates command or file errors. Use regular local files without links, each up to 4 MiB. The CLI rejects duplicate object keys, including escaped equivalents.
- In TypeScript call `compareMcpSources({ bytes, expected }, { bytes, expected })`. On success see `report.summary.identical`. The expected values are worksheet source ids, each starting with `sha256:`. Object key order and whitespace do not matter. Array order does.
- Make a new worksheet for a changed source. No tool gains authority through a comparison. Compare actual listings and application behavior separately. For a released product use [the upgrade procedure](#upgrade-a-reviewed-release).

### Generate and verify an optional product skill

Write a trusted `workflow.md` in the [product guide format](../../docs/specs/mcp-product-guide.md#prepare-a-candidate). Use the exact portable name `admetos-app-<id>`. Pass the same manifest and complete listing to both commands. Give the second operator a separately recorded review ID.

```sh
npx --no-install admetos-conformance --guide-mcp review-1/admetos.app.json \
  --listing review-1/tools-list.json --instructions workflow.md --out SKILL.md > guide.json
npx --no-install admetos-conformance --guide-mcp review-1/admetos.app.json \
  --listing review-1/tools-list.json --instructions workflow.md \
  --check SKILL.md --expect "$REVIEWED_GUIDE_ID"
```

Generation refuses an existing output path. Verification requires exact file bytes and the release-specific review ID. Neither operation accepts a remote product, signs off on instructions or alters a registry. In a local build the equivalent library entry point takes already loaded inputs.

```ts
import { prepareMcpGuide, verifyMcpGuide } from "@admetos/conformance";

const result = await prepareMcpGuide(manifest, { listing, instructions });
if (!result.ok) throw Error(result.problems.join(" "));
const { text, entry, reviewId } = result;

// In a separate review process with the original inputs,
// the bytes of the received file and the independently recorded ID.
const check = await verifyMcpGuide(manifest, {
  listing, instructions, candidate: receivedBytes, expect: recordedId,
});
if (!check.ok || !check.reproduced) throw Error("Guide mismatch");
```

`text` is the complete Markdown. `entry.mode` is `table`, `grouped` or `summary` depending on the 16 KiB budget. The review ID also covers authority and listing metadata that may never appear in the file. Review the human text and actual product behavior separately.

### Prepare a private client guide

An operator can add an owner's reviewed skill to a private client package. Use the same trusted fixture as `verifyMcpDiscovery`. Supply a full tools array or an object with only `tools`. Use isolated data, a trusted in-process service factory and the issuer and verification key supplied to the factory. Keep the test runner offline. Never import a submitted factory.

```js
import { writeFile } from "node:fs/promises";
import { prepareMcpClientGuide } from "@admetos/conformance";

const result = await prepareMcpClientGuide(
  { manifest, listing, create, cases }, // omit cases to use the default probes
  { instructions }, // the human-authored workflow, without a generated reference
);
if (!result.ok) throw Error("Check " + result.phase);
await writeFile(result.record.app + ".guide.json", result.bytes, {
  mode: 0o600, flag: "wx",
});
// Record result.fileDigest separately after independent reproduction and review.
```

Work in a new restricted directory. Only the returned bytes form the client guide file. The record includes the number of discovery probes, a digest of their results, and the reviewed binding and listing. It never authorizes a call. A second operator must reproduce `fileDigest` and review the text, including every tool reference and scope. Retain the trusted record outside the submitted directory. See the platform's private product guide instructions to assemble one set for the intended destination.

### Prepare an addition to a registry

Use the current version 2 registry from the intended deployment. To propose a **new** private Worker, run the following in a directory with the reviewed files.

```sh
admetos-conformance --stage-mcp review-1/admetos.app.json \
  --listing review-1/tools-list.json --registry definitions.json \
  --transport service --out proposed.json
```

The command and `stageMcpProduct(manifest, {listing, registry, transport})` refuse existing app ids and destinations. Specify `service` for a private Worker binding, `public` only for a reviewed external HTTPS destination, or `disabled` to keep a record inactive. Inspect `baseDigest` and `candidateDigest`, confirm the chosen path independently and arrange the actual service binding with the operator. A report never modifies production or creates grants. Keep the original registry, review all differences and repeat if it changed.

### Compose private additions

For 1–64 service additions with up to 64 fixed single-use person reads in total, stage each against one base. Have the operator retain each proposal ID, app ID and publisher class independently. Under `reviews/<app>` supply `admetos.app.json` and `tools-list.json`. Follow the [operator workflow](../../docs/specs/mcp-service-composition.md) to prepare the pins. Use the v1 pin format for 1–12 services and v2 for 13–64. A v2 report carries separate `readLists` with at most twelve apps each. The CLI verifies the entire set in one check.

To prepare an independent private Worker for its operator, use `admetos-conformance --package-mcp-worker request.json --expect "$REQUEST_ID" --materials build`. Supply the independently verified request pin. This measures the exact manifest, listing, JavaScript, CycloneDX inventory and build record. Obtain review of its subject ID. Add `--controls decisions --out new-directory` to package it or `--controls decisions --check directory --artifact "$ARTIFACT_ID"` to verify it. See `platform/docs/runbooks/mcp-service-package.md` for the formats. The offline command verifies bytes. Separate authenticated review and target verification remain necessary.

```sh
admetos-conformance --compose-mcp pins.json --registry definitions.json \
  --reviews reviews --out combined.json
admetos-conformance --compose-mcp pins.json --registry definitions.json \
  --reviews reviews --check combined.json --expect "$REVIEWED_SET_ID"
```

The first command produces a candidate and reports a new combined proposal ID for separate review. The second reproduces the decision without writing. `McpServicePins`, `composeMcpServices(pins, {registry, reviews})` and `verifyMcpServices(pins, {registry, reviews, candidate, expect})` expose the JSON checks in code. Each review is `{manifest, listing}`. Keep the generated read list for human selection. No credential is created.

For a private guide catalog append `--guide-targets targets.json` to the second command. Use a new file in a trusted directory outside the reviews. On success the report adds `guideTargetsDigest` over the exact file including a final newline. Reproduce that fingerprint independently. `verifyMcpServiceDeployment` returns the in-memory `guideTargets` for both service pin versions. It lists each checked release, registered binding, tool count and listing digest. Keep this inventory restricted to the release team. A local guide still requires separate human review and a file pin.

### Upgrade a reviewed release

Keep the staged `release.releaseId` in a controlled release record. The id binds the complete source manifest, registration, listing and operator entry. An existing release can be checked with `recordMcpRelease(manifest, {listing, registry})`. Obtain `APPROVED_RELEASE_ID` from the independently approved prior deployment.

```sh
admetos-conformance --record-mcp old.json --listing old-tools.json --registry definitions.json
admetos-conformance --upgrade-mcp next.json --listing next-tools.json --registry definitions.json \
  --previous old.json --previous-listing old-tools.json --from "$APPROVED_RELEASE_ID" --out proposed.json
```

`upgradeMcpProduct(manifest, {listing, registry, previous, previousListing, from})` keeps the same endpoint, transport and provider exceptions. Check both `registrationChanged` and `registryChanged`, the complete input diff, listing and live authorization. A permission-only change can leave the registry identical. Compare the proposed and current registry digests again before promotion. A proposal never approves or deploys itself.

For a TypeScript read pilot use `defineMcpRead` in the SDK, then `buildMcpPilotListing(original, worksheet, handlers)` to produce the provisional combined listing. Check the exact selection with `--pilot-mcp`. Rebind only the reviewed candidate with `bindMcpReadCatalog` and compare the listing digest with signed discovery.

### Reproduce a proposal offline

On either staging or upgrade, store the reviewed `proposalId` in the controlled change record. Recompute the same proposal using a trusted build and fresh base registry. Replace `--out proposed.json` with `--check proposed.json --expect "$REVIEWED_PROPOSAL_ID"`. The id must come from the independent record. Check for exit zero and `reproduced: true` and condition the actual promotion on the same base revision.

```ts
import { verifyMcpProposal } from "@admetos/conformance";
const checked = await verifyMcpProposal(manifest, {
  mode: "stage", transport: "service", listing, registry, candidate, expect: reviewedProposalId,
});
if (!checked.ok) throw Error("Review the product proposal again");
```

For `mode: "upgrade"` supply `previous`, `previousListing` and `from` in place of `transport`. A fresh approval is necessary after any base change, including other products. Keep separate evidence of reviewer identity, source, target and the validity window. A matching digest cannot prove those facts.

### Check current release evidence

An offline controller can require current support from platform, security and every enabled product. See [the procedure](../../docs/runbooks/mcp-release-evidence.md) and [expiry proof](../../docs/adr/0160-mcp-release-evidence.md). The API exports `createMcpEvidencePlan`, `signMcpObservation`, `sealMcpEvidence` and `verifyMcpEvidence`. Supply Ed25519 WebCrypto key handles to separate, trusted signing processes. The CLI never needs private keys.

```sh
admetos-conformance --plan-mcp-evidence subject.json --policy reviewers.json > plan.json
# Obtain pins from independent change control. Omit --anchor at genesis.
admetos-conformance --check-mcp-evidence plan.json --expect "$PLAN_ID" \
  --journal journal.json --head "$HEAD_ID" --anchor "$PRIOR_ID"
```

Withdrawals remove individual support. An open hold blocks coverage regardless of any other quorum. Check the returned state, controller pins and time again on deployment. The result grants no authority to deploy or operate a tool.

### Add a durable command store

For a product with writes, choose the starter that matches its existing primary database. Each command writes review files into a new local directory. It never opens a connection or applies a migration.

```sh
admetos-conformance --init-mcp-store d1 --out ./d1-review
admetos-conformance --init-mcp-store postgres --out ./pg-review
admetos-conformance --init-mcp-store convex --out ./convex-review
```

Each README explains grants, adapter wiring, expiry, the business transaction boundary and recovery. Use a trusted parent directory. In Node.js, import `scaffoldMcpStore(engine, directory)` from `@admetos/conformance/mcp-store` for the programmatic equivalent. The root import stays portable.

Connect the real adapter to a disposable test primary with no production credentials. The fixture callback opens an independent handle to **the same** test database for every client index. The test harness closes them all. These checks write synthetic records. They never run a business tool.

```ts
import { verifyMcpCommands, verifyMcpCommandOrder } from "@admetos/conformance";

const fixture = { open: (client: number) => openTestStore(client) };
const check = await verifyMcpCommands(fixture);
if (!check.ok) throw Error("Store check failed at " + check.stage);
const order = await verifyMcpCommandOrder(fixture);
if (!order.ok) throw Error("Mixed history was unavailable or inconsistent");
```

Supply `openTestStore` locally. The first check uses eight contenders and a fresh reader. The mixed check compares 14 overlapping operations with a sequential reference model, respecting the order of finished requests. Its success report contains only abstract slots and invocation/response positions. Together these checks leave two completed and two unresolved operations. Dispose of the entire fixture afterwards. A pass covers these observations only and grants no deployment authority.

## Run it in your tests

Give `runConformance` your manifest and thin adapters over your real handlers. Every rule the adapters let it run gives one result, `ok` or a failure that says what to fix. A rule your manifest promises (a back-channel logout URI, an MCP endpoint, a subscription to Accounts lifecycle events) fails when its adapter is missing; anything else without an adapter is skipped, unless you supply `notApplicable` (below).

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
        undoInbound: (e) => app.fixtures.deleteTicketFor(e), // what a person could do between delivery and redelivery
        members: {
          seed: (m) => app.fixtures.member(m), // a member with one work record of theirs
          role: (org, userId) => app.roleOf(org, userId), // null once access has ended
          workRecords: (org) => app.countWork(org),
        },
        sessionLive: (org, userId) => app.sessions.isLive(org, userId), // the session members.seed started
        acceptsAgentToken: (t) => app.agentAuth(t).then(() => true, () => false), // with auth.agents
        // Publish the reaction through platform.fetch to platform.eventsUrl.
        react: (body, headers, platform) => app.webhook(body, headers, { fetch: platform.fetch, eventsUrl: platform.eventsUrl, issuer: platform.issuer }),
        // What the app calls on its own: mint a bus token, ensure subscriptions, publish a record's event.
        publish: (platform) => app.cron.publishPending({ fetch: platform.fetch, eventsUrl: platform.eventsUrl, issuer: platform.issuer }),
        mcpTools: () => app.mcp.listTools(),
        spendingTools: ["buy_credits"],
        claimEvents: async () => [app.fixtures.claimMade(), app.fixtures.claimGraded()], // with claim events published
        // Every rule either runs or says here why it does not apply.
        notApplicable: { "token.agent-valid-accepted": "the manifest declares no auth.agents" },
      },
      { issuer: iss },
    );

    console.log(formatResults(results));
    expect(ok).toBe(true);
  });
});
```

Add `ordering: { events(key), state(subject) }` when your app handles a record's events in order. The suite numbers each record's events with `subjectseq` from 1, as the bus does for every event with a subject, and delivers one record's in order and another's out of order with one repeated. Keep order by `subjectseq`: remember the highest one applied per subject and drop an older one, or reorder with `SubjectSequencer` from `@admetos/sdk/safety`. An event without `subjectseq` has no subject and so no order to keep; apply it as it arrives. `recordingBus({ app })` is exported for your own tests of what you publish.

### Rules that do not apply

`notApplicable: { [ruleId]: reason }` names the rules that do not apply to your app and says why. Each leaves a result, `ok` with `notApplicable` set to the reason, printed by `formatResults` as `n/a  <id>: <reason>`. A listed rule fails when the reason is empty, when you supply every adapter it needs (so it would run), when your manifest promises it, or when the suite has no rule with that id.

A key may also name a rule group, for a family of rules that do not apply for one reason: `notApplicable: { AGENT_TOKEN_RULES: "the manifest declares no auth.agents" }`. The groups are exported (`TOKEN_RULES`, `AGENT_TOKEN_RULES`, `SIGNATURE_RULES`, `LIFECYCLE_RULES`, `REGISTRY_RULES`, `REACTION_RULES`, `POLICY_RULES`, `CLIENT_TOOL_RULES`, `CLIENT_PROFILE_RULES`, all in `RULE_GROUPS`). A group stands for each of its rules with that reason: each still leaves its own `n/a` line, and each is checked as if listed alone, so a group with an empty reason, or with a rule that would run or that the manifest promises, fails that rule (`named not applicable through <GROUP> ...`). A rule also listed by its own id keeps its own reason.

`expandNotApplicable(map)` gives the suite's own reading of a `notApplicable` map as one reason per rule, in `RULE_IDS` order: groups expanded, a rule's own reason first. It throws on a key that names no rule or group, and on `manifest.valid`. Use it where your tests need the per-rule list (to assert on it, or to print it) rather than expanding the groups yourself; passing its result back as `notApplicable` means the same to the suite.

Supplying `notApplicable`, even `{}`, also turns on full accounting: every rule in `RULE_IDS` then leaves a result. A rule your manifest makes inapplicable (no `mcp`, no objects, no subscription to a lifecycle event) is `n/a` with the suite's own reason, and a rule skipped for a missing adapter fails unless you list it. Without `notApplicable` a run reports as before: skipped rules leave no line.

### A retired signing key

When an operator retires a signing key that may be stolen, Accounts drops it from the JWKS and publishes `com.admetos.accounts.signing_key.retired` (data: the kid) to every workspace. A verifier that cached the JWKS still holds the key, so a product that subscribes to the event must make its verifier refuse the kid when it arrives (`token.retired-kid-refused`). The mock issuer publishes a second key for this, `iss.retiringKid` (`RETIRING_KID`), and signs with it when asked (`iss.accessToken({ audience, kid: iss.retiringKid })`). The suite checks that a token from that key is accepted, delivers the event, then checks that a token from it is refused and one from the default key still accepted. The issuer keeps publishing the retired key throughout, as a cached set would.

A verifier on `iss.jwks` cannot forget a kid. Build it on the issuer's JWKS with the SDK's key set, which caches as in production, and pass the event to `forgetRetiredKey`:

```ts
import { admetosVerifier, appAudience, forgetRetiredKey, issuerKeys } from "@admetos/sdk";
const verifier = admetosVerifier({ issuer: iss.issuer, audience: appAudience(manifest.id), jwks: issuerKeys(iss.issuer, { fetch: iss.jwksFetch }) });
// in the webhook handler, after the signature checks out:
forgetRetiredKey(event, verifier);
```

Build a fresh verifier for each run: one that already forgot the kid refuses it before the event, and the rule says so. The rule does not apply when the manifest does not subscribe to the event (a wildcard such as `com.admetos.accounts.*` subscribes to it). A product that subscribes but verifies no Admetos tokens offline names it not applicable, alone or through `TOKEN_RULES`.

### The end of a workspace's access

An app that signs people in holds their access to a workspace: sessions, and the person tokens it verifies. Every manifest signs people in (`auth.redirectUris` is required), so every app must subscribe to `com.admetos.accounts.organization.deleted` and `com.admetos.accounts.installation.removed` and end that workspace's sessions, person tokens and agent tokens on each (`lifecycle.org-end-declared`). An app that holds Admetos agents, because it declares `auth.agents` or an object that is an agent, must also subscribe to `com.admetos.accounts.agent.revoked` and refuse that agent at once (`lifecycle.agent-revoked-declared`). An MCP endpoint alone does not hold agents: without `auth.agents` the gateway calls it with person tokens. `holdsSessions(manifest)` and `holdsAgents(manifest)` say what in a manifest makes each apply.

The behaviour rules seed a workspace of their own for each event (`ENDING_ORGS`), so ending it leaves `TEST_ORG` alone: `members.seed` must honour `member.org`, as sign-in does, and `sessionLive(org, userId)` answers whether the session that sign-in started still lets the person in. With `acceptsToken` the rules also mint a person token for that person and workspace, and with `acceptsAgentToken` (for an app that declares `auth.agents`) an agent token there; supply `seedAgent(org, agent)` when the app holds an agent only once it is registered. Each must open the app before the event and be refused after it. `installation.removed` is about one app: the one its `data.appId` names. For any other app id, one that merely starts with yours included, nothing may change.

`agent.revoked` is Accounts' own stop. The agent's tokens are refused at once, and other agents keep working. When the manifest also hears Govern's `com.admetos.govern.agent.status_changed` (`GOVERN_AGENT_STATUS_CHANGED`), Govern reporting the agent `active` again must not lift the revocation: an app lifts only a block Govern's own status change put on (ADR 0020). Never lifting at all is allowed.

An erased person must be refused at sign-in, and their profile never filled in again (ADR 0020, decision 10). The kit does not drive sign-in (`members.seed` stands in for it), so that is a test each product keeps of its own: deliver `person.erased`, sign the same subject in through the real path, and assert the sign-in is refused and their row still holds no name or address.

Accounts publishes `installation.removed` after the installation is gone, and the bus delivers it once to the app it removed: to each of the app's webhook subscriptions whose filter the installation granted, which it then deletes (`specs/events.md`, "Installations"). It is the last thing the app receives in that workspace, so end access when it arrives; a pull consumer does not get it.

### Agent tokens on a shared endpoint

`acceptsAgentToken` answers "did the app authenticate this caller as an agent", not "did the endpoint answer 2xx". Where one endpoint serves people and agents, a person token it accepts must still resolve false there, or `token.agent-person-token-refused` fails. An adapter over such an endpoint can resolve the principal it found instead: `"agent"` counts as accepted, `"person"` and `null` as refused.

### Redelivery after a change

`webhook.redelivery-idempotent` delivers `inboundEvent`, delivers it again and expects nothing to change. When the second application would change nothing anyway (a second `member.removed` finds no membership), that cannot tell a dedupe record from no dedupe at all. Supply `undoInbound(event)`: change what the first delivery did, as a person in the app could (restore the member, reopen the ticket). The suite calls it between the two deliveries, and an app that applies the redelivery again over that change fails.

### Tokens and scopes

Every token a check expects accepted carries the scopes Accounts would grant your app: a person's token every scope in `auth.scopes`, an agent's token `auth.agents.scopes`. The hostile tokens carry them too, so each is refused for the flaw it has, not for a missing scope. Name the scopes your protected call needs in `requiredScopes` (and `requiredAgentScopes` for agents) and the suite also sends a token that grants every declared scope but those, which must be refused. The call needs at least one of the scopes you name; name one to check it alone.

### Snapshots and bookkeeping

`snapshot` is everything the app holds. The redelivery and cross-org checks compare it before and after a delivery, so a ledger of the (org, event id) pairs the app received would count as a change, though recording an ignored event is right. Put that ledger under its own top-level key and name it in `bookkeeping`; those checks then compare the snapshot without it. Only delivery bookkeeping may be listed: memberships, profiles, sessions, tokens and work records are the state those checks exist to watch. The erasure check still searches the whole snapshot, bookkeeping included, for the erased person's name, each part of it and their email.

`members.seed` gets the person's `name` and also `givenName` and `familyName`; store them as your sign-in does. The seeded names are distinctive, so a search for one part never finds another person or a word of your own.

### The fake platform

`recordingBus({ app, issuer?, scopes? })` stands in for the bus and Accounts. It stores published events as the bus does, answers `POST <issuer>/oauth2/token` with a 5 minute token for the client credentials and refresh token grants (scopes: the requested ones among `scopes`, by default the bus scopes), and lists, creates and deletes `/v1/subscriptions` in the org the token names (another org's subscriptions are not listed, and deleting one answers 404), returning a fresh signing secret once per subscription. It keeps every secret it handed out in `secrets` (by subscription id) and answers `secretFor(event)`: the secret of the newest subscription the app holds whose filter matches the event's type, in the event's org (the org of the token that created it). An app's own publish path runs against it unwrapped. In a run the suite hands it to `react` and `publish` as `platform`.

### One secret per subscription

`webhookSecret` is a string when one secret verifies every delivery. When your app subscribes through `/v1/subscriptions` and verifies each delivery with the secret of the subscription it arrives under, pass a function instead: given the event, it answers that secret. Run your real subscription code against a `recordingBus` first and pass its `secretFor`:

```ts
const bus = recordingBus({ app: manifest.id, issuer: iss.issuer });
await app.ensureSubscriptions({ fetch: bus.fetch, eventsUrl: bus.eventsUrl, issuer: iss.issuer });
await runConformance({ ...adapters, webhookSecret: bus.secretFor }, { issuer: iss });
```

The suite then signs every delivery with the secret for its type and org, and the signature rules sign an event of the first type your manifest subscribes to (with data your app does not expect, which it acknowledges all the same). A hostile delivery about another org, where the app holds no subscription, is signed with `TEST_ORG`'s secret for the type.

### Outboxes: what counts as the reaction

`react` and `publish` may publish through an outbox the adapter drains itself, retries included, so long as the work under test reaches `platform.fetch` before they resolve. By default every event sent in their window counts as the work, less what an earlier delivery left (below). When a drain also sends rows left by other work, name the work's events with `attribute(event, trigger)`: `byCausation` keeps a reaction's events by `causationid` (for `publish`, all of them), `bySubject(urns)` or `bySubject((trigger) => urns)` by the records they are about. The reaction and trace rules then ignore the other events, and every publish request that carried only those. Token and subscription requests count for `publish`; for a reaction, one is left out when its trace is one only the ignored events carry (on their envelopes or on the publish requests that sent them). So a drain that mints one token on the trace of its oldest due row, and that row is another's work (a person's create, on a trace no delivery started), does not fail the reaction for it, whichever row happens to be oldest. A request on a trace that a counted event also carries, or on the trigger's trace, still counts. An attribution that names none of a reaction's events fails every reaction rule.

Each event the suite delivers has a trace of its own: the `traceparent` header is a span of the event's trace (its envelope's `traceparent`, or a trace derived from its id), a redelivery of the same event keeps it, and no two events share one. That tells a reaction from leftover work an earlier delivery started, without `attribute`: an event on another delivery's trace whose `causationid` names another event (a row an earlier delivery queued, drained now on its own trace) is not the reaction, and a token or subscription request on another delivery's trace does not count for it. So an outbox may drain earlier rows first, each under its own trace and minting its token there, with no flush before `react`. Everything else still counts: an event caused by the trigger is judged on whatever trace it carries, and a request with no trace, or on a trace no delivery started, fails `trace.inbound-continued`. In `publish`, every token and subscription request counts.

### A product's own way to the bus: `checkDelivery`

The bus retries and dead-letters what it sends to you. What you send to it is yours to keep (ADR 0060). `checkDelivery({ app, fresh })` drives your outbox through a fake platform that goes down, stays down, or refuses, and reads what reached the bus, what you list as dead letters, and what you logged. It is separate from `runConformance` because it needs a publisher on empty storage per scenario:

```ts
import { checkDelivery, formatResults } from "@admetos/conformance";
const results = await checkDelivery({
  app: "desk",
  fresh: () => {
    const desk = createDesk({ store: memoryStore() });
    return {
      change: (platform) => desk.closeTicket("t1", { bus: platform }), // the real write path
      recover: (platform, now) => desk.cron.drainOutbox({ bus: platform, now }), // what a fresh process runs
      deadLetters: () => desk.outbox.deadLetters(), // DeadLetter[]
      redrive: (eventId, now) => desk.outbox.redrive(eventId, now),
    };
  },
});
console.log(formatResults(results));
```

In the crash scenario every call `change` makes to the platform throws, as if the process died there; whatever the write path kept only in memory is gone. An event survives only if the change wrote it to storage in its own transaction and `recover` finds it. The pure rules an outbox needs are exported from `@admetos/contracts` and re-exported here: `publishVerdict` (how to read the bus's answer), `claimDelivery`, `settleDelivery`, `redriveDelivery`, `retryDelayMs`, `DEFAULT_DELIVERY_POLICY` and the `DeadLetter` shape. Copy them into your product, or import them, and the rules pass by construction.

## Rules

| id | what passes |
|---|---|
| `manifest.valid` | The manifest parses and has no registration problems. |
| `token.*`, `mcp.gateway-token-refused` | Valid tokens, carrying the declared scopes, accepted; expired, unsigned, wrong audience or issuer, no org, ID tokens, the gateway's own token and agent tokens where agents are not declared are refused. |
| `token.missing-scope-refused`, `token.agent-missing-scope-refused` | With `requiredScopes` (`requiredAgentScopes`): a token granting every declared scope except those is refused. |
| `token.retired-kid-refused` | For a manifest subscribed to `signing_key.retired`: after the event, a token signed with the retired kid is refused though the issuer still publishes it, and one from the issuer's other key is accepted. |
| `webhook.signed-accepted`, `webhook.unsigned-refused`, `webhook.tampered-refused`, `webhook.stale-refused` | Signature basics. |
| `webhook.bad-signature-refused` | A wrong secret, a malformed header and a header without its timestamp are refused. |
| `webhook.replay-outside-window-refused` | A delivery signed 10 minutes ago or 10 minutes ahead is refused (the window is 5 minutes). |
| `webhook.redelivery-idempotent` | The same (org, event id) delivered again is acknowledged and changes nothing; with `undoInbound`, nothing even after a person changed what the first delivery did. |
| `webhook.quiet-notice-idempotent` | With a quiet watch declared (ADR 0039), a `com.admetos.events.subscription.quiet` notice is acknowledged and the same notice again changes nothing; the manifest must subscribe to the notice. Not applicable without a watch. |
| `webhook.out-of-order-converges` | With `ordering`: a record's events, numbered by `subjectseq`, out of order and one of them twice, end where they end in order. |
| `lifecycle.member-removed-ends-access` | After `member.removed` the person has no role. |
| `lifecycle.role-change-never-widens` | `member.role_changed` sets exactly the named role and never adds a member the app did not hold. |
| `lifecycle.role-change-out-of-order` | A `member.role_changed` older than one already applied (its `membershipVersion`) does not stand: the app keeps the newest version per workspace and person (`membershipChangeApplies`). |
| `lifecycle.team-footing-out-of-order` | For an app that subscribes to `member.teams_changed` and gives `teams` (ADR 0042): footings delivered late, twice and mixed with a newer `member.role_changed` end on the newest one's role and teams, replaced rather than merged; a footing for a person the app does not hold adds no member. |
| `lifecycle.person-erased-replaces-names` | After `person.erased` the full name, the given and family names on their own and the email are gone from the snapshot, and the person's work records remain. The snapshot must show the name before. |
| `lifecycle.cross-org-ignored` | A lifecycle payload whose `data.org` differs from the envelope's org changes nothing outside `bookkeeping`, ends no session and refuses no agent token. It covers every Accounts lifecycle event the manifest subscribes to. |
| `lifecycle.org-end-declared` | An app that holds Admetos sessions or person tokens (every app that signs people in) subscribes to `organization.deleted` and `installation.removed`. |
| `lifecycle.agent-revoked-declared` | An app that holds Admetos agents (`auth.agents`, or an object that is an agent) subscribes to `agent.revoked`. |
| `lifecycle.organization-deleted-ends-access` | After `organization.deleted`, the workspace's session, person token and agent token, each open before, are refused. |
| `lifecycle.installation-removed-ends-access` | The same after `installation.removed` naming the app's own id. |
| `lifecycle.other-app-removal-ignored` | `installation.removed` naming another app id, or one that starts with the app's own, changes nothing outside `bookkeeping` and leaves the workspace's access open. |
| `lifecycle.agent-revoked-ends-access` | For an app that accepts agent tokens: after `agent.revoked` the agent's token is refused and `TEST_AGENT`'s accepted; with Govern's `agent.status_changed` subscribed, Govern reporting the agent `active` does not lift the revocation. |
| `registry.holds-declared` | An app that subscribes to one of the agent registry's hold notices (`com.admetos.events.agent.held`, `.released`, ADR 0055) subscribes to both. |
| `registry.holds-honoured` | For an app that hears holds and accepts agent tokens: after `agent.held` (pause) for the record `agentUrn(org, HELD_AGENT)` names, that agent's token is refused; after `agent.released` with a higher `seq` it is accepted again; a hold with a lower `seq` delivered after the release changes nothing. |
| `events.idempotency-key-stable` | A reaction carries an idempotency key, the same one after a failed publish and a redelivered trigger, and is stored. |
| `events.cause-carried` | A reaction names the trigger as `causationid` and keeps its `correlationid`. |
| `events.hop-not-lowered` | A reaction's `hopcount` is above the trigger's. |
| `trace.outbound-traceparent` | Every outbound call a reaction makes carries a valid W3C `traceparent`. |
| `trace.inbound-continued` | Outbound calls and published events continue the delivery's trace id under a new span. Each delivery has its own trace, so a trace cached from an earlier delivery fails. |
| `trace.self-initiated-traceparent` | With `publish`: every call the app makes on its own (token, subscriptions, publish) carries a valid `traceparent`, of a trace no delivery started. |
| `policy.tools-declared` | Every tool the MCP endpoint lists is declared in `mcp.tools`. |
| `policy.irreversible-declared` | No destructive or external tool says `irreversible: false`; a tool annotated `destructiveHint` is declared destructive, external or irreversible; a tool annotated `openWorldHint: true` is not declared `read` (it reaches past the app, so it is `external`, ADR 0025). |
| `policy.spend-declared` | Each tool in `spendingTools` is declared `external` with the `billing` area. |
| `policy.environment-declared` | A tool that changes something and whose name says it acts on a deployed runtime (a word of `RUNTIME_WORDS`: deploy, rollback, migration, infra, cluster, production, staging and their forms) declares `environment`, fixed or read from an argument. ADR 0025's production rule reads it; a tool that declares none leaves the rule asleep. Reads the manifest alone. |
| `policy.declarations-match-tools` | For a manifest whose tools read arguments (`environment`, `target`, `cardinality`, `facts`) or name another tool (`compensation`, `observe`): each argument is one the listed tool's input schema takes, a count is read from an array or an integer, a fact is read from an argument that can hold its type (a `count` or `amount` from an integer or number, any other from a string or an array), and an inverse or observing call's parameters are the named tool's own. |
| `policy.compensation-round-trip` | With `roundTrip`, for a manifest that declares an inverse call (ADR 0032 decision 8): each such tool is called, its record read back with `observe` (which must show what the call wrote), taken back, and read again; the record must be restored in the fields the call wrote (a record that existed before reads as it did; one the call made is gone or no longer as the call left it). |
| `policy.untrusted-output-declared` | For a manifest that declares any tool `output: "trusted"`: no tool the endpoint lists with `openWorldHint: true` is declared trusted. The gateway labels a caller after a tool that is not trusted answers it and holds its external, destructive, auth and secrets calls for a while (ADR 0040); a tool that reaches past the app returns content from outside the org. Needs `mcpTools`. |
| `clients.tool-names` | Every listed tool's federated name, `<app>_<tool>`, is letters, digits, `_` and `-`, at most 64 (`CLIENT_TOOL_NAME`). The gateway leaves any other name off `/<slug>/all`, because Claude and ChatGPT refuse the whole list over one bad name (ADR 0058). Needs `mcpTools`. |
| `clients.tool-schemas` | Every listed tool's input schema is `type: "object"` with no top-level `oneOf`, `anyOf`, `allOf`, `not` or `enum`, which tool-calling APIs refuse. Needs `mcpTools`. |
| `clients.tool-annotations` | Every listed tool says `readOnlyHint`, and one that writes says `destructiveHint`, so a client can tell which calls to ask about. Needs `mcpTools`. |
| `clients.claude`, `clients.claude-code`, `clients.chatgpt`, `clients.grok`, `clients.browser`, `clients.modern` | With `mcpEndpoint`: each replays one client adding the endpoint as a remote connector (`CLIENT_PROFILES`, `checkMcpClient`). OAuth profiles need a 401 whose `WWW-Authenticate` names protected resource metadata for this exact URL, naming an authorization server (and, with `authorizationServer`, both discovery documents with S256 and registration). The browser profile needs a preflight that allows `authorization`, `content-type` and `mcp-protocol-version`, CORS on every answer, `WWW-Authenticate` exposed and no credentials. The modern profile needs a 400 that is not error `-32022` for a version the endpoint does not speak. Every profile then needs initialize to answer the version it asked for, `notifications/initialized` 2xx, `tools/list` names a client accepts and object schemas, and one read-only call (or `mcpEndpoint.call`) answered with content. |
| `claims.events-valid` | With `claimEvents`, for a manifest that publishes `claim.made` or `claim.graded` (ADR 0030): one of each type declared, each a valid object event whose subject is the claim's URN, carrying the claim, a claim card, and a verdict the claimant, the chain it acted for and an agent of the claimant's own type did not give. A claim's `capability` is a tool `mcp.tools` declares. A person grader is an Admetos subject or the app's own member URN (ADR 0061). |
| `claims.linked-person-graded-by-subject` | With `linkedPersonClaimEvents(subject)`, for a manifest that publishes `claim.graded` (ADR 0061): a person the app has linked to the Admetos subject `LINKED_SUBJECT` grades a claim, and every person grader on what it published is that subject, never the app's own id for them. |
| `proposals.events-valid` | With `proposalEvents`, for a manifest that publishes `proposal.*` events (ADR 0048): one of each type declared, each a valid object event whose subject is the proposal's URN (a `proposal` declared `is: "work"`), carrying the proposal whole with the replay of this candidate against this version, in the state its verb names. An acceptance carries the version it made (parent the proposal's `from`), and a decider who could accept it: never the proposer unless a person, an agent only under a mandate and only for a change the replay shows purely stricter. |
| `delivery.change-survives-crash` | With `checkDelivery`: a change whose publish dies with the process is still published by `recover` within three hours. |
| `delivery.identity-stable` | Every attempt at one record's event carries the same envelope id and idempotency key. |
| `delivery.backoff-respected` | After a failed attempt, `recover` at the same instant makes no new attempt. |
| `delivery.attempts-bounded` | In a four day outage the attempts stop: none in the last day. |
| `delivery.dead-letter-listed` | The event the outage stopped is listed by `deadLetters()` as a `DeadLetter` with its last error. |
| `delivery.redrive-publishes` | `redrive(eventId)` and the schedule publish it once the bus is back; it is no longer listed as an open dead letter. |
| `delivery.refusal-not-retried` | A 422 refusal is sent once and becomes a dead letter at once. |
| `delivery.calls-have-deadlines`, `delivery.calls-traced`, `delivery.calls-logged` | Every call to Admetos passes `init.signal`, carries a valid `traceparent`, and has a log line naming its trace id. |
| `objects.*`, `logout.backchannel-accepted` | Shared-model events and URLs, back-channel logout. |

## Vendoring the kit

An app that cannot install the package vendors a build: the kit's `src/index.ts` bundled with esbuild from `git archive <commit>` of `platform/packages/{conformance,contracts,sdk}`, `jose` and `zod` external. That bundle is reproducible byte for byte from the commit and the esbuild version, so a drift check compares the bundle (or its content hash) and nothing else. Declarations emitted by `tsc` for the vendored copy are not reproducible in that sense: `tsc` prints the members of an inferred union in the order it met them, which can change between two builds of the same source. Union order is not significant; regenerate the declarations from the commit and do not diff them. A check that pins the vendored copy's export list must be updated when a release adds an export (0.3.2 adds `expandNotApplicable`, 0.3.3 `RETIRING_KID`, 0.3.4 `ENDING_ORGS`, `GOVERN_AGENT_STATUS_CHANGED`, `holdsAgents`, `holdsSessions`, `orgClaim` and `REVOKED_AGENT`, 0.4.0 `RUNTIME_WORDS` and `touchesRuntime`, 0.5.0 `CONFORMANCE_TEAMS`, 0.7.0 `authorizationResponseProblems`, `checkMcpClient`, `CLIENT_PROFILES`, `CLIENT_TOOL_RULES`, `CLIENT_PROFILE_RULES`, `MODERN_PROTOCOL_VERSION` and `MODERN_UNSUPPORTED_VERSION_CODE`, 0.8.0 `checkDelivery`, `DELIVERY_RULES`, `BusMode` the delivery rules from `@admetos/contracts`, and `LINKED_SUBJECT`).

## The manifest alone

`npx admetos-conformance admetos.app.json` (or an app origin) checks only the manifest, for a pipeline step before the tests run.

### A refusal for too many requests: `rateLimitedResponseProblems`

Every 429 an app sends has one shape (ADR 0062): `Retry-After` in whole seconds and at least 1, never cacheable, and a JSON body naming `rate_limited` with the same wait in `retryAfter`. A JSON-RPC refusal carries error code `-32029` with `retryAfter` in `data`. Drive your limiter until it refuses and hand the response over; an empty list is a pass:

```ts
import { rateLimitedResponseProblems } from "@admetos/conformance";
expect(await rateLimitedResponseProblems(refused)).toEqual([]);
```

It needs no adapter and no network, so it runs offline in any product's tests. `@admetos/sdk/ratelimit` exports `rateLimitedResponse` and `TripTracker`, which pass it by construction.


## Changes

0.8.0

- `rateLimitedResponseProblems(response)` (ADR 0062): the shape of a 429. A separate check with no adapter, so no passing app breaks.
- **May break a passing app.** One person, one grader (ADR 0061). `claims.events-valid` also fails a `claim.graded` whose person grader is neither an Admetos subject (`usr_...`) nor the publishing app's own `urn:admetos:<app>:member:<id>`: a bare local id, an email, another app's URN.
- `claims.linked-person-graded-by-subject`, with the new adapter `linkedPersonClaimEvents(subject)`: a person linked to `LINKED_SUBJECT` grades as that subject. Skipped without the adapter; under full accounting an app whose claims no person grades names it not applicable.
- `checkDelivery` and `DELIVERY_RULES` (ADR 0060): a product's outbox, crashed, kept down, refused and redriven against the fake platform. A separate entry point with its own adapters, so no passing app breaks.
- `recordingBus` gains `setMode("ok" | "unavailable" | "refuse" | "down")`, and each `RecordedRequest` says whether the call passed a deadline (`deadline`).
- Re-exports the delivery rules from `@admetos/contracts`: `publishVerdict`, `claimDelivery`, `settleDelivery`, `redriveDelivery`, `retryDelayMs`, `newDelivery`, `isDue`, `DEFAULT_DELIVERY_POLICY`, `DeadLetter`.

0.7.0

- **May break a passing app.** "Any AI connects once" (ADR 0058). `CLIENT_TOOL_RULES` (`clients.tool-names`, `clients.tool-schemas`, `clients.tool-annotations`) run wherever `mcpTools` is supplied: a federated name past 64 characters or with a dot, a schema that is not one plain object, or a tool with no `readOnlyHint` now fails.
- `CLIENT_PROFILE_RULES`, one per client (Claude, Claude Code, ChatGPT, Grok, a browser client, a client of the handshake-free revision), with the new adapter `mcpEndpoint` (`url`, `fetch`, `token(profile)`, optional `call` and `authorizationServer`). Without it they are skipped; under full accounting an endpoint reached only through the gateway names `CLIENT_PROFILE_RULES` not applicable.
- `checkMcpClient(profile, endpoint)` runs one profile outside the suite, for an endpoint test of its own. Each profile says in `source` how much of it was confirmed from the client's documentation.
- ChatGPT has three profiles, as its documentation describes it: `chatgpt` signs in on the stable callback and, with `authorizationServer`, requires `authorization_response_iss_parameter_supported`; `chatgpt-callback` signs in on the per-connector callback a server without issuer identification gets; `chatgpt-cimd` names itself by a client ID metadata document and requires `client_id_metadata_document_supported`. Grok pastes the whole `Authorization` value (`pastedHeader`), so its `token(profile)` returns `Bearer <token>`.
- `authorizationResponseProblems(profile, metadata, callback, issuer)` says what a client makes of the redirect it is sent back with: a client with `issuerIdentification` refuses a response without `iss`, or with another issuer's, once the server advertises it (RFC 9207).

0.6.0

- `policy.compensation-round-trip` (ADR 0032 decision 8), in `POLICY_RULES`, with the new adapter `roundTrip` (`arguments(tool)`, `call(tool, args)` against the app's sandbox). For each tool that declares an inverse call: call it, read the record back with its `observe`, take it back, read it again. It fails when the tool has no `observe`, when the observe does not show what the call wrote, when the inverse fails, or when the record is not restored: a record that existed before the call must read as it did, in the fields the call wrote; a record the call made must be gone or no longer as the call left it. Without `roundTrip` it is skipped, as any rule without its adapter is, so no passing app breaks; under full accounting (`notApplicable` supplied) it needs `roundTrip` or a reason.
- `observe` may name `fields`: which fields of the observed result the call wrote, each mapped to a pointer into the call (`{"/result/data/title": "/arguments/title"}`). Without them each argument is compared under its own name at the top of the result. The gateway compares those fields before it runs an inverse and refuses with `changed_since` when one moved (ADR 0032 decision 5); `policy.declarations-match-tools` checks a field's `/arguments` pointer like any other.

0.5.0

- Agent registry holds (ADR 0055), in the new `REGISTRY_RULES`. `registry.holds-declared` (manifest alone): a source that subscribes to one hold notice subscribes to both. `registry.holds-honoured`: a pause hold refuses the held agent's token, a newer release lets it in again, and an older notice changes nothing. Both apply only to a manifest that subscribes to the holds, so no passing app breaks.
- New adapter: `agentUrn(org, agent)`, the URN of the app's own record for a Govern agent. New exports: `REGISTRY_RULES`, `HELD_AGENT` and `agentHoldNotice(urn, change, org?)`, which builds a notice as the events app publishes it.
- The agent card in the contracts gains optional `health`, `lastActiveAt`, `platform`, `owner` and `spend` (integer micro-units for a `YYYY-MM` period); `objects.events-name-their-record` checks them when present.
- `proposals.events-valid` (ADR 0048), with the adapter `proposalEvents`: required for a manifest that publishes `proposal.offered`, `proposal.accepted`, `proposal.dismissed`, `proposal.expired` or `proposal.rolled_back`; not applicable to one that publishes none, so no passing app breaks.
- The contracts gain scorecards (ADR 0047) and change proposals (ADR 0048); nothing an app already sends is read differently.
- Teams (ADR 0042): `lifecycle.team-footing-out-of-order`, run only for an app that subscribes to `com.admetos.accounts.member.teams_changed` and gives the new `teams` adapter. A footing carries the person's whole role and teams at its `membershipVersion`, so an app replaces what it holds under the version rule it already uses for roles. A product that does not take teams is unaffected.
- New export: `CONFORMANCE_TEAMS`, the two team ids the check delivers.
- Team approvals (ADR 0044) are decided by Govern and are not tested here.

0.4.2

- **May break a passing app.** `policy.untrusted-output-declared`, in `POLICY_RULES`: a tool the app annotates `openWorldHint: true` must not be declared `output: "trusted"`. It applies only to a manifest that declares some tool trusted, and needs `mcpTools`. Since ADR 0040 the gateway reads `output`: a trusted tool's answer does not label the caller, so declaring an open-world tool trusted would let content from outside the org steer an agent's next external call unchecked.
- Mandates (ADR 0031, first slice in ADR 0040) and replayable decisions (ADR 0041) live in Govern and are not tested here: an app neither grants nor consumes a mandate, and replay re-runs Govern's own records.

0.4.1

- **May break a passing app.** `policy.declarations-match-tools` also checks each fact's argument can hold its type: the gateway now sends facts (ADR 0031 decision 2) and leaves out a value of the wrong type, so a `count` read from a string never reaches policy.
- **May break a passing app.** `claims.events-valid`: a claim's `capability` (new in the contracts, `{app, tool}`, the app's own tool) must be a tool `mcp.tools` declares, and a verdict by an agent whose `agentType` equals the claimant's fails (an agent grader must be in another role, ADR 0030 decision 5).
- `recordingBus` lists and deletes subscriptions per org, like the real bus: a token sees only its own org's subscriptions. An app that cleared every subscription it listed, assuming one org, now behaves as it does in production.
- Subscription filters may name every app (`com.admetos.*.claim.graded`, `com.admetos.*.claim.*`); a delivery for such a filter's first rule carries a type of the app `conformance`.

0.4.0

- **May break a passing app.** `policy.environment-declared`, in `POLICY_RULES`: a tool that is not a read and whose name has a word of `RUNTIME_WORDS` (deploy, rollback, migrate, migration, infra, cluster, production, prod, staging and their plurals) must declare `environment`. It reads the manifest alone, so it runs without adapters wherever the manifest declares `mcp`. The list is narrow on purpose: `release` and `provision` mean other things in products that pass. A tool that only ever acts on a twin or a sandbox declares `development` or `staging`.
- Manifests may declare more about a tool (ADR 0030, 0031, 0032): `cardinality`, `facts`, `compensation`, `observe` and `output`. All optional; a declaration without them is checked as before. `manifest.valid` holds them together (an inverse or observing tool is in `mcp.tools` with the right effect, facts are named once, no call shape on a read, recipients only on an external tool). `policy.declarations-match-tools`, in `POLICY_RULES`, holds them against the tools the endpoint lists; it applies only to a manifest whose declarations read arguments or name another tool, and needs `mcpTools`.
- Claims (ADR 0030): `claim` is a shared-model kind. `claims.events-valid` checks the claim events a manifest publishes, through the new adapter `claimEvents`; it does not apply to a manifest that publishes none.
- New exports: `RUNTIME_WORDS`, `touchesRuntime`.

0.3.4

- **May break a passing app.** `lifecycle.org-end-declared`: an app that signs people in (every app) must subscribe to `com.admetos.accounts.organization.deleted` and `com.admetos.accounts.installation.removed`. `lifecycle.agent-revoked-declared`: an app that declares `auth.agents`, or an object that is an agent, must also subscribe to `com.admetos.accounts.agent.revoked`. Both read the manifest alone; a manifest that omitted these events used to pass.
- Behaviour, for the events a manifest subscribes to: `lifecycle.organization-deleted-ends-access` and `lifecycle.installation-removed-ends-access` end a seeded workspace's session, person token and agent token; `lifecycle.other-app-removal-ignored` checks that another app's removal changes nothing; `lifecycle.agent-revoked-ends-access` refuses the revoked agent alone and, for an app that hears Govern, checks that Govern reporting it `active` does not lift the revocation. All are in `LIFECYCLE_RULES`.
- New adapters: `sessionLive(org, userId)` (required with either org-end subscription) and `seedAgent(org, agent)` (optional). `members.seed` must honour `member.org`: the org-end rules seed workspaces of their own (`ENDING_ORGS`).
- `lifecycle.cross-org-ignored` also delivers mismatched `organization.deleted`, `installation.removed` and `agent.revoked`, and checks that the seeded person's session and an agent's token survive them.
- The mock issuer's `agentToken({ org })` mints for another workspace; `orgClaim(id, role)` builds its claim.

0.3.3

- `token.retired-kid-refused`, in `TOKEN_RULES`: a product that subscribes to `com.admetos.accounts.signing_key.retired` must make its verifier refuse the retired kid when the event arrives, and keep accepting the issuer's other key. It does not apply without the subscription; a product that verifies no Admetos tokens offline names it not applicable.
- The mock issuer publishes a second key, `retiringKid` (`RETIRING_KID`, exported), signs with it through `accessToken({ kid })`, and answers its JWKS URL through `jwksFetch`, for `issuerKeys(issuer, { fetch })`. Tokens signed by default are unchanged.

0.3.2

- With `attribute`, a reaction also leaves out a token or subscription request on a trace that only events the attribution excluded carry. A drain minting one token on the trace of its oldest due row failed `trace.inbound-continued` when that row was a person's create rather than the reaction's: the result depended on row order. A request on the trigger's trace, on a trace a counted event carries, or on a trace nothing sent carries, is judged as before; `publish` is unchanged.
- `expandNotApplicable(map)`: the suite's reading of `notApplicable`, one reason per rule, groups expanded, unknown keys and `manifest.valid` rejected. `runConformance` reads `notApplicable` through the same code; its results are unchanged.

0.3.1

- Each event delivered has its own trace id, where every delivery used to share one (`DELIVERY_TRACEPARENT`). A redelivery of the same event keeps its trace. The reaction rules leave out work on another delivery's trace that the trigger did not cause, and token and subscription requests on another delivery's trace, so an outbox may drain earlier rows first, each on its own trace, without a flush and without `attribute`. `trace.inbound-continued` names the delivery's own trace.
- **May break a passing app**: one that carries on a trace cached from an earlier delivery, which passed only because every delivery had the same trace. A correct app, one that continues the `traceparent` of the delivery it handles, passes as before.
- Rule groups: `TOKEN_RULES`, `AGENT_TOKEN_RULES`, `SIGNATURE_RULES`, `LIFECYCLE_RULES`, `REACTION_RULES`, `POLICY_RULES` and `RULE_GROUPS`. `notApplicable` takes a group's name with one reason for all its rules; each still leaves its own result and is validated alone. An unknown key's detail now reads `the suite has no rule or rule group with this name`.
- `DELIVERY_TRACEPARENT` and `ENVELOPE_TRACEPARENT` are still exported, as a sample of the shape; work on that trace is still treated as a delivery's.
- Vendoring (above): the bundle is the reproducible artifact; declaration union order is not significant.

0.3.0

- `notApplicable: { [ruleId]: reason }` reports a rule that does not apply as a result, `n/a  <id>: <reason>` in `formatResults`, with `CheckResult.notApplicable` set. It fails when the reason is empty, when the rule would run, when the manifest promises it, or for an unknown id. Supplying it turns on full accounting: every rule in `RULE_IDS` (new) leaves a result, and a rule skipped for a missing adapter fails unless listed. Without it, a run reports as in 0.2.0.
- `webhookSecret` may be a function of the event, so each delivery is signed with the secret of the subscription it goes out under. `recordingBus` keeps every secret it hands out (`secrets`) and answers `secretFor(event)`; `FakeSubscription` gains `org`, and `sent` entries gain `request`.
- `attribute(event, trigger)`, with `byCausation` and `bySubject`, says which events sent during `react` and `publish` are the work under test, for apps that publish through an outbox. `reactionProblems` takes an optional third argument, the `sent` entries to judge.
- `acceptsAgentToken` means "authenticated the caller as an agent"; it may resolve the principal (`"agent"`, `"person"`, `null`) for an endpoint that serves both.
- `undoInbound(event)` lets `webhook.redelivery-idempotent` catch an app without a dedupe record whose second delivery would change nothing anyway.
- `policy.irreversible-declared` also fails a tool annotated `openWorldHint: true` and declared `read`. **May break a passing app**: declare such a tool `external`.
- The `ordering` docs name `subjectseq` and say an event without it applies as it arrives.

Nothing else changes for an existing adapter: with a string `webhookSecret`, no `notApplicable`, no `attribute` and no `undoInbound`, a run is the 0.2.0 run plus the `openWorldHint` check.

0.2.0

- Tokens the suite expects accepted, and the hostile ones, carry the scopes the manifest declares. New: `requiredScopes`, `requiredAgentScopes` and the rules `token.missing-scope-refused` and `token.agent-missing-scope-refused`.
- `bookkeeping` names the snapshot keys the redelivery and cross-org checks leave out.
- The erasure check seeds distinctive names, searches each part of the name as well as the whole, and fails unless the snapshot shows the name before. `SeededMember` gains `givenName` and `familyName`.
- `recordingBus` answers the token endpoint and the subscriptions API. `FakePlatform` gains `issuer`.
- `publish` and the rule `trace.self-initiated-traceparent` cover calls an app makes on its own.
## Verify one private receipt

Use an approved local install. Obtain the full `sha256:…` fingerprint for the correct actor, target and revision from **Audit log → MCP settings** in Accounts through a separate trusted channel. Keep receipts, workspace IDs, file paths, selected tools and fingerprints out of shared logs and shell history. The CLI receives the fingerprint as a process argument. Use the local library or offline toolkit if that would expose it.

```sh
admetos-conformance --check-mcp-receipt approval.json --expect "$AUDIT_DIGEST"

admetos-conformance --check-mcp-receipt approval.json --expect "$AUDIT_DIGEST" \
  --read-list requested.txt --target key --grants 3

admetos-conformance --check-mcp-receipt client.json --expect "$CLIENT_AUDIT_DIGEST" \
  --read-list person.txt --target client
```

The first command checks integrity, canonical encoding and selection structure. The second requires the original per-tool approvals, graph off and exactly three lifetime grants. Use `--grants none` to require no ceiling. For an older or editable key, add `--allow-grouped` **only** if a per-app scope comparison suffices. A present commitment must still match. OAuth `client` and `agent` lists use per-app comparison. Omit the grants flags for those. Supply a person list for keys and OAuth and an agent list for agents.

For a fixed key with argument restrictions, include the original private JSON. The key check fails if either the receipt or the caller omits a restriction the other side expects.

```sh
admetos-conformance --check-mcp-receipt approval.json --expect "$AUDIT_DIGEST" \
  --read-list requested.txt --target key --grants 3 --inputs private.json
```

The CLI reads regular local files without links. Maximums are 544 KiB per receipt, 24 KiB per list and 8 KiB per argument file. Keep original receipt bytes intact. Order and CRLF differences in a valid read list are normalized. Exit 0 means the requested check passed. Exit 1 reports a failed check. Exit 2 indicates invalid command syntax or inaccessible input. Treat every other result as an error.

```ts
import { verifyMcpReceipt } from "@admetos/conformance";

const check = await verifyMcpReceipt(
  { bytes, expected: independentAuditDigest },
  { target: "key", readList: approvedText, readGrantLimit: 3 },
);
if (!check.ok || check.checked !== "audit_and_exact_reads") throw Error("Review required");
```

For a key with one ticket per selected tool, append `--once-per-tool` after `--inputs private.json` and set `--grants` to the number of selected names. In the API use `{ target: "key", readList, readInputs, readGrantLimit: 2, oncePerTool: true }` for two tools. The shared and per-tool choices must match even for one selected name. A wrong choice gives `different_allocation`. The receipt describes issuance settings. Check Accounts separately for current usage.

When `hasFixedInputs` is true, a key list check also requires `readInputs` containing the original private JSON string. Keep it out of logs. Do not combine it with `allowGrouped`. Omit the second argument for a fingerprint-only check. An uncapped key requires `readGrantLimit: null` for a list check. Only add `allowGrouped: true` to a key expectation when explicitly accepting the weaker proof. The three successful checks are `audit`, `audit_and_grouped_reads` and `audit_and_exact_reads`. Grouping verifies the same product IDs, names and union of scopes for each product. It cannot distinguish two tools exchanging scopes. Exact checks compare the normalization of every row through a key-specific approval fingerprint as well.

Results are aggregates. Check account, workspace, target, reported deadline and product versions privately in the receipt and Accounts. Neither the fingerprint nor a matching list proves authorization today, current key usage or the behavior of the product. Use [live checks](../../docs/specs/mcp-permissions.md#check-a-read-list-after-setup) separately.

## Check agent requirements

Use one receipt to check for an extra rule saved on a named agent, or two to check the combined requirement. Obtain the matching fingerprints independently from **Audit log → MCP settings** in the same trusted Accounts deployment. Confirm the intended organization, exact agent, workspace target, actor, time and revisions. A short identifier is a hint and can be ambiguous.

```sh
admetos-conformance --check-mcp-receipt agent.json --expect "$AGENT_AUDIT_DIGEST" \
  --read-list agent.txt --target agent --agent-rule fixed

admetos-conformance --check-mcp-agent agent.json --expect "$AGENT_AUDIT_DIGEST" \
  --workspace workspace.json --expect-workspace "$WORKSPACE_AUDIT_DIGEST" \
  --rule once --read-list agent.txt
```

The example expects a named requirement of `fixed` and a stricter combined rule of `once`. The first command checks the individual setting and the grouped read list. The optional `--agent-rule` accepts `inherit`, `selected`, `fixed` or `once`. In the API supply `agentRule` on an agent list expectation.

The second command requires an exact combined credential class. Choose `general`, `selected`, `fixed`, `once` or `off`. A stronger class also differs and requires review. Omit `--read-list` to verify just the two rules. With a list, the agent must have a custom selection with graph off. Its apps, tool names and combined scopes per app must match. The workspace must inherit product access or cover these apps at the same installation bindings with all the named tools and scopes. A grouped check cannot detect a scope swap within one product. A read list saved on a boundary can be broader than one issued grant.

```ts
import { verifyMcpAgentReceipts } from "@admetos/conformance";

const checked = await verifyMcpAgentReceipts(
  { bytes: workspaceBytes, expected: workspaceAuditDigest },
  { bytes: agentBytes, expected: agentAuditDigest },
  { rule: "once", readList: approvedAgentList },
);
if (!checked.ok || checked.checked !== "credential_rules_and_grouped_reads") {
  throw Error("Review the saved agent rules");
}
```

The library takes the **workspace first**. The CLI takes the agent receipt first to keep the existing `--expect` convention. `coversAgentApps` is null without a nonempty custom agent selection. A rule-only result can have `coversAgentApps: false`. The result reports both selection modes, safety limits, deadline presence and enrollment requirement. The credential class is separate from these fields. A disabled selection can still retain a credential rule.

These receipts establish the two supplied records against the chosen fingerprints. They may have been saved at different times. They provide no guarantee of simultaneous validity, current membership, unexpired authority, tool safety, available slots or successful delivery. Check live authorization before acting. The same file limits, privacy precautions and exit codes as the single-file check apply.

## Verify a one-time OAuth task

Use the original person list, the original arguments, the private [task receipt](../../docs/specs/mcp-permissions.md#verify-the-task) and a fingerprint from an independently trusted audit entry. The toolkit can run this check offline without a shell. For the CLI use regular files in an access-controlled directory. The fingerprint is visible to process observers.

```sh
admetos-conformance --check-mcp-receipt task.json --expect "$AUDIT_DIGEST" \
  --read-list reads.txt --target task --inputs arguments.json
```

```ts
import { verifyMcpOAuthTicketReceipt } from "@admetos/conformance";

const report = await verifyMcpOAuthTicketReceipt(
  { bytes: originalBytes, expected: auditDigest },
  { readList: originalList, readInputs: originalJson },
);
if (!report.ok) throw new Error("OAuth task review failed");
```

The `admetos.oauth-tickets/v1` file commits to the original consent. This check requires one ticket per tool, graph off, a limited lifetime, the same names, each tool's own scope assignment and a matching argument object for every name. A list with the same combined scopes and different assignments fails. Task mode accepts neither a grant count nor grouped matching. The regular selection verifier rejects a task even when the choices match. Keep the original bytes unchanged.

`admetos.oauth-ticket-check/v1` returns aggregate app and tool counts and the verified constraints. A mismatch returns a problem code. CLI exit codes are 0 for match, 1 for failed verification and 2 for usage or input file errors. A pass establishes no current authority, balance or delivery. Compare the actor, destination, workspace, deadlines and deployment separately.

## Verify a required ticket group

To require that all tickets for a reviewed pair or triple be issued together, append `--issue-together`. Check the correct account and workspace, original exact inputs and fixed list against an independently obtained audit fingerprint. For a key, supply the matching number of grants and `--once-per-tool`. A one-time OAuth task already uses one ticket per tool.

```sh
admetos-conformance --check-mcp-receipt key.json --expect "$KEY_AUDIT_DIGEST" \
  --read-list reads.txt --target key --grants 2 --inputs arguments.json --once-per-tool --issue-together
admetos-conformance --check-mcp-receipt task.json --expect "$TASK_AUDIT_DIGEST" \
  --read-list reads.txt --target task --inputs arguments.json --issue-together
```

Pass `issueTogether: true` to `verifyMcpReceipt` or `verifyMcpOAuthTicketReceipt` with the same expectations in TypeScript. Exact checks reject a difference in either direction with `different_group`. Fingerprint-only checks do not test an intended group. The checker cannot reserve tickets, verify current access or prove delivery. `--allow-grouped` addresses a separate read-list comparison and cannot assert this condition.

## Compare private permission receipts

With [independent approvals](../../docs/specs/mcp-permissions.md#independent-approvals), inspect `changeApproval.changes` for ordinary writes and `changeApproval.irreversible` for higher risk. Each pair counts people including the required admins. A missing pair adds no minimum. The CLI includes a reduction on any axis in `underlying.relaxesSafety`, even under a pause. `--no-expansion` fails in that case. A receipt cannot confirm that any vote occurred.

With a [safety limit](../../docs/specs/mcp-permissions.md#pause-or-limit-access), inspect `safety`, `graphReads` and `savedGraphReads`. The first graph count includes the restriction. The saved count describes the selection underneath it. Inspect `requireChangeReview` for the separate matching preview requirement. The `underlying` comparison removes the safety limit and that requirement, preserving all other choices. Its `identical` field compares the full canonical settings, including hidden choices. The `--no-expansion` gate also rejects a weaker safety level, removal of a preview requirement or any possible expansion of those underlying choices, even while both revisions block access.

Use a trusted local machine and [independently verified audit records](../../docs/specs/mcp-permissions.md#verify-a-saved-revision). Supply both fingerprints in the form `sha256:` followed by 64 lowercase hexadecimal digits. Keep filenames, files, command history and audit records private.

```sh
admetos-conformance --compare-mcp-receipts earlier.json --from "$EARLIER_AUDIT_DIGEST" \
  --later later.json --to "$LATER_AUDIT_DIGEST" --no-expansion
```

- The inputs must be the original canonical UTF-8 bytes, at most 544 KiB each. The comparison checks the order and target without disclosing names, IDs, times, fingerprints or nonces. The API equivalent is `compareMcpReceipts({ bytes, expected }, { bytes, expected })`.
- Without `--no-expansion` any verified pair passes, even if there is a gap or one rule is broader. With the option only adjacent pairs with no possible increase pass. A broader saved agent credential rule fails the gate even while the selection is off. Review both `mayExpand` and `mayReduce`. A mixed change adds some possibilities and removes others.
- The CLI prints `verified` for a valid pair and `ok` for the requested check. Exit 0 passes, 1 rejects and 2 indicates invalid arguments or unreadable files. The command never applies a change or tests live authorization. Only compare files from the same trusted Accounts deployment. A supplied hash is not a signature.

### Test a single-use read store

When staging a strict subset of legacy reads, pass `"fixed-single-use"` as the fourth argument to `buildMcpPilotListing` and the fifth argument to `prepareMcpPilot`. Use the same value in `--pilot-mcp ... --only read_entry --read-ticket fixed-single-use --listing ... --out ...`. The other supported setting is `single-use`. Omitting the argument preserves existing CLI behavior. The report and candidate record the requirement. The gateway needs the regenerated definition row even for a schema-identical change. See [per-read requirements](../../docs/specs/mcp-product-guide.md#require-read-tickets).

For a guarded read, `verifyMcpPilotReads` and `verifyMcpPilotIsolation` check weaker signed credentials and replay against a disposable per-fixture store. The synthetic person uses `admetos-access-key`. The agent uses Govern with the signed once marker. Use the store check below independently and run the [full adapter exercise](../../docs/specs/mcp-local.md#test-ticketed-adapters).

Generate a review directory with `admetos-conformance --init-mcp-store <d1|postgres|convex> --out ./new-store`. For a read-only product using a SQL primary, `redemptions.sql` can be applied alone. The Convex kit includes the internal `redeem` mutation and adapter. Configure the same primary across the deployment.

```ts
import { verifyMcpReadRedemptions } from "@admetos/conformance";
import { d1McpReadRedemptions } from "@admetos/sdk/mcp";

const report = await verifyMcpReadRedemptions({
  open: () => d1McpReadRedemptions(disposableProductDatabase),
});
if (!report.ok) throw Error("Redemption check failed at " + report.stage);
```

Run only against migrated, disposable databases. The check races 32 callers, rejects expired and overlong lifetimes, verifies 34 unique commitments and denies 65 repeated attempts including a fresh handle. A successful result keeps `approved: false`. Review durable transactions, clocks, operator privileges, failover and the actual product's handling of an uncertain commit independently.

## Verify the policy and approval services

Use `verifyMcpPolicyService(sandbox)` with an owner-provided `McpPolicySandbox`. The [service procedure](../../docs/testing/mcp-policy-service.md) gives setup, API bindings, expected observations and cleanup. The runner generates two disposable workspaces, exercises the real client interfaces, checks independent ledger readings and verifies complete vote histories. It spends fixture grants, asks for sandbox ballots and advances a test clock. Never point it at a production system. No product action or deployment is part of this test.

Check `ok`. A failure provides a stage for private investigation. Every report has `approved: false`. Keep service keys and test identities out of evidence files.

Use `verifyMcpMandateHistory` for a single otherwise eligible grant with fully recorded concurrent attempts. The [capture procedure](../../docs/testing/mcp-policy-service.md#verify-a-spending-history) gives the schema, examples and limits. The offline command is `admetos-conformance --check-mcp-mandate-history spending.json --expect "$TRUSTED_CAPTURE_DIGEST"`. Only complete consistent evidence passes. Never use missing replies to authorize a retry.
