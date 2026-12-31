# Connect an independently operated private Worker

Use this workflow for a product whose owner runs its own Worker in the gateway's Cloudflare account. The Worker may use a different backend, runtime library, object schema or authorization model. Its MCP endpoint must implement the [fixed, one-time person read contract](../specs/mcp-service-composition.md). The platform never imports, links, installs, runs or deploys a submitted module. A direct service binding reaches the independently operated Worker. The operator must verify the service in the actual account before enabling it.

Choose the [managed record profile](mcp-record-targets.md) for the standard record schema. Use [individual product review](../specs/mcp-product-guide.md) for writes, other principals, providers, public routes or a new transport. The owner profile supports a single private JavaScript module with no auxiliary files or public routes. The complete set of additions, managed and independent, can contain at most 64 products and 64 tools. The managed record subset still has a maximum of twelve products. Built-in products have their own limits.

## Size a private release

The template uses `admetos.mcp-owner-workers/v2` when the total number of additions exceeds twelve. It retains `admetos.mcp-owner-workers/v1` for smaller targets. Each stage has its own pins. Stage the managed record services first. Pass their exact candidate as the base for the independent services, and use the service pin version determined by the independent count. A target with ten managed and four independent services uses the v2 owner envelope and v1 pins for each stage. A target with fourteen independent services uses v2 for both. Recreate and independently review the proposals after any base change.

The [CycloneDX build](mcp-targets.md#measure-the-target-build) records every independent owner, including suspended ones. Trace the `worker:mcp` dependencies to active owners only. With the [optional private Govern route](mcp-targets.md#private-govern-review) there is one additional `service:policy` entry. Its presence leaves every product and user limit unchanged. A release with 64 independent owners and a private policy authority can therefore have 65 service entries, even though at most twelve products fit in a single user read list.

Keep all per-owner file limits, the aggregate input limits and the target's 64 KiB limit. The product and tool ceilings are upper bounds. A large bundle or lengthy set of endpoints can reach a byte limit first. Review compiled sizes, service bindings, applicable provider quotas and service health before activation. Split rollouts at independently reviewed release boundaries. No deployment size increases a person's permission limit.

## Establish who controls what

- **Product engineering** implements the real authorized read. Use the issuer's public keys, enforce the exact audience, ticket, caller, tenant, role and operation, and check the complete local grant and object visibility in the read transaction. Return only selected fields as untrusted data. A separate shared durable store enforces ticket redemption across replicas. The store may live in the same database as the product.
- **The deployment owner** controls the Worker, deployment inventory, binding restrictions, release history, compiler, dependency review, private storage and incident response. Pin the exact provider version. Build the fully bundled module in that owner's environment.
- **The release controller** independently assigns the product ID, approved publisher class, canonical endpoint, account, service, issuer, storage identities and pins. Keep this record outside the product submission. Check first-party authority through the existing platform process. A self-asserted first-party claim is insufficient.
- **The organization and person** still decide installation, membership, client restrictions, selected tools and inputs. A compiled service adds no credential, consent or grant. Use [the permission controls](../specs/mcp-permissions.md).

## Select the target

Follow [the target prerequisites](mcp-targets.md#try-a-disposable-rehearsal). Work from a trusted, pinned checkout with a populated offline store and no credentials. Use private directories outside the checkout. Keep the reviewed snapshot immutable, including its ancestors.

```sh
set -eu
umask 077
work="$(mktemp -d)"
work="$(cd "$work" && pwd -P)"
pnpm --silent mcp:target --template --owned notebooks,projects > "$work/input.json"
```

The template creates `ownerServices` with format `admetos.mcp-owner-workers/v1`, `review: null` and a row for each product. Each row has an `app`, an exact HTTPS `url`, `enabled: false` and `artifactId: null`. Apply [real target requirements](mcp-targets.md#prepare-a-real-configuration) before preparing any proposals. The synthetic account, issuer, version IDs and `.invalid` names belong only to rehearsal.

The operator assigns a dedicated hostname for each app and its exact path. Paths such as `/api/mcp` and `/api/mcp/mcp` are distinct. The manifest homepage must use that origin with at most a final slash. The Worker name must equal `<namespace>-mcp-<app>` and fit in 63 characters. Reserve that name in the account. A product named `govern` is separate from the policy host and the `agents` authority. Never share their credentials or control bindings. Confirm the product's registration can coexist with all existing clients before reusing any name.

For a mixed target also pass `--records` to `--template`. Complete [record service review](mcp-record-targets.md#pin-the-review) first. Leave the owner pins null during that step. The owner proposal uses the registry **including all reviewed managed additions**, even if suspended. A change to this baseline requires repeating the owner review.

For a handoff to a separate owner, [issue a scoped request and package the service](mcp-service-package.md). This produces the same five files described below. Compare its artifact ID to the operator's independent measurement before pinning the release.

## Collect one immutable snapshot

Place one directory per operator-selected app under the private directory `OWNERS`. Each directory must contain exactly these five ordinary files. No links, hidden entries, auxiliary modules, executable configuration or extra reports. Inputs are bounded per file. The normalized review payload across products is limited to 8 MiB.

| File | Maximum | Required evidence |
| --- | ---: | --- |
| `admetos.app.json` | 1 MiB | Complete manifest with the approved ID, publisher, URL, active protocol and narrowly selected reads |
| `tools-list.json` | 1 MiB | Complete tool array or an object with just `tools`, merged across pages in product CI |
| `worker.mjs` | 16 MiB | Exact single JavaScript module deployed privately by the owner |
| `inventory.cdx.json` | 16 MiB | Owner's CycloneDX 1.6 inventory for that module |
| `service.json` | 16 KiB | Deployment identity and independent evidence commitments below |

Preserve publisher metadata, callback permissions and other authorities in the review. Do not infer them from a tool list. Check every registration field even if the gateway does not consume it. A product with no actual handler, incomplete authorization evidence or unresolved publisher status must stay outside the target.

The CycloneDX document must have a positive integer `version` and a `components` array with at most 8,192 elements. Exactly one file component identifies `worker.mjs`, with `bom-ref` equal to `worker:<app>`, `mime-type` equal to `text/javascript` and a single SHA-256 value matching the module's bytes in lowercase hex. Other algorithms can accompany it. Retain the underlying dependency graph and owner build evidence. The target checks this projection. Have owner CI verify the entire inventory against the CycloneDX schema, actual inputs, license rules and supply chain controls.

### Service record

Here is the shape of `service.json` for the first synthetic app. Replace every angle-bracket value from controlled records. The compiler rejects placeholders and any additional keys.

```json
{
  "format": "admetos.mcp-owner-deployment/v1",
  "app": "notebooks",
  "accountId": "00000000000000000000000000000000",
  "name": "admetos-rehearsal-mcp-notebooks",
  "url": "https://notebooks.admetos.invalid/api/mcp",
  "issuer": "https://accounts.admetos.invalid",
  "versionId": "00000000-0000-4000-8000-000000000701",
  "workersDev": false,
  "previewUrls": false,
  "routes": [],
  "storage": {
    "authority": "<stable identity of authoritative storage>",
    "redemptions": "<stable identity of the shared ticket ledger>"
  },
  "evidence": {
    "privateService": "<review of version and all consumers>",
    "access": "<review of tenant and record authorization>",
    "redemption": "<trial against independent replicas>",
    "recovery": "<tested restore and failover record>"
  }
}
```

For each storage identity use `sha256:` followed by the lower-case SHA-256 hex of the globally stable provider resource identifier in UTF-8. For D1 the exact input is `d1:` followed by the lowercase database UUID without whitespace. For other stores document and enforce one canonical provider syntax across all teams, accounts, aliases, restores and environments. Never use a password, connection string, host alias or mutable display name. The two identities may coincide within one product. The compiler rejects reuse between products and checks declared commitments against local D1 identities. An inaccurate or inconsistent provider identifier can hide a collision.

Use the same digest format over the exact bytes of four **different** private records under separate change control. Each record must identify this release, operator, review date and expiry. Include the following in the independent checks.

1. Match the actual account, Worker name, issuer, provider version, module bytes, inventory digest, configuration and network policy. Record all consumers, secrets by reference, placement and all ingress. Check that only the intended gateway binding permits access, development and previews are off, the issuer exchange is unreachable, and key retrieval and backend calls have constrained egress.
2. Test valid and denied caller mappings, membership version, role, tool, exact input, foreign tenant, payload projection and loss of access during execution.
3. Verify a single redemption winner across concurrent replicas for each input. Exercise replays, partial failures and unavailable storage. Treat a spent read without a result as spent.
4. Verify recovery from storage or deployment loss without reopening spent tickets or stale grants. Account for previously issued delegations, replication delays and in-flight work.

The compiler can check the declared identity, evidence references and byte commitments. Independent reviewers must verify their truth and freshness, including the live version behind a mutable service name.

## Prepare and approve the inputs

Use the exact `input.json` that has the reviewed URL and deployment choices. The next operation creates a new directory. It requires the independent artifact pins and group review to still be null.

```sh
: "${OWNERS:?Set the absolute path to the immutable snapshot}"
pnpm --silent mcp:target --input "$work/input.json" --owner-input "$OWNERS" \
  --prepare-owners "$work/review"
```

The directory contains `current.json`, `reviews/<app>/admetos.app.json`, `reviews/<app>/tools-list.json` and `artifacts/<app>.json`. Each artifact commits the deployment record and a byte count and SHA-256 digest for every submitted file. Its ID covers the compact sorted-key JSON of the fields other than `artifactId`. Even a whitespace change to a submitted file changes this ID.

1. Reproduce each artifact from independently authenticated materials. Retain that ID independently of the submission.
2. Follow [individual staging](../specs/mcp-service-composition.md#2-review-each-app-independently) with the generated registry and reviewed files. For `firstParty` use the exact independently authorized boolean for each member. Repeat the [whole-set verification](../specs/mcp-service-composition.md#3-propose-and-check-the-complete-set) against the same registry. Keep the base, each member and the complete proposal under separate release control.
3. Enter the retained ID in each `ownerServices.workers[i].artifactId`. Set `ownerServices.review` to the two-field object containing `pins` (the complete [service pins](../specs/mcp-service-composition.md#choose-the-service-pin-version) object) and `proposalId` (the independently retained composition ID). Select enabled services explicitly. Submit that change for target review.
4. Preserve `OWNERS` while reviewing, building and comparing. The platform outputs only the reviewed manifest and `owner-binding.json` for each independent app. There is no local deployable configuration for these services.

## Render and measure

```sh
pnpm --silent mcp:target --plan --input "$work/input.json" --owner-input "$OWNERS"
```

Reproduce and approve the target ID through a separate controller. Use this retained value in `REVIEW_ID`. Never use an unchecked result from the same build as the expected identity.

```sh
: "${REVIEW_ID:?Set the independently retained target ID}"
pnpm --silent mcp:target --render "$work/overlay" --input "$work/input.json" \
  --owner-input "$OWNERS" --expect "$REVIEW_ID"
pnpm --silent mcp:target --check "$work/overlay" --input "$work/input.json" \
  --owner-input "$OWNERS" --expect "$REVIEW_ID"
pnpm --silent mcp:target:build --check "$work/overlay" --input "$work/input.json" \
  --owner-input "$OWNERS" --expect "$REVIEW_ID" --store "$(pnpm store path)" \
  --sbom "$work/platform.cdx.json" > "$work/subject.json"
```

Verify the inventory digest with a separate rebuild using `--expect-sbom`. The platform CycloneDX file records independent products as services and includes only enabled ones as gateway dependencies. Its local Worker file count excludes their modules. The subject still includes every enabled product and the target ID binds the independent artifact set, including paused entries. Use the [custody and release process](mcp-targets.md#measure-the-target-build). Keep both inventories private.

Standalone `mcp:preflight` needs `--owner-pin APP=ARTIFACT_ID` for every independent service and `--suspend APP` for every suspended service, including built-ins. The compiler supplies those selections internally. The comparison uses the [same commands as a managed target](mcp-targets.md). Its database overlap includes declared owner storage. `changed.ownerArtifacts` counts new, removed or changed descriptors. Any moved destination, account, identity or store needs a migration review.

## Local runtime check

Start from a private disposable checkout. Use the supported Node and package manager versions with the frozen dependencies already installed. The measured variant requires the populated pnpm v10 store.

```sh
pnpm mcp:target:owners:test
pnpm mcp:target:rehearse:owners --store "$(pnpm store path)"
```

The first command tests offline intake and comparison with inert inputs. The second builds only repository-owned synthetic applications before generating their review snapshots. A shorter run without `--store` skips isolated platform measurement and signed evidence. Both runtime modes use local workerd, temporary D1 databases, a synthetic issuer, no provider credentials and a closed network fixture. They accept no submitted owner files.

Check for separate results with both independent services enabled and with Drive and Projects suspended. Confirm the mismatched input, receipt count, per-product redemptions and key exhaustion. Reproduce the [runtime trial](../testing/mcp-evidence.md#independent-worker-runtime) before changing the profile. Run a separate authorized check in the intended environment. Never feed an untrusted module to a release runner.

## Trusted test modules

The platform's [local stack](../../e2e/workerd/stack.mjs) also accepts up to 64 trusted fixtures with at most 16 MiB per module and 192 MiB of module bytes in total in a private test process. Only the test program can pass this option. It is unavailable to the target commands, manifests, environment flags or operator inputs. Run in a disposable, offline environment free of cloud credentials, real keys and tenant data. Treat every module as executable code before beginning. Review its source, build inputs and all immediate dependencies. The module hash establishes byte identity only.

1. Build one self-contained ES module for each trusted synthetic fixture. Retain the bytes in a separate protected store. Never load files or code from the intake, review or overlay directories. Keep every external endpoint under `.invalid` and use only the isolated rehearsal issuer.
2. Reproduce the operator plan and inventory. Verify the selected service, exact manifest, full listing, review identity, independently measured code digest and activation state. Pass the final `fixture` argument as a list of `{ app, bundle, artifact, expected }`. The `bundle` is a `Uint8Array`, `artifact` is its `sha256:` digest and `expected` is the test application's independently established review digest.
3. Each module gets only the digest bindings `ARTIFACT` and `EXPECTED`, local `DB`, and access to the issuer's public key endpoint through a relay. The app must recheck its review at startup. Use [the synthetic tables](../../e2e/workerd/owner/0001_fixture.sql) and apply the SDK redemption migration. Seed at least two organizations sharing record identifiers and give each a separate local actor and grant.
4. Register the intended publisher class. Exercise a selector through primary and replica gateway calls and verify each result projection, its exact scope and its receipt. Test a mismatched request, a spent key, withdrawal between debit and query, and disabling a prepared selection. Reconcile the audit rows with the primary databases and reject any unexpected egress.
5. Destroy the entire temporary environment. Store only approved aggregate test evidence. Complete all [deployment checks](mcp-targets.md) separately with the owner.

The base target uses [three groups](../../e2e/test/mcp-rehearsal-reads.ts). Check `MCP_TARGET_BASE` for eight receipts when enabled and seven with Drive suspended. The two owner reads are Billing and Research. The three agent reads are Cards, Messaging and Connections. The fixed personal selection covers Candor, Collab and Drive when active. A local adapter answers a single simulated Connections read for a synthetic organization. The test seeds a completed Research result. No provider operation or billing occurs outside the fixture.

## Stop and recover

To suspend a service, remove access in Accounts where appropriate, disable the row, reproduce a fresh target and confirm that the gateway route and binding are absent. Stop other callers independently. Retain both the deployment history and ledger. Before re-enabling, verify current identity, all new artifact bytes, caller and storage permissions, recovery evidence and owner approval. A change to the provider version or any one of the five files requires a new artifact ID, target review and build.

See the [decision log](../adr/0216-mcp-owner-targets.md) and [offline checks](../testing/mcp-evidence.md#independent-service-targets).
