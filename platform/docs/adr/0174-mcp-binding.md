# 0174 Retain the public part of an installation binding

Branch decision, 28 December 2026. Extends [0115](0115-mcp-declarations.md). A custom selection pins a particular installation. Every issuer check with such a grant must recompute its fingerprint.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D684 | Keep the current binding byte format and SHA-256 implementation. Share the canonical [object encoder](../../packages/contracts/src/canonical-record.ts) with the general policy contract. | A byte change would invalidate reviewed installations. The single output loop also avoids extra filtered and mapped arrays. |
| D685 | Admit only the same public, fully matched and validated registrations as [the existing reader](../../apps/accounts/src/mcp-declarations.ts). | Always compare both live strings, including the complete installation pin. An unknown field, a partial pin or a byte difference takes the ordinary path. |
| D686 | Build one owned, recursively frozen copy of the validated effective JSON tree. | Nested aliases on an otherwise frozen array could invalidate a retained string. Copying and freezing in one walk adds first-use work. |
| D687 | Preserve declaration order for callers. Sort a separate vector by raw tool name only for the binding, lazily on first use. | Keep selection bits aligned to the original order. Every nested array still preserves its order in the digest. |
| D688 | Key the internal encoder by the identity of that owned array in a weak map. | Each immutable version can have one result while reachable. An eviction cannot keep a tenant reference alive. An in-flight user of a previous array can still finish with that snapshot. |
| D689 | Allow the optional encoding at most half of each row's existing comparison charge. Skip retention after an oversized encoding. | Keep the 32 product, 2,048 tool and 1 MiB source limits. Bound the added text at 512 KiB per issuer isolate. |
| D690 | Let callers supply only typed declarations and a numeric budget. Never substitute caller-supplied bytes in the canonical encoder. | An application has no channel to choose the fingerprint of an unrelated grant. The public helper assumes validated JSON and performs no authorization. |
| D691 | Always read and sort the applicable installation and agent scopes and re-encode the current ID, URI and protocol. Rehash the entire record each time. | Reuse stops before any installation or subject decision. A new role or team policy takes effect during normal live evaluation. |
| D692 | Exercise old and new encoders, complete installations, scope edits, oversized input, cross-tenant transitions, protocol edits, nested writes and eviction. | A successful timing run alone gives no evidence of compatibility or isolation. |
| D693 | Measure policy alone, warm evaluations, cold evaluations and first parses with no binding separately. Use both real registrations and 2,000 synthetic tools. | Keep cold work visible to tenants with infrequent use. Replaying a different mix can change the recommendation. |
| D694 | Enable for qualified public registrations. Keep a separate issuer switch in code for disabling binding preparation without losing the older declaration cache. | All four local workloads recovered their pooled added work on one warm evaluation. Operators with heavy churn should measure their own traffic. |

## Equivalence and bounds

Write `K` for the descriptor record with the same six fields as before. Let `C` be the canonical encoder and `T` the effective declarations, sorted by tool name only for the binding. The object encoder enumerates exactly the previous fields. Dropping an omitted value before or after sorting gives the same visible subsequence under the same total order on string keys. Each object member contributes its escaped name followed by its encoded value. For the `tools` member the only retained value is `C(T)`, constructed by this same encoder from the same owned array. Structural induction over the validated JSON tree gives the original byte stream for `K`, including the omission of an absent protocol. No statement about digest collision resistance is needed.

For comparison charge `qᵢ = 2 × (registration.length + declarations.length)` in UTF-16 code units charged at two bytes, each retained fragment costs at most `qᵢ / 2`. Hence the table's combined charged payload is at most `1.5 × Σ qᵢ ≤ 1.5 MiB`. This bound covers the three strings in resident entries. Runtime object overhead, active requests, transient copies and time to garbage collection are additional. A warm binding removes the repeated declaration sort and JSON construction. Text encoding and hashing still traverse the full record. Lookups and policy filters remain sensitive to the number of live tools.

## Rollback and verification

Use `declarationReader(undefined, false)` at [the directory](../../apps/accounts/src/mcp-directory.ts) to disable only the optional encoding. Use `declarationReader(0)` to disable both retained paths. Either choice preserves the same receipts, keys and approvals. See [finite checks](../../packages/contracts/test/mcp-binding.test.ts) and the [paired trial](../testing/mcp-evidence.md#repeated-installation-bindings).
