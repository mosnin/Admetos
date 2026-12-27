# 0133 Compare every field on a repeated key use

Branch decision, 27 December 2026. Extends [key activity](0108-mcp-key-activity.md) and [identity checks](0089-mcp-identities.md). See [the key procedure](../runbooks/mcp.md#access-key-rollout).

Every use of an MCP access key goes through Accounts. A fresh redemption reads the key and membership, validates the claims, conditionally logs that exact use and signs a new short-lived token. When the same key returns seconds later, the earlier values can be proposed as parameters for the conditional write. A live primary-database match is still necessary.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D278 | Reuse the exact identity projection from the ordinary read inside the conditional audit insert. Materialize up to two candidate rows and require exactly one. Match the live key, member, verification status, version, role, workspace, current teams and scope data. | One snapshot establishes all fields that can enter the token. A changed name or harmless team ordering difference can force a new read. |
| D279 | In Accounts `compare` mode retain up to 64 frozen sets of comparison parameters for at most 15 seconds of eligibility. Use a numeric index from a prefix. Always supply the complete freshly derived key digest to the database. | Prefix collisions affect work only. This is private membership metadata in the issuer. Operators can select `read` to retain no comparison state. |
| D280 | Use the same validator and expiry rounding on both paths. After a failed match, read the current row and validate again. Fall back after a write only on an explicit zero-row result. | A missing acknowledgement can mean the audit committed. An uncertain write fails the redemption. A stale comparison followed by success costs one additional statement. |
| D281 | Recheck connection limits at discovery and exchange. Issue a new token with a unique ID for each successful trade. Preserve revocation, conditional audit and monotone last-use updates. | The optimization saves no policy lookup, signature, approval or product check. It cannot make an old token current. |
| D282 | Compare results and audit events across 1,024 histories. Measure both stable and changing records on two compiled issuer instances sharing a local database. | The expected statement saving depends on repeat frequency and data stability. Treat timings as local evidence and validate the intended traffic mix. |

## Why a match is sufficient

Fix a presented key and the database snapshot of the insert. The current key hash identifies at most one key by the unique index. The join can yield multiple memberships. Reading at most two rows and accepting only one excludes ambiguity. Verified status must be true, revocation null, the expiration future and the live membership version identical to the key version. The primary database compares the key ID, user, workspace, version, scopes, selection flag, expiry, role, slug, name and team JSON to the candidate. The issuer revalidates the candidate and derives a new lifetime at the current time. A prefix alone is never evidence for any claim.

If every comparison succeeds, a fresh read at the same snapshot supplies the same inputs to the validator. The same insert writes one audit event. If any field differs the insert writes nothing, so an independent read can proceed. Both paths can still lose a signing response after commit. Audit entries count redemptions, never completed product actions.

For `N` successful trades using this schema, the measured ordinary path costs `4N` SQL statements. Let `H` count successful prior matches and `M` count unsuccessful comparison writes followed by a successful ordinary trade. The measured cost is `4N − H + M`. A cold entry changes neither term. The count decreases when `H > M`. This concerns statement count, excluding refused trades. A conditional write can cost more than a read. No latency guarantee follows.

## Checks

- [Conditional key use](../../apps/accounts/src/access-keys.ts), [bounded table](../../apps/accounts/src/mcp-key-recheck.ts) and [live SQL](../../apps/accounts/src/mcp-identity.ts)
- [Field, expiry and uncertainty tests](../../apps/accounts/test/access-keys.test.ts) and [history comparison](../../apps/accounts/test/mcp-key-recheck.test.ts)
- [Paired issuer workload](../../e2e/test/mcp-key-load.test.ts) and [evidence](../testing/mcp-evidence.md#key-comparison)
