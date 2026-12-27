# 0130 Choose OAuth permissions and preserve withdrawals

Branch decision, 27 December 2026. Builds on [connection admission](0100-mcp-client-admission.md), the [permission editor](../specs/mcp-permissions.md) and [individual graph choices](0129-mcp-graph-permissions.md).

A host can request every supported scope when a user needs only one Drive lookup. Consent is the first decision a person sees. It should let them sign in with no product access, choose an exact subset, see the workspace and callback, and decline ongoing access. Removing a permission and later granting it again should never restore that permission on an older OAuth credential.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D257 | Accept only the signed single-resource public MCP request with S256 and a verified workspace member. Label the client as self-named. Offer one choice per requested scope. Keep `openid` when requested and leave new optional choices unchecked. | A person can distinguish connection, refresh, product reads, cross-app data and paid actions before linking. Some hosts request more than they can use with partial consent. |
| D258 | Treat **Allow selected** as replacement for this person, public client and workspace. Preselect only requested permissions previously granted. **Deny** leaves the prior grant unchanged. Keep all installation, tool, graph and runtime checks. | An omitted permission cannot survive a replacement. Other connections with this exact client identifier in the workspace may have to sign in again. |
| D259 | Verify a signed review on POST. At the provider's write, compare the session, actor, workspace, registration, consent identity and monotonically increasing review revision in one statement. | A stale tab cannot overwrite a later decision, including a change followed by a return to the old scopes. A conflict requires starting a fresh request. |
| D260 | Give each new authorization a random reference carried as `mcpGrant` only on public gateway access tokens. Bind code and refresh issuance to the same live consent. | A user can grant a new connection more permissions without restoring them on earlier credentials. This adds indexed state on the issuer and one join on an authenticated OAuth directory read or exchange. |
| D261 | On removal, close earlier authorizations to further issuance, intersect their remaining access and retire the exact grant's refresh rows, including rotations. Deleting the consent ends all references to it. | An old code or refresh family cannot return after reapproval. Unrelated clients, users and workspaces keep their grants. A reduction writes work proportional to this consent's retained credentials. |
| D262 | Audit grants and changed scope sets in the same database statement. Store only optional scope count and the graph and refresh switches in the audit detail. Require a bounded cleanup and a compatibility check on every provider upgrade. | Audit failure aborts the grant and its associated changes. Aggregate records avoid collecting credentials, client URLs or a person's selections in logs. The OAuth grant table is sensitive and needs the same controls as the issuer database. |

## What the person reviews

[Accounts](../../apps/accounts/src/mcp-consent.ts) verifies the provider's signed request and expiry. The review signature uses a separate message format and covers the user, session, workspace id, slug and display name, signed request, registration pin, client name, previous consent id, revision and scope set. It is valid only with a matching authenticated session and same-origin POST. Duplicate fields and unknown choices fail. New scopes are never inferred from an empty selection.

The provider verifies the request again and handles login freshness, decline, code issuance, S256, client authentication and refresh rotation. One before-hook wraps only `oauthConsent` creation and update for a reviewed MCP acceptance. It checks the provider's exact selection and resource. The guarded insert requires absence. The guarded update requires the same id and revision. Both check the current registration and membership. Ordinary app sign-in, access keys, specialists and service grants do not enter this hook. No receipt or bearer authorizes management operations.

## Authorization lifetime

[Migration 0026](../../apps/accounts/migrations/0026_mcp_consent.sql) links the provider's stored code hash to a separate random 128-bit id, the consent's internal id and an expiry in Unix seconds. The authorization code itself, refresh secret, session, callback and client name are absent. Better Auth 1.7.29 stores the hash as `verification.identifier` on a code and `authorizationCodeId` on its refresh family. The link survives consumption of the one-time code. The normal provider checks still run. The claims hook uses the stored hash of the presented code or refresh token for an exact lookup before signing. The JWT's reference alone is useless without a valid signature, issuer, type, audience, expiration, matching principal and live consent.

An open row has a null ceiling. A pure extension leaves it unchanged. Removing any permission closes the row using an explicit intersection of the previous ceiling (or the prior consent) and the new scopes. Once closed, the row cannot authorize a fresh access token or a late refresh insert. The issuer removes the old refresh rows in that same statement. Marking a row revoked alone would let a subsequent presentation of that retired row trigger the provider's wider refresh reuse response, potentially affecting another workspace. Reuse detection for active families is unchanged.

Let `S` be the signed access-token scopes issued at time `i`. Let `C_j` be each subsequent consent state for that same person, client and workspace. Before applying any other limit, the intended surviving set at step `t` is

```text
S ∩ C_i ∩ C_(i+1) ∩ … ∩ C_t
```

At issuance `S` is contained in `C_i`. A pure extension cannot remove a surviving element or add an unsigned one. At a removal, intersecting the prior ceiling with the new state removes exactly the discontinued elements and never introduces a new one. The live lookup intersects the signed scopes, current scopes and stored ceiling. This gives the recurrence by induction. A missing, expired, ambiguous or mismatched bound grant fails. Consent deletion cascades and a new consent has a new identity. A shorter-lived product or graph grant already accepted can finish. No credential policy recalls a response already delivered.

This property is about OAuth scope withdrawal. A reversible tool restriction, team limit, administrative block or scheduled end is evaluated independently at the next lookup. Removing one of those limits can restore an otherwise valid permission. Use consent revocation as well when an existing OAuth connection must end.

## Deployment and retention

Keep the code expiry at 300 seconds and gateway access lifetime at most 900 seconds. The grant starts with the code expiry plus 960 seconds. Rotation extends retention through the latest refresh expiry plus that margin. Reduction clips the row to at most another 960 seconds and credential checks still enforce each original expiry. Each code insertion can reclaim two expired rows. The scheduled sweep also deletes up to the Accounts retention batch through an expiry index. Revoking the consent removes its rows immediately.

Legacy consent rows may carry older codes and credentials without a grant id. Only those rows accept that format. A first reduction ends this compatibility exception and can disconnect legacy sessions entirely. New consents require bound credentials. Drain old readers and writers together. Never serve traffic with an older reader that ignores the ceiling after deployment. See [the release drill](../runbooks/mcp.md#oauth-consent-rollout).

## Evidence

- [Consent suite](../../apps/accounts/test/mcp-consent.test.ts) covers a signed authorization and refresh, live discovery, scope reduction and restoration, complete revocation and reconnect, retirement of pending codes, simultaneous tabs, a change and return during the provider call, audit rollback, both commit orders and bounded cleanup.
- [History checks](../testing/mcp-evidence.md#oauth-consent-histories) compare live issuer lookups and SQL transitions with a finite reference model. The histories are exhaustive for the stated domain only.
- [Script-free browser test](../../e2e/test/mcp-permissions-browser.test.ts), [Workers client](../../e2e/workerd/oauth.ts) and [migration suite](../../e2e/test/mcp-migrations.test.ts) exercise distinct layers. Each actual host and issuer environment still needs the [staging drills](../runbooks/mcp.md#staging-drills).
