# 0173 Pause or narrow a saved selection without losing it

Branch decision, 28 December 2026. Applies to [connection permissions](../specs/mcp-permissions.md#pause-or-limit-access) and the [issuer](../../apps/accounts/src/mcp-boundaries.ts). A user or operator may need to stop new access without deleting a reviewed list, client policy or deadline. The main editor's **Turn off** choice replaces its underlying selection.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D664 | Store one optional `safety` field in the strict [boundary contract](../../packages/contracts/src/mcp-access.ts). | The existing single-snapshot evaluator sees the limit with the original selection. An earlier strict reader refuses an unfamiliar field. |
| D665 | Define the order `paused < basic < reads < absent`. The smallest level across all applicable boundaries wins. | Each additional restriction can only remove capabilities. No permission is implied by the absence of this field. |
| D666 | Apply the same levels to workspaces, teams, people, OAuth clients, specialists, editable keys and agents. | Keep existing owners, enrollment gates and manager checks. A fixed key remains immutable. Use a parent limit or revoke it. |
| D667 | Suppress every workspace graph permit under any active safety limit. | A cross-product graph can include data from otherwise unavailable apps. Previously saved graph choices survive the pause. |
| D668 | For either read option require the current protocol and an explicit authorized read declaration with nonempty allowed scopes. | Exclude writes, destructive and external actions, secrets, credential returns, irreversible reads, paid scopes, implicit permissions and unknown future scopes. A declaration still needs owner verification. |
| D669 | Allow `drive:app` and `connections:use` only at `reads` or without a limit. Use the explicit [pilot read scope set](../../packages/contracts/src/mcp-read-list.ts) at `basic`. | Some reads need scopes that also authorize writes. These are independent of the product output trust label. |
| D670 | Trim active read grants to the union of scopes required by the surviving tools and require exact permit support. | Possession of a mixed-use scope cannot substitute for the reviewed declaration and signed operation. Unrelated scopes do not travel to the product. |
| D671 | Apply read restrictions to the result of the live selection, including inherited grants. Keep binding checks on every explicit app. | An installation added later can qualify under inheritance. To pin specific tools, keep an explicit selection underneath. |
| D672 | Enforce limits again on list, discovery, exchange and read preparation. Leave the current product ACL and Govern checks in place. | A prior read preparation cannot authorize a newly blocked operation. A previously issued credential may still run until it expires. |
| D673 | Use a separate [Accounts route](../../apps/accounts/src/mcp-safety.ts) with no dependency on a product response or a full catalog fetch. | Operators can reduce access during a product incident. Verified Accounts access, the database and a live session are required. |
| D674 | Use the session's concrete directory choice, strict same-origin form posts, an 8 KiB request cap, bounded rate, no-store and no script. | A review never accepts target ids, tool names or app URLs outside the existing directory. The user can operate it with scripting disabled. |
| D675 | Sign the review using a separate domain, actor, session, workspace, resolved target, client context, database witness, previous revision and original document, proposed limit and exclusive deadline. | Only a matching confirmation can save. Use at most five minutes. Stale forms need a new review. Never send the original document or witness in a form. |
| D676 | Require a separate unchecked acknowledgment whenever the proposed rank increases. | An expired or presently blocked setting can still become relevant later. Restore only after checking the saved permissions again. |
| D677 | Compare role, membership epoch, active verified session, workspace slug and target liveness in the same SQLite statement as the change. Recheck the consent and registration instances and revisions for OAuth. | An earlier page cannot establish current authority. Adapt target checks to a specialist without ordinary OAuth consent. |
| D678 | Restrict ordinary saves to the existing safety value. Restrict safety writes to the same stored bytes and revision with exactly one changed field. | A later ordinary edit may prepare different choices while a pause is active. A stale lift cannot release that edit. |
| D679 | Keep the original 64 KiB team and 512 KiB other limits. Reserve room for `,"safety":"paused"` in editable grants. | This uses at most 18 bytes per editable document. A pre-upgrade document already using that space needs explicit handling before the first reversible pause. |
| D680 | Require [0031](../../apps/accounts/migrations/0031_mcp_safety.sql) for the active session projection and transactionally record the previous and next limit alongside revision receipt digests. | A database missing the migration cannot accept a safety transition. A skipped audit insert aborts the transition. No tools or raw policy bytes enter the event. |
| D681 | Compare the active restrictions and, separately, the underlying selections in [receipt verification](../../packages/conformance/src/mcp-receipts.ts). | Two pauses may have different stored grants. Exact equality covers every canonical field except `safety`. A matching receipt describes a historical revision. The optional `--no-expansion` release check also rejects weaker safety limits and expansion of underlying choices. |
| D682 | Show active and inherited limits in Accounts. Preserve the saved graph checkboxes when editing a paused target. | People need to see both current limits and the choices that could resume. The effective view still applies every parent limit. |
| D683 | Keep the control outside the agent tool set. Require manual release in the Accounts session. | A blocked model must not be able to lift its own restriction. Hosts must stop on denial and keep any reconciliation separate. |

## Decision procedure

For each connection, take its verified principal, current scopes, live installed product, effective declarations and every applicable boundary. Let `A` be the accessible operation set before the additional control. A product candidate belongs to `R` if it satisfies D668, and to `B` if it also satisfies D669 at the basic level. Neither set includes graph operations.

| Rank | Level | Maximum product and graph operations |
| ---: | --- | --- |
| 0 | Paused | Empty |
| 1 | Basic reads only | `A ∩ B` |
| 2 | Product reads only | `A ∩ R` |
| 3 | No additional restriction | `A` |

Because `B ⊆ R`, intersecting these ceilings is equivalent to taking the minimum rank once. Minimum on this finite chain is associative, commutative and idempotent. Selecting a smaller rank cannot enable an operation. Removing unused scopes cannot grant access. The issuer still verifies all required scopes before admitting any tool. Gathering the rank costs linear time in the number of applicable layers and constant additional state. Qualifying reads and trimming scopes cost linear time in the scanned tools and their scope references. Existing installation fingerprint verification has its own cost.

The bound applies to new Accounts product and graph checks at a fixed state. It says nothing about the contents of a record, the implementation behind a declaration, policy availability, already signed requests, external provider state, protocol metadata or previously delivered content. A pause cannot stop unrelated product credentials or account activity.

## Evidence

See [local checks](../testing/mcp-evidence.md#safety-limits) for the finite model, SQL interleavings, actual declarations, executable Worker checks, offline comparison and browser coverage. Follow the [rollout sequence](../runbooks/mcp.md#safety-limit-rollout) before enabling the control.
