# Continue a held record change

[Build an app](quickstart.md) · [Gateway protocol](protocol.md) · [Upgrade order](versions.md)

A workspace can require a person's approval before a note changes. The original agent turn stops as soon as it proposes the save. The person answers through the workspace's existing approval process. A **separate host** can later inspect the request, review the same proposed edit and ask the gateway to run it once.

Try `npm run demo:agent` in Field Notes. Steps 7–8 hold a second edit, reopen the caller's private SQLite file after a simulated decision, lose a successful reply and find the matching receipt. The demo supplies a local gateway and a test decision. In a workspace, the gateway retains the exact call, Govern collects decisions and the app enforces current access.

## Four different observations

| You have | What you can conclude |
|---|---|
| A handle with an expiry | The gateway reported a hold. The handle gives no authority. |
| A matching `approved` status | The gateway observed an approval. The workspace or app can still refuse the write. |
| A local `claimed` marker | One of the cooperating hosts reserved the continuation. It may have stopped before sending. |
| A matching authenticated record receipt | The app committed this change at the named version. Later changes, publication and the caller's current permission are separate questions. |

A gateway can lose its connection while the app commits. A completed gateway call can also return a refusal from the app. Keep the app's receipt check independent of the gateway's status.

## Check the outcome of any held tool

A read and a resume have different authority. Give a dashboard only the read method. Keep the original id, tool, input digest, expiry and workspace in a private application record.

```ts
import type { Gateway as ReviewGateway } from "@admetos/sdk/gateway";
import type { PendingApproval } from "@admetos/contracts";

export async function checkReview(client: Pick<ReviewGateway, "approval">, saved: PendingApproval) {
  const hold = saved.approval;
  if (!hold) return "No hold was created";
  const view = await client.approval(hold.id);
  if (view.kind === "result_withheld") return "Status unavailable";
  const state = view.state;
  if (state.id !== hold.id || state.tool !== saved.tool ||
      state.argumentsHash !== saved.argumentsHash || state.expiresAt !== hold.expiresAt) {
    throw new Error("The reply does not match this operation");
  }
  return state.status;
}
```

`client.approval(id)` requests `GET /<slug>/approvals/<id>/status` at the configured gateway. Its [version 1 response](../../../schemas/approval-observation.v1.schema.json) contains identifiers, expiry, disposition and, when applicable, aggregate approval counts or a result digest and retention flag. There are no voter identities, free text, arguments or product results. The request takes no execution claim, settles no timed-out owner and sends no outcome report. The older plain address now returns this same projection for compatible clients. New clients never fall back to that address.

| What the caller sees | Safe interpretation |
|---|---|
| `pending` or `approved` | Wait or present the action for review. Counts alone cannot establish eligibility. A person or authorized host must decide to resume. |
| `running` | Another request may still be processing the call. Preserve its identity. |
| `executed` or `failed` | The gateway recorded a terminal outcome. Check the product receipt before drawing conclusions about a business effect. `resultKept: false` precludes replay of the answer. |
| `interrupted` | The product may have acted. An explicit follow can establish this uncertainty after a stopped runner. Reconcile at the product. |
| `expired`, `denied`, `policy_denied` or `policy_changed` | This hold cannot authorize another dispatch. An edited proposal requires a new decision. |
| `unavailable`, `unknown`, `mismatch`, `app_unavailable`, `ended` or `result_withheld` | Stop and reconcile. The last value is an SDK outcome for an unrecognized reply. |
| HTTP 404 | Check the route version and grant. A missing handle and an inaccessible handle deliberately look alike. A 404 proves nothing about execution. |

On explicit `resume(id)` only a gateway status carries `com.admetos/approval-status: 1`. A product answer can use the word “approved” in its content without becoming an authorization. An interrupted write yields `indeterminate`. A later authorized resume can recover an ordinary, retained result. A successful tool explicitly allowed to issue a credential can reveal that new credential to the winning caller only. If that delivery fails, follow the issuing product's revocation and reissue procedure.

For record edits continue with the narrower `/record` flow below. The generic observation does not bind the local operation key. A completion report to Govern can lag the saved outcome. Repair of that message never authorizes a new action.

## Inspect without acting

Use the same private transaction store for all processes acting on one caller's behalf. Obtain the agent identity, workspace, verified gateway session and selected record from trusted host state. A person uses their own principal and session. The examples below go in a separate `src/approvals.ts` in the starter.

```ts
import type { Gateway } from "@admetos/sdk/gateway";
import type { AtomicStore } from "@admetos/sdk/storage";
import { commitLog, type Continuation, type ContinuationReview } from "@admetos/sdk/records";
import { notes } from "./contract.js";
import { resumeNoteEdit } from "./agent.js";

type AgentSession = {
  orgId: string;
  agentId: string;
  store: AtomicStore;
  client: Gateway;
};

export async function inspectEdit(session: AgentSession, urn: string, requestId: string) {
  const log = commitLog(notes, {
    orgId: session.orgId, principal: { kind: "agent", id: session.agentId },
    store: session.store, client: session.client,
  });
  const result = await log.inspect(urn, requestId);
  if (result.kind !== "held") return result.kind;
  return {
    status: result.hold.status,
    expires: result.hold.expiresAt,
    alreadyClaimed: result.attempt.continuation === "claimed",
  };
}
```

`inspect` uses a fixed path on the configured gateway. It never follows a URL from tool content. It checks the observation against the private log. `unknown` means the caller lacks a matching local row. `observe` means there is no retained handle. `discrepancy` stops the workflow. An incompatible gateway, rejected credential or unavailable store can cause an error. Neither a poll nor an exception authorizes execution.

## Review again as the same agent

Recover the draft and its intended version from the host's protected workflow. The SDK deliberately stores digests instead of the private text. Require a fresh action from an authorized host operator or previously reviewed host policy. Retain the original handle privately. A notification may prompt a fresh observation. Keep this method out of a model's tools.

```ts
type Host = Parameters<typeof resumeNoteEdit>[0];
type Edit = Parameters<typeof resumeNoteEdit>[1];

export async function reviewAgentEdit(
  host: Host,
  edit: Edit,
  selectedHandle: string,
  authorizeNow: (request: ContinuationReview) => boolean,
) {
  return resumeNoteEdit(host, edit, request =>
    request.hold.id === selectedHandle &&
    request.expected.orgId === host.orgId &&
    request.expected.principal.id === host.agentId &&
    request.expected.subject === edit.urn &&
    request.expected.version === edit.version + 1 &&
    authorizeNow(request) === true
  );
}
```

`resumeNoteEdit` uses `resumeAgentChange` with the `save` tool and the `receipt` reader. The host checks both installed descriptions, re-verifies every gateway credential and allows no new model input. A single catalog page can replace two individual descriptor reads when the host selects `catalogCheck: "page"` and the gateway supports it. Choose a duration for setup and all calls together. The gateway's per-request timeouts still apply.

The SDK freezes the validated edit, expected receipt, action, operation key and hold for review. `proposalLabel` records the original host's input label if provided. `untrusted` is the most recent label, including one from the receipt check. Keep any other required provenance, such as the exact Graph source, in the protected workflow. An agent's original mandate cannot be renewed by this method. The gateway makes a fresh policy decision.

`authorizeNow` must be synchronous. Only literal `true` passes. Multiple processes may review before one wins the claim. Do not consume a budget or send a message in a review callback. Use a separate durable enforcement mechanism for those operations.

## A person using the same tools

The product obtains a fresh gateway session for the selected user and enforces current access. The low-level log takes a gateway the host has already authenticated. Supply the same workspace and subject id used for the original `submit`.

```ts
export function reviewPersonEdit(
  client: Gateway, store: AtomicStore, orgId: string, userId: string, edit: Edit,
  permit: (request: ContinuationReview) => boolean,
) {
  const log = commitLog(notes, {
    client, store, orgId, principal: { kind: "person", id: userId },
  });
  return log.resume("save", edit, {
    expectedVersion: edit.version,
    idempotencyKey: edit.requestId,
    receipt: { tool: "receipt", keyArgument: "requestId" },
    durationMs: 20_000, timeoutMs: 5_000, permit,
  });
}
```

The writer must be an ordinary targeted `write` with a `RecordReceipt` output. Irreversible writes, credentials, destructive actions and external effects are excluded. The declared read takes the same record and operation key and returns `{ receipt: RecordReceipt | null }`. The reader must be independently authorized. A missing receipt permits only the remaining checks.

## Handle the outcome

A gateway `401` during observation means the caller must reauthenticate. Calls and explicit resumes can return `refused` for the same reason. A stale membership, narrower consent or revoked agent may cause this even before the token expires. A refusal applies only to that attempt. Keep the existing handle and operation key. After renewal, check the same work if still authorized. Never infer that a previous write failed from a later refusal or an unavailable status.

```ts
export function nextStep(result: Continuation) {
  switch (result.kind) {
    case "confirmed": return "Committed version " + result.receipt.version;
    case "held": return "Workspace status is " + result.hold.status;
    case "blocked": return "Stopped at " + result.reason;
    case "observe":
    case "indeterminate": return "Check the existing receipt. Do not send another change.";
    case "unknown": return "Recover the original caller log.";
    case "discrepancy":
    case "conflict": return "Stop and investigate the request binding.";
  }
}
```

1. Compare the exact local expectation, including scope, key, version and argument digest. Read the existing receipt. Return `confirmed` if it matches, even if the waitpoint has since expired.
2. Only an unclaimed, bound, unexpired `approved` hold can reach review. Other statuses return to the host. The SDK never approves a call.
3. After the review, compare the full row again and reserve the continuation inside a single local transaction. A concurrent change of label also prevents that claim. The marker shares the caller row's erasure index. It has no retry lease.
4. Ask the gateway for `admetos_approval` with only the saved id. The gateway checks its own authenticated principal, current installation, policy, votes and waitpoint claim, then uses the stored arguments and original operation key. The app rechecks its own floor and grant. Sensitive writes can remain refused after approval.
5. Discard opaque messages and unmatched output. A valid, matching receipt can confirm a change. Use `recoverNote` for subsequent observation. Even a negative gateway answer after a claim leaves the caller in observation mode. The status view can help explain it.

No automatic resubmission is safe after an error. If a host stopped between the local reservation and delivery, manual review may be needed indefinitely. Never clear the marker, regenerate a key for the same command or treat an absent record as proof the command failed. The marker coordinates hosts that share this log. Other clients can still use the platform's own approval flow. The gateway and record owner retain their own independent checks.

## Wire contract

`GET /<workspace-slug>/approvals/<handle>/record` accepts a gateway bearer credential. It returns the strict [record hold schema](../../../schemas/record-hold.v1.schema.json) with `Cache-Control: no-store`. It never returns arguments, votes, a retained tool result or its content blocks. A different principal, missing handle or unsupported action returns 404. An unavailable decision source can produce `unavailable`. This read makes no claim, report or timeout settlement. It can show `running` until ordinary gateway processing settles the attempt.

| Field | Meaning |
|---|---|
| `holdVersion` | The value 1 |
| `id`, `expiresAt` | The original handle and UTC expiry. Both must match the held caller row. |
| `binding` | SHA-256 reference over the canonical request fields below |
| `status` | `pending`, `approved`, `running`, `finished`, `denied`, `expired`, `closed` or `unavailable` |

`recordHoldBinding` hashes the canonical JSON object with `protocol` equal to `admetos.record.hold.v1` and exactly `id`, `expiresAt`, `orgId`, `principal` (kind and id), `subject`, `tool` (the local name), `argumentsHash` and `idempotencyKey`. The subject names the app. The key is included even when supplied only as metadata. The [wire examples](interop.json) carry the exact bytes and digest. These hashes correlate evidence. They cannot authenticate an endpoint or replace the independent expected-version check in the caller and app.

Use the dedicated path for this review. The older `GET /<workspace-slug>/approvals/<handle>` can return retained app data. The new SDK refuses to fall back to it. See the [upgrade order and older rows](versions.md) before sharing a caller store between deployments.
