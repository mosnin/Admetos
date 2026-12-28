# 0151 Explain the minimum scopes for a custom selection

Branch decision, 28 December 2026. Extends [connection permissions](0080-mcp-authority.md), [current access](0125-mcp-current-access.md) and the [permission editor](../specs/mcp-permissions.md#use-just-the-required-scopes). See [scope verification](../testing/mcp-evidence.md#scope-preview-verification).

A user can select a tool and still miss a required scope. A person selecting several tools can leave other scopes checked from an earlier edit. App-wide scopes may also cover actions well beyond the task. A useful suggestion needs to explain every permission, preserve the exact tool choices and avoid adding authority without a deliberate user action.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D395 | Add a script-free preview action to the custom selection form for every supported permission level. Keep the ordinary save validator and revision check. | People can review a proposal before deciding. Preparing it cannot issue tokens, commit changes, call products or bind future tools. |
| D396 | Resolve each selection against the page that Accounts can show the current member. Require its registration fingerprint, the current protocol and explicit per-tool requirements. | Form data must never choose an endpoint or assert a tool's required permission. A stale, ambiguous or unavailable choice requires a fresh review. |
| D397 | Compute the union of required scopes separately by application. Keep the editor order. Explain every included scope with one tool and the number of further dependent tools. | The contract requires all listed scopes. One witness shows why each is necessary. Returning just the first witness limits the size of the explanation. |
| D398 | Project the full proposal but leave any newly required spending scope unchecked in the form. Require the user to select it manually or remove the dependent tools. | Even a read can require a spending capability. The ordinary save check rejects missing scopes. Existing spending choices remain visible and removable. |
| D399 | Restrict changes to checked tools on this page, retaining the ordinary editor's explicit removals, graph, deadline, enrollment and client rules. | A scope calculation should never select a graph read or overwrite another page on its own. Shared settings can still change the entire connection and deserve separate review. |
| D400 | Apply the same minimum to current products in the read preset. Keep legacy preset ceilings on products lacking the current protocol. Reject incomplete current declarations for automatic scope choice. | Explicit tool requirements make the narrower selection exact. Legacy products cannot supply this proof and remain outside enterprise routing. |
| D401 | Check the solver using the existing authorization predicate, actual installation fixtures for all four audiences and a browser session without scripts. | Comparing the result to a second union could miss a change in access semantics. These tests exercise necessary permissions and owner-visible behavior. |

## Exactness within the declared model

Fix an application, caller, time and the set T of tools the caller can select. Let C be the visible scope ceiling. For every selected tool t, let R(t) be its nonempty set of required scopes. The [current declaration](../../packages/contracts/src/policy.ts) uses a conjunction. A feasible set S must satisfy both S ⊆ C and R(t) ⊆ S for every t in T.

The [implementation](../../apps/accounts/src/mcp-scope-plan.ts) collects U, the union of the sets R(t). If U contains anything outside C there is no feasible solution. Otherwise U is feasible and lies inside every feasible S. Thus U is the unique least element under set inclusion, and also the unique smallest solution by scope count. Removing any one scope denies the witness tool displayed for it. Empty selections require no scopes. Independent application choices form a product of these sets, with the same least-element property per application.

The solver visits each required-scope reference once and then the ceiling, with expected linear work and at most one record per available scope. The surrounding editor still needs its ordinary catalog and permission queries. It limits a page to 12 app positions and 1,000 tool declarations. Recalculating takes place on the server and uses no per-tool network request.

This proof covers the exact tool and scope names in the visible declarations. A scope can cover operations outside this MCP selection. One tool can return different amounts of data depending on arguments, product roles and policy. No selection guarantees a grant or optimizes economic cost, privacy or downstream data exposure. If declarations ever gain optional or alternative scope groups, revisit the algorithm and proof before enabling those products here.

## Rollout

No schema or protocol change. Upgrade Accounts and confirm a current read, a multi-scope tool, a spending scope and a parent denial. Older forms keep working. Roll back the page and its handler together. Saved scopes stay explicit and the read preset never broadens a previously committed selection until the person uses it again.
