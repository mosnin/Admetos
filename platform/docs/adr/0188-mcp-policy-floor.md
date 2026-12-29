# 0188 Verify the minimum policy independently at the gateway

29 December 2026. See the [decision boundary](../specs/mcp-gateway.md#independent-policy-check), [test record](../testing/mcp-evidence.md#independent-policy-check) and [rollout](../runbooks/mcp.md#verify-the-policy-service).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D887 | Require a fresh, authenticated policy answer on every enterprise call and recheck. Verify the rules the gateway can establish locally as well. | The shared reference rules can detect some inconsistent replies without replicating the policy database. Govern is still mandatory. |
| D888 | Give each enterprise question a fresh random W3C trace ID, including calls in the same group and rechecks of held calls. | The protocol echoes a trace. An incoming trace may repeat. Each policy evaluation has a separate trace and can be correlated through its receipt in restricted records. |
| D889 | Keep the outbound trace header aligned with the question. Check decision version, returned trace, usable receipt ID, obligation presence and arguments hashes. | Out-of-order answers and unsupported receipt formats must stop before any action ticket is requested. An authenticated channel is still required. |
| D890 | Derive the common minimum with the most permissive possible mandate coverage, undo ownership and untrusted-input window. | Govern alone knows whether an actual mandate was consumed, who owns an agent and the configured window. The gateway cannot grant an exception on its own. |
| D891 | Use the shared `floorRules` and `isTainted` functions for the minimum. Include the delegation chain, declared environment, sensitive areas, irreversible status and undo target. | The policy schema and substantive rules remain common. Changes to those rules require revalidating the monotonicity argument. |
| D892 | Require denial if every valid situation denies. Accept an allow only where it is possible under the minimum. | An approval cannot authorize a prohibited action. Additional organization and individual restrictions still apply. |
| D893 | Compare approval requirements by the histories they accept. Preserve positive requirements, original requester exclusions and all eligible vetoes. | Restricting the approvers to one team can remove another team's veto. Comparing counts alone would miss this change. |
| D894 | Combine human and administrator counts by maximum, globally and per team. | One admin can count as a person and one person can be on every required team. Adding counts would assume disjoint sets without evidence. |
| D895 | For role diversity count each person and each distinct agent role. A raw minimum above the guaranteed people count forces at least one extra person or role. | Agents with the same role can satisfy a raw count together. They contribute only one distinct role. |
| D896 | Track vetoes as nested classes for the whole workspace and for each named team. | A team rule can inherit wider global vetoes. A set of team-only rules cannot ensure a veto outside those teams. |
| D897 | Check all original remote obligations independently of the requester's extra thresholds. Stop on any inconsistent answer before opening a hold. | A local minimum cannot repair a weaker service reply. Policy owners can investigate the disagreement. |
| D898 | Keep every remote row and append the fewest necessary rows from the standard people and admin requirements. | Up to four subsets suffice. A full ten-row decision can already imply all requested thresholds. Any unrepresentable combination still stops. |
| D899 | Preserve the Accounts membership witness, live authorization checks and fresh ballot validation independent of the formula. | Logical implication of vote rules says nothing about the authenticity, present roles or availability of actual voters. |
| D900 | Treat an inconsistent recheck as policy unavailable. Never claim, run or automatically resubmit the hold. | A later explicit check can still obtain a fresh decision before expiry. A prior approval alone never permits execution. |
| D901 | Emit `mcp.policy_mismatch` in addition to the unavailable event for parsed inconsistent decisions. Keep identifiers out of both projected events. | This distinguishes incompatibility from downtime. Operators can stop a rollout using the existing event budget. |
| D902 | Keep the existing service request and decision shapes, product tickets and host APIs. | No new issuance capability or connector credential is required. Older services need to satisfy the documented reference rules and receipt format. |
| D903 | Test rule implication with real vote counts, suffix minima on finite grids and a separate vote-set reconstruction. | Thresholds saturate separately for each voter category. A five-approval bound can involve more than five distinct people. |
| D904 | Enumerate possible private facts and observe the least restrictive result separately from its calculation. | This exercises both sides of the one-minute and one-day boundaries, delegation, undo exceptions, mandate exclusions and approvals. |
| D905 | Check live service behavior and semantic compatibility separately at staging. | Simulated decisions, local HTTP adapters and workerd traces cannot establish what any external Govern or Operate installation will do. |

## Why the approval comparison works

Fix the call, arguments hash and requester exclusions. Use the current [ballot semantics](../../packages/contracts/src/approvals.ts). For a single unambiguous ballot history, a denial by any eligible voter is permanent. Positive credit uses only that voter's latest approval. A person can stand in for an agent. A team requirement counts only people. A role requirement counts only administrators or owners.

Write `N` for the largest required head count, `P` for the largest count restricted to people, `A` for the largest admin count and `D` for the largest count restricted to people or requiring distinct agent roles. Absent counts are zero. The minimum number of distinct people plus agent roles is

`max(D, P + 1[N > P])`.

Every people-only minimum contributes to distinct credit. If the head count exceeds the guaranteed people count, a satisfying history either includes another person or at least one agent role. The bound is attainable. Choose `P` people including `A` admins, all in every named team. Add `N − P` agents with just enough distinct roles to reach the bound. If a rule set names ten different teams this still fits the current 32-team ceiling. The same construction shows why increasing a raw agent count cannot replace a diversity requirement.

For a named team, only that team's explicit counts force positive credit within the team. Other required people can belong to all other teams and none of this team's voters need serve those other rules. For example, a global minimum of five admins and a team minimum of one person can be satisfied by five admins outside the team and one ordinary team member. Compare each team's people and admin maxima accordingly.

Finally, require coverage of every eligible refusal. Globally the eligible sets are nested from admins through all people to people and agents. Within a named team, use the wider of the team's own vetoes and the applicable global vetoes. A missing veto can always be demonstrated by adding an independent eligible dissenter outside the offered set to a qualifying history. Multiple required rules are a conjunction, so each must pass both tests. The [implementation](../../packages/contracts/src/mcp-approval-coverage.ts) needs one pass over each list and at most one entry per named team.

This argument quantifies over possible voters. A particular workspace might have fewer people or more overlap. It relies on the current anonymous count, team, admin, requester, veto and distinct-agent-role rules. A new rule such as disjoint committees would require a new proof and an updated evaluator.
