# 0095 Account portability for MCP permissions

Branch decision, 27 December 2026. Extends the account download and erasure rules in ADR 0020 and the [connection editor](0088-mcp-connections.md). A permission people can inspect in Accounts should remain visible in their own export even when the number of clients, keys or workspaces crosses an adapter page.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D92 | Keep version 1 of the account download and add an inventory of the person's own MCP keys and saved limits. | The fields are additive. The download carries sensitive account metadata and should be stored privately. It cannot restore or replay access. |
| D93 | Project allowed fields in the database. Return a password flag and key metadata. Never export tokens, hashes, hints, key material or membership versions. | Omitted fields cannot leak through subsequent JSON serialization. Sign-in and key management still need their own endpoints. |
| D94 | Use stable keyset pages for OAuth consents, grants, sessions, clients and installations. Join related records in memory by their actual tuple of identifiers. | Default adapter calls returned at most 100 rows. Groups of 80 filter ids and pages of 256 avoid per-client queries. The final JSON still grows with the person's account. |
| D95 | Count workspace peers by role in SQL, use the same role parser as Accounts and order personal workspaces first. | The member index changes the database's natural order. Explicit ordering and complete counts preserve the export and the last-owner check without loading other people's identities. |

## Boundary

The [download](../../apps/accounts/src/rights.ts) is a session-only same-origin POST. Key rows include id, organization id, name, scopes and timestamps. The [permission query](../../apps/accounts/src/mcp-boundaries.ts) limits results to records owned by the user. It does not include workspace, team or agent settings administered for others. The ordinary audit limit of 10,000 rows remains explicit in the response. An inventory includes historical key metadata while held by Accounts. It does not indicate that any key or grant is live.

A read of many tables is a view over the duration of the request. A concurrent edit may change later pages. Download again after changes settle. Do not use the file as evidence of present authorization. Installation, actor, credential and authorization are rechecked on the live path. Database and request limits still apply to very large accounts. The erasure hook reads session tokens separately to revoke sessions. This decision does not change the event protocol or make account deletion a distributed transaction.

## Checks

The [connection test](../../apps/accounts/test/mcp.test.ts) creates 273 workspaces, keys, consents and agents, adds a duplicate consent and verifies isolation of a second person. The [account test](../../apps/accounts/test/rights.test.ts) places a second owner after 299 other members and checks the owner count, the password flag and absent peer identities. A separate deletion test verifies the sole-owner refusal, session end and product events.
