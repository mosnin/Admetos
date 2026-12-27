# 0100 Workspace client admission

Branch decision, 27 December 2026. Extends [0080](0080-mcp-authority.md), [0088](0088-mcp-connections.md) and [0089](0089-mcp-identities.md).

A product selection answers which tools a subject can use. A workspace may also need to limit the software that can exercise those permissions. A public OAuth client chooses its own display name. The same software may register many times. The issuer must decide using the actual registration on the current request.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D112 | Add optional client rules to the strict workspace boundary. Expose a separate administrator page, with an explicit preview. | A new workspace can opt into reviewed registrations. Existing workspaces retain their current grants. Tool and client edits share one revision and one size limit. |
| D113 | Approve a specific public OAuth registration id and fingerprint together. Include the issuer row, exact client id, discovery source, callback strings and registration revision. | Another client cannot qualify by copying a display name, callback or one of the reviewed fields. A new dynamic registration needs another review. |
| D114 | Increment the registration revision when identity or callback configuration changes. | Restoring old callback text must not revive a prior review. Even a serialization or ordering change can require reapproval. Display name changes do not affect authority. |
| D115 | Keep separate switches for access keys, the specialists client and agent principals. | A key has no trustworthy originating client identity. The dock has additional live session checks. Workspace agents have their own principals. |
| D116 | Resolve the client class from live Accounts data. Apply the rules to product discovery, exchanges, graph and status authorization. | A host cannot attest its own class in a request field or header. Decisions require the live issuer. Registration, consent and revocation still have separate lifecycles. |
| D117 | Keep review records and active registrations accessible separately. Log policy counts and switches with the same write. | Admins can remove an old review after all consents disappear. The review UI omits member identities and raw callback paths. An audit event cannot recreate the old list. |

## Enrollment and review

Use the [member and admin guide](../specs/mcp-permissions.md#review-which-clients-can-connect). Administrators can stage reviews before enforcement. A workspace with **Reviewed registrations only** and an empty list starts closed for OAuth product and graph access. A compatible client can still register, authenticate and ask for consent. Its own user's connection becomes available for review. A person's consent does not grant admin approval and an admin's approval cannot supply missing consent. An approved registration applies to all members in that workspace who use that same client.

[Migration 0022](../../apps/accounts/migrations/0022_mcp_clients.sql) adds the revision to the stored OAuth client row. The trigger increments it on changes to client id, discovery id, redirect URIs, disabled flag, application type, token endpoint authentication method, grant types, response types, PKCE setting, consent bypass or software id. A multi-field update advances once. The issuer assigns new registrations separate database ids. Retain that invariant when importing clients. Treat restoration of the database to an older revision as restoration of old authority. Keep access suspended until all revocations and reviews are reconciled.

The [fingerprint](../../apps/accounts/src/mcp-registration.ts) is SHA-256 of canonical JSON over `["admetos.mcp.client/v1", rowId, clientId, discoveryId, revision, sortedCallbacks]`. Store the row id and digest together. Compare both to one saved entry. Do not compare id membership and digest membership separately. A hash is a comparison of records. It makes no assertion about a vendor or a device. Control over an OAuth client, native callback ownership, delivery of an authorization response and trust in the AI host need independent verification.

## Decision

The issuer selects one class. A key comes from the live credential lookup. A specialist uses the reserved first-party dock, the dedicated scope and current session. An agent has a current, active agent principal. An ordinary OAuth user has a current eligible client, MCP audience and consent. If the workspace has client rules and no class can be resolved, the result is closed.

```text
oauthAllowed = (oauthMode = all) ∨ ∃ review ∈ approved.
               review.id = live.id ∧ review.binding = live.binding
channel = case OAuth → oauthAllowed, key → keys, specialist → specialists,
               agent → agents, unresolved → false
access = (no client rules ∨ channel) ∧ individualSelectionReady
         ∧ activeTimeWindow ∧ otherApplicablePermissions
```

[Evaluation](../../packages/contracts/src/mcp-access.ts) receives the verified class from [subject resolution](../../apps/accounts/src/mcp.ts). [Current identity](../../apps/accounts/src/mcp-identity.ts) projects the registration in the same query as membership and consent. No extra database statement is needed for standard OAuth authorization. A restricted OAuth request compares at most 256 pairs. The gateway receives the filtered catalog and the normal per-action grant. Legacy unbound paths are closed for a managed workspace. Issued permits can still finish. This decision cannot control another transport with a separately issued product credential or recall data from a host.

## Change process and limitations

[Administration](../../apps/accounts/src/mcp-clients.ts) pages consenting clients by client id with opaque row positions, and reviews by the saved ids. Twelve rows are displayed per page. A second tab or a tool edit invalidates the revision. An approval must match a current reviewable registration on the selected page. Submission re-derives the change and compares the preview digest. The digest does not authenticate the user. Session verification, exact Origin and a membership and revision check on the write provide that authority. A concurrent change of callback after the final read can leave a saved review inactive. The next grant always checks the current registration.

Apply 0022 before updating the issuer. Deploy the schema and all readers before enabling the feature. Older strict readers reject unknown client fields. Never remove the field to work around a rollout problem. A first-time deployment should consider **Reviewed registrations only**, no access keys, no specialists and no agents until each is needed. That profile can interrupt current connections.

See [issuer tests](../../apps/accounts/test/mcp.test.ts), [registration and audit tests](../../apps/accounts/test/mcp-clients.test.ts), [specialist tests](../../apps/accounts/test/agent-layer-gateway.test.ts), [browser workflow](../../e2e/test/mcp-permissions-browser.test.ts) and [independent checks](../testing/mcp-evidence.md#independent-client-admission-check).
