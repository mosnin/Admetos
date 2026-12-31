# Review an application before rollout

[Architecture](README.md) · [Versions](versions.md) · [Operating guide](operations.md) · [Verification history](verification.md)

**Revision 1.25 · assurance profile 1 · 28 December 2026**

Use this preview in an isolated development environment. An operator who admits an app takes responsibility for its actual handlers, deployment, dependency set and recovery procedures. A green SDK test is evidence for one step in that review. Only the platform and product owners can authorize a pilot.

## Acquire and pin a release

1. Get the exact archive digest through an independent, authenticated channel. Check the archive before extraction or running any bundled code. For instance, compute `sha256sum "$archive"` on Linux and compare every digit. Reject a mismatch. A digest delivered alongside a substituted archive would give no protection.
2. Extract into a new private directory with a trusted extractor that rejects absolute paths, traversal, duplicate names, links and special files. Run `node verify.mjs --clean` from that directory. A fresh kit has no build output, installed dependencies or generated contract. After using a sample, `node verify.mjs` still verifies source inputs but skips the generated outputs. Neither mode attests the publisher. Work outside any directory a different user can modify.
3. Use matching versions of the three JavaScript packages and the corresponding Python wheel. Keep the generated lock, use `npm ci --offline --ignore-scripts --no-audit --no-fund` and inspect any extra dependencies separately. Keep the optional Python adapter in its own environment. Use its [pinned requirements](python.md) and PyJWT 2.15.1 or later. Replace old environments and caches. Recheck current advisories on each build, including the host application's dependencies.
4. Pin the source revision, package digests, public [declarations](api.json), [Python signatures](python-api.json), tool catalog, configuration revision and grant under review. Keep credentials, tokens, private endpoints, records and raw test responses outside review reports.

## Review qualified calls

Before enabling a gateway client, exercise [qualified calls](discovery.md) separately from direct calls under every supported MCP revision. Compare the product name, input hash, required votes and final status with the approval authority. Ensure labels on error replies survive the wrapper and an operation key is still present on an approved change. A product cannot issue the gateway's approval, pending, uncertainty, qualified call or catalog markers. Rehearse an incompatible worker during rollout and confirm zero application calls. Keep the unbounded discovery client and approval capability away from models. Disable this route on older workers until the checks pass.

## Roll out the new gateway safely

The gateway version, client version and installed application version can move independently. Treat the following as one release procedure for the servers. A customer installing only the client cannot enable the new routes or storage checks.

1. **Inventory old work.** Find the old approval handles, journal entries, pending outcome notices and retained results. Verify their retention deadlines and owners. Pause new holds during the cutover. Drain, cancel through the owning authority or reconcile the existing work. A held request is valid for at most 24 hours by default. Its record can remain seven more days. A journal entry can remain for 30 days. Time alone does not prove whether a write completed.
2. **Update Accounts first.** Exercise both token exchange forms. Confirm the MCP catalog returns the installation and grant digests and that supplying a catalog digest to Accounts either returns the same value with precisely the requested product grant or stops the exchange. Test a membership change, an uninstall followed by reinstall and a client with a narrower grant. Repeat with two distinct keys with identical scopes, a replaced consent and a new installation authorizing the same agent. Verify that each replacement loses access to prior work. Renew the original credential under unchanged authority as a positive control. Keep the old exchange available for existing clients during this stage.
3. **Move the gateway and storage together.** Route `/status`, `/record`, the legacy observation address and the MCP POST to the same supported fleet. An unbound old waitpoint cannot release its reply or execute. Require both the original installation and journal authority bindings, even for closed entries. Drain earlier previews with different binding inputs before changing the writer. Never reconstruct historical authority from current grants. Keep a rollback build that understands the new alarm and record format. An old handler could treat a retry alarm as a deletion deadline. Isolate the namespace if only an older binary is available.
4. **Verify before sending writes.** Run a text-only reply, a denial, a role change, a different client with the same user, an interrupted call and an approved conditional undo. Confirm that reads have no product content, another principal gets 404 and any missing or invalid required ETag stops the inverse. Simulate a lost report and a lost acknowledgement. Require one product effect and identical outcome messages. Watch `mcp.approvals_unavailable`, `mcp.waitpoint_unavailable` and `mcp.approval_report_recovered`. Reconcile any unconfirmed reports against the product, Govern and the task owner.
5. **Enable clients last.** The new TypeScript client reads only the versioned status route. Against a previous gateway this can yield `not_found` even while an approved hold exists. Never interpret that as permission to submit again. A missing service route, incompatible client, unavailable policy, unverified endpoint or unresolved prior effect blocks the affected operation.

The production SQLite Durable Object commits a terminal report and its next wake in the same transaction. The first send is inline. Delays are 30, 60, 120, 240, 480 and then 900 seconds, capped at ten attempts including the initial lease for alarm-driven recovery. An authorized explicit follow may still claim a due report within retention. In-memory and development shared-secret configurations provide only explicit recovery. A wake can transmit the stored outcome to Govern and accept an acknowledgement for that attempt. It has no dispatch capability. Recovery does not guarantee delivery during a prolonged outage.

## Check every destination before registration

Keep an approved manifest for each environment in a separately controlled release store. Verify its provenance and compare it with the candidate from the same app. Use the actual registration document, including dynamic tenant or build settings. Validate the serving route against that document separately.

```sh
npx --no-install admetos-conformance --compare-routes approved.json candidate.json --json
```

The local command exits 0 for identical routes, 1 for route changes and 2 for unreadable or incomparable inputs. Stop on either nonzero code. From `@admetos/conformance/review`, call `reviewManifestRoutes(approvedText, candidateText)` with two JSON strings, each up to 64 KiB. Both must satisfy manifest v1. Unknown keys, ambiguous fields and mismatched app ids are rejected. No request is made. The report includes the app id, normalized manifest digests and affected fields. Keep it private.

Compare exact ordered values for the homepage, publisher, web and native redirects, logout, MCP, webhook, published event schemas, object and file openers, universal link patterns and onboarding. A route replacement counts as a removal and addition. Subscription filters, published event types, object kinds and file associations travel with the URL. A reassignment can change routes even if the set of hosts stays the same. `authoritiesChanged` means the set of literal schemes and authorities changed for this field. Link patterns are opaque. A path, query, duplicate or ordering change also needs review. Treat an apex name and its `www` subdomain as distinct. Never rely on an HTTP redirect for authenticated delivery.

An unchanged result applies to routes alone. Policy, scopes and other metadata can still change the full digest. Compare the independent application contract and installation grant as well. Validate domain ownership, DNS, TLS, actual response behavior, redirect refusal and revocation in the approved test environment before replacing the baseline.

### Check the record name as well as the destination

Use `formatUrn` and `parseUrn` from `@admetos/contracts`. A lightweight router can import `parseUrn` and `homeOf` from `@admetos/contracts/placement`. The same app, kind and local id must reach the record owner. The limits are 2–40, 1–40 and 1–128 ASCII characters respectively, with a distinct grammar for each component. Import the public API. A copy of a regular expression or a text search in an implementation file cannot establish agreement across parsers.

When an app cannot load the SDK at runtime, pin the [record vocabulary](record-vocabulary.json) as a test fixture from an authenticated release. It contains the ordered kinds and relations, link limit, pattern sources without flags and 78 record names. Compare the lists, limit and event pattern with the product constants. For each sample, call the product parser with `subject`. Compare the complete result with `parts`. A `null` value means the record must be refused. Run tests with the native language's full-string matching rules, including whitespace and length limits. Pattern text alone cannot establish agreement. Never compile patterns supplied by a caller.

From a verified kit with a local installation, run `node checks/sdk-vocabulary.mjs field-notes`. This step compares the artifact with the installed contracts and placement exports. A product with its own copy still needs to run the sample table against its own code.

Revalidate stored registration documents with the candidate runtime. In addition to the structural URL pattern, the runtime checks that the browser keeps the placeholder after normalization. A valid local id can be a dot or two dots. Those values are ordinary data in a query. As separate path segments the URL parser removes them. `objectUrl` returns `null` if an opener would lose the id. Use a query template such as `https://notes.example/view?id={id}` for such records. `openerUrl` throws on invalid file URNs or templates. Always verify that the declarations came from the app that owns the record and that the host is still registered. Opening a link confers no access.

Before upgrading, review any stored nonconforming identifiers with the record owner. Quarantine ambiguous records instead of truncating an identifier, moving a receipt or mapping two rows onto the same name. The coordinates of conforming names stay unchanged.

## Test each distinct caller

The [catalog review](adoption.md) compares a complete product inventory with the manifest. For products with different person, agent or API key views, preserve each caller's actual result separately. Keep each listing within one installation, revision, policy snapshot and role. Collect all pages with a bounded page count and reject cursor loops or a changed revision. Strip transport envelopes. Supply each listing as `{ tools: [...] }`. Never concatenate role inventories to resolve mismatches.

```ts
import { reviewCatalogViews } from "@admetos/conformance/review";

export async function compareViews(manifest: unknown, person: unknown, agent: unknown) {
  const report = await reviewCatalogViews({
    manifest,
    views: [
      { name: "person", listing: person },
      { name: "agent", listing: agent },
    ],
  });
  return report.tools.filter(t => !t.declared || t.visibleIn.length !== 2 || t.differences.length > 0);
}
```

The SDK accepts 1–16 distinct public role labels. Use no personal identifiers. The same name in two different views can be legitimate. A duplicated name in one view, a remaining cursor or an incomplete descriptor requires a new capture. Review differences in visibility, effects, descriptors, scopes and schemas with the product owner. Test actual handler refusals for hidden tools and compare the principal's effective grants. A listing alone cannot establish access. A name-only list provides no type evidence. Do not synthesize missing schemas.

## Require one complete conformance run

Run the application's real test adapters with an isolated store and mock issuer. Retain individual fixture tests during development. Use the stateful profile separately as a stricter precondition for review. It adds no network activity by itself. The supplied adapters can perform I/O, so run them in a test environment without production credentials.

```ts
import type { AppUnderTest, MockIssuer } from "@admetos/conformance";
import { REACTION_RULES } from "@admetos/conformance";
import { runAssurance } from "@admetos/conformance/assurance";

export async function checkProduct(app: AppUnderTest, issuer: MockIssuer, reacts: boolean) {
  const report = await runAssurance(app, {
    issuer,
    alsoRequire: reacts ? REACTION_RULES : [],
  });
  if (!report.readyForReview) throw new Error(JSON.stringify(report));
  return report;
}
```

A `stateful-app` needs person token refusals, signed webhook checks, replay and ordering checks, membership and session invalidation, and the required access event subscriptions. This strict profile also requires team change handling, even for a product that currently ignores team assignments. Supply the adapters for those checks, including `sessionLive`. The suite adds the appropriate rules for MCP, agent grants and holds, logout, publication, claims, objects and quiet notices. Exercise MCP with the real `mcpEndpoint`. Extend the requirements for product-specific capabilities, including event reactions. A read-only stateless service may need a separately reviewed profile.

| Evidence field | How to use it |
|---|---|
| `failed` | Resolve every failure, including optional checks that ran and failed. |
| `unproven` | A required check was omitted or marked inapplicable. Provide the actual adapter or change the design under review. |
| `missingSubscriptions` | A required authorization event cannot reach the app as declared. Fix the manifest and test delivery. |
| `registryHolds` | Check support for source-side hold notices separately from agent token acceptance. See the cases below. |
| `problems` | Reject unknown rules, duplicate or contradictory results, invalid requirements and invalid manifests. A configuration typo stops `runAssurance` before testing. |
| `unreported`, `notApplicable` | Inspect optional capability gaps and require each one the product actually uses. |
| `readyForReview` | All required checks have recorded success in this run. Continue with the independent checks below. |

Agent token consumers must prove revocation. Under ADR 0055 only an app maintaining an agent record or opting into hold notices has source-side hold obligations. The report marks a source with no such subscription `observed_only` and other apps with neither notice `not_applicable`. One notice is `incomplete` and blocks review. Both are `declared`. With an agent grant and passing checks of declaration and behavior, the result is `tested`. This field describes notice evidence alone. Determine who governs an agent, including a Govern-issued agent, from the authority record.

Use `assessConformance` only on trusted results from one run. The SDK cannot tell whether a caller fabricated results, supplied a stub, filtered a list or combined several contexts. Generate the evidence yourself in controlled CI. Keep one report per role and build. The report excludes exception details and free-form adapter explanations. Handle product-written logs separately.

### Separate receiver changes from access checks

A token check can update its own usage counters or the time a key was used. In an installation test, the suite first establishes access. It captures the app's JSON state, delivers each event about another application and compares the state after every delivery. It then asks the session and token adapters whether access still works. Cross-workspace comparisons follow the same sequence. A change on the first delivery counts even if the second delivery reverses it.

Use a private, idle store. Finish the scheduled work caused by a delivery before returning from `receiveWebhook`. Keep `snapshot` independent of the access adapters, include every tenant touched by the fixture and order rows consistently. Only the separate delivery ledger and retry counters belong in `bookkeeping`. Keep token rows, memberships and usage data in scope. Exercise the effects of the access checks themselves in separate tests. These comparisons cannot see effects outside the snapshot or changes made and undone inside a single delivery.

Make the removal decision explicit. The stateful profile requires both the active session and the person token to stop opening the workspace after removal. Where a product retains independent accounts, check the exact identity and workspace that the installation granted. Separating independent access from platform access needs a documented policy and a test for each. Never mark an active platform session as closed just because the token check failed.

### Worked integration

The Field Notes generated test calls `exerciseNotes()` from `src/checks.ts`. Its isolated product checks must pass. It also checks that the gateway profiles remain unproven. Use `exerciseNotes(gateway)` with an isolated test gateway to exercise those profiles in the same review. The platform example in `e2e/test/mcp-clients.test.ts` registers the product, reviews its grant, verifies a membership and checks an installed read through Accounts and the gateway for each simulated client. The example uses separate stores for destructive product checks and the gateway installation. It cannot attest to third-party clients or a deployed product. Require delivery success in addition to the suite and profile.

## Upgrade from the previous preview

- **Registration.** Validate both the runtime manifest and the exported JSON Schema with format checks enabled. Treat `{id}` and `{urn}` as literal slots following a fixed HTTPS authority. Each appears exactly once in its own template. Encode the substitution. Configure an HTTPS endpoint without user information or a fragment. Native redirects register a literal portless loopback IP. Match redirect destinations and callback state on the server.
- **Authorization.** Omit a scope request only when deliberately accepting the issuer's default. Supply an explicit, nonempty least-privilege list otherwise. Handle narrower grants. Do not log token errors verbatim. Exchange and refresh once per attempt, then reconcile an uncertain result with the owner. Service bases, key sources, transports, secret providers and time sources are trusted host configuration. Use a network egress policy in addition to URL validation.
- **Access.** Keep person, application, agent, ID and logout credentials separate. Verify issuer, audience, token type, lifetime and required permissions. Access token clock tolerance defaults to 30 seconds in the TypeScript verifier and can be reduced to zero. Propagate signing key retirement to every verifier. Enforce current installation generation, membership, holds, logout and authority at the actual product boundary, including cached reads. A locally verified token can outlive an authorization change.
- **Agents.** Require fresh credentials with the tool's scopes at each typed dispatch. Bind audience, workspace and agent independently. Never grant agent access using a human's token. The TypeScript host refuses a fixed production change before obtaining a credential and resolves an argument-selected environment before reserving or sending a write. Unknown values of that argument count as production. During recovery it can still check the original receipt. The Python profile does not accept environment selectors. Keep the model away from bearer tokens, raw private responses and journal keys. Enforce tool selection, ceilings, approvals, storage isolation and replay receipts in the trusted host and at the resource owner.
- **Deliveries.** Review the [signature field and five-minute limit](webhooks.md#verify-one-delivery). Preserve original bytes through the HTTP adapter and test Unicode, retry, key rotation and duplicate suppression using the installed receiver. The new signature parser requires one canonical v1 field. A receiver configured with a wider tolerance must use at most 300 seconds and keep a trusted clock.
- **Packages.** Prefer named imports. A consumer that seals its complete runtime export list must explicitly review additions or use a local, pinned list of previously approved named re-exports. That compatibility shim does not add missing handlers or translate policy decisions. Rebuild any vendored bundle from the exact reviewed sources.

### Keep signing key retirements effective

Choose the issuer and verification keys in trusted host configuration. Do not load keys from token headers. The SDK refuses embedded keys, supplied certificate chains, key URLs and unsupported critical extensions. An injected resolver must bind each identifier to the correct public signing key in the configured issuer's current set.

Apply a verified Accounts retirement with `forgetRetiredKey(event, verifier)`. Keep one resolver function per issuer and pass every independent target. A call to `verifier.forget(kid)` records the refusal on that resolver object for subsequent SDK verifications, including agent verifications with the same function. The SDK rechecks after verification. A plain resolver that previously accepted tokens without key identifiers refuses those tokens after its first retirement. Cache eviction hooks are synchronous. If one fails, the helper attempts the remaining targets and reports failure. Keep the failed service out of rotation until it reconciles.

This state lives in one module instance. The helper also reaches the default Accounts resolver before first use and existing shared resolvers. For custom issuers, initialize the verifier and replay the issuer's own verified retirements before serving. Reconcile each process after a restart or a resolver change. A separate resolver, raw JOSE call, duplicate package installation or another region does not inherit the local record. Store retirements durably and distribute them separately. After 4,096 different retirements on one resolver, the next new identifier blocks the entire set. Rebuild from an authoritative public set and verified retirement history. Never clear the record to recover availability.

### Migrate local conformance types

Import `EventEnvelope` from `@admetos/contracts`. If a local test helper called this type `Envelope`, a temporary import such as `import type { EventEnvelope as Envelope } from "@admetos/contracts"` preserves the name. Parse untrusted data with the runtime `EventEnvelope` schema before using it. The old local type may have accepted partial objects. Do not make a cast stand in for validation. Test a complete delivery, including its signature, against the actual product.

## Rollout and rollback

| Owner | Evidence required before advancing |
|---|---|
| Platform | Isolated tenant installation, removal, reinstall and grant narrowing. Test membership removal, agent holds, logout, delayed or reordered events, signer rotation and revocation. Measure propagation and fail closed past the approved window. |
| Product | Negative tests at the real handler with two independent workspaces, denied identities, stale state, changed permissions, wrong resources, mixed sessions and retries. Repeat with the exact deployable package and data store. |
| Release engineering | Rebuild in a clean runner, compare inventory, verify package ownership and provenance, review licenses and current advisories, and record the approved immutable build. Restrict publishing credentials and access to the evidence. |
| Operations | Set an error budget, rate limits, bounds on queue and state growth, retention and recovery procedures. Rehearse restore, isolation and owner transfer under load. Recheck hot workspaces independently of total registered profiles. |
| Security and privacy | Review the trust boundaries, secret rotation and deletion procedure. Set the scope and expiry of the pilot. Require independent assessment before admitting outside publishers. |

If a grant widens, cross-workspace data appears, a retired key is accepted, or a write loses its receipt, stop the affected route. Freeze new grants, withdraw the affected release, isolate its store, end sessions and reconcile outstanding operations. Preserve a minimal access-controlled record. Restore a known-good build with current dependency fixes and compatible stored state. Restart with a single approved installation after the owner validates revocation and replay. Keep the public rollout paused until every owner supplies evidence.
