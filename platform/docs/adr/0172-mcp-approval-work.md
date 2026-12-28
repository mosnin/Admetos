# 0172 Transfer an identical OAuth read selection once

Branch decision, 28 December 2026. [First OAuth reads](0170-mcp-consent-reads.md) deliberately stores two rules. One preserves what the person accepted and one follows current settings. The common first sign-in starts with equal rules.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D656 | Keep both stored rows. In the [single statement](../../apps/accounts/src/mcp-boundaries.ts), compare the live client document with the original review in the materialized identity. | No read before or after this snapshot can change the comparison. Ordinary grants and keys skip this comparison. |
| D657 | Match only the verified client selector and a text value with binary equality. Emit integer 1 in the live document slot on a match. | SQL text, integer and NULL have distinct roles. Different serialization, a missing approval or a different selector cannot activate sharing. |
| D658 | Require a valid original approval, including the complete receipt digest, before interpreting any reference. Validate the live slot, revision, target set and count independently. | A malformed reference or a reference at a parent stops evaluation. A missing client row remains a distinct result. |
| D659 | Reuse the verified object only within the statement result, preserving the current revision for explanation. Intersect that object once when it is already the connection rule. | The intersection is idempotent. The live client still satisfies any explicit-selection requirement. A changed rule still intersects both. |
| D660 | Retain one-statement regression checks for unmodified and later edited policies. Exercise the first read and the full 64-read case across 12 apps and 32 teams. | A serialized result byte count detects duplicate data. Local timings include database preparation, parsing and verification and depend on host load. No benchmark controls admission. |
| D661 | Decode and check every selection before computing an OAuth callback fingerprint. Compute it when any verified layer contains client rules, including a policy allowing all clients. | Registration fingerprints serve the client-policy evaluator. Without such a policy they would be discarded. |
| D662 | Preserve the issuer checks on the client row, consent, grant, approved registration identity and revision, and proof of possession independently. | An absent client policy cannot relax a check on the credential. Administrative screens still compute the fingerprint for display and comparison. |
| D663 | Compare both versions on the same SQLite state with balanced placement of limited and ordinary grants. Report distributions and slower cases. | Process-to-process noise can hide small differences in database and callback work. |

## Why the intersection is unchanged

Write `R` for the approval verified against its original receipt, `C` for the live client document and `P` for the intersection of all other ceilings. When the predicate succeeds, both documents have the same bytes and the same schema. Approval validation excludes client management restrictions, fixed keys, selection requirements and graph access. Both versions are timed custom selections. They specify the same scopes, tool names, destination fingerprints and exclusive deadline. Thus `P ∩ R ∩ C = P ∩ C`. Evaluating `C` in the connection position preserves the parent requirement for an explicit choice. The caller still has to satisfy the original grant, current membership, role, installation, registration, time and product checks.

Binary equality is sufficient. It need not detect every semantically identical selection. After an edit that merely adds whitespace, both rules are decoded independently. After a save restoring the original bytes, the new live revision is still visible. No approval or interpreted authority survives into another lookup.

See [the regression test](../../apps/accounts/test/mcp-consent-load.test.ts) and [local measurements](../testing/mcp-evidence.md#oauth-approval-work).
