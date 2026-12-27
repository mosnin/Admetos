# 0110 Reuse an isolate only for matching inputs

Branch decision, 27 December 2026. Extends [0084](0084-mcp-directory.md), [0097](0097-mcp-definitions.md) and [0105](0105-mcp-registry.md).

An isolate can reuse its public verification keys, parsed route registry, service ports and short-lived listing cache. The old check constructed one string on every request from settings including the secret, and compared some stores by presence. It did not compare the product ports. An interrupted rotation must never return the previous runtime for a new configuration.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D159 | Keep one composed gateway per isolate. Require the same environment, equal fixed settings and the same object references for fixed ports, database and Durable Object namespaces. Invalidate the entry before attempting a replacement. | No serialization or hashing of credentials in a cache key. An invalid replacement fails before admitting work. A fresh environment with identical values still starts cold. |
| D160 | Verify the identity and ownership of each bound private service captured by the active routes. Check exactly those ports. Any configured route change reruns the deployment and definition checks. | The warm cost grows linearly in private bindings. Public products and disabled records add no binding comparisons. Unused variables and unrelated secrets stay outside this check. |
| D161 | Pair the meters and decision buffers by D1 object identity using a weak map. Each request uses the same runtime for dispatch and flushing. | A configuration rotation cannot redirect a pending flush to a replacement database. Pending aggregates are best effort. Use durable audit records for individual accountability. |
| D162 | Match log and span exporter settings field by field in the shared SDK. Construct authorization headers only when configuring an exporter. | Every gateway request also initializes tracing. Preserve the queues on stable settings. A changed log token need not rotate a separately configured OpenTelemetry collector. |

## Scope of the guarantee

[Gateway composition](../../apps/mcp/src/index.ts) reads [fixed fields](../../apps/mcp/src/deployment.ts) and [active ports](../../apps/mcp/src/routes.ts) at the start of a request. The environment must expose stable settings and binding objects during synchronous composition. A change to infrastructure behind an unchanged binding is a deployment event handled by that service. It does not change JavaScript object identity. A new runtime cannot recall work previously admitted by an old runtime. Drain old replicas during credential rotation and invalidate credentials at their issuer.

The comparison costs `O(F + B)` for `F` fixed inputs and `B` active private bindings, assuming constant-time property and identity lookups. String comparisons may inspect their contents. The normal path performs no JSON parsing, route enumeration, joined-key construction or exporter setup. A cold reconstruction still validates every enabled route. The reusable runtime stores no issued permission decision for a later request. [Logging](../../packages/sdk/src/logs.ts) and [tracing](../../packages/sdk/src/spans.ts) intentionally share one configuration per isolate. The process still needs the configured values to authenticate its outbound requests.

## Verification

The [tests](../../apps/mcp/test/deployment.test.ts) compare the fixed field list with the Worker type at compile time. They replace each setting individually, replace the last of 2,048 active bindings, remove a required binding, restore after failed initialization and exercise previously captured in-flight ports. [Exporter tests](../../packages/sdk/test/logs.test.ts) cover independent changes to logs, tracing, explicit collectors and their headers.

Run `pnpm mcp:bench:deployment` to measure repeated checks with 8, 128 and 2,048 synthetic local ports. Each trial reports the mean time per check in a batch. The summary uses nearest-rank percentiles across 20 trials after five warm-ups. Only the lookup, identity comparisons and disabled telemetry configuration are timed. This gives no throughput or network guarantee. Use [the bundled test](../testing/mcp.md#bundled-worker-rehearsal) for the actual stack.
