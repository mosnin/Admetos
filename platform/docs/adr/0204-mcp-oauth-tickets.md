# 0204 Approve a one-time read task for an OAuth client

29 December 2026. Applies to [owner setup](../specs/mcp-permissions.md#choose-one-time-oauth-reads), [issuer and products](../specs/mcp-gateway.md#one-time-oauth-reads), [verification](../testing/mcp-evidence.md#one-time-oauth-tickets) and [release](../runbooks/mcp.md#one-time-oauth-rollout).

A client may need the metadata and contents of one file. Earlier releases allow named tools at OAuth sign-in and exact per-tool tickets on a personal key or agent run. People on an OAuth-only host also need to fix the arguments and limit issuance across devices and refresh.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1137 | Offer **Choose one-time reads** as a separate action on a fresh OAuth consent. | A person can choose the mode before the first grant. Existing credentials retain their original classes. |
| D1138 | Reuse authorization code, PKCE, optional DPoP, resource binding, registration pins and ordinary host transport. | No vendor extension is required. Compatibility still depends on the host accepting reduced scopes and preserving exact arguments. |
| D1139 | Let the existing editable client selection coexist with the task. | The original approval has a different lifetime from an editor revision. It can never overwrite an earlier restriction. |
| D1140 | Require a canonical person list of up to 12 tools and one reviewed object per name. | This fits the existing exact-input model and bounds review and exchange. Repeated argument variants require separate work. |
| D1141 | Use the same bounded JSON parser and per-name salted fingerprints as keys and agents. | This keeps equivalence rules aligned. A salted fingerprint cannot protect easily guessed values after a receipt leak. |
| D1142 | Bind the list to each tool's scope assignment, workspace, person, registration and approval salt. | A grouped union loses the assignment inside an application. A copied receipt for another client cannot verify with the new identity. |
| D1143 | Show arguments on preview and submit a signed review with the commitment table on confirmation. | The browser need not submit raw arguments twice. The reviewer must keep a separate private copy for verification. |
| D1144 | Offer a deadline from 15 minutes to 30 days with a one-hour default and optional refresh. | A parent can shorten the actual grant. Preview time counts and refresh cannot extend it. |
| D1145 | Use one Accounts statement for consent, first approval, consent audit and task audit. | A concurrent authorization or missing audit causes failure. Code creation is a later provider action checked against the saved approval. |
| D1146 | Treat an approved task as an individual selection, subject to every live restriction. | The enrollment rule still has an explicit set of names. Off, parent safety rules and local ACLs remain decisive. |
| D1147 | Require disconnection to release a task. | Editing, approving new scopes or selecting use-current cannot convert a spent grant to an unbounded one. Disconnection can affect multiple sessions. |
| D1148 | Keep ordinary, earlier first-read and ticketed grant classes distinct. | Old approvals retain null commitments. A class mismatch fails closed. Roll out compatible readers before offering approvals. |
| D1149 | Include a per-consent UUID salt in each ticketed grant id. | The gateway can compute an exact proof without receiving the table. The grant reveals its class and may be correlated across refreshes. Protect the entire claim. |
| D1150 | Recheck current grant lineage, ceiling, issuer registration, membership, settings and product values in the reservation statement. | The precomputed permit can become stale before issuance. A changed dependency can refuse an entire group even if one position remained eligible. |
| D1151 | Serialize on consent and zero-based global slot at the Accounts primary. | Devices and replicas share one history. Independent grants cannot spend the same slot twice. State grows by at most 12 rows per live approval. |
| D1152 | Use the first authorized occurrence for a repeated slot. Skip already issued positions and correlate returned rows by identity. | Reordered results and sparse groups retain the correct correspondence. Clients must handle partial replies. |
| D1153 | Record the one-based tool position separately from chronological issue number on each successful exchange. | An operator can distinguish which ticket was spent even when a group is out of order. |
| D1154 | Attach a separate human OAuth marker to the product action. | A valid restricted action requires the marker, single use and exact proof together. The full public grant never becomes product authority. |
| D1155 | Use a shared product redemption ledger and current local ACLs. | Debit prevents duplicate issuance. Redemption prevents reuse of the same credential. Neither guarantees delivery. |
| D1156 | Keep discovery, eligibility and current spending distinct. | Discovery costs no ticket. A visible tool can still be exhausted before a call. Check owner status on uncertain outcomes. |
| D1157 | Separate original task receipts from editable setting revisions. | A distinct format and audit target prevent one file from passing as the other. The user must retain a separate audit reference. |
| D1158 | Require both the original list and arguments for offline task checks. | The verifier checks scope assignment and every value. CLI and browser report aggregates only. |
| D1159 | Export owner-facing usage positions and remove the ledger with the revoked approval. | This limits retention of linkable records. Audit copies and product redemption history have independent retention. |
| D1160 | Rehearse the finite model, signed credential classes, primary failures, migration, owner UI and two compiled gateways independently. | Each catches a different implementation error. Production latency, provider behavior and regional consistency still require deployment evidence. |

## Atomicity and bounds

Let `A` be the ordered approved names and `U` the set of issued positions for one live approval. For a group, map each eligible request to its position in `A`. After checking the live snapshot let `S` contain the distinct requested positions. A successful transaction records `S ∖ U` once each and updates `U` to `U ∪ S`. Refusal of the snapshot or a failed database write leaves `U` unchanged. A lost reply cannot undo a commit.

There are `2ⁿ` distinguishable balances for `n` independent tickets. A singleton in the symmetric difference separates any pair. An exact system needs at least `n` bits of logical state for those balances. The database uses a unique indexed row per issued ticket with a timestamp, deliberately spending more physical storage to simplify concurrent issuance and auditing. For `n = 12`, there are 4,096 balances and 298 nonempty, distinct subsets of size at most three. The [evidence](../testing/mcp-evidence.md#one-time-oauth-tickets) checks their full product in SQLite. The result assumes a single serializing writer, durable commits, no history rollback and correct current authorization. A product has its own independent point of redemption.
