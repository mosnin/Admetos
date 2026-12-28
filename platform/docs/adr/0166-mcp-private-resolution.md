# 0166 Resolve private read listings from one snapshot

Branch decision, 28 December 2026. Extends [selected discovery](0155-mcp-selected-discovery.md) and [read groups](0162-mcp-read-group.md). See the [private protocol](../specs/mcp-gateway.md#private-read-resolution), [rollout](../runbooks/mcp.md#rolling-out-private-read-resolution) and [local measurements](../testing/mcp-evidence.md#private-read-resolution).

A fresh read check used to ask Accounts for the live directory, compute the request and return to Accounts for listing credentials. The second trip is useful if metadata may already be cached. For a fresh confirmation over reviewed private routes, Accounts can derive the same selection in its first transaction. Only discovery moves. The gateway and every product still make their own decisions about delivering a record.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D563 | Add an explicit `private-reads` mode alongside `on` and `off`. Keep `on` as the shipped default. | Measurements vary by workload, order and process. Operators need control over a two-service upgrade. |
| D564 | Require an enterprise gateway, named private issuer entrypoint, authenticated first-party client and reviewed private routes for the complete selection. | A public endpoint, proxy header or unchecked registration cannot opt in. Mixed selections take the existing path before transmission. |
| D565 | Use a distinct OAuth resource and issued token type for one to six read names. | The issuer recognizes a closed request with no requested scope, audience or actor override. A client needs no new permission to request the ordinary host operation. |
| D566 | Require canonical versioned JSON, sorted distinct names, fresh nonce, workspace and reviewed destination digests. Check the response digest and workspace even when empty. | This catches ambiguous or crossed requests on the trusted channel. The nonce correlates a response. It does not establish user identity. |
| D567 | Read current identity, membership, registration, grants and revocation state at one issuer snapshot. Construct the permit there. | Avoid repeating the authority query and hashing the same declaration twice in Accounts. A later action still requires fresh access. |
| D568 | Intersect requested names with effective reads independently at each peer. Keep complete declarations in the authority digest. | A missing tool can drop out safely. A selection cannot widen the caller's available tools. |
| D569 | Reuse the existing scope reduction, signed selection, product-specific JWT, expiry and per-product audit path. | A request saves a round trip. Signing and audit costs still scale with approved products. |
| D570 | Check all returned bindings before releasing one. Keep credentials in a one-use, request-local map. | A malformed row stops the response. Products still verify the signatures and enforce their current ACLs. |
| D571 | Intern repeated declarations within one product. Use only direct references to earlier complete declarations. Keep JWTs outside the compressed data. | Reconstruction preserves tool order and the full binding. Single-product transfers can cost more bytes. |
| D572 | Charge the expanded UTF-8 bytes before expanding repeated fields. Bound the wire, row counts, token lengths and nesting separately. | A small encoded response must fit the same memory budget after decoding. |
| D573 | Combine fresh guarded confirmations and uncached exact checks only. | A possible warm hit should not cause speculative signing. Unused simultaneous grants may still arise when identical in-flight listings join. |
| D574 | Never retry a failed private exchange as ordinary discovery. Preserve independent argument, guard, policy, receipt, taint, action token and product checks. | An incompatible version or partial failure can stop a whole check. Returning to ordinary operation requires an explicit configuration change for future requests. |
| D575 | Measure issuer queries and bytes separately from paired end-to-end Worker delivery. Retain process, actor, task and order. | A reduction in trips guarantees neither a latency target nor a universal throughput gain. Inspect tails and replay real deployment workloads before rollout. |
