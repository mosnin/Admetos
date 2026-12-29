# 0199 Let a workspace or a named agent require one-time reads

29 December 2026. See [credential checks](../../packages/contracts/src/mcp-access.ts), [review](../../apps/accounts/src/mcp-safety.ts), [write](../../apps/accounts/src/mcp-boundaries.ts), [migration](../../apps/accounts/migrations/0037_mcp_agent_requirements.sql), [operator steps](../specs/mcp-permissions.md#require-a-credential-for-one-agent), [verification](../testing/mcp-evidence.md#named-agent-requirements) and [rollout](../runbooks/mcp.md#workspace-agent-rules).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1061 | Add one-time reads to the workspace’s existing agent choices. | The admitted sets now satisfy blocked ⊂ once ⊂ fixed ⊂ selected ⊂ general. The previous settings keep their meaning. |
| D1062 | Let one named agent require selected, fixed or one-time reads. | A sensitive job can move to a stronger credential without changing every agent in the organization. Removing the extra rule follows workspace policy. |
| D1063 | Keep the workspace field under `clients` and store a named requirement only on the individual agent boundary. | One location at each level prevents a member or team preference from changing agent admission. Strict parsers and target checks reject misplaced fields. |
| D1064 | Intersect the two sets and retain all ordinary checks. | A more permissive local choice cannot override the workspace. Restrictions may survive underneath a pause, a blocked client or an empty selection. |
| D1065 | Check the signed credential class before authorizing any app or graph scope. | The same tool list can occur in repeatable and one-time grants. A selected read grant never permits graph operations. |
| D1066 | Keep the administrator’s credential control separate from the read list, app choices and general safety limit. | Ordinary edits can change approved tools without clearing the restriction. Read lists can still be prepared for agents that must present a list. |
| D1067 | Show the current workspace, local and combined credential rules. | Owners can see a stricter rule at another level. A combined rule describes required credentials only. Live access still depends on all other checks. |
| D1068 | Ask for explicit confirmation on any local relaxation. | A dormant relaxation may become effective after a later workspace edit. The reviewer needs to inspect saved choices before that happens. |
| D1069 | Use the existing five-minute session-bound safety review. | The server reconstructs one change from strict fields and binds the target and prior value. A submitted comparison or effective rule cannot authorize a write. |
| D1070 | Include the live agent identity, name, update time and workspace revision in the witness checked during the write. | A rename or replacement can confuse an operator. An unrelated workspace edit may require a new preview. |
| D1071 | Fit the largest agent rule and existing safety controls inside the editor budget. | Off-page choices never disappear to make room. An older, nearly full record may need a smaller deliberate selection. |
| D1072 | Reuse `agentReadRevision` for the one applicable requirement. | An older writer cannot silently discard a new restriction. The same row cannot simultaneously be a workspace and an agent selection. |
| D1073 | Reject replacement, direct deletion of an active requirement and moves between targets. | SQLite conflict behavior can bypass update-only checks. Explicit reviewed removal and deletion of the parent workspace remain available. |
| D1074 | Compare the exact previous value and revision in the source of the upsert. | A stale editor returns a conflict before insert triggers. The write still uses a single statement at the primary. |
| D1075 | Record previous and new agent requirements with the existing audit revision and receipt. | A missing safety audit rolls back the edit. Full policy contents and identifiers stay out of the settings event. |
| D1076 | Distinguish application, agent and member activity in workspace history. | A service cannot be resolved in the member directory. Short agent identifiers match the picker and are hints only. Investigate ambiguity with authorized audit records. |
| D1077 | Keep hypothetical read candidates isolated from runtime grants. | The display may enumerate possible reads without a live token. It cannot grant access or predict whether a ticket has already been spent. |
| D1078 | Check every credential intersection and every combination of fifteen write-time changes. | Comparing with independent set and information models catches wrong orderings and missing observations. Local replicas and a browser cover the deployed code paths separately. |
