# 0195 Issue an exact set of agent reads through Govern

29 December 2026. See [the issuer](../../apps/accounts/src/mcp-agent-reads.ts), [contracts](../../packages/contracts/src/mcp-agent-reads.ts), [operator guide](../runbooks/mcp.md#govern-agent-reads), [gateway profile](../specs/mcp-gateway.md#govern-agent-reads) and [tests](../testing/mcp-evidence.md#agent-read-grants).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D995 | Keep the existing agent grant and require Govern's confidential first-party web client. | Govern owns agent identity. A model, user session or product app cannot delegate itself. The Govern operator still has to adopt this profile. |
| D996 | Give the grant its own single audience `urn:admetos:mcp:agent-reads`. | Older verifiers must reject it even if the subject and scopes look familiar. This requires a coordinated issuer and gateway upgrade. |
| D997 | Limit it to the enterprise gateway and its authenticated private Accounts binding. | Public Accounts traffic cannot use an agent read JWT as a gateway bearer. Do not fall back to ordinary exchanges on failure. |
| D998 | Preserve `admetos.read-list/v1 agent` as the review artifact. | The same parser, canonical names, sorted exact scopes and eligibility rules apply when a host prepares a request. Signed positions stay internal. |
| D999 | Put a sorted scope dictionary in the form and check a byte-for-byte round trip. | Repeated scope names can exceed the existing OAuth budget for dense lists. Each code means only the scope at that position in this request. |
| D1000 | Refuse a supplied scope, duplicate fields, unknown controls, shared resources and read fields on a general agent grant. | A malformed selection must never silently become a broad access token. Form fields and SDK options form a closed set. |
| D1001 | Use one statement to read the principal, workspace, enabled client, Govern installation, two permission levels and requested products. | No tenant scan or split decision across snapshots. The mint may request twelve installations. Other calls retain their smaller bounds. |
| D1002 | Check the whole request before binding a new identity or accepting a name change. | A missing product or forbidden row prevents issuance, including for a first use. A unique principal key still arbitrates concurrent creation. |
| D1003 | Allow 1–64 distinct read tools over 1–12 products. Require a current stateless installation with explicit access, agent permission and eligible scopes. | This bounds parsing, SQL rows and JWT size. Credential return, spend scopes, secrets, external effects and irreversible operations are excluded. |
| D1004 | Bind each selected position to the complete reviewed installation. | Up to 500 names sort by code unit. The hash covers the catalog, grants, destination and version. A declaration reorder preserves meaning. A changed installation requires review. |
| D1005 | Commit to the reviewed text, signed positions and optional input proofs together. | The SDK can check its original intent even though long tool names stay out of the JWT. The caller must still trust Accounts to map the reviewed names to positions correctly. |
| D1006 | Use the minimum sorted scope union and keep per-app and per-tool checks. | A shared scope cannot unlock a sibling. A scope present for a different app cannot grant a missing installation permission. |
| D1007 | Let the host commit to an entire input object for every selected read, up to twelve. | A fresh nonce and digests keep raw argument data off the token endpoint. The hashes do not hide guessable values from someone who sees the nonce. |
| D1008 | Sort proofs by full canonical tool name. | App ordering can differ when one slug prefixes another. The nonce, app and tool are part of each proof. The product sees just its own proof. |
| D1009 | Cap expiry by the requested duration, existing deadline and five minutes. | No refresh, renewal or fallback. One run allows repeated approved reads until it ends. Applications needing a lifetime count must choose an independently metered mechanism. |
| D1010 | Require a recorded issuance decision before returning a credential. | The audit carries only identifiers, counts, input mode and duration. Storage failure withholds the signed token. It does not promise rollback of an already authorized identity registration. |
| D1011 | Re-evaluate current agent status, client registration, workspace, installation and connection permissions on every directory read and exchange. | A new restriction removes access from an issued run. It does not recall an already released short-lived ticket. |
| D1012 | Preserve any independent requirement for a saved individual selection. | The ephemeral request can only reduce the administrator's ceiling. A workspace can require a named agent to have a saved selection first. |
| D1013 | Limit the core menu to four read tools and check the same profile on direct calls and descriptions. | Hidden core names, graph queries, status reads, approval inspection, approval creation and compensation cannot bypass the selection. Native product reads remain available through the same policy path. |
| D1014 | Give agent runs a dedicated static skill and the inventory prompt. | Hosts receive instructions consistent with the available methods. No product template or change workflow is advertised in the restricted profile. |
| D1015 | Bind discovery guards to the signed grant and its unique token id. | Two runs by one agent cannot share a guard. Separate and grouped exchange still issue one independent receipt and product credential per allowed call. |
| D1016 | Mark exact agent input tickets explicitly and check them again in the product SDK. | The marker requires a signed Govern agent identity, matching read proof, body, protocol and receipt. Key-only quota tickets and ordinary agent credentials retain separate checks. |
