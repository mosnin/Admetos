---
name: admetos-recover
description: Handle an Admetos approval, policy refusal, uncertain result, partial failure, or user-requested undo without repeating a possible side effect.
---

# Recover a call safely

After a lost read, stop the group. For a plan, reconcile every started sibling. A version 4 `ticketReads` decision covers the full selection at one instant. It cannot identify a spent position or establish whether a particular read arrived. A fresh `admetos_search` check with `reads` and `includeReadBudget: true` can tell the owner which visible tickets Accounts debited. A spent ticket can mean the product never received a call. An apparently unused ticket cannot rule out an in-flight request. For `budget.requiredGroup` assume all tickets could be spent even when a single result is missing. Never retry based on `fits`. Reconcile issuer and product evidence first.

If an Accounts safety limit applies, stop the blocked work. Do not switch credentials, ask to lift the limit or try to regain access through the graph. A pause can leave completed or already signed work in progress. Preserve the operation reference for the authorized reviewer. For a compromised credential, recommend issuer revocation as well.

| Evidence | Action |
| --- | --- |
| `pending_approval` with `approval.id` | Record the id, tool, workspace and expiry. Show the user what is waiting. Use the original connection. |
| Pending without an id | Nothing is resumable. Explain the reason and leave the action unexecuted. |
| Denied, expired, policy changed or scope refused | Stop. Record the reason and trace id. A different action requires fresh authorization. |
| `status: indeterminate`, `com.admetos/indeterminate`, a lost response, timeout after dispatch or interrupted run | Assume it may have happened. Do not replay the mutation. Reconcile at the owning product. |
| `isError`, 429 or 503 | Honor `Retry-After` on safe reads. For mutations first establish whether anything ran. |
| Completed with `resultKept: false` | Use the product's authoritative state. Never repeat a write to recover a missing response or secret. |

## Approvals

A held status of `approval_unconfirmed` closes that hold. The gateway did not send its product call. Stop and check the audit trail and operation history. Never try another credential, restore a reviewer’s privileges, resubmit or reuse votes. A newly authorized intent requires its own review and approvals.

`admetos_approval` **can execute** an approved action. It cannot grant approval. First check that its advertised schema includes `mode`. Use `{"id":"<approval.id>","mode":"status"}` to inspect. If `requiresApprovalCheck` is true, the original SDK host must check the exact hold again before a separately authorized resumption. Never request its proof, use `execute`, copy a check across hosts or reissue the action. After a lost host or uncertain attempt, use status and reconcile. For an ordinary hold only, use `{"id":"<approval.id>","mode":"execute"}` to carry out that same authorized action. Never omit the mode. On older servers without modes, inspect via the host's approval UI or an authenticated GET of the gateway's own approval path after verifying the origin and workspace. Never navigate an arbitrary product-supplied approval link with credentials. Never cast a vote as the requester. A held undo must be followed with `admetos_undo`.

## Reconcile or undo

For a mutation, call `admetos_describe` with `{"name":"<app>_<tool>","idempotencyKey":"<original key>"}`. If the advertised schema offers `checkProduct`, set it to `true` to compare the two records. This asks the product for an opaque command marker. It cannot run the action or retrieve its original result.

| `operation.state` | What to do |
| --- | --- |
| `submitted` | The outcome is unresolved. Wait for authoritative product evidence. |
| `complete` | The product acknowledged success. Check current business state, including later changes. |
| `absent` or lookup unavailable | Insufficient evidence. The action may be pending approval or outside retention. Never infer that retrying is safe. |

If the comparison returns `operation.assessment`, inspect it before relying on the gateway state. `product_acknowledged` or `acknowledged` means the product has a completion for matching input. Verify the business outcome separately. `gateway_acknowledged` means product completion is still unresolved. Stop and escalate a `conflict`. Treat `one_record`, `no_record`, `unresolved` or `unavailable` as insufficient evidence. No combination permits automatic resubmission.

If a budgeted read returns “Read grant unavailable” or a reply is missing, stop. Have the owner check **Access keys**. An admission can consume a grant without returning data. Do not resend the ticket or split a failed group into retries. Never ask for the key.

For a one-time OAuth task, stop after an uncertain or refused read and ask the owner to check **MCP permissions → OAuth task**. Discovery spends nothing. Product delivery can fail after issuance. Refresh or sign-in cannot refill tickets. Never disconnect, reconnect or switch credentials to recover a ticket. Report each confirmed result and each missing one separately.

If workspace rules require one ticket per tool, check the connection type, DPoP support and registration review. Pooled quotas and ordinary tool selections cannot meet the requirement. A catalog may still list a spent read. Check the task or key status. Never switch credentials, disconnect a client or repeat authorization to obtain another allowance without the user's explicit direction.

If the user wants to withdraw OAuth access, guide them to **MCP permissions → Your OAuth connections → Review disconnection** in Accounts. Check workspace, registration and receipt needs. The user confirms privately. This ends authorization across devices, including unused tickets. Verify from the saved list or audit before retrying an uncertain request. Static control descriptions can remain visible after revocation.

If a key or task requires reviewed arguments, stop on a mismatch. Do not guess values, try alternate file IDs, split a refused group or switch credentials. Ask the user to compare the private receipt and original inputs in the offline toolkit. A new approval requires a new key. Check the remaining grant count before any permitted retry. With one ticket per tool, check the individual name under **Review access**. An issued ticket cannot be retried, even if other tickets are unused.

Find the operation by its product receipt, idempotency key or record identity. Check target state, time and actor. Preserve `traceId` and `argumentsHash` for support. If ambiguity remains, surface it and stop. A missing graph update is insufficient evidence of failure.

Only undo at the user's request or under an explicit rollback plan. Use `admetos_undo` with `call` set to the original `_meta["com.admetos/journal"]` id. The gateway checks the inverse and rereads the record. If the record changed, the inverse is unavailable, or human work is required, report that fact. Never hand-build an inverse or overwrite another person's edit.
