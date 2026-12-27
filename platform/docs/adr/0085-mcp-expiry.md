# 0085 Time-limited MCP access

Branch decision, 27 December 2026. Extends [0080](0080-mcp-authority.md) and [0082](0082-mcp-federation.md).

A key can expire, a host can refresh OAuth tokens and an agent may hold a longer assignment than one delegated task. A workspace needs a way to end access independently of any of those clocks. An ended restriction must never reveal the permissions it had hidden.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D49 | Allow an optional exclusive UTC end on inherited and selected access. An expired level blocks product and graph access. | Each owner controls their own ceiling. A timer never releases a restriction. People must renew access deliberately. Stored choices survive expiry. |
| D50 | Evaluate the minimum deadline across the active chain on every catalog read and grant. Cap every downstream token and check the exact expiry on admission. | Refresh and an approved action cannot extend the chain. Clocks need to be synchronized. A running operation may finish after the end. |
| D51 | Use absolute choices in a script-free form, up to 30 days from rendering. Preserve the prior end on partial edits. | A stale page cannot turn an hour into a new hour. A newly proposed time that passed before saving needs a fresh choice. The horizon is an editor policy, not a maximum credential lifetime. |
| D52 | Save end times and their changes with the existing atomic audit record. | Operators can trace an extension without retaining tool selections in the audit detail. A clock crossing creates no additional stored event. |

## Definition and limits

For request time `t` in Unix seconds, let `dᵢ` be the deadline of each applicable level. Absence means positive infinity. Compute `D = minᵢ dᵢ` and require `t < D` in addition to all existing conditions. For issuance time `i` and protocol lifetime `L`, set `exp = min(subject.exp, D, i + L)`. Refuse if `i ≥ exp`. At any fixed time, adding a level cannot increase `D`. Minimum is associative, commutative and idempotent. Time itself is a further input to the decision.

- A person has workspace, [team](0090-mcp-teams.md), person and connection levels. An agent has workspace and agent levels. An inherited connection does not meet an individual-selection requirement, even with an end time.
- `off` blocks indefinitely and has no end field. A deadline does not revoke a refresh token or key, cancel a job, erase a user’s results or suppress the gateway's fixed controls.
- [Accounts](../../apps/accounts/src/mcp.ts) clips the one-product JWT, each list-only JWT of a discovery set and the graph JWT. [Events](../../apps/events/src/app.ts) enforces strict expiration for this gateway’s graph identity. [Product verification](../../packages/sdk/src/mcp-authorization.ts) checks strict expiration for the signed product permit. Audit and execute use independent checks. Ensure all serving clocks are healthy.
- This provides a cutoff for new admissions with the stored deadline. A grant minted before a manual change retains its original expiry. A request already admitted can finish. Use the [incident procedure](../runbooks/mcp.md) for a compromised host. Third-party products need the same strict checks before admission.
- The storage contract is strict. An earlier reader that understands the boundary table but lacks this field rejects the row. A pre-boundary issuer cannot enforce any of these restrictions. Roll forward the issuer, Events and product verifiers before offering the control. Never fall back to a reader that ignores the table.

## Checks

[Contract tests](../../packages/contracts/test/mcp-access.test.ts) enumerate 125 deadline triples, test the last millisecond and the first blocked millisecond and advance a controlled clock during binding. [Accounts integration](../../apps/accounts/test/mcp.test.ts) verifies issuer signatures, all token paths, an existing session after expiry and atomic audit changes. [Events](../../apps/events/test/events.test.ts) exercises exact expiry against ordinary service tolerance. [Chromium](../../e2e/test/mcp-permissions-browser.test.ts) checks preview, save and inherited limits across screen sizes.
