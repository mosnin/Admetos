# Prepare and compare a first-party MCP target

Use this procedure in `platform` for the eight product Workers covered by this release. One public configuration document determines the 13 Worker configs, ten registration documents, reviewed definition registry and a separate review file. The tools work locally. They make no API calls to Cloudflare, Accounts, a provider or a deployment service. Keep the consoles closed to traffic until [the deployment procedure](mcp.md) is complete. Read [the decisions and comparison rules](../adr/0150-mcp-targets.md) for the proof boundary.

You can add one through twelve [private D1 record Workers](mcp-record-targets.md) without editing the compiler. Prepare those release inputs before running the plan. Each addition supplies a registration, one Worker and one D1 target. The counts here describe the base configuration.

For a product with its own backend, use the [independent Worker procedure](mcp-owner-targets.md). It adds a private binding and a measured service descriptor. Retain both the operator snapshot and platform inventory. Supply `--owner-input` during plan, render, verification and build. Both profiles share a limit of twelve additional services and 64 additional tools.

## Local registration streams

The compiler sends validated data over an internal pipe. The registration check accepts up to 28 MiB and record generation accepts up to 18 MiB. Each has 90 seconds and requires a complete UTF-8 JSON document. The parent still checks the submitted files and known fields before starting either process. If a child fails, check the frozen installation, local capacity and payload limits. Keep raw private submissions out of logs. A change to the reader changes the source pin. Regenerate the review and build before promotion.

## Try a disposable rehearsal

Start from a trusted checkout with frozen dependencies, Python 3.11+ and Node.js 22 or 24. Use a private directory outside the platform tree, on a local filesystem you control. The commands assume a POSIX shell. Use physical paths without links. Run the rehearsal without cloud credentials.

```sh
umask 077
export WRANGLER_SEND_METRICS=false DO_NOT_TRACK=1 MCPJAM_TELEMETRY_DISABLED=1
work="$(mktemp -d)"
work="$(cd "$work" && pwd -P)"
pnpm --silent mcp:target --template > "$work/example.json"
pnpm --silent mcp:target --schema > "$work/schema.json"
pnpm --silent mcp:target --input "$work/example.json" --plan > "$work/plan.json"
cat "$work/plan.json"
pnpm mcp:target:test
pnpm mcp:target:rehearse
# Also run the gateway and product stack on measured JavaScript from the isolated build.
pnpm mcp:target:rehearse --store "$(pnpm store path)"
```

`--template` produces a non-routable rehearsal using synthetic account, database and client IDs. The schema describes the shape for this checkout. The compiler also enforces relationships and calls the existing application checks. Inputs are UTF-8 JSON objects up to 64 KiB. Duplicate keys, unknown fields, origin aliases, malformed values, duplicate identities and partial lists of required fields fail. Pass the file path only. Never put a credential, user identifier, connection handle or customer record in the input, shell arguments or review. The compiler recognizes several credential prefixes but cannot classify arbitrary strings as safe.

The following two commands check the mechanics on the **disposable example only**. They take the ID from the same local plan, so they cannot demonstrate independent review. Keep the artifacts private and remove the disposable directory according to local retention rules.

```sh
fixture_id="$(python3 -I -B -S -c 'import json,sys; print(json.load(open(sys.argv[1]))["id"])' "$work/plan.json")"
pnpm --silent mcp:target --input "$work/example.json" --expect "$fixture_id" --render "$work/full"
pnpm --silent mcp:target --input "$work/example.json" --expect "$fixture_id" --check "$work/full"
pnpm --silent mcp:preflight --root "$work/full"
```

The rehearsal with Workers accepts no settings file. It creates two more synthetic targets, selects grouped issuance for its all-ticket read checks, enables all seven optional service links, mounts the gateway at `/tools/mcp` and removes Drive from the second gateway only. The general template still defaults to `separate`. The rehearsal parses every configuration with Wrangler, bundles eleven application Workers with `--dry-run`, registers the temporary manifests in local Accounts and exercises both configurations with fresh local storage. It uses the local issuer's generated gateway client and secret in place of the fixture ID. It uses an in-memory policy service, a synthetic connection and local external-service substitutes. It never runs the Web or Edge Worker, triggers live background jobs, tests the hosting control plane or verifies a tenant's client ID. See [observations](../testing/mcp-evidence.md#compiled-deployment-targets).

## Prepare a real configuration

Use separate settings, accounts, data stores, credentials and provider projects for staging and production. Treat account, database and client identifiers and the full topology as restricted deployment data even though they cannot authorize actions alone. Keep a versioned copy of the input and approved ID in the change record. Do not commit them to this repository.

| Input | Requirement |
| --- | --- |
| `format` and `tier` | Use `admetos.mcp-target/v1` and select `staging` or `production`. Replace every fixture identifier and host. Staging rejects the unqualified `admetos` namespace and known production service hosts, including browser trust of those hosts. |
| `accountId` and `namespace` | The intended 32-character lowercase hexadecimal Cloudflare account ID and a lowercase DNS-style prefix up to 32 characters as specified by the schema. Changing this prefix can move state. Check the entire account for existing objects before assigning it. |
| `databaseIds` | A different canonical UUID for each D1 role, including suspended products. Verify the actual name, binding, owner, schema and recovery point in the deployment system. |
| `clientIds` | Distinct registered public client identifiers for `mcp` and `web`. Keep client secrets in the protected binding system. For new clients, review proposed callback origins with the identity operator first. After authorization to register, compile again using the assigned IDs and compare the resulting registration documents to what Accounts holds. |
| `origins` | Distinct canonical HTTPS DNS origins for the products, Accounts, Events, Web, Govern (`policy`) and gateway. No credentials, port, trailing slash, wildcard, IP, punycode or query string. The gateway alone accepts a path. When sharing the Accounts host use exactly `/mcp/workspaces` and both [required ingress routes](../specs/mcp-gateway.md#a-shared-hostname). |
| `gateway.browserOrigins` | Empty for server-side use. Up to 128 unique exact HTTPS origins for browser use, subject to 16 KiB in canonical JSON. Verify each host owner, CORS behavior and redirect setup. A permitted origin conveys no workspace grant. |
| `gateway.searchView` | `supported`, `compatible`, `chatgpt` or `off`. Confirm the [view requirements](../specs/mcp-gateway.md) in the actual host. |
| `gateway.metadataCache` and `gateway.batchDiscovery` | `credential`, `token`, `off` or a [versioned selection of private products](mcp.md#choose-products-for-metadata-reuse) for metadata. Use `on` for grouped discovery after both sides support it. Set `off` during a mixed upgrade. For compatible private services, `private-reads` adds [one-request read resolution](mcp.md#rolling-out-private-read-resolution). All modes recheck live access. |
| `gateway.groupGrants` | Optional. Omission and `separate` both select independent action exchanges. [`private-reads`](mcp.md#rolling-out-private-grouped-read-grants) groups issuance after all policy decisions for eligible private reads. Change only after verifying the upgraded issuer and every product. |
| `gateway.ticketTools` | Optional. Omission or `standard` keeps the existing menu. [`guarded`](mcp.md#guarded-menu-rollout) requires guards for personal tickets and removes direct calls on both addresses. |
| `gateway.directoryEncoding` | Optional. Omit or set `json` for ordinary issuer responses. [`compact`](mcp.md#private-directory-rollout) negotiates exact policy references on the private Accounts binding. Requires manual review of the difference. |
| `gateway.policyTransport` | Optional. Omit or select `https` for the existing external policy route. A [private review](#private-govern-review) requires two operator commitments. |
| `gateway.keyRecheck` and `gateway.publicRecheck` | `compare` or `read`. Review both issuer paths. Confirm revocation after each change. |
| `links.eventPublishers` | Opt in any subset of Billing, Cards, Connections, Drive and Messaging using lowercase app IDs. Adds that Worker's `EVENTS_URL`. Check pending outboxes and Messaging approvals before enabling a link. |
| `links.billingClients` | Opt in Connections and Drive independently. Adds `BILLING_URL` for existing wallet and storage metering code. Reconcile the billing window and any queued work first. Existing required routes in other services remain in place. |
| `suspended` | List lowercase app IDs to remove from the gateway's routes and private product bindings. Retain storage, manifests and non-gateway dependencies. Suspending Drive leaves Collab's own Drive binding intact. A suspension does not kill scheduled work or direct product access. |

## Private Govern review

A same-account authority is optional. Default targets retain the HTTPS configuration. To request private routing, supply an object as `gateway.policyTransport` with exactly three fields.

| Field | Input |
| --- | --- |
| `entrypoint` | Exactly `McpPolicy` |
| `releaseId` | SHA-256 of the exact reviewed Govern release record. Bind the account, service, version, code and external inventory. |
| `conformanceId` | SHA-256 of the separately reviewed, release-specific conformance and rollout evidence. |

Use `sha256:` followed by 64 lowercase hex digits. Reject placeholder, reused or stale evidence. Keep original records, signatures and secrets in the appropriate restricted stores. The compiler can check format, distinctness and persistence of the commitments. It cannot authenticate external publishers or query the running Worker. Review the [deployment procedure](mcp.md#private-govern-rollout) before selection.

In service mode the compiler derives `<namespace>-policy`, adds one `MCP_POLICY` binding to `McpPolicy`, sets `MCP_POLICY_TRANSPORT` to `service` and retains `origins.policy` as `POLICY_URL`. The release review contains `policyService`. The build inventory includes the `service:policy` dependency. No Govern bundle is emitted. When checking an isolated render outside the compiler, supply the expected Worker name separately. Keep any owner pins and suspension flags required for that render.

```sh
pnpm mcp:preflight --root "$OUT" --policy-service "$REVIEWED_POLICY_WORKER"
```

The expected name comes from the independently approved target. Do not derive it by parsing the file under test. The default target rehearsal uses the HTTP fixture. Pass `--private-policy` in [the route-specific checks](../testing/mcp-evidence.md#private-govern-transport) to run with the rendered service binding and a synthetic authority.

## Review, render and reproduce

In the next commands `INPUT` points to the operator's private approved settings file. `OUT` names a new directory under a pre-existing trusted parent. `REVIEW_ID` comes from an independently authenticated change record and includes the `sha256:` prefix.

```sh
pnpm --silent mcp:target --plan --input "$INPUT"
# Obtain the independently reviewed ID before continuing.
pnpm --silent mcp:target --render "$OUT" --input "$INPUT" --expect "$REVIEW_ID"
pnpm --silent mcp:target --check "$OUT" --input "$INPUT" --expect "$REVIEW_ID"
```

1. Review the settings, release revision and exact installed lockfile. Confirm the active products, provider-input exceptions, target tier, public settings, expected link changes and deployment ownership. Reproduce the plan from an independent trusted checkout at the same revision. Review it through the normal authenticated change process.
2. Save the approved ID separately. The ID binds a canonical JSON review without its `id` field, hashed with SHA-256. It covers the exact input bytes including whitespace, hashes of selected source files and generated files, and release evidence. Source selection includes the lockfile, compiler and registration checks, manifests, configurations, app and package source, migrations and static files. It excludes local dependencies, secrets, generated licensed Web icons and the deployed Worker bytecode. For the precise set see [sources](../../integrations/mcp/target/review.py). Record the Git revision and verify [actual build materials](mcp.md#build-materials) separately.
3. Render once to a fresh directory. Refuse stale pins, aliases, unexpected files and partial trees. If output fails, discard the entire new directory under the change procedure and repeat after diagnosis. Never use an existing directory as a render destination. `--check` recompiles from the trusted source, then compares the exact contents of all files including `target-review.json`. It never executes the output tree.
4. Check the 24 generated files against the target owners' records. This is an overlay. Preserve the separate verified tree. Assemble a fresh build from the approved checkout and the relative files under `apps/`. Build the Worker against the generated registration documents and definition registry. Billing for instance compares the compiled homepage with its public origin. Re-run preflight against the assembled configuration, with one `--suspend APP` per suspended product. Validate the complete deployed environment separately.
5. The review leaves `approved`, `deployed` and `verifiedLive` false. `ok` is the result of a local check. Never change the stored record to masquerade as an approval. Keep operator signatures and deployment evidence in the independent change record.

## Measure the target build

A change to a registration can change the JavaScript embedded in a Worker. After reproducing the overlay, use `mcp:target:build` to identify the actual local JavaScript built from this target. [Decision record](../adr/0159-mcp-target-materials.md) · [Checks](../testing/mcp-evidence.md#target-build-materials)

Use Node 22.18+ or 24, a trusted pnpm 10.28.0 on PATH and a populated v10 store from the frozen install. Run without cloud credentials or network access. Use physical paths and an operator-owned directory on a local filesystem outside the tree. The dependency restore uses copies. Allow at least two GiB of private temporary space for this workspace. Keep the target and source checkout unchanged for the whole check.

```sh
set -eu
umask 077
store="$(pnpm store path)"
evidence="$(mktemp -d)"
evidence="$(cd "$evidence" && pwd -P)"
pnpm --silent mcp:target:build --check "$OUT" --input "$INPUT" --expect "$REVIEW_ID" \
  --store "$store" --sbom "$evidence/workers.cdx.json" > "$evidence/subject.json"
cat "$evidence/subject.json"
```

`OUT`, `INPUT` and `REVIEW_ID` identify the reproduced overlay above. Check the subject against the approved tier and target, each enabled product release and the retained inventory. The `buildId` is `sha256:` followed by the lowercase SHA-256 digest of the exact CycloneDX bytes. Compare its scope, package list, byte counts and Worker digests with independently produced release artifacts. A release reviewer should reproduce the inventory with the approved ID in a separate checkout.

```sh
: "${BUILD_ID:?Use the independent target inventory digest}"
pnpm --silent mcp:target:build --check "$OUT" --input "$INPUT" --expect "$REVIEW_ID" \
  --store "$store" --expect-sbom "$BUILD_ID" > "$evidence/reproduced.json"
cmp "$evidence/subject.json" "$evidence/reproduced.json"
```

Both commands reconstruct the source in a disposable tree, install offline with scripts disabled and run Wrangler in dry-run mode only. The supplied overlay is checked for byte equality and never executed. Keep the controller isolated from the network as an independent safeguard. Failures return a nonzero status with bounded diagnostics. Discard interrupted files and investigate before retrying in a new directory.

All 13 base Worker JavaScript entries and any generated record Workers are measured, including suspended products. The subject's `products` array contains only enabled releases. The target inventory includes the review ID, which also binds the configuration. It does not include deployed Web assets, Accounts skin, storage contents, live settings or secrets. The Web assets folder is deliberately empty. A JavaScript digest match is only one prerequisite. Separately reproduce the [default stack tests](mcp.md#build-materials), [rehearsal](#try-a-disposable-rehearsal) and applicable deployment, identity, policy, asset and product checks.

Use [signed release evidence](mcp-release-evidence.md) to verify support from security, platform and the owner of each enabled release against a current authenticated checkpoint.

## Compare two pinned trees

Use the ID from each tree's own trusted change record. Reproduce each tree with `--check` against its original source first. The comparison can work across revisions of this format. It checks both record pins, reconstructed file allowlists, sizes, digests and exact trees. It reads no code or paths selected by a configuration. A mismatched pin, malformed tree or finding returns an unsuccessful exit status. Treat the output as confidential review evidence.

```sh
# Stage and production must have separate infrastructure.
pnpm --silent mcp:target:compare --mode isolation --require-separate-accounts \
  --before "$PROD" --before-id "$PROD_ID" \
  --after "$STAGE" --after-id "$STAGE_ID"

# Compare two releases of the same environment in order.
pnpm --silent mcp:target:compare --mode rollout \
  --before "$CURRENT" --before-id "$CURRENT_ID" \
  --after "$NEXT" --after-id "$NEXT_ID"
```

| Result | Operator action |
| --- | --- |
| `shared.*` | Check every shared Worker, D1 ID, queue, bucket, client, service host or service trusted as a browser by the other tier. Require separate accounts for a high-assurance stage. Without that flag, shared accounts are reported independently. Count overlaps across applications, including suspended services. |
| `changed.policyAuthority` | Stop the ordinary rollout. Check the private binding, Govern release and conformance evidence. Reconcile policy and approval state before any independently authorized migration. |
| `changed.tier` or `changed.account` | Stop the ordinary rollout. Check the environment and change record. |
| `moved.*` or `changed.durableStorage` | Review state transfer, service moves, removed links, migration history, retention and recovery with owners. The tool supplies no override. Client rotations appear as a change requiring review. |
| `changed`, `addedOrigins`, `newlyEnabled` or `addedLinks` | Inspect the corresponding privately held files. Review even if `ok` is true. A new grant, host, publisher or billing client can affect existing users. Require an explanation for every other delta, including registration, source and definition changes. |

A collision test sees the declared identities only. Two hostnames can resolve to the same backend. Secrets, extra Workers, custom routes, grant tables and provider accounts are invisible to this comparison. Confirm real routing, deployed object ownership, cross-account access, credential rotation and delivery policy with the platform and identity operators.

## Before opening traffic

- Protect `OPERATOR_USER_IDS` for Accounts and Billing with the same reviewed operator list, `MAIL_FROM` on Accounts and `ROUTES` on Edge outside the generated vars. Migrate any existing plaintext settings into the approved protected binding process **before** switching configurations. Check names and authorization with the operator. A missing operator list grants nobody this role, missing mail settings can block sign-in, and missing Edge routes can cause errors. The template deliberately provides no default for these bindings.
- Verify protected settings for the issuer, gateway, Web, policy, signing, providers and each service. Reconcile pre-existing vars and secret names privately, including optional link URLs. Do not retain local development, fake provider or policy fallback flags. Confirm the deployed environment has exactly the intended settings after any deployment-system merge. Never send secret values to this tool.
- The generated Cards config targets sandbox. Keep it away from live card credentials or an existing production Cards deployment. Live money movement needs a separate product-owned release. Review Billing's `base` network, facilitator, schedules, outbox state, metering and payment controls before enabling any credential. Review retention, mail, telemetry, rate overrides and realtime settings independently.
- Verify queue consumers, Durable Object classes, D1 migrations, R2 access, domains, TLS, private bindings and preflight. Supply separately reviewed Web assets and routing. Disable ingress during incompatible upgrades. Compare actual registrations and installation grants, current provider roles and signed runtime cases in staging.
- Use [dependency order and recovery](mcp.md#dependency-order) to decide the actual rollout. Re-test discovery, permissions, revocation, approval, reconciliation and failure handling with a disposable workspace first. Preserve the prior ID, release files, protected binding versions and recovery points. Restoring an older gateway cannot undo provider effects or a schema migration.

## Extend the target

For the [fixed record profile](mcp-record-targets.md), keep the source checkout unchanged and use the optional `recordServices` input. Reproduce the complete proposed service set against the target registry. The compiler generates each managed Worker and its migrations from the trusted release.

Admit a product through [the existing product workflow](../specs/mcp-product-guide.md). Confirm private service ownership, new Worker and storage topology, manifest filename and endpoint mappings, service dependencies, credential ownership, migrations and limits. Extend the local [compiler](../../integrations/mcp/target/workers.py) and [registration checks](../../e2e/test/mcp-target-data.ts) for new types. Re-run all gates, compare authority and publish evidence through the normal change process. The compiler refuses to promote a public or disabled entry to a local service. An independently hosted product uses [its own adoption evidence](../specs/mcp-ecosystem.md) and [the rendered preflight](mcp.md) until that deployment is explicitly reviewed.
