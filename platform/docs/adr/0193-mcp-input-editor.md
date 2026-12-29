# 0193 Save input limits under concurrent edits

29 December 2026. See [the editor](../../apps/accounts/src/mcp-inputs.ts), [boundary writer](../../apps/accounts/src/mcp-boundaries.ts), [migration](../../apps/accounts/migrations/0034_mcp_input_limits.sql) and [rollout](../runbooks/mcp.md#change-input-rollout).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D971 | Use an Accounts browser session with same-origin form posts. | An MCP bearer cannot edit itself. Apply the existing target ownership, verified account, role, session and rate checks. |
| D972 | Give limits their own editor and writer operation. | A scope selection, pause, review requirement or approval change must preserve all other restrictions. One save changes one app on one target. |
| D973 | Offer fields only from current permissioned declarations visible to the editor. | An actor cannot add rules for hidden capabilities. Existing rules remain reviewable by the owner of that setting even after uninstall. |
| D974 | Group tools only by identical fact, argument, type and choice vocabulary. | One cost cap can cover several selected tools. Every tool remains explicit. An unchecked tool keeps its old setting. |
| D975 | Bound each level to 32 rules and 16 KiB, each choice set to eight values. | This keeps one edit and its audit bounded even for a person on 32 teams. The enclosing document must also have room for a later emergency restriction. |
| D976 | Page by app and by up to twelve field groups with at most 32 tools each. | A 500-tool app cannot force every checkbox into one page or one submission. A stale page cannot silently address another field. |
| D977 | Submit choices only in a form body and serve a private script-free review. | Domain lists, numbers and proofs stay out of query strings and referrers. Browser memory, screenshots and server-side request tracing still need protection. |
| D978 | Summarize identical changes once with all tool names. | Grouping uses the same field, type, before value and after value. Unchanged saved rules remain available without obscuring the changes. |
| D979 | Treat removal, broader values and every binding renewal as possible expansion even while paused. | Require a separate acknowledgement. An unrelated restriction or temporary pause may disappear later. |
| D980 | Authenticate a five-minute review with an Accounts signature. | Bind the actor, session, target, observed source and revision, registration, proposed controls and expiry. Rebuild the draft from live data on submission. |
| D981 | Reuse the registration parser and check the raw source rows at the final write. | A draft cannot attach to another installation or silently survive a registry replacement during save. Raw registration metadata stays server-side. |
| D982 | Permit a removal without a live installation only when every retained rule is unchanged. | Owners need a recovery path after uninstall. The recovery form can neither add a value nor rebind the product. |
| D983 | Permit renewal only when every prior rule matches the new visible declarations. | Review shows both fingerprints. If matching fails, deliberately retire the obsolete rule or keep the app blocked. |
| D984 | Require a new input revision in the same write that changes limits. | Migration 0034 blocks a previous application writer from accidentally erasing them. Privileged SQL writers and schema administrators remain trusted. |
| D985 | Require an audit row in the permission transaction. | A suppressed audit or trigger error rolls back the setting. Record the rule count and existing salted document receipt. Keep inputs out of the audit summary. |
| D986 | Compare the returned revision and boundary with the confirmed draft after the write. | A concurrent successor must not yield a misleading success screen. A conflict can follow a committed change, so reread before trying again. |
| D987 | Show each level’s own values only to its editors. | Other levels may narrow the effective set. Connection inspection and receipt summaries expose restricted fields or counts without disclosing inherited destinations. Raw owner receipts remain private. |
| D988 | Exercise all combinations of sixteen independent save-time changes against the actual SQL. | The finite comparison checks atomic application and audit behavior on the tested statement. Production migration, transaction semantics, telemetry controls and identity configuration still require operator evidence. |

## Failure contract

Until submission, the signed review is a proposal. The database statement rechecks the current target, source, revision, session witness, authority, deadline and required installation. A successful update increments the document revision exactly once. The triggers require a matching input revision on a rule change and append the audit in the same transaction. A retry with the previous source cannot advance the revision again.

A changed parent rule can independently reduce effective access. This operation never writes that parent unless it is the selected target. A network failure, write error or failed post-write read can leave the outcome unknown to the editor. Inspect the saved revision, current access and audit record before submitting again.
