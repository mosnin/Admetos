# 0203 Reserve one ticket per selected tool on a personal key

29 December 2026. Applies to [fixed read keys](../specs/mcp-permissions.md#one-ticket-per-selected-tool), [issuance](../../apps/accounts/src/mcp-key-spend.ts) and [redemption](../specs/mcp-product-guide.md#single-use-reads).

A person needs a host to list a folder and inspect one specific file. A lifetime allowance of two would let repeated list requests use both grants. The new option gives one grant to each reviewed tool. The owner can still choose a shared allowance or leave a key uncapped where allowed.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1118 | Offer an unchecked **One ticket per selected tool** option in Accounts. | No existing key changes behavior. The user makes a separate choice at issuance. |
| D1119 | Require an exact argument object for every selected tool, including empty objects. | A host cannot choose a different target first. The initial bound is 12 tools and 8 KiB of inputs. |
| D1120 | Reject a simultaneous shared count. Derive the lifetime count from the selected names. | Avoid ambiguity over which request receives the last grant. |
| D1121 | Commit the allocation, count, exact read list, input fingerprints and expiry in the same immutable revision. | Changing the choice requires a new review and key. Prior commitments retain their original interpretation. |
| D1122 | Treat changing separate tickets into a shared allowance greater than one as a possible expansion. | A repeated read may now be possible even with an unchanged total. Equal practical effects at width one still leave distinct receipts. |
| D1123 | Store the mask in a nullable integer on the existing key. | Null preserves old semantics. Zero is a fresh set of independent tickets. No per-tool table or cleanup job is needed. |
| D1124 | Assign bit zero to the first full federated tool name in ascending contract order. | Stable across form, app, group and SQL result order. Human displays and audit positions start at one. |
| D1125 | Keep the total used and advance it in the same update as one additional bit. | Existing limits, reporting and exhaustion checks can keep their count. Storage checks reject resets, bit swaps, multiple additions and legacy pooled writes. |
| D1126 | Reject replacement of a fixed key through any declared unique identifier. | Protects against unintentional conflict replacement. Adds indexed reads at issuance. Direct database administration is a trusted capability. |
| D1127 | Bind the traded key subject to the stored allocation, usage mode and input table. | An inconsistent or incomplete subject cannot silently switch to a pooled grant. |
| D1128 | Share input-slot selection and installation checks with one-time agent runs. | The product sees one single-use credential format. Personal keys and Govern runs retain separate ownership, expiry and storage. |
| D1129 | Check membership, permission revisions, installation, registration, key and deadline again in the debit statement. | A stale authorization can lose the entire reservation. These comparisons add work at issuance. Product authorization is still live at delivery. |
| D1130 | Deduplicate eligible slots by first eligible request position. Join returned audit IDs and slots back to positions. | Repeats and previously spent tickets can leave holes. SQL row order cannot redirect a ticket. |
| D1131 | Insert the successful exchange audit record with the debit before signing. | Either the statement commits all eligible debits and records or it rolls back. After commit a failed signature, partial delivery or timeout can still spend tickets. |
| D1132 | Keep the primary count, slot, reference and tool in protected records. Exclude private inputs and their proof table. | Allows reconciliation without reproducing the read. The chronological grant number and tool position answer different questions. |
| D1133 | Show owners the issued slots and include their positions in a private export. | Receipt bytes remain stable. UI and export snapshots can become stale. |
| D1134 | Require an explicit per-tool expectation in the browser, CLI and API for exact verification. | A matching numeric count alone should never certify a different allocation. |
| D1135 | Require durable product claims and reject retries on missing responses. | The issuer limits credentials. The product protects handler entry. Neither can guarantee successful delivery. |
| D1136 | Exercise every supported local transition in CI, then test groups, competing replicas and stale state separately. | Exhaustive finite cases have a precise boundary. Remote storage behavior, clocks and service failure require independent rehearsals. |

## Invariant and cost

Let `n` be the number of unique approved names. Let `S` be the set of positions already issued and `C` the set of independently eligible request positions mapped to their reviewed names. When all live checks hold, the newly issued names are `C ∖ S`. For each, choose the first eligible occurrence. Commit `S′ = S ∪ C` and increase the used count by `|C ∖ S|`. A failed statement leaves both unchanged. A prior issue cannot authorize a repeated delivery of the same product credential because the independent product claim also checks that credential once.

The [migration](../../apps/accounts/migrations/0038_mcp_key_slots.sql) initializes an empty set and a zero count. The storage guards require containment of the previous mask, a positive power-of-two difference, in-range bits and one counter increment for each transition. By induction the count equals the number of set bits and each bit can change once. An uninterrupted primary serializes concurrent statements. A database restore, split writer, untrusted direct write or discarded product claim falls outside this model. Follow the [release drill](../runbooks/mcp.md#per-tool-key-rollout).

A self-contained membership state needs at least `n` bits. Any two different subsets disagree on some next read. For 12 names that gives 4,096 distinguishable states. With the existing count as side information a code could use just 10 further bits because at most `C(12,6) = 924` subsets share a count. We prefer 12 directly addressable bits in one SQLite integer. That avoids combination ranking and permits a single bit test. The state is constant in the supported range. Finding the proof and comparing the live policies still take time proportional to the selection and its applicable rules. The bound says nothing about network or database latency.

[Verification and scope](../testing/mcp-evidence.md#per-tool-key-tickets) · [Gateway contract](../specs/mcp-gateway.md) · [Earlier pooled allowance](0167-mcp-read-grants.md) · [Govern runs](0198-mcp-agent-spend.md)
