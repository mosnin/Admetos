# 0226 One inspection for a ticket plan

29 December 2026. Accepted for [private grouped grants](../runbooks/mcp.md#ticket-plan-rollout) and [trusted hosts](../../packages/sdk/README.md#check-a-whole-ticket-plan). This extends [version 3](0222-mcp-ticket-plans.md). Existing hosts can retain those checks unchanged.

With seven independent reads and a shared limit, a six-name check can report six and the remaining check can report one. The same answers occur with six tickets and with seven. The former cannot cover all seven calls. An agent adding the answers might spend six tickets before learning it cannot finish. A request for one fresh yes or no over the whole selection resolves this ambiguity without exposing the balance.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1515 | Add `ticketReads` to `admetos_search`, requiring a version 4 reply. | Keep one search entry point. A host has to check support on the active surface. |
| D1516 | Admit only seven to twelve distinct canonical product read names, with no other search options. | Smaller checks already have a ticket protocol. The upper bound is the fixed-input approval size. |
| D1517 | Retain version 3 for sets of up to six and for separately inspected per-tool lists. | Keep the earlier limit, response shape and behavior. A shared list over six still fails on that path. |
| D1518 | Require an enterprise deployment, delegated directory access, stricter group issuance and a limiter capable of charging both windows. | Wide checks carry a stronger execution requirement. Hide the field and refuse calls if unavailable. |
| D1519 | Charge two inspection units up front, even on a cache hit. | One HTTP request may still require two listing windows. Invalid widths cost one and fail before lookup. |
| D1520 | Select one dated subject state for all named apps and ticket positions. | A single Accounts authority read supplies the balance used in the decision. Refresh, listing grants and product replies may occur at other instants. |
| D1521 | Use private POST with a versioned strict body, a nonce, the access protocol, workspace and names. | Bind the reply to the exact selection. Keep names out of URLs and arguments out of discovery. The direct directory serves up to twelve targets only in this mode. |
| D1522 | Use the same grant filters and stable positions as the small budget check. | A removed name must never move another name onto an unused ticket. An invalid ledger fails the whole check. |
| D1523 | For a shared limit require remaining grants at least equal to the requested width. | The decision cannot be recovered from multiple capped pages. A single bit suffices for a given threshold. Repeated different questions can still reveal a range. |
| D1524 | For per-tool approvals require all original positions present and unused. | Preserve both the spent state and any [mandatory group](0223-mcp-issue-together.md). Mandatory groups have at most three names and cannot form a wide plan. |
| D1525 | Return the ticket mode and `fits`. Withhold counts, position numbers, individual spending and failure location. | A failed plan need not reveal how much remains or which authorized slot was spent. A credential with no ticket limit cannot satisfy this contract. |
| D1526 | Retain one slot per input and mark missing or oversized entries. | The gateway checks actual schemas. A gap prevents a positive decision. The host additionally checks the reviewed scopes and caller kind. |
| D1527 | Use the existing [read partitioner](../../packages/contracts/src/mcp-read-plan.ts) for both private listing windows. | Keep at most six requested names per window and minimize cold listings. A product can require two separate narrow grants. |
| D1528 | Share one discovery deadline and one received-byte counter across both windows. | No second time or byte budget. Admission under pressure can withhold a plan. |
| D1529 | Allow overlap only for disjoint private products with total width at most six. Drain every started window before returning. | Respect existing active product limits, with separate listing state and deterministic presentation order. |
| D1530 | Under combined private discovery, resolve an eligible cold pair in one [version 2 resolution](../../packages/contracts/src/mcp-resolution.ts). | One principal lookup and one signing-key lookup. Every allowed product receives a distinct audience-bound listing permit, with the existing per-product selection cap. |
| D1531 | Verify packing independently at the issuer using reachable subset sums. | A per-app cap alone admits sizes 3, 4, 5 which cannot fit intact into two six-name windows. The new version rejects this shape. The ordinary directory can still split a product. |
| D1532 | Bind every target to its configured destination and the entire request digest. | Keep the existing response size limits, dictionary checks, JWT verification and one release per grant. A version mismatch or changed selection fails without another transfer. |
| D1533 | Check for reusable metadata before signing for cold windows. | Cache hits must still take a fresh ticket decision. The partition hint can suppress an optimization. It cannot authorize a read. |
| D1534 | Require explicit host choice through `checkTicketPlan` or `prepareTicketPlan`. | No silent fallback, larger lookup or change to the prior helpers. Scripted callers should catch exceptions as well as inspect stopped replies. |
| D1535 | Bind the successful report to a trusted SDK connection. Require the entire set and a locally reviewed grouping. | A whole-list decision cannot become a library of individual permits. Input values, sources and destination review remain the host's responsibility. |
| D1536 | Carry `requireAllTickets` on every group and perform fresh policy, caller, input and redemption checks. | Every group has its own debit. An earlier success can survive a later failure. The decision grants no reservation or plan-wide rollback. |
| D1537 | Offer the whole-plan mode in the offline builder. Clear request text and block copying when a selected set falls outside the range. | A changed list must not leave a stale request or silently select a weaker check. No live account information enters the builder. |
| D1538 | Verify the finite ranges, ticket ledgers, service limits, competition, refresh and mixed deployments separately. | [Local evidence](../testing/mcp-evidence.md#one-ticket-decision) bounds these cases. No claim about production traffic or arbitrary databases follows. |

## Bounds and assumptions

Let `k` be the number of reads and `b` the shared balance. For any query width `i` through six the old observation is `min(b,i)`. For each `k` from seven through twelve, `b=k−1` and `b=k` give indistinguishable histories, even with repeated adaptive width choices at constant balance. Their correct decisions differ. One additional binary decision for that exact set distinguishes them. For named tickets with distinct fixed positions the corresponding test is whether the selected and spent sets are disjoint. Both conditions require the full current listing and a supported route. This argument concerns information available in passive budget replies only.

Let `s` be the total selection size and `aᵢ` the count for product `i`. Two disjoint listing windows exist exactly when a subset sums to a value between `s−6` and `6` inclusive. The complement then also fits. Starting at bit zero and OR-ing a copy shifted by each `aᵢ` preserves exactly the reachable sums after each product. With at most twelve names the integer has at most thirteen significant bits. One pass over at most six counts is enough. [The contract test](../../packages/contracts/test/mcp-ticket-plan.test.ts) independently enumerates ordered compositions, tries assigning whole products to either window and checks the gateway partitioner. More than six products always take the sequential directory path.

At most three reads can be dispatched per group. Twelve independent reads that admit four triples therefore require at least four group calls. With a mandatory fresh inspection, at least five host requests are necessary. The witness uses two waves of two parallel groups. It assumes sufficient permissions, private routes, eligible combinations, adequate time and bytes, one live connection and uninterrupted delivery. It excludes authentication, approval, client setup, retries and any record-dependent follow-up. The bound is a request count under these rules. It gives no latency guarantee.

## Rollback

Stop advertising the new mode to hosts before rolling back the issuer. Follow the [staged rollout](../runbooks/mcp.md#ticket-plan-rollout). Preserve ledgers and group requirements. Reconcile every started request before any new human review.
