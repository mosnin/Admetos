# 0183 Require a matching preview at any permission level

Branch decision, 29 December 2026. The [setting](../specs/mcp-permissions.md#require-a-preview-for-changes) lets a person or administrator disable direct mutation paths while retaining eligible reviewed actions. See the [release sequence](../runbooks/mcp.md#preview-requirement-rollout) and [verification](../testing/mcp-evidence.md#preview-requirement).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D801 | Add the optional literal `requireChangeReview: true` to an editable strict permission boundary. | Existing rows keep their meaning. An earlier strict reader refuses an unfamiliar limit. |
| D802 | Combine requirements by logical OR across all applicable levels. Preserve the existing strictest read or pause limit. | A connection cannot clear its parent's setting. Removing a pause leaves the review requirement in place. |
| D803 | Keep graph selection independent. Restrict the product path to current, explicitly scoped installations, eligible reads and non-credential changes. | Avoid classifying unsupported or irreversible reads as safe. A product with incomplete declarations can lose all visibility. |
| D804 | Retain only the scopes needed by visible tools and mark the private grant as restricted. | Listing and action exchange remain subject to the originally authorized scopes. The mark alone cannot grant access. |
| D805 | Include the effective requirement in the private grant digest for every purpose, both listing partitions and the action review. | A stale listing, older issuer projection or earlier preview cannot substitute for the current rule. A setting change can require fresh discovery. |
| D806 | Require a signed live definition on every non-read with this setting. Evaluate at the gateway and again on the fresh Accounts exchange. | A client cannot post a flag to bypass the route. The confidential gateway remains trusted to check the preview and policy. |
| D807 | Keep eligible changes discoverable through search and describe with `requiresChangeReview: true`. Hide direct tool names on `/all` and omit native aliases from results. | A host can still explain and preview the action. Clients using only native calls need an upgrade. |
| D808 | Reject direct requests before product discovery, taint marking, policy or reservation. | Unreviewed requests cannot open a hold or create an operation. Authentication, rate limiting and live directory checks still apply. |
| D809 | Keep live status checks under the existing identity, tool and grant checks. Refuse execution of older direct holds. | A previously approved direct operation is no longer an eligible route. Investigate the original hold before considering a new intent. |
| D810 | Disable automatic undo under the requirement. Preserve separate journal and product state. | The inverse is itself an action. A person may need to arrange a safe reversal with the product owner. |
| D811 | Keep the settings page script-free. Change one control at a time using a session-bound five-minute review and exact compare-and-swap. | A preview needs no product or policy lookup. Opening another settings tab can make an earlier form stale. |
| D812 | Bind the control name, proposed state, viewer, membership, choice, source and expiry in the settings signature. Require a separate acknowledgment on release. | A pause form cannot remove a preview requirement. Earlier settings signatures expire at the upgrade. |
| D813 | Reserve 45 UTF-8 bytes on new editable documents for both controls. Support an existing 18-byte pause reserve. | A full prior selection may need a smaller saved rule before adding review. No off-page choice is discarded to make room. |
| D814 | Keep immutable fixed read keys outside the editor. Guard both settings during an ordinary save and preserve them through presets and list imports. | A read-only key has no permitted action path. Ordinary edits cannot lift the limits. |
| D815 | Apply [Accounts migration 0032](../../apps/accounts/migrations/0032_mcp_change_review.sql). Read active verified memberships through the new view and commit the before and after state with the existing receipt audit. | A missing audit aborts the edit. The migration preserves existing documents and contains no client secrets. |
| D816 | Show active requirements and hidden reductions in Accounts and in private receipt comparison. Fail `--no-expansion` on a release even while access is off. | Reviewers can see changes that would only matter later. A receipt cannot prove current effective access. |
| D817 | Require a separate policy decision for human approval. Never infer it from the preview. | The agent can perform both protocol steps. A compromised trusted host or issuer is outside this mechanism's protection. |
| D818 | Treat authorization at issuance and product admission as separate checks. | A fresh grant reflects the setting. An already signed request can still finish. Keep the revocation and incident playbooks available. |

## Invariants and limits

Let `R` be the disjunction of the applicable requirements. Let `L` be the minimum existing safety level. The pair combines with logical OR and minimum. Both operations are associative, commutative and idempotent, so reordering or repeating a rule has no effect. A stricter requirement cannot override a pause, open a missing selection or add a graph tool.

For a supported, previously eligible non-read, the extra condition is `!R || (reviewed && !credential)`. A transition in either direction invalidates an outstanding preview because its grant digest changes. At the issuer, the full authority must match, and a non-read under `R` must include the expected definition. The gateway supplies that field only after matching the current review or its held authority. The product validates the definition against the actual current adapter. The resulting uniqueness argument applies to the operation identity, subject to the command store's retention. It provides no guarantee of downstream completion.

Multiple settings edits can remove a requirement and later restore an equivalent one. Equality checks compare current effective state. They do not compare the entire revision history. The audit records each committed transition.
