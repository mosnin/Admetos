# 0108 Commit the access key use and its display time together

Branch decision, 27 December 2026. Extends [0059](0059-mcp-access-keys.md), [0089](0089-mcp-identities.md) and [0106](0106-mcp-key-selection.md).

A key-only client goes through redemption on every request. Earlier code updated the key timestamp and then appended an audit record. A storage failure between these writes left the displayed time without its evidence. A delayed request could also move the timestamp backwards.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D150 | Keep the live read and append one successful redemption record conditionally on the primary database. Require the same key, digest, subject, workspace, scope list, selection requirement, expiry, membership version, role and verified account. | A change between the two statements refuses the redemption. This adds indexed comparisons at commit and saves one database round trip. |
| D151 | Use an after-insert trigger to advance the matching key's `lastUsedAt` monotonically. Update only for an audited successful use, matching actor, user, organization and key id. Leave the audit row immutable. | A single transaction includes both writes. The display time never grants access. The trigger runs a cheap action check on other audit inserts. The rollout must include the trigger. |
| D152 | Log one record per committed use even if another use has the same timestamp. Keep the previous audit schema. Never include the bearer or digest. | Taking a maximum is safe for a display value. Counting uses requires the individual records. A committed use means Accounts admitted the trade. Subsequent signing, delivery or product execution can still fail. |
| D153 | Test controlled arrival rates on the actual local Worker stack. Count driver drops, service failures, audit rows and the last display timestamp for every key. | Distinguish pressure on the driver and local runtime from errors in a dispatched request. Aggregate throughput alone could conceal missed arrivals, a stale credential or a reply from another tenant. |

## Invariants

For a key with prior display time `L` and a successfully appended record at `t`, the new value is `max(L, t)`, treating a null prior time as unset. By induction over committed insertions this is the maximum recorded time since upgrade and the pre-upgrade value. The update runs once in the insertion transaction. A rollback changes neither table. Separate redemptions with equal times retain separate audit ids. Audit retention can subsequently delete old records under the existing rules.

[Accounts](../../apps/accounts/src/mcp-identity.ts) uses the checked state only for this redemption. Each later lookup and exchange still resolves identity and permissions anew. A revocation ordered after this commit cannot retract a request already admitted. The bit on a key and the user interface are separate from the timestamp and the success record.

## Deployment and evidence

Apply [0024](../../apps/accounts/migrations/0024_mcp_key_activity.sql) once after 0023. Keep the trigger across rollback. A pre-upgrade writer still uses its original two-step update, so drain it before relying on monotonicity. Do not drop or recreate the append-only audit table.

[Issuer tests](../../apps/accounts/test/access-keys.test.ts) exercise equal and out-of-order times, changes during admission and an abort in each write. [Prepared statement counts](../testing/mcp-evidence.md#identity-and-issuer-work) verify the hot path. The [workload](../../e2e/test/mcp-load.test.ts) uses an isolated synthetic issuer and never accepts a supplied credential, live endpoint or arbitrary load.
