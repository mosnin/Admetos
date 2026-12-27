# 0128 Bind gateway graph grants to their actual HTTP reads

Branch decision, 27 December 2026. Updates the graph exchange in [the gateway contract](../specs/mcp-gateway.md). Uses the existing Accounts signing, verification and grant services. Changes no public client scopes or product transports.

One graph tool needs one GET. A brief needs two. A five-minute gateway bearer for the entire Events API gave the same authority to every graph read. The graph is a separate source of workspace-wide data, including references between apps. A permission to call one product says nothing about who may see such references.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D246 | Give graph grants the single audience `urn:admetos:mcp:graph`, scope `events:read` and the gateway's app identity. Remove the gateway's exchange for a general Events bearer. | Only the Events adapter recognizes these credentials. Ordinary Events clients keep their existing audience. During version changes graph tools may be unavailable. |
| D247 | Sign a versioned tool identifier and the SHA-256 digest of the canonical GET plan. Generate paths from typed values at the gateway and independently reconstruct the plan from the received request at Events. | Each verifier checks the actual method, route, record, filters and pagination. The issuer need not receive the raw record ID or cursor. A digest provides integrity with the token signature and is no confidentiality guarantee. |
| D248 | Bind a brief to exactly its node and depth-two neighbourhood of at most 60 nodes for the same root. Both requests share one exchange and run concurrently. | A brief can read more than an object lookup. One extra GET costs one Events request and zero additional issuer exchanges. These are two reads with no snapshot consistency guarantee. |
| D249 | Recheck live authority for each graph invocation. Limit validity to the earliest of subject expiry, saved expiry and 30 seconds. Check expiration at Events without the ordinary clock grace. Do not cache or batch the grant. | After a permission change, an already issued bearer can repeat its exact read until expiration. In-flight work may finish. This design bounds replay without storing request IDs on the read path. |
| D250 | Check issuer-response correlation before forwarding, and audit each verified grant decision under the graph audience using the actor, tool, outcome and scope or reason. | Detects routing mistakes early. Signature verification remains at Events. Accounts adds one audit write per decision and records neither digests nor arguments, tokens or content in the decision detail. |

## Contract and limits

Let `T(r)` be the ordered tuple of relative paths for the normalized operation `r`. Every path in the tuple can recover `r` independently. A single-root brief is the only tuple with more than one element. After verification of the issuer, signature, gateway identity, organization, scope and time, Events accepts an HTTP request only when it is a bodyless GET, decodes as a valid operation, exactly equals a member of that operation's tuple and recomputes the signed tool and request digest. Compare against the original URL representation available to the Worker. The service endpoint is fixed by trusted deployment configuration, never by tool input. Normalization by an upstream proxy happens before this check.

The accepted paths are fixed by [the contracts package](../../packages/contracts/src/mcp-graph.ts). The issuer sees a bounded descriptor, not the preimage. It trusts the authenticated gateway to choose the requested target within an authorized operation. It cannot decide record ACLs from that descriptor. Events applies organization and card visibility at read time. The gateway is an app principal without the caller's team and private-record entitlements. Product allowlists do not filter the shared graph. Turn off the graph for connections that must stay within product boundaries.

The gateway checks that the issuer response agrees with the caller and permit. This is a consistency check on a trusted service response. Only a successful JWT verification plus request validation at Events authorizes a read. A graph credential grants no event feed, publishing, webhook subscription or general product access. No graph tokens are returned to the client.

## Evidence

- [Contract tests](../../packages/contracts/test/mcp-graph.test.ts) cross 24 grants with 26 targets, including both halves of two briefs, multiple roots, directions, limits, agent queries, and opaque cursor encoding. The suite checks altered methods, paths, Unicode and query spelling separately.
- [Accounts tests](../../apps/accounts/test/mcp.test.ts) cover client identity, removed membership, lost scope, saved expiry, request shape and audit content. [Events tests](../../apps/events/test/events.test.ts) verify signed credentials against actual HTTP routes and preserve ordinary bus clients.
- [End-to-end fixture](../../e2e/test/mcp-graph.test.ts) connects Accounts, the gateway, the HTTP graph adapter and Events with real signatures and local database migrations. The same URN in another workspace and an owner-only linked object stay hidden. Four tools use four graph grants for five GETs.
- Follow the [deployment sequence](../runbooks/mcp.md#graph-upgrade) with a test workspace and synthetic records before enabling graph reads. No benchmark or local test qualifies a production issuer or remote tenant.
