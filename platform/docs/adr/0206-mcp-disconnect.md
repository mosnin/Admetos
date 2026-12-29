# 0206 Owner withdrawal of an OAuth authorization

29 December 2026 · Implemented and exercised locally. [User steps](../specs/mcp-permissions.md#disconnect-an-oauth-client) · [Protocol](../specs/mcp-gateway.md#oauth-disconnection) · [Rollout and rollback](../runbooks/mcp.md#oauth-disconnection-rollout) · [Evidence](../testing/mcp-evidence.md#oauth-disconnection)

An [OAuth task](0204-mcp-oauth-tickets.md) cannot be converted to an ordinary grant. Replacing it needs a new authorization. Initial [registration enrollment](0205-mcp-personal-tickets.md) can also require a sign-in-only grant. Accounts had a JSON endpoint for revocation. The member needs a way to inspect and end one connection, including when a registration has since become inactive.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1181 | Expose the control in Accounts under MCP permissions. | This gives the human a direct recovery path outside the host whose authorization is ending. No new agent tool is needed. |
| D1182 | List one verified member's OAuth consents in a chosen workspace, twelve at a time. | An administrator can configure registration policies without acquiring personal revocation authority over another member. |
| D1183 | Include previously bound inactive approvals. | A temporarily disabled registration can later resume. Withdrawing a dormant grant must remain possible. |
| D1184 | Use opaque consent positions and a separate confirmation screen. | Callback paths, client identifiers, committed inputs and tokens stay out of the form. Current origins and registration fingerprints help disambiguate names. |
| D1185 | Use script-free HTML, exact origin, a small form with unique fields and an initially unchecked confirmation. | The user can inspect a destructive action without sending selections to another service. |
| D1186 | Bind the five-minute review to its purpose, member, session, membership, workspace, registration and consent state. | A confirmation from another screen or a different registration cannot apply. Stale users must review again. |
| D1187 | Keep unrelated permission changes and token rotation outside the review identity. | A host must not extend its authority by continuously refreshing or spending while the owner withdraws it. |
| D1188 | Rebuild the review and repeat identity checks in the actual write. | A session or registration can change between the browser request and the write. A signed form alone is insufficient authority. |
| D1189 | Use an insert into a write-only view with one guarded trigger. | D1 executes the changes and mandatory event in the same statement. No pending action, secret or additional queue needs retention. |
| D1190 | Delete pending authorization codes linked to the consent, access-token rows and refresh generations for the exact workspace, member and client. | A rotated credential must stay unusable without disrupting another workspace. Deleting many generations consumes work proportional to the affected records. |
| D1191 | Delete the exact consent and enforce the existing foreign-key cascades. | Grant links, first approval and task uses leave together. The task receipt must be saved before confirming. |
| D1192 | Keep the editable client boundary and registration pins. | Reconnection with the same registration must still respect saved restrictions. The owner may have to adjust an old limit deliberately. |
| D1193 | Retain the provider's ownership checks for JSON withdrawal and route MCP deletion through the same transaction. | API clients keep their current workflow. They supply the consent id under a valid session. The extra HTML review applies to the browser flow. |
| D1194 | Replace process-wide pending revocation state with the request's adapter. | Parallel requests should never consume another request's audit context. Non-MCP deletion retains its separate event and refresh revocation behavior. |
| D1195 | Record a minimal MCP-specific withdrawal event and abort on incomplete writes. | An administrator can verify the action without a client URL, name, inputs, token or authorization id in the event. Consumers of the older generic event must update. |
| D1196 | Return a conflict for stale reviews and an uncertain result for storage errors. | Commit may have occurred before the caller lost the reply. Check saved state and audit first. Automatic retry can obscure a subsequent new authorization. |
| D1197 | Distinguish live workspace data from static protocol descriptions and outstanding product authority. | A previously signed JWT can still show fixed public controls. The next private directory or grant request must fail. Already delivered data cannot be recalled. |
| D1198 | Check commit isolation in SQL, script-free browsers and compiled gateway replicas. | The finite model establishes how the sampled state changes affect the write. Real regional consistency and remote host behavior need separate staging tests. |

## State transition

For a reviewed tuple of workspace, member, client and consent, the state changes from a live authorization to absence exactly once. An interrupted write leaves the original state. Two matching submissions can produce at most one successful deletion and one withdrawal event. Any later approval has a distinct consent identity. A signed review for the old identity cannot select it.

The guarantee covers an authorized Accounts write with its current triggers, foreign keys and single primary. It excludes restoration from backup, manual administrative edits, outside providers, host caches and already-issued product permits. Preserve the migration when rolling application code back. Treat revocation as irreversible and require a new explicit authorization.
