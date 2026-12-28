# Verify a measured MCP release against current reviewer evidence

Use this procedure in a release controller or change review. It is optional and offline. The gateway does not read this journal. A deployment system that relies on these checks must enforce the result itself. Keep the evidence, review identities, signing infrastructure and controller pins private.

[Decisions and proof](../adr/0160-mcp-release-evidence.md) · [Target build](mcp-targets.md#measure-the-target-build) · [Checks](../testing/mcp-evidence.md#signed-release-evidence) · [Containment](mcp.md)

## 1. Establish the subject and reviewers

Obtain `subject.json` from `pnpm --silent mcp:target:build` in a trusted checkout. Reproduce it independently with the pinned target ID and inventory digest. Match `targetId`, `tier`, `buildId` and every sorted `{app,releaseId}` to the controlled record. Reject a missing product or an unexpected suspension. Include the exact deployment byte measurements, assets, binding identities and service configuration in the review. The target inventory covers only Worker JavaScript.

An independently managed service can use the same four fields. Supply a digest of the separately controlled target configuration as `targetId`, the digest of the actual reviewed build inventory as `buildId`, one of `rehearsal`, `staging` or `production` as `tier` and the exact sorted active release IDs reproduced by `admetos-conformance --record-mcp`. See [reproduce a proposal](../adr/0136-mcp-proposal-check.md). The generic verifier cannot discover a product omitted by a dishonest subject producer.

Create a reviewer policy with public keys only. The following command makes a **blank** single-reviewer template for each obligation. It cannot pass validation while the keys are null. Choose thresholds and times in accordance with the release risk and the organization’s policy.

```sh
set -eu
umask 077
jq '
  def blank($kid): {kid:$kid, x:null};
  def group($kid): {quorum:1, reviewers:[blank($kid)]};
  {
    maxAgeSeconds:86400, maxSilenceSeconds:300,
    custodian:blank("custodian"),
    platform:group("platform"), security:group("security"),
    products:[.products[] | {app} + group("owner-" + .app)]
  }
' "$evidence/subject.json" > "$evidence/blank-reviewers.json"
```

Arrange distinct, authorized Ed25519 keys for the custodian, platform, security and each enabled product. Use non-exportable private key handles where supported. Reproduce public keys through the organization's authenticated key directory. Verify actual reviewer independence, key validity and revocation separately. Possession of a key cannot establish separation of duties. Do not give a requesting agent access to reviewers' signing credentials.

- Each entry is `{kid,x}`. Use a unique lowercase alias starting with a letter, up to 48 letters, digits or hyphens. Use the canonical unpadded base64url public `x` coordinate from an Ed25519 OKP JWK. No JWK URL, private field or certificate chain belongs in the policy.
- Each group has one to 16 reviewers sorted by `kid` and a positive integer `quorum` no larger than the group size. Use distinct keys throughout. The cap is 4,096 reviewers plus the custodian, with at most 2,048 products. Arrays use ascending ASCII order.
- The system clock must be trustworthy. A support record remains usable for `maxAgeSeconds` in 1–2,592,000. The head remains fresh for `maxSilenceSeconds` in 1–3,600. Both upper boundaries are exclusive at run time. Shorter windows reduce stale exposure and increase the chance of a delayed rollout.
- Use a separate, verified controller to store each release plan ID, current head, relevant previous head, change number and emergency stops. Authenticate the controller and its monotonic history independently of the files being checked.

Save the completed public-key policy as `reviewers.json`. From `platform` use the workspace CLI, or replace `pnpm --silent mcp:conformance` below with the matching installed `admetos-conformance`.

```sh
pnpm --silent mcp:conformance --plan-mcp-evidence "$evidence/subject.json" \
  --policy "$evidence/reviewers.json" > "$evidence/plan.json"
```

Check the full public plan through the independent change process. The plan ID covers the exact normalized subject and policy. Pin it separately before collecting observations. A correction to the reviewer set, target, environment or build requires a new plan. Carry forward unresolved objections through change control before accepting any replacement plan.

## 2. Record separate reviews

Each signer must inspect the pinned plan, obtain the current head from the controller, verify any relevant artifacts and create a distinct, immutable receipt in protected storage. Include the decision, affected subject, owner, procedure, results, timestamp, exceptions, references to previous holds and supporting digests in that receipt. Independently verify the receipt content. The journal contains its digest only.

| Reviewer | Typical evidence to retain |
| --- | --- |
| Platform | Actual build materials, service identities, database migrations, storage and rollback, dependency checks, load and fault observations |
| Security | Threat review, tenant boundaries, consent and revocation, authorization, origin and client checks, logs, incident controls |
| Each product | Reproduced release and listing, access matrix, object-level enforcement, signed requests and actual domain tests including failure, replay and recovery |
| Custodian | Complete intake, ordered receipt identifiers, outstanding incidents, accepted checkpoint and change-record audit |

Use these functions from the matching `@admetos/conformance` package. The following snippets illustrate separate processes. The private key is an in-memory WebCrypto `CryptoKey`. The application supplies its trusted key service, authenticated change record, secure time and receipt store. Never send a private key through the CLI, a prompt, an agent tool or the journal.

```ts
import { signMcpObservation } from "@admetos/conformance";

const observation = await signMcpObservation(plan, {
  planId: approvedPlanId,
  after: currentHead,       // null only for the first checkpoint
  kid: myVerifiedAlias,
  recordId: receiptDigest,  // sha256 of a distinct immutable decision receipt
  decision: "support",      // or "hold" or "withdraw"
}, reviewerPrivateKey);
```

A support replaces that signer's prior state. A hold blocks the whole release until the same reviewer issues a new support with an independently verified resolution. Withdraw only the signer's previous support. If a test itself became invalid for multiple reviewers, raise a hold and notify all dependent owners immediately. Removing one signer cannot retract evidence held independently by another.

The signer must never automatically endorse an agent's conclusion or a receipt supplied without validation. Signers choose the decision themselves. If an existing hold or incident is unresolved, do not issue support.

## 3. Seal a complete checkpoint

The independent custodian gathers changes for the same plan and prior head. All duplicate copies of a single signed observation within one checkpoint count once. Distinct updates by one signer in the same checkpoint are an error. Resolve the conflict before proceeding. Keep an independent intake trail and confirm all required updates arrived. If a withdrawal arrives while publishing a checkpoint, put the deployment on hold before accepting more traffic.

```ts
import { sealMcpEvidence } from "@admetos/conformance";

const { head, journal } = await sealMcpEvidence(plan, {
  planId: approvedPlanId,
  previous: authenticatedHistory, // { head, journal } or null only at genesis
  observations: reviewedUpdates,
}, custodianPrivateKey);
```

Persist the full journal and advance the authenticated head **only if the prior head is still current**. Use an atomic comparison against the plan, prior head and change sequence. On conflict stop, retrieve the new state, re-evaluate and obtain fresh signatures for that head. Do not edit signed observations. The function returns data. The controller owns storage, concurrency, update delivery and anti-rollback controls.

An empty checkpoint may attest to timely intake after the custodian has checked all channels. It cannot extend an existing receipt's life. A missed, delayed or withheld update can make a signed journal unrepresentative. An unavailable custodian, evidence store, time source or trusted head is a reason to pause.

## 4. Verify immediately before rollout

Obtain the three pins out of band from the authorized controller. Never take a required pin from the journal or the files under inspection. At genesis omit `--anchor`. When advancing, check the previous trusted checkpoint as well. Use `--anchor` to establish inclusion, then check the controller sequence independently. The same head satisfies inclusion without demonstrating progress.

```sh
set -eu
: "${PLAN_ID:?Use the approved plan ID}"
: "${HEAD_ID:?Use the current authenticated checkpoint ID}"
: "${PRIOR_ID:?Use the earlier authenticated checkpoint ID}"
pnpm --silent mcp:conformance --check-mcp-evidence "$evidence/plan.json" \
  --expect "$PLAN_ID" --journal "$evidence/journal.json" \
  --head "$HEAD_ID" --anchor "$PRIOR_ID" > "$evidence/result.json"
```

Only a successful exit and a parsed `admetos.mcp-evidence-result/v1` record with `ok: true`, `state: "current"`, matching pins and a future `until` indicate current coverage. File or command errors use exit 2. Invalid or insufficient evidence uses exit 1. Reject all other statuses, missing output, clock uncertainty and partial results. Never treat planning output or a check in a different mode as verification.

| State | Meaning and response |
| --- | --- |
| `invalid` | Stop. Pins, chain, signatures, key roles, record identity, timestamps or data shape failed. Reproduce from the authenticated sources. |
| `stale` | The checkpoint freshness limit passed. Reconcile pending changes with the custodian. Inspect any outstanding holds as well. |
| `hold` | At least one unresolved objection remains. Investigate and obtain the original reviewer's signed resolution. |
| `incomplete` | A group lacks enough live support. Inspect missing, expired and withdrawn counts. Obtain the required independent evidence. |
| `current` | The supplied evidence currently covers all obligations. Verify the live controls and obtain the separate release approval. |

The result never sets `approved`, `deployed` or `verifiedLive` to true. At the time of application compare the current plan, head, target, release bytes, incident overrides and validity window again. Guard the update with the same controller state. Discard results immediately when an input changes. If a hold, withdrawal or key incident arrives after deployment, contain the affected release using the [operating procedure](mcp.md), reassess all dependent products and collect fresh evidence before resuming. This offline check cannot stop an already running Worker.

## Format, compatibility and limits

Use `verifyMcpEvidence(plan, {planId, head, journal, anchor})` for the same verifier in a trusted controller. Supply ordinary JSON snapshots. Make controller operations atomic externally. Signing and verification code is in [the evidence API](../../packages/conformance/src/mcp-evidence.ts) and [policy evaluation](../../packages/conformance/src/mcp-evidence-policy.ts). The [measured rehearsal](../../e2e/test/mcp-target-evidence.test.ts) uses ephemeral keys. It is a test and never an operational signing authority.

- All times use whole Unix seconds. Support expires exactly at its calculated endpoint. Any open hold persists. Checkpoint time cannot precede its parent or exceed verification time. Review time must be within the inclusive interval between the preceding and current checkpoints. Future events and incomplete histories fail.
- `admetos.mcp-evidence-plan/v1` hashes the plan excluding `planId` with the contracts package's canonical JSON and SHA-256. IDs are lowercase `sha256:` references. Canonical JSON sorts object keys by code unit, preserves array order and emits compact UTF-8.
- Compact JWS uses `alg: Ed25519` with the exact protected JSON keys `alg`, `kid` and `typ` in that order. Use `admetos-mcp-observation-v1+jws` for a reviewer and `admetos-mcp-checkpoint-v1+jws` for the custodian. The exact canonical object is the payload. Observations use `planId`, `after`, `at`, `recordId` and `decision`. Checkpoints use `planId`, `after`, `at` and `setId`. Only genesis uses `after: null`. Additional fields are rejected.
- `setId` hashes `[observationType, sortedDistinctCompactStrings]`. A head hashes `[checkpointType, compactSeal]`. The journal is `{format:"admetos.mcp-evidence-journal/v1",entries:[{seal,observations}]}`, oldest to newest. A receipt digest can appear only once in the authenticated decision history. Preserve the original receipts and verify them separately.
- The CLI accepts ordinary, private, single-link UTF-8 JSON files up to 2 MiB for each planning input or plan, and 24 MiB for the journal. Use ASCII identifiers with ordinary JSON whitespace. Duplicate keys, byte order marks and alternative escapes are refused. Use physical local paths. There are at most 4,096 checkpoints, 4,096 observation copies in one and 16,384 copies overall. Each compact JWS is limited to 1,024 characters. Prepare a new independently controlled plan before reaching those limits. Preserve prior evidence and all unresolved issues in the independent change record.

Operators must also control key lifecycle, logging, retention, protected branches, authorization for changes to the controller itself and separation of rollout and review powers. See the [evidence tests](../testing/mcp-evidence.md#signed-release-evidence) for the finite assumptions and limits.
