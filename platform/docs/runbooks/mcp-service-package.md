# Package one private Worker for operator review

This is the handoff between a product team and the operator of a private Admetos gateway. It works for existing services with a custom path and for a [new Worker](../specs/mcp-worker-starter.md). Use it after source review and local tests. The operator still performs [independent admission](mcp-owner-targets.md) and the [signed release process](mcp-targets.md). None of these packaging commands contact a service, install an app or give a person or agent access.

Keep four kinds of identifiers separate. A request ID fixes the assignment. A subject ID fixes the build under review. An artifact ID fixes what the operator receives. A release ID fixes the product's registration, listing and registry entry. No digest identifies who approved the material.

## 1. Operator issues a single assignment

Follow [target selection](mcp-owner-targets.md#select-the-target). Start with the exact operator target settings in `$INPUT`. The service must be selected, suspended and have no prior artifact pin. Finish any managed record review first. Choose the publisher class from authoritative records. `first-party` and `independent` refer to the publisher, independent of who operates the Worker.

```sh
set -eu
umask 077
private="$(mktemp -d)"
private="$(cd "$private" && pwd -P)"
pnpm --silent mcp:target --input "$INPUT" --request-owner "$private/handoff" \
  --app notebooks --publisher independent
```

Give the authenticated product team only `handoff/request.json`. Communicate `requestId` separately through trusted change control. The request contains the format, tier, selected app and publisher class, assigned Worker name and account, exact HTTPS tool URL and issuer. It excludes the other services, database IDs, users, credentials and policy settings. Retain the operator target and an issuance record privately. A handoff can be reproduced from the same settings.

## 2. Owner measures the build

Use the reviewed `@admetos/conformance` binary in a private, isolated environment. Keep the input directories stable. Use only ordinary files with one link under physical, access-controlled paths. Place exactly the following in `build/`. The owner prepares these from the independently reviewed build and provider records. Never execute a submitted module to inspect it.

| File | Limit | Source |
| --- | ---: | --- |
| `admetos.app.json` | 1 MiB | Exact registration, including the assigned publisher class, HTTPS origin and mounted MCP path |
| `tools-list.json` | 1 MiB | Complete deduplicated listing or an object containing only `tools` |
| `worker.mjs` | 16 MiB | Exact single-file Worker bytes for the private version |
| `inventory.cdx.json` | 16 MiB | [CycloneDX 1.6 profile](mcp-owner-targets.md#collect-one-immutable-snapshot) with the corresponding file hash |
| `build.json` | 16 KiB | Measured deployment identity and storage record |

For a generated Worker, use the first two files of its local review export. Keep `review.json` separately. The service must expose 1–64 fixed single-use person reads with explicit untrusted output and eligible scopes. A later combined proposal is also limited to 64 new tools. The full registry and its operator pins never need to leave the controller to measure a build.

This is an illustrative `build.json` for a synthetic request. Use verified facts for every field. The angle-bracket value must be replaced. Require the digest of the bytes actually released for that version, obtained independently of the files being handed off.

```json
{
  "format": "admetos.mcp-owner-build/v1",
  "app": "notebooks",
  "accountId": "00000000000000000000000000000000",
  "name": "admetos-rehearsal-mcp-notebooks",
  "url": "https://notebooks.admetos.invalid/mcp",
  "issuer": "https://accounts.admetos.invalid",
  "versionId": "00000000-0000-4000-8000-000000000750",
  "workerId": "sha256:<64 lowercase hex digits>",
  "workersDev": false,
  "previewUrls": false,
  "routes": [],
  "storage": {
    "authority": { "d1": "00000000-0000-4000-8000-000000000751" },
    "redemptions": { "d1": "00000000-0000-4000-8000-000000000751" }
  }
}
```

For D1 always use the canonical lowercase database UUID. The packager emits the SHA-256 of UTF-8 `d1:` followed by that UUID. For other stores use `{ "commitment": "sha256:<64 lowercase hex digits>" }` with the organization's stable identity for the same logical store, including replicas and restores. A single authority and redemption writer can share that identity within an app. A random per-release identifier defeats collision review. Keep raw storage identifiers and provider credentials out of distribution. Inspect the entire inventory and module for secrets before sharing either.

```sh
set -eu
umask 077
: "${REQUEST_ID:?Retrieve the request pin from change control}"
admetos-conformance --package-mcp-worker request.json --expect "$REQUEST_ID" \
  --materials build
```

Keep the measurement, including `subjectId`, `workerId` and `releaseId`. The subject includes all five input file hashes and lengths, the request pin and the release ID. Whitespace alone can change the subject. Compare the output with the actual private version, dependency provenance, record authorization and recovery evidence. A successful measurement cannot prove the provider serves those bytes.

## 3. Collect control decisions

Each responsible reviewer gets the **same measured subject** and independently authenticates the underlying evidence. Obtain four decisions in `decisions/`. Require a fresh review for a changed subject. The digest in `recordId` identifies the reviewer's original, independently retained record. Keep signatures, signer authorization, timestamps, expiry, underlying reports and revocations in the trusted review system. Check the current decision there before accepting a submission. The packager checks structure and distinct pins only. A user-written `pass` cannot authenticate a decision.

| File and matching control | Evidence for that exact subject |
| --- | --- |
| `privateService.json` | Assigned private name, provider version and consumer allowlist, no public routes or preview URLs, egress and secrets |
| `access.json` | Signed caller, audience, membership, role, ACL, tenant isolation, input and output projections, withdrawal during a read |
| `redemption.json` | Durable atomic one-use redemption, concurrency across replicas, bounded cleanup and replay refusal |
| `recovery.json` | Restore and rollback procedure, retained redemption evidence, reconciliation and a tested stop switch |

Each file is at most 4 KiB. Change `control` to the case-sensitive filename stem. Use four distinct original record IDs. Stop for a hold, stale decision, missing review or withdrawal. Verify freshness through the trusted review system.

```json
{
  "format": "admetos.mcp-owner-control/v1",
  "control": "access",
  "decision": "pass",
  "subjectId": "sha256:<measured subject>",
  "recordId": "sha256:<independently authenticated review record>"
}
```

## 4. Export and reproduce

```sh
admetos-conformance --package-mcp-worker request.json --expect "$REQUEST_ID" \
  --materials build --controls decisions --out notebooks
```

The output must be new, with a physical parent outside both input directories. Only the first four files from `build/` and the derived `service.json` are exported. The latter contains the private service assignment, version, route settings, stable storage commitments and SHA-256 of each control file. The CLI rechecks the inputs before publication, writes the descriptor last and verifies every byte. Quarantine any incomplete output from an interrupted run. Never reuse a failed destination.

Have a second reviewer reproduce the expected artifact ID from independently verified records. Compare all bytes before accepting delivery. Verification takes the expected pin from trusted storage and never writes output.

```sh
: "${ARTIFACT_ID:?Supply the independently retained artifact pin}"
admetos-conformance --package-mcp-worker request.json --expect "$REQUEST_ID" \
  --materials build --controls decisions --check notebooks --artifact "$ARTIFACT_ID"
```

Require a successful exit and `reproduced: true`. Expect `approved`, `deployed`, `signaturesChecked` and `verifiedLive` to remain false. A mismatch, unknown file, unsigned or expired evidence, or unexpected directory change blocks the handoff. For incident response, preserve the prior review, suspend the binding and follow [recovery](mcp-owner-targets.md#stop-and-recover).

## 5. Controller admits the service

The authenticated operator copies the exact five files under the assigned app directory in the isolated snapshot. Do not load an owner module into the controller or CI. Run [independent preparation](mcp-owner-targets.md#prepare-and-approve-the-inputs) and compare `artifacts/notebooks.json` against the independently retained artifact ID. Verify the four evidence commitments separately. Compare the release ID when staging the service. Pin the publisher, proposal, composed set and measured target. Confirm every active owner's support in the signed release journal, then obtain separate installation, scope and user decisions.

See [decisions 1431–1448](../adr/0221-mcp-service-package.md) and [test evidence](../testing/mcp-evidence.md#private-service-packaging).
