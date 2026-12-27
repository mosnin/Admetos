# 0145 Skip impossible field comparisons while preserving the entire order

Branch decision, 27 December 2026. Applies to the in-process [catalog scorer](../../apps/mcp/src/search.ts). See the [comparisons, trial data and controls](../testing/mcp-evidence.md#field-comparisons-in-search).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D348 | Keep the product definitions that the gateway has already authorized as the only input. Cache only the normalized fields of an immutable definition, with the app identity and label checked again. | A large catalog should not require a second copy of permissions, query history, a model call or another invalidation protocol. The caller still pays for authorization and a linear visit to every visible row. |
| D349 | Store two 32-bit masks per field, one for initials and one for short prefixes. Check both before a literal scan. Test the application and argument fields independently. | The old combined initial test let an initial anywhere in the row trigger two unrelated scans. Extra integer work on a miss and fresh index construction buys fewer string comparisons. |
| D350 | Require a full string check for a positive result. Apply the existing synonym fallback independently when all four literal scores are zero. Leave the tokenizer, stemmer, tie break, anchor and heap unchanged. | False positives in a mask can increase work. A collision cannot add a score, drop a synonym, change a cursor or expand a grant. |
| D351 | Compare eligible alternatives by worst relative loss against the best measured candidate per case. Keep an explicit regression ceiling against the starting implementation. Include fresh definitions. | A fast average can conceal losses on expensive queries. This is a finite comparison with noisy timings and no distribution assumed for future traffic. |
| D352 | Reopen the choice after counting probes on long descriptions and add separate 10,000-tool corpora. Select `dualFields` from the expanded trial. Remove the redundant document-wide check. | The first choice reduced the total on the built-in fixture yet increased description scans on a synthetic workload. The second check can only reduce the set reaching a literal comparison. Fresh index construction is still a cost. |
| D353 | Check scores against a literal oracle, verify every page, and replay the decision from the recorded medians in CI. Keep independent cold and warm timing runs outside CI. | Deterministic tests catch semantic drift. Scheduler noise, object identity, V8 optimization and garbage collection can dominate individual timings, including identical implementations. |

## Why a negative is exact

For a nonempty normalized token `w` let `a,b,c` be its first three UTF-16 code units as available. Take bit positions modulo 32. Set the initial bit at `a`. For lengths one and two also set the second mask at `a`. Otherwise use `(31a XOR 7b XOR c) mod 32`. The two masks of a field are the unions of the corresponding bits across all tokens in the field. These masks carry no security property.

Equal words share both bits. Prefix matching is eligible only when the query word has length at least three. Any matching longer word then shares the same first three code units. Either missing bit therefore proves that the field contributes zero literal points. Bits can come from two different words or collide. The positive path always verifies equality or the original prefix predicate. The app and argument fields allow equality only. Empty normalized queries and browsing keep their previous treatment.

A field that passes both tests necessarily passed the original initial check, including when that check used the union of all four fields. It also passes the single prefix test. Thus the number of literal membership probes never exceeds either implementation for **any** input with these tokenization and matching rules. This bound is on probes, not elapsed time. Term scores, addition order, match count, coverage adjustment, sort order and page selection are unchanged. Changes to prefix length, fuzzy matching or normalization require revisiting the proof and the oracle.

No vector service or probabilistic ranking is involved. Saturated masks reduce the benefit to zero. The worst case still visits every authorized tool, compares each query term to the field tokens and performs at most logarithmic heap work per candidate with `1 ≤ k ≤ 25`. The selection heap is bounded by `k`. Index storage and the current authorized definitions are separate costs.
