# 0177 Review and consume a private read plan

Branch decision, 28 December 2026. Combines [review selection](0164-mcp-read-selection.md), [group costs](0165-mcp-group-plans.md), [scheduling](0176-mcp-waves.md) and the existing [group wire contract](0162-mcp-read-group.md). The [SDK](../../packages/sdk/src/mcp-read-plan.ts) adds no server tool or authority. See [usage](../../packages/sdk/README.md#review-and-run-a-read-plan) and [execution checks](../testing/mcp-evidence.md#read-plan-execution).

The subsequent [combined planner](0178-mcp-joint.md) adds a hard wave limit and an optional preference for fewer waves, keeping the same serial default.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D720 | Require the complete original read-list report from this exact SDK client or OAuth session. | Two grants for the same client ID can have different permissions. Instance-local weak references make copying or serializing the report insufficient. |
| D721 | Preview locally and require a separate explicit action to execute. | A successful review gives the host information about possible work. Human intent, provenance, purpose and data-sharing restrictions remain separate requirements. |
| D722 | Accept 2–64 distinct, independent, freely reorderable reads with shared provenance. | Grouping can reorder operations. A dependency on a prior output would change the meaning of a previously reviewed argument. |
| D723 | Copy only plain JSON data, then apply the existing guarded group checks before execution. | Accessors, coercion, sparse arrays, cycles, missing required argument names, excessive depth or expansion and lossy values can change what gets sent. Products validate full input semantics. |
| D724 | Default to one group at a time and zero mixed groups. Allow upper bounds on reads, requests, listings, mixed groups and both simultaneous counts. | Hosts must opt into additional exposure. Counts cannot determine consent to mix particular records. |
| D725 | Choose the fewest requests among allowed group choices or honor one exact choice. Schedule the resulting partition separately. | Minimizing requests can trade off against time and simultaneous work. Never relax a limit or silently replace a requested choice. |
| D726 | Freeze the plan including every argument, provenance, scope, area, output classification, membership, wave and original index. | One visible value corresponds to one private set of comparisons. The plan contains potentially sensitive product inputs. |
| D727 | Store the original conditions privately with the plan and no credential. | A direct host supplies a current token. An OAuth session uses its own coalesced refresh. Server checks enforce the caller and selected grant, including after rotation. |
| D728 | Consume the plan in the same synchronous step as ownership verification, before the first await. | Racing attempts have one winner. Even a cancelled valid invocation spends the local plan. An invalid envelope fails before consumption. |
| D729 | Wait for every started sibling. Stop at the first incomplete wave. | Cancellation, refusal and transport loss do not roll back siblings. Work already accepted elsewhere can finish. |
| D730 | Give each group the same checked execution path as a standalone guarded group. | Each read needs its own observation, fresh authorization, validated response and unique policy receipt. Grouping changes scheduling and discovery costs. |
| D731 | Withhold both groups on a repeated receipt identifier, even across waves. | A duplicate creates ambiguous attribution. This conservative rule can withhold other valid rows. Do not expose early successes before checking the whole run. |
| D732 | Report outcomes in original input order. Preserve each complete or partial group in its planned slot. | Receipts and provenance stay with their original rows. The summary carries no duplicate product payload. Treat every product field as data. |
| D733 | Distinguish never started work from a refused group, an uncertain group, a receipt conflict and a receipt-bearing member outcome. | Local starts are upper bounds on attempted work. An interrupted request cannot establish that a remote action did nothing. |
| D734 | Keep the runner in trusted host code. No automatic retry, fallback, background queue, persistent credentials or authorization from the plan. | Connection identity and one-time consumption are process-local safeguards. Distributed limits require issuer-side policies, quotas and product admission. |

## Invariants

Let `G` be the ordered list of groups, `W` the ordered partition of their indexes into waves, and `R` the ordered input reads. Each index of `R` occurs once among the groups. Each index of `G` occurs once in `W`. The user can inspect both mappings. Each call to the sender uses the frozen original arguments for the group's indexes and the observed guards for those names. No result is consulted to form a subsequent request.

At any point the runner has started a prefix of waves. Starting a wave starts its members locally, then all must settle before another wave starts. Admission to the next wave requires all prior groups to be complete, no repeated receipt and a live signal. This bounds active SDK requests and read members **per invocation** by the advertised peaks. The proof assumes a sender which resolves only after the request terminates from the host's perspective. It says nothing about provider-side fan-out, ongoing work after a dropped connection, deadlines, overlapping plans or a different client.

A valid invocation removes the sole local entry before accessing any credential provider. A second invocation therefore fails even if the first has an unresolved refresh or proof. Weak references allow collection of abandoned previews. There is no server-side replay protection for a preview. Re-inspecting, preparing another local preview from the same report or calling a tool directly is possible. Require a fixed read grant limit and single-use product admission where a numeric ceiling must hold beyond this process.

A complete report requires one successful row per input after cross-group receipt checks. On a late cancellation with every row confirmed, the result remains complete. Otherwise cancellation takes precedence over stopped in the summary, and the group slots communicate what was actually observed. A refused group can already have incurred listing, quota or authorization work. Never use a local counter to reconstruct the remaining lifetime grant limit.
