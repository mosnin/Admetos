# 0205 Workspace requirements for personal read tickets

29 December 2026 · Implemented and tested locally. Production activation requires the [staged rollout](../runbooks/mcp.md#personal-ticket-policy-rollout).

A workspace can already require one ticket per tool for an [agent](0199-mcp-agent-requirements.md). A personal [key](0203-mcp-key-slots.md) or [OAuth task](0204-mcp-oauth-tickets.md) can also have that property. An owner needs a way to require it on existing connections without broadening other access. [User instructions](../specs/mcp-permissions.md#require-one-ticket-per-personal-tool) · [Protocol](../specs/mcp-gateway.md#personal-ticket-policy) · [Verification](../testing/mcp-evidence.md#personal-ticket-rules).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1161 | Give the workspace independent minima for personal OAuth and keys. | OAuth enrollment and possession of a key are distinct trust decisions. A workspace can migrate one class at a time. |
| D1162 | Keep both fields optional and true-only. | Existing settings keep their meaning. Unknown fields cause older strict readers to reject an edited document, so upgrade readers first. |
| D1163 | Represent key eligibility as blocked, individually ticketed or ordinary. | A blocked class has no meaningful required ticket mode. Reject both flags together. |
| D1164 | Combine the OAuth requirement with callback review and DPoP by intersection. | A signed request alone says nothing about the allowed tool and arguments. A task alone proves nothing about the caller's key. |
| D1165 | Require a verified immutable task for OAuth. | A scope list and editable read limits lack the consent-wide atomic ledger shared by reauthorization and refresh. |
| D1166 | Require an immutable list, committed inputs, selection binding and one position per tool on a key. | A pool can spend its whole balance on one tool. Even a one-use pool is a different credential format. |
| D1167 | Use the same live access evaluator for discovery and issuance. | Already issued general credentials stop receiving new product and graph grants. Short-lived product permits may still finish. |
| D1168 | Keep authentication distinct from product admission. | A reviewed-only workspace can enroll an unfamiliar public registration through sign-in alone when the host requests OpenID. |
| D1169 | Explain missing proof or registration before presenting a task. | A host unable to reuse an approved registration or prove possession may need different configuration. No personal choice can waive the rule. |
| D1170 | Bind consent display and write to the workspace revision. | A policy change can remove a choice. Even an identical intervening save makes the earlier page stale. |
| D1171 | Use a prospective view only while choosing tools for an eligible future credential. | The new key or task does not yet exist. Review, issuance and use reapply unmodified parent limits. |
| D1172 | Keep a ticketed consent separate from the editable connection. | An owner can reduce current access while retaining the original list, inputs, deadline and spent positions. |
| D1173 | Count credential records separately from registration, agent and activity counts. | One registration can have many consents. Active membership, delivery and remaining tickets require separate evidence. |
| D1174 | Use indexed prefixes of 257 candidates in each changed class. | The first 256 are counted. One extra record determines truncation. Sampling before eligibility caps work even with many expired or unrelated records. |
| D1175 | Bind the ordered sample to preview and compare it inside the write. | A changed membership in the sample can invalidate a review even with equal totals. Internal row numbers and classes stay in Accounts. Changes beyond the sample may be missed. |
| D1176 | Use an independent ticket revision and require the existing pair of audits. | One action can alter the agent and personal settings together. Neither marker can authorize a change to the other. A missed audit aborts the statement. |
| D1177 | Preserve restrictions on other edits, stale forms and replacement paths. | Only an explicit current client review can change them. Workspace deletion still cascades. These are consistency checks within the trusted database. |
| D1178 | Show reductions and relaxations even under a dormant workspace rule. | The offline gate should catch a future widening before access resumes. A saved comparison cannot establish current eligibility. |
| D1179 | Test two compiled gateway replicas and a script-free browser. | Unit equality cannot verify signed consent, native D1 trigger behavior or the ability to enroll a real registration through the browser. |
| D1180 | State the guarantee per issued credential and tool position. | Fresh tasks, keys and other credential types carry separate authority. Delivery, exact-once processing, total user quotas and cross-system revocation are different properties. |

## Invariants and cost

Use sets of accepted credentials. Keys form a chain by inclusion. OAuth intersects three predicates for callback review, proof and task class. The effective selection then intersects the credential ceiling with all live limits. Removing an eligible credential cannot increase the permitted product set under fixed inputs. Issuance reserves one position atomically. Products still enforce the distinct redemption constraint. A failed or indeterminate response never replenishes a position.

Admission adds constant work after existing decoding, independent of the number of credentials in the workspace. Registration lookup retains its existing bound of 256 saved reviews. The review-only sample uses the existing workspace indexes and visits at most 257 candidates per changed class with indexed lookups for public registration and resource. Only aggregates reach the browser. The full digest and bounded SQL comparison require memory proportional to the sample. A row number can be reused and historical records can change outside the sample. The preview is an estimate. Authorization always evaluates the current credential directly.
