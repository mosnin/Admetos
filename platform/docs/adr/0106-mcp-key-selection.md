# 0106 Individual selections at key creation

Branch decision, 27 December 2026. Extends [0080](0080-mcp-authority.md). Applies to access keys, including stdio and xAI clients that require a bearer.

A member may need to connect a new device to one folder service without changing any existing connection. Requiring all clients to have individual selections protects enrollment but also suspends every client still inheriting. Narrowing a new key after giving it to a service can leave a window of broader access. Accounts can remove this interval and leave other connections alone.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D141 | Default **Choose tools after creation** on the Accounts form and for an omitted selection field. Require a single explicit **Allow inheritance** to opt out. Keep the independent choice of key scopes. | Older forms begin closed. Inheritance is still available for managed clients whose access follows a higher-level rule. A one-day option supports a short pilot. |
| D142 | Store an immutable `requiresSelection` bit on the key record. For a selected key create the off boundary at revision 1 and its audit entry with the same insert. | There is no intermediate visible key with an inheriting rule. The UI displays the block immediately. A rejected permission audit rolls back the key. The separate credential audit keeps its existing delivery semantics. |
| D143 | Read the bit with the current membership and key at redemption and each subsequent grant. Include it in the [intersection](../../packages/contracts/src/mcp-access.ts). Only a custom rule on that exact key satisfies it. | A lost permission row cannot silently restore access. The key can authenticate but gains no product or graph access until selected. No extra read, JWT authority, token lifetime or positive authorization cache. |
| D144 | Recheck the owner, workspace, key state, membership version and immutable rule in the permission update. Do not offer inheritance on the page. Link directly from each live key using the owned record id only. | The bearer and its hash never enter a link or selection. Off and custom are the only modes for these keys. Returning to inheritance requires a different key. A workspace or personal requirement can still block an ordinary key. |
| D145 | Preserve existing keys during migration. Apply the schema before the issuer rollout and verify every issuer before handing out keys. | Existing keys follow their saved choices. This avoids an implicit fleet-wide suspension. An old issuer can still create an inheriting key. Revoke and replace existing keys to obtain the immutable requirement. |

## Rule

Let `W`, `T` and `P` indicate a required selection at the workspace, any applicable team and the person. Let `K` be the key bit. For any new product or graph grant the necessary condition is

```text
¬(W ∨ T ∨ P ∨ K) ∨ (connection.mode = custom)
```

The condition alone cannot grant anything. The client type must be admitted. The key and membership must still be current. No applicable level may be off or expired. The normal intersection still limits apps, scopes, tool names and graph reads. Empty product selection and explicit graph permission are independent choices. A call already issued can finish before an edit takes effect.

## Proof obligations and rollout

- The [finite check](../../packages/contracts/test/mcp-access.test.ts) crosses the four requirements, key admission, a blocking parent and graph eligibility with six connection states, including an absent row. It checks both product reach and graph eligibility over 768 cases.
- The [upgrade test](../../e2e/test/mcp-migrations.test.ts) starts with an old key. It verifies revision 1, audit ownership, rollback on a failed trigger, the immutable flag and cascade cleanup. The [issuer tests](../../apps/accounts/test/access-keys.test.ts) also delete the selection row, test already traded tokens, reject ambiguous fields and exercise graph-only grants.
- The [browser](../../e2e/test/mcp-permissions-browser.test.ts) follows a link from the one-time display into the editor, previews one Drive read, saves it and verifies its later loss under workspace policy. The bearer stays out of the address.
- Apply [0023](../../apps/accounts/migrations/0023_mcp_key_selection.sql) once after 0022. Keep the bit, triggers and permission rows during rollback. Pause minting and disable key use on all issuers if any reader cannot enforce the floor. Reconcile key inventory and audit history before reopening. Avoid a rollback to a release without permission enforcement. [Runbook](../runbooks/mcp.md).
