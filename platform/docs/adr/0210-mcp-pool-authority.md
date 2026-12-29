# 0210 Recheck pooled key access at debit

29 December 2026. Accepted for [limited read keys](0167-mcp-read-grants.md) with a shared grant count. This strengthens the authorization point for single requests and for both [group modes](0209-mcp-group-tickets.md).

Accounts verifies the gateway token and computes access at one live snapshot. A pooled debit already checked ownership, revocation, time and remaining capacity. A concurrent policy or installation edit could occur between these steps. A user who pauses a client expects such an edit to affect new grants even if a caller has completed discovery.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1255 | Keep a member snapshot for each limited personal key. | Both kinds of capped key need the original role and team representation when they spend. |
| D1256 | Require an immutable fixed selection on every capped key. | The lifetime grant limit alone cannot authorize a product. The resolver checks the selection and token mode. |
| D1257 | Attach one private authorization check to a single resolution. | Derive it from the verified principal, key and requested products. Keep it out of client tokens, logs and future requests. |
| D1258 | Require that check at each pooled insert. | A missing check stops issuance. Capped keys cannot silently use the ordinary grant path. |
| D1259 | Bind both the identity and current workspace on the write. | Match the actual key row, owner, organization and original membership version. Revoked or missing keys cannot pay. |
| D1260 | Compare the current member on the primary. | Require a unique current member with matching version, verification, role, teams and workspace name and slug. Even a benign rename can force a fresh review. |
| D1261 | Compare all applicable policy revisions, including previous absences. | An added parent limit or a changed selection blocks admission. This relies on versioned writes through Accounts. |
| D1262 | Use the same installation and registration checks as the named tickets. | Compare exact reviewed values, active status and a unique enabled web registration. A replacement requires a fresh exchange. |
| D1263 | Verify only distinct products in the proposed debit. | A change in another product does not invalidate a single-product debit. A change in any included product stops the whole reservation. |
| D1264 | Keep the quota dynamic. | Compare the live counter with the cap at insertion. Two requests can both be admitted if capacity remains. Continue using the same ordered ordinals. |
| D1265 | Require the key to cover the issued grant deadline. | Reject a later expiry, including an accidental internal extension. Use database time on the same statement. |
| D1266 | Preserve private and single-use delivery semantics. | The admission point is on the issuer primary. Already issued grants remain subject to their expiry, record ACLs and redemption checks. |
| D1267 | Keep the membership and registration comparison inside the existing write. | Extra comparisons add database work without a separate network hop. Measure tail latency and database CPU during rollout. |
| D1268 | Replay three actual statements against the same late edits. | Check the counter, committed events, ordered admission and rollback independently. Include changes to the unused second product. |

## Timing boundary

Let `A` be the original authorization and `V` the membership, boundary revisions and installation values it used. The issuer can reserve a grant only when `A` passed, the relevant values still match `V` on the writer and the current balance allows the requested debit. An absent boundary in the review must still be absent. The membership and installation tests compare current values. A matching value alone cannot prove the absence of intermediate edits. Once the statement commits, a later change cannot retract an already delivered token.

[Issuer implementation](../../apps/accounts/src/mcp-key-spend.ts) · [Single and grouped writes](../../apps/accounts/src/audit.ts) · [Evidence](../testing/mcp-evidence.md#pooled-key-authority-tests) · [Rollout](../runbooks/mcp.md#pooled-key-authority)
