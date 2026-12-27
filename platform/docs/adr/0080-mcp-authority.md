# 0080 Who can use a workspace tool

Implemented on 2026-12-26. Complements ADRs 0010, 0011, 0025, 0026, 0040, 0058, 0059 and 0075. The [operator guide](../runbooks/mcp.md) covers deployment and [the user guide](../specs/mcp-permissions.md) covers controls.

## Context

A single OAuth grant can span many products. A user may want a desktop assistant to read files, a coding assistant to change one set of records, and an automation to do neither. Product metadata, the model's prompt and an OAuth scope alone cannot express or enforce that difference. The same control must apply to a guessed name, a cached listing, a later exchange, a pending approval and a replay.

## Browser form boundary

Consent and permission forms must work without JavaScript. Accounts keeps the exact issuer Origin check on each POST. A local Chromium run found that `Referrer-Policy: no-referrer` on the form page produced `Origin: null` for a normal submission. Returning `same-origin` on pages with POST forms preserves exact Origin and withholds cross-origin referrers. Explicit `no-referrer` on static assets keeps the page URL off those requests. Keep same-origin application logs free of query data. An opaque or missing Origin still fails. See the [browser check](../testing/mcp.md#browser-verification).

## Decisions

| ID | Decision | Why |
| --- | --- | --- |
| D11 | Verify a signed access token with the exact Accounts issuer, type and gateway audience. Accounts rechecks ES256 at catalog and exchange. Accept access keys only via an Accounts exchange. | A product never receives the caller's gateway credential. A machine credential cannot impersonate a member. |
| D12 | Re-resolve the principal, installation and permissions at both directory read and RFC 8693 exchange. | Revocation and narrowing can take effect before the original gateway token expires. A live database is required. |
| D13 | Bind an installation to the reviewed destination, protocol and agent ceiling. Intersect reviewed and current tool declarations. | Re-registration cannot silently move credentials, add agent scopes, grant new tools or relax an effect. A pre-migration installation requires deliberate review. |
| D14 | Apply independent, versioned restrictions in Accounts and support mandatory per-connection selections. | A person can narrow their own connection. An admin can narrow the workspace, a team or one agent. Requiring individual selection closes the gap between consent and the first connection edit. Existing clients that inherit can lose access. No MCP tool can change those controls. |
| D15 | A custom selection names a digest of each product plus an exact scope and tool set. | Product changes can require review even if unrelated to the selected tool. A changed product loses access until the saved choice matches again. |
| D16 | Keep graph access an independent bit at every custom level. | Events has a workspace-wide read audience. Selecting one product does not create a row filter at Events. Leave graph off for isolated product clients. |
| D17 | Use separate discovery and action permits in an Accounts-signed product JWT. | The destination, product audience, action and request travel together. The gateway remains trusted to run policy and construct the request. |
| D18 | Verify the permit inside each service after signature checks, then check the product ACL. | A gateway grant never proves access to a particular record. An independent product login remains governed by that product's controls. |
| D19 | Record permission changes atomically and protect the editor against stale writes. | One SQL statement checks role, membership and revision. A trigger writes the audit entry. A failed audit rolls back the change. |
| D20 | Preserve source labels, withhold unrecordable untrusted answers and exclude credential-issuing tools from persistence paths. | App output is data. A tool that returns a credential requires a specially reviewed declaration. Hosts can decline such results before dispatch. |

### Browser trust and proposed permissions

The enterprise gateway admits a browser only when its canonical HTTPS origin is present in `MCP_BROWSER_ORIGINS`. The shipped list is empty. Server-side requests still require bearer checks. Preflight and CORS responses never enable cookies. This tightens ADR 0058 for this profile. OAuth redirect admission, direct browser access to the gateway and access to the Accounts management forms are separate decisions.

The optional preview in Accounts reuses `mcpAccess` on the visible catalog and live parent limits. It shows what the target could allow before and after the proposed change. It lists removals from saved pages without guessing their current tool state. It does not consult external products or create a permission record. Saving always revalidates the selections and revision.

## Permission algebra

Let `R` be the registered product scopes, `I` the installed scopes and `P` the live principal ceiling. Let `A` be the intersection of reviewed and current agent scopes for an agent, or the universe of scopes for a person. Let `Bᵢ` be the applicable boundary's scopes for this exact product binding.

```text
ready = ¬(workspace_requires ∨ any_team_requires ∨ personal_requires) ∨ connection_mode = custom
S = R ∩ I ∩ P ∩ A ∩ B₁ ∩ … ∩ Bₙ ∩ MCP_SCOPES
T = reviewed_names ∩ current_names ∩ selected_names₁ ∩ … ∩ selected_namesₙ
eligible(t) = ready ∧ S ≠ ∅ ∧ t ∈ T ∧ principal_kind ∈ permitted_kinds(t)
              ∧ required_scopes(t) ⊆ S
graph = ready ∧ events:read ∈ P ∧ all_applicable_levels_allow_graph
```

A person is subject to workspace ∩ all applicable [teams](0090-mcp-teams.md) ∩ person ∩ (OAuth client **or** key). An agent is subject to workspace ∩ agent and its own principal ceiling. Client selectors contain the authenticated user and the exact OAuth client id, including URL-based ids. Two keys with the same client id have different selectors. A machine role cannot enter either chain.

The optional `requireSelection: true` bit belongs only to a workspace, team or person ceiling. For agents, substitute `false` for both `any_team_requires` and `personal_requires` and use the agent's saved mode. Only the verified client, key or agent row can satisfy the requirement. A missing row counts as `inherit`. Higher ceilings never satisfy their own requirement. The [editor](../../apps/accounts/src/mcp-permissions.ts) projects available choices even while an individual connection is blocked. Authority always uses the original requirements in [resolveLimits](../../apps/accounts/src/mcp-boundaries.ts). A malformed entry fails closed. The strict schema rejects unknown flags in old readers.

`inherit` contributes the universe to the intersection after the individual requirement is satisfied. `off` contributes the empty set and denies graph access. A missing product, mismatched SHA-256 binding or empty selection at any custom level contributes the empty set. Intersection is associative, commutative and idempotent. Replacing one factor with a subset cannot add permission. A corrupt row aborts authorization. A missing row inherits for compatibility. An explicit admin choice to return to inherit can widen access up to the existing ceilings.

For a typed declaration the set of required scopes is the union of pinned and current requirements. Permitted principal kinds are the intersection. Missing or withdrawn declarations cannot become enterprise tools. The first-party inventory requires explicit access. A legacy declaration without access depends on its live scope metadata and product ACL. Migrate it before enabling the enterprise route. The stronger result includes availability, active principal, product route, policy, approval, operation and object checks that can each refuse an otherwise eligible tool.

## Live grant and request binding

1. The gateway verifies the bearer, workspace address and limits. Accounts checks current verified user, role, slug, applicable membership version, current OAuth consent and client status, or a live access key. The specialist dock path retains its live session and single-scope checks. An agent requires an active principal and the installed agent authority.
2. Accounts resolves active registrations and returns only the current effective entries. Enterprise gateway configuration must also map the exact app id and HTTPS URL. The presentation schema and annotations do not grant authority.
3. The gateway validates controls, handles input labels and asks Govern. Approval and undo cannot skip this path. In enterprise mode no positive policy cache supplies a decision.
4. The confidential gateway sends `admetos_mcp` with RFC 8693 exchange. Accounts re-evaluates the directory. It checks the destination and authority digests, purpose, tool and installed effect. For typed tools it narrows the issued scopes to the union needed for discovery or the exact call. The access token expires at the earlier of subject expiry or 300 s for discovery and 60 s for an action.
5. The product verifies issuer, signature, type, audience, times and request. Call proof covers the canonical `tools/call` parameters including tool, arguments, signed metadata and conditional version, together with the policy receipt reference. The envelope id correlates a response and has no authority. A discovery token cannot call tools. A delegated token cannot authorize a generic REST handler. The signed proof carries no raw gateway token.
6. The product checks its current principal, scopes, declaration, domain ACLs and conditional write fences. Existing first-party handlers retain their ordinary human and agent authentication paths. The new SDK product adapter accepts purpose-bound delegation only.

The gateway is inside the trust boundary. The signed request is a bearer proof for the exact work. It does not prove the operator, the policy service or a downstream provider is honest. Enforce least privilege on gateway secrets, restrict routes and isolate each product. A compromised product can still lie about a result, decline to implement checks or mishandle information it legitimately receives. Admission tests and operational review are required.

## Failure and privacy boundaries

| Scenario | Enforced behavior | Remaining responsibility |
| --- | --- | --- |
| Unknown app, deleted tool, narrowed scope or changed destination | Omit or refuse before dispatch, then re-evaluate at exchange. | Coordinate registration and rollout. Review custom selections after changes. |
| Revocation after exchange | Later exchanges stop. Already authorized work may finish. | For immediate cut-off, check live product membership at commit and apply product/provider cancellation. |
| Client- or app-supplied markers | Only gateway status, labels and journal metadata are authoritative. The gateway strips reserved host directives on product results and RPC error metadata. | Treat free text, schemas, records, citations, attachments and linked content as untrusted data. |
| Credential-returning result | Scrub known bearer values even on declared issuers. No saved result, inverse or credential in a held replay. Enterprise requires explicit `com.admetos/accept-credential: true` from a capable host on each execution. This is a handling preference. The product and policy must independently authorize issuance. | An opted-in host and the product must keep raw secrets away from model histories, support tickets and logs. Pattern scrubbing cannot find every secret. |
| Public product route | Exact opt-in plus endpoint validation, guarded DNS, response caps and manual redirects. | The default Workers public connector cannot force connection to the resolved IP. Use service bindings or independently controlled egress with IP enforcement for high-assurance deployments. |
| Accounts, authorization, storage or permit unavailable | Refuse protected work. A healthy static core listing does not certify product readiness. | Monitor actual discovery and a safe product read. Recover storage before resuming writes. |
| Separate product login | Existing product scopes, membership and object permissions still govern direct API calls. | Revoke those credentials independently when removing all access. |
| Observability | Permission audit entries contain revision, kind, actor, mode and trace, without the full selection or tool input. | Protect operational identifiers, event payloads and retained approvals. Apply the workspace's regional retention policy. |

The [finite checks](../testing/mcp-evidence.md) exercise the set model and concrete implementations. They establish neither the correctness of every deployment nor blanket security certification.
