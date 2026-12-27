# 0103 Operational privacy and health reports

Branch decision, 27 December 2026. See the [operator guide](../runbooks/mcp-health.md).

An HTTP 200 can contain a tool refusal, a pending approval or an incomplete directory. Waiting for sampled spans misses some failures. The authorization stores have the context for a particular decision. Copying that context into every log line increases exposure and makes metric labels expensive.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D126 | Project request and event fields through a closed vocabulary. Include request counters independently of span sampling. Retain trace correlation in the protected raw stream. Suppress dependency text, custom HTTP verbs, destination names and raw exception types on the projected path. | A product error can include a customer value. Allowing only reviewed categories also bounds grouping cardinality. Diagnosis of a specific incident requires a separate authorized lookup. |
| D127 | Count requests, outcomes and events separately. Classify early HTTP failures even when the request has no operation. Track incomplete discovery and metadata reuse with their own denominators. | Events can occur more than once per request or after it. A high metadata hit rate can coexist with an unusable directory. Reuse, partial discovery, transport and protocol errors answer different questions. |
| D128 | Stream a bounded, authorized NDJSON export. Use integer millisecond histograms through 120 seconds and a distinct overflow bin. Use exact nearest ranks and integer cross-products for rate targets. | The reader has a fixed work space for every supported operation mix. Very slow percentiles above the ceiling are unknown. The reader cannot recover transport latency, correct biased samples or authenticate the input. |
| D129 | Require explicit per-operation targets and positive minimum counts. Reject malformed or unrelated records, missing denominators and unsupported thresholds for a release check. Offer the same calculation through a local CLI and offline console. | There is no fleet SLO in a laptop measurement. A failed comparison blocks the check. Neither tool deploys, revokes, approves or changes grants. |
| D130 | Exercise the emitted Worker console on both gateway instances. Check the field set, reconcile requests to dispatches and compare the local load totals independently of application results. | Code-level tests alone cannot establish what the bundled runtime writes. The isolated fixture excludes hosted log sampling, managed request logs and external collectors. |

## Boundaries

The [field contract](../../apps/mcp/src/telemetry.ts) belongs to the gateway. The [SDK trace wrapper](../../packages/sdk/src/trace.ts) applies an optional projection to its server log and span, including on exceptional exit. Its direct traced HTTP calls retain method, status, duration and coarse failure information. Other applications keep their own tracing policy. The gateway also projects meter, decision and journal diagnostics at their emission sites. Keep every separate log producer under review.

For a group containing `n` requests, a percentile `p` is the first millisecond with cumulative count `c` satisfying `100c ≥ pn`. The overflow bin contributes to `n`. For `b` bad items, `d` measured items and target `t` per million, require `d > 0` and `b × 1,000,000 ≤ t × d`. With at most one million records, products fit exactly in JavaScript integers. A single counter sums at most `(2^31 − 1) × 10^6`. The four-counter reuse denominator fits below `2^53`. At this revision, 20 groups each use at most 120,002 unsigned 32-bit bins, or 9,600,160 bytes for all bins together. JSON parsing, the input chunk and runtime overhead are additional.

## Verification and reversal

- [Request and event projections](../../apps/mcp/test/telemetry.test.ts), [trace export](../../packages/sdk/test/spans.test.ts) and [alarm delivery](../../apps/mcp/test/undo.test.ts) cover sampling, field loss and failure handling.
- [Health tests](../../integrations/mcp/test/health.test.mjs) compare streamed ranks against sorting. [Console tests](../../integrations/mcp/test/console.test.mjs) compare the saved report byte inputs with the same CLI engine. [Workerd](../../e2e/workerd/observations.mjs) checks actual messages through a disposable stack.
- Version the exporter and reader together. If a collector is incompatible, suspend that export and keep the protected audit trail. Avoid restoring verbose logs for convenience. Recollect an isolated sample after a schema or release change.
