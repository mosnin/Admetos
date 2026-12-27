# 0109 Prepare a small read selection outside Accounts

Branch decision, 27 December 2026. Extends [0080](0080-mcp-authority.md), [0091](0091-mcp-worksheets.md) and [0106](0106-mcp-key-selection.md).

Clients expose different scope and tool controls. Someone setting up a file indexer needs to identify a few safe operations across apps before creating the connection. A broad read preset may include unrelated data. A list can describe the request without identifying the eventual user, client, installation or workspace.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D154 | Define `admetos.read-list/v1` as a principal kind and exact canonical product names with their mandatory scopes in plain text. Reject duplicates, unsupported scopes, invalid names, extra fields and oversized input in full. | A human can compare two requests. No addresses, identities, graph permissions, timestamps, authorization or tool arguments travel in the format. Tool names may still reveal internal information. |
| D155 | Generate eligible choices from the reviewed inventory. Recompute them in Accounts from the effective live declaration. Admit only explicit stateless reads with reviewed scopes for that caller without irreversible effects, secret access, credential return or known spending scopes. Warn on `drive:app` and `connections:use`. | Scope names alone cannot predict effects. An exact scope mismatch stops the review. An old list carries no prior app binding, so a human must review current semantics even for familiar names. |
| D156 | Compute the union of the named tools’ required scopes independently for each application, then preserve exact tool names alongside it. | This is the least sufficient scope set under the current conjunctive contract. A broad scope could permit unrelated work in another context. Keep exact tool checks, parent limits, policy and record access at runtime. |
| D157 | Restrict the preview to one named client, key or verified agent. Require all rows to match one live page, its displayed bindings and the current selection revision. Preserve any absolute end time. | No background lookup of arbitrary tools, silent imports or partial application. A page spanning more than 12 apps or 1,000 displayed tools needs the manual editor. One agent selection applies across its MCP connections. |
| D158 | Preview without saving. Compile to the existing checkbox form with graph access off and off-page removals selected. Require a separate save. Export only complete, visible, current, minimal read selections. | A user can inspect and change the actual choices. The normal save path rechecks the current bindings and revision and audits the result. A later manual edit may change the proposed mode, time or scope set. |

## What is minimal

Fix an application `a` and the verified set `T` of requested names. Let `R(t)` be the mandatory scopes of tool `t`. The current declaration is conjunctive. A scope set `S` satisfies a tool precisely when `R(t) ⊆ S`, after principal, effect and other checks. Define `M = ⋃ { R(t) | t ∈ T }`.

- Every `R(t)` is a subset of `M`, so `M` satisfies the declared scope requirement of every selected tool.
- If `S` satisfies every selected tool, then every member of `M` belongs to at least one `R(t)` and therefore to `S`. Thus `M ⊆ S`. This makes `M` the unique least sufficient set under inclusion.
- Apply this independently to every app. The result is least under componentwise inclusion. A requested scope missing from a live ceiling makes this proposal infeasible. Dropping the affected tool would silently change the request.

The computation uses one pass over the validated rows and their scope entries, then deterministic sorting for display. It keeps at most 64 names and a set of declared scopes per app, within 24 KiB of input. The theorem concerns required scope sets for fixed tools. It says nothing about the minimality of the chosen tools, data available through a read, correctness of product declarations or future alternatives such as `A OR B`. Those would need a new contract and proof.

## Review, rollout and rollback

[Accounts](../../apps/accounts/src/mcp-read-list.ts) never trusts the text or the [offline builder](../../integrations/mcp/console/read-list.mjs). A user could write any text by hand. The verified, same-origin POST checks the live target, all requested names and scopes, visible app pins and revision. It renders an explicit proposal. The second POST is an ordinary permission change. A changed registration must be reloaded. The current registration, live ceilings and product permissions still gate use. A list has no standalone import endpoint or bearer capability.

The [contract tests](../../packages/contracts/test/mcp-read-list.test.ts) check 512 configurations for each of two caller types and 343 assignments of scope requirements against all eight possible candidate sets. [Accounts](../../apps/accounts/test/mcp.test.ts), [product integration](../../e2e/test/mcp-products.test.ts), [mobile no-script](../../e2e/test/mcp-permissions-browser.test.ts) and [offline browser](../../integrations/mcp/test/console.test.mjs) tests cover the two sides of the handoff. Rebuild the inventory and toolkit together. Removing the helper leaves existing custom selections readable by the ordinary editor. There is no schema migration. See the [operator steps](../specs/mcp-permissions.md#prepare-a-read-list).
