# Compose private services

A release operator can reproduce up to 64 new service proposals against the same registry and make one reviewable change. Each app team delivers a complete local manifest and listing. The operator controls membership, checks publisher status and keeps the reviewed IDs separately. Nobody needs to hand-edit another team's product record.

Use this path for **new private services with fixed, one-time person reads**. For one ordinary addition, a different permission model, an existing product, an external route or a provider exception, use the [individual review process](mcp-product-guide.md#5-produce-an-authority-diff). An app with no reviewed handler, authoritative tenant mapping or durable redemption store stays out.

For a [managed record service](../runbooks/mcp-record-targets.md) use the generated review directory. For an [independently operated Worker](../runbooks/mcp-owner-targets.md) measure the owner snapshot first and use the resulting registry and review directory here. Both need operator-controlled membership and whole-set pins.

## 1. Prepare the common base

Freeze the full v2 deployment registry from the intended environment as `current.json`. Retain its revision and independently reproduce its logical digest in an operator-controlled environment. A digest uses canonical JSON. A text file checksum is different. Use reviewed, version-matched packages and immutable local artifacts.

```sh
umask 077
node --input-type=module <<'JS'
import { readFileSync } from "node:fs";
import { McpDefinitionPolicy, mcpDigest } from "@admetos/contracts";
const registry = McpDefinitionPolicy.parse(JSON.parse(readFileSync("current.json", "utf8")));
console.log(await mcpDigest(registry));
JS
```

Keep a dedicated `reviews` directory. Under it put one folder per app, named by its actual lowercase ID. Each contains `admetos.app.json` and `tools-list.json`. The complete listing is a single tools array or an object containing only `tools`. Merge and deduplicate pages in product CI first. An optional `review.json` from the [Worker starter](mcp-worker-starter.md) is ignored. Leave all other files, code and reports outside the tree. Use an operator-owned read-only snapshot without concurrent writers. Never execute submitted source in the review environment.

## 2. Review each app independently

For example, stage two services against exactly the same base. Repeat the following for every intended product. In a source checkout use `pnpm mcp:conformance` in place of the installed command.

```sh
for app in notebooks projects
do
  admetos-conformance --stage-mcp "reviews/$app/admetos.app.json" \
    --listing "reviews/$app/tools-list.json" --registry current.json \
    --transport service --out "$app-only.json" > "$app-proposal.json" || exit 1
done
```

Review the complete manifest including registration and authentication, the listing, tool descriptions, input schemas, expected destination, proposed binding, scope use, ownership, release ID and singleton registry diff. Require an independent product authorization review, service identity, ledger and rollback plan. A person read may expose sensitive records even with a narrow scope. A publisher declaration is a claim to check with the registrar.

Have the change controller retain each accepted `proposalId` and the common `baseDigest` outside the owner handoffs. Create `pins.json` from those controlled records. Replace all three placeholders below. Each `firstParty` is an explicit operator choice that must agree with the manifest. An omitted manifest claim is false. An app cannot claim a reserved platform ID through composition.

```json
{
  "format": "admetos.mcp-service-pins/v1",
  "baseDigest": "<reviewed-base-digest>",
  "services": [
    { "app": "notebooks", "firstParty": false, "proposalId": "<reviewed-notebooks-id>" },
    { "app": "projects", "firstParty": false, "proposalId": "<reviewed-projects-id>" }
  ]
}
```

For legacy apps, [generate a fixed ticket pilot](mcp-product-guide.md#prepare-a-fixed-ticket-pilot) before staging. Read `explicitUntrusted` in its report. Group review still requires the literal output label in each submitted declaration. Regenerate any affected proposal and renew the pins before the following step.

### Choose the service pin version

The operator chooses the exact app set. Each service contributes at least one tool. The entire set has a ceiling of 64 tools across all proposals.

| Service count | Input `format` | Successful composition report | Review material |
| --- | --- | --- | --- |
| 1–12 | `admetos.mcp-service-pins/v1` | `admetos.mcp-service-composition/v1` | One `readList` |
| 13–64 | `admetos.mcp-service-pins/v2` | `admetos.mcp-service-composition/v2` | Separate `readLists`, up to six |

For an expanded deployment, use the second format and the same fields as the example above. Each proposal still uses the full, unchanged base. The application count determines the only accepted version. Older consumers can refuse the newer version without interpreting it. Never truncate the set to get an older verifier to accept it.

The controller sorts apps by ID and keeps each app's whole set of reviewed tools together. For example, 14 private apps each adding a single read produce two proposed selections with 12 apps and 2 apps. If there are `n` apps, at least `ceil(n / 12)` lists are necessary by the app limit. Consecutive groups of twelve attain this bound because all the tools together already fit the tool limit. The formatter also enforces the byte limit on each output and rejects unrepresentable inputs. This bound concerns proposal size only. It makes no recommendation to grant that many permissions.

## 3. Propose and check the complete set

```sh
admetos-conformance --compose-mcp pins.json --registry current.json \
  --reviews reviews --out combined.json > combined-report.json
```

Require exit zero. Inspect the entire registry diff, the app and binding list, all release IDs and every proposed read list. Retain the combined `proposalId` in the change controller after reviewing this exact set. A changed manifest can produce an identical registry. Keep the evidence even when the file diff is empty. No ID proves who supplied a file.

An independent verifier receives the controlled ID as `REVIEWED_SET_ID`. Never read that expected value from the report under review.

```sh
admetos-conformance --compose-mcp pins.json --registry current.json \
  --reviews reviews --check combined.json --expect "$REVIEWED_SET_ID"
```

Require exit zero and `reproduced: true`. Exit 1 indicates a failed review. Exit 2 indicates a usage or local file failure. Either failure stops promotion. A partial output, empty report, changed base, altered membership, different publisher classification or substituted proposal needs a new check. Re-stage and review again if the base changed. Never append a new app to a previously checked candidate.

Library callers with already parsed, private JSON inputs can use `McpServicePins.parse(pins)`, `composeMcpServices(pins, {registry, reviews})` and `verifyMcpServices(pins, {registry, reviews, candidate, expect})` from `@admetos/conformance`. These APIs preserve the original one-list contract. For a release controller handling both versions use `McpServiceDeploymentPins`, `composeMcpServiceDeployment` and `verifyMcpServiceDeployment` with the same arguments. Branch on the report format before consuming lists. The successful check emits `admetos.mcp-service-check/v1` or `admetos.mcp-service-check/v2`. Each review is exactly `{manifest, listing}`. Check `ok` before reading `report`. Reproduce the CLI's byte, duplicate-member and input-isolation checks at your own ingress.

### Export checked guide targets

To prepare an optional private client catalog, add one output to the verification step. Use a new private file outside `reviews` in a directory that only the release team can change. Keep the candidate and the evidence read-only.

```sh
umask 077
admetos-conformance --compose-mcp pins.json --registry current.json \
  --reviews reviews --check combined.json --expect "$REVIEWED_SET_ID" \
  --guide-targets targets.json
```

After exit zero, require `reproduced: true` and a `guideTargetsDigest` in the report. The digest covers the exact UTF-8 bytes of `targets.json` including one final newline. Reproduce it in a separate trusted checkout with the original controlled proposal ID. The CLI never overwrites a file. Discard output from any failed or interrupted run.

The library returns `guideTargets` on a successful `verifyMcpServiceDeployment`. Its format is `admetos.mcp-guide-targets/v1`. It carries the proposal and candidate digests, one sorted row per service with `app`, `releaseId`, `registeredBinding`, `listingDigest` and `tools`, and three false flags for runtime verification, approval and application. The rows describe only additions in this stage. Reproduce separate stages separately. The verifier extracts no instructions. See [selecting guides](../../integrations/mcp/README.md#select-guides-from-a-checked-deployment) for the next review.

## 4. Review deployment and user permissions

For generated D1 records, the [target compiler](../runbooks/mcp-record-targets.md) reproduces this exact set against the intended deployment base.

- Keep `runtimeChecked`, `approved` and `applied` false in both records. They report what the tool did. A separate service owner verifies each compiled Worker, issuer, D1 or equivalent durable storage, dependency lock, ACL and supported route. Follow [deployment and rollback](mcp-product-guide.md#6-mount-approve-and-verify). Condition the controller write on the exact base revision and candidate reviewed. The command has no cloud credentials or deployment step.
- Each list is a proposed selection of qualified names and minimum scopes. Avoid concatenating lists or authorizing one on the basis of another. [Review and narrow it](mcp-permissions.md#prepare-a-read-list) for the actual task. Never import a whole release into a grant by default. Each caller still needs an installation, current workspace access and an independent [exact-input ticket](mcp-permissions.md#when-a-product-requires-a-ticket). No arguments, subjects, credentials or ACLs belong in the set file.
- Stop new access before rollback. Review outstanding delegations and already redeemed tickets. Restoring old grant counters or stale copies of product ledgers can re-enable spent access. Recheck the full registry and tenant behavior after rollback.

## Limits and invariants

| Check | Rule |
| --- | --- |
| Product set | 1–64 distinct nonreserved app IDs, distinct proposal IDs, explicit publisher classification, service transport only. No existing ID or product host can be reused, including disabled routes. Host comparison ignores ports and a final DNS dot. DNS aliases, Worker identity, account ownership and network controls require separate checks. |
| Tool set | 1–64 total, untrusted output, person only, `fixed-single-use`, explicit pilot read scopes. Every listing must pass the individual gate. No provider exceptions on additions. |
| Files | Local regular UTF-8 JSON with unique members. No links for inputs. Up to 16 KiB for pins, 4 MiB for each manifest or listing and 16 MiB across them. The ordinary 2 MiB listing budget also applies. Registries have a 16 MiB limit and up to 2,048 products. The candidate uses a new path outside the reviews with mode 0600. Protect shell redirects separately. |
| Order | Incoming app IDs sort in ascending ASCII order. Insert each before the first greater existing ID, otherwise append. Existing relative order and every stored row stay unchanged. Removing other additions recovers each individual candidate. |
| Authority | The base, exact set, service proposals, release IDs, bindings, all read lists and combined registry digest are bound into the combined ID. No silent rebase, activation, installation or grant. |

See the [original composition decision](../adr/0214-mcp-service-composition.md), [measurements](../testing/mcp-evidence.md#private-service-composition) and [expanded review](../adr/0251-mcp-service-review-limits.md).
