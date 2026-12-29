# 0209 Reserve every group ticket

29 December 2026. Accepted as an optional constraint on [guarded reads](../specs/mcp-gateway.md#run-a-guarded-read-group), [private issuance](0187-mcp-group-grants.md) and [budget checks](0207-mcp-read-budget.md).

Two reviews can both observe a fitting group. If a second host spends the last shared grant or one exact ticket before issuance, an ordinary group can still spend the remaining tickets. For an authorized comparison, the member may value those tickets only as a set.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1235 | Accept `requireAllTickets: true` only for one explicit group of two or three independent reads. | The issuer serializes this bounded unit on one primary. No guarantee spans other groups, workspaces or tokens. |
| D1236 | Preserve ordinary group behavior when the field is absent. | Older hosts can still request independent progress. New hosts must request the stronger condition deliberately. |
| D1237 | Require a finite balance or named tickets. | An unlimited credential cannot promise a ticket debit. A refusal reveals no extra policy details. |
| D1238 | Keep deployment control of grouped grants. | Require enterprise mode and a reviewed private service path to each product. A host can tighten a request without selecting transport. |
| D1239 | Bind the option in the public group digest. | The SDK rejects a response for the same names and arguments without this condition. |
| D1240 | Copy and validate the option before refreshing OAuth or sending. | Reject false, null, undefined and other values. Independent batch methods reject this option. |
| D1241 | Read the budget during fresh selection. | Avoid unnecessary policy requests after a known shortage. This adds work to a strict request even after an explicit budget check. |
| D1242 | Validate visibility, input commitments and conditions before reporting insufficient capacity. | A stale or hidden tool yields the usual confirmation failure, without giving a ticket history. |
| D1243 | Keep every individual policy decision and receipt. | Failure of any decision stops admission. The issuer receives only approved requests. |
| D1244 | Bind the option to the private request and require a matching answer. | A stale reply or a peer without this extension cannot silently weaken the operation. |
| D1245 | Demand one eligible candidate for each ordered entry. | A missing product, denied permit or duplicate slot cannot shrink the requested set. |
| D1246 | Use the existing materialized balance in the insert statement. | A second caller can spend after a successful check. The write decides using the current state. |
| D1247 | Test the union of requested bits on keys and agent runs. | A 12-bit mask fits SQLite integer operations. The group guard adds one bounded parameter. |
| D1248 | Check prior OAuth rows for this same consent inside the materialized selection. | Tokens and refreshes share one approval. At most twelve slots can match. |
| D1249 | Reserve pooled ordinals only if their full width fits. | Existing trigger checks and success events still apply to each ordinal. Prefix authorization remains available in ordinary mode. |
| D1250 | Check every returned row independently of SQLite ordering. | A nonempty partial result is an unknown outcome. Never sign a subset or repeat the write. |
| D1251 | Require all or no tokens before group dispatch. | Reject any mixed or mismatched envelope including one with a valid first entry. |
| D1252 | Separate known refusal from uncertain issuance. | `refused/tickets` means no action dispatched and no reservation by this request. A missing response may hide a committed debit. |
| D1253 | Keep independent delivery and redemption. | A consumed ticket cannot be refunded because an answer is missing or another product denied record access. Labels, receipts and size limits remain per action. |
| D1254 | Test both the database boundary and the full client path. | Replay every supported set against every 12-slot balance, all shared headroom states and controlled late arrivals. Repeat three-product contention with real compiled Workers locally. |

## Invariant

Let `S` be the currently spent subset of the approved tool positions, and `R` the requested positions. Require exactly one distinct, authorized position per read. In strict mode, if all other issuer predicates hold and `S ∩ R = ∅`, the one statement commits `S ∪ R` and exactly `|R|` success events. Otherwise it leaves the balance unchanged. For a pooled key with used count `u` and limit `L`, the corresponding condition is `u + |R| ≤ L`. A trigger exception rolls the statement back. Two intersecting sets cannot both pass in a serial order on this ledger. A fresh preflight alone cannot establish the result.

This invariant ends at the debit. A lost reply can happen after commit and before the first product sees a ticket. Existing installation, delegation, revocation and product checks retain their own timing boundaries. There is no distributed record snapshot or atomic product delivery.

[Member instructions](../specs/mcp-permissions.md#require-every-ticket-in-a-group) · [Wire format](../specs/mcp-gateway.md#request-a-whole-group-debit) · [Validation](../testing/mcp-evidence.md#whole-group-ticket-tests) · [Operations](../runbooks/mcp.md#whole-group-debit-rollout)
