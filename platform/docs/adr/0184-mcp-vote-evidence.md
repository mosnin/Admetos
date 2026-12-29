# 0184 Recompute evidence before accepting approval

Branch decision, 29 December 2026. See [the protocol](../specs/mcp-gateway.md#approvals) and [vote tests](../testing/mcp-evidence.md#approval-evidence).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D819 | Verify the approval reply on opening and on every active poll. Match the exact handle, workspace, tool, requester, arguments hash and expiry against the stored request. | Another approval must never authorize a held call. An invalid opening closes the hold without returning a usable handle. |
| D820 | Compare the multiset of obligations, allowing order changes. Check each complete row including role, team, reason, kind, count, hash and requester exclusion. | A service may choose a different row order. Unknown authority fields and a change in multiplicity require review. |
| D821 | Reject unknown fields in the approval state and the decision's obligation rows. | A future constraint must have an explicit interpretation before use. Coordinate protocol extensions with the gateway. |
| D822 | Recompute the original obligations even if a fresh decision would allow. Repeat the comparison for any new obligations and exclude both requester chains. | Policy changes cannot erase the original approval requirement. A stronger decision can stop execution. |
| D823 | Keep the most recent answer per principal for positive credit. Refuse on any eligible denial, even with later positive votes. Reject different answers from one principal in the same millisecond. | Network ordering cannot choose a more permissive history. An unresolved tie requires investigation. |
| D824 | Validate active votes against hold creation, expiry, decision time when present and the current clock. Permit five seconds of clock skew except at expiry. | The exclusive expiry remains a hard bound. Service clocks must be synchronized. |
| D825 | Count a person once per obligation. For role diversity, count each agent role at most once. Preserve team and administrator requirements independently. | One person can satisfy multiple obligations. Adding the individual counts would overstate the number of different people needed. |
| D826 | Report distinct eligible positive voters and per-obligation credit. Keep identities, arguments and vote timelines private. | A total can exceed the count credited for an obligation. Callers still need an approved state and a separate execution request. |
| D827 | Keep the durable claim and live installation, access, product and policy checks after approval. | Valid votes only establish one prerequisite. Govern remains authoritative for authenticated votes and the integrity of their recorded attributes. |

## Cost and limits

For at most 50 votes and 10 obligations the comparison processes each vote once for each applicable obligation, with additional sorting of at most ten normalized requirement rows. The voter index and the role set each have at most 50 entries. The extra checks use the existing approval reply. No new service request or persistent cache is needed.

The comparison cannot detect votes suppressed by a compromised service or prove what a human saw. A service claiming approval with conflicting evidence cannot release a command. A caller seeing an uncertain response must still inspect the original operation and business state.
