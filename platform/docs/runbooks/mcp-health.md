# Review gateway health

Use this guide to compare an authorized canary export with an agreed release budget. Continue to follow the [rollout and incident runbook](mcp.md). A passing sample cannot establish end-to-end correctness or authorize expansion.

## Prepare a sample

1. Select one release, time window, region and traffic cohort at the collector. Record the start, end, revision, export owner, transport, deployment and expected request count in the protected release record. Keep cold and warm runs separate.
2. Export **application log objects** for service `mcp` and schema `admetos.mcp.telemetry/v1`, one UTF-8 JSON object per line. Unwrap the collector envelope in the approved log system. Include requests, failed requests and events. Deduplicate transport retries at the source. Reconcile with edge, policy and audit counts and check for dropped logs, sampling or missing partitions.
3. Keep the raw file on an approved machine with restrictive file permissions and short retention. Timing and W3C trace context can still correlate requests. Never send raw records to a support ticket or an AI host. Review the aggregate before sharing it, especially for small cohorts. Use the organization’s retention and deletion process.
4. If coverage is incomplete, record an inconclusive result and repeat the window. A schema check alone cannot detect missing or fabricated records. Never remove bad rows to pass a check.

The gateway emits one application request line when its wrapper completes, even for a non-sampled trace. An isolate termination can prevent it. Check the independent edge error rate. Worker platform request logs, exceptions collected by infrastructure, product logs, separate background spans, audit stores and OTLP collectors each require their own redaction and access policy. Restrict access to trace ids, prevent indexing them as labels, and filter sensitive request paths, headers, query strings and bodies at each collector. Keep debug payload capture off.

## Read the report

In the [offline toolkit](../../integrations/mcp/README.md#build-an-offline-toolkit), choose **Release checks → Check a gateway log**. Open NDJSON up to 32 MiB. Choose an operation to inspect its group. **Check targets** reads a separate JSON file, evaluates all its rules and shows any misses. **Save report** includes every group and the latest valid evaluation. **Clear report** removes the current result. Opening another log clears previous comparisons.

For CI or a larger sample use Node 22.18 or newer from `platform`. Write a new report in a private directory. The standalone command keeps stdout machine-readable.

```sh
umask 077
node integrations/mcp/health/cli.mjs --input canary.ndjson --budget targets.json > health.json
```

Use `--input -` for stdin. `pnpm mcp:health --input canary.ndjson` prints the report interactively. Without a budget, success means a clean parse. With a budget, check the exit code and `evaluation.ok`. Treat any missing output as a failed check.

| Exit | Action |
| --- | --- |
| 0 | Check export coverage, target selection and independent release gates. |
| 1 | Inspect `quality` and `evaluation.checks`. A missing sample, malformed record, mixed stream or unmet target fails. Preserve the release state. |
| 2 | Correct command arguments, input limits, permissions, encoding or budget syntax. No raw input is echoed. |

The CLI accepts at most 256 MiB, 1,000,000 nonblank records, 64 KiB per line and a 64 KiB budget. Both readers process the same raw records. A clean sample contains at least one request, no invalid lines and no unrelated records. Do not average percentiles across reports. Recompute from a single authorized window or use a distribution-aware backend and compare its method.

## Define targets

The following **illustration** checks a synthetic workload. Replace every value and operation with targets approved by the service owner before the run. The examples do not set production SLOs.

```json
{
  "schema": "admetos.mcp.budget/v1",
  "rules": [
    { "operation": "all", "minimumRequests": 1000, "maxServerFailurePpm": 1000, "maxRateLimitedPpm": 2000 },
    { "operation": "admetos_search", "minimumRequests": 400, "maxP95Ms": 500, "maxPartialPagePpm": 0 },
    { "operation": "admetos_call", "minimumRequests": 400, "maxP99Ms": 1500, "maxToolErrorPpm": 5000, "maxRpcErrorPpm": 0 }
  ],
  "maxEvents": { "mcp.call_indeterminate": 0, "mcp.operation_unacknowledged": 0, "mcp.decisions_dropped": 0 }
}
```

Each rule requires a unique operation, positive integer `minimumRequests` and at least one upper bound. Use `all`, `unclassified` or a [reviewed operation](../../apps/mcp/src/telemetry.ts). Unknown keys fail. All ceilings are inclusive integers. Times range from 0 to 120,000 ms. Event counts and rates range from 0 to 1,000,000. Available ceilings are shown in the example. `maxEvents` applies to the entire window. A missing event counts as zero, so a separate source-coverage check matters. Avoid training targets on the same data used to validate them.

## Interpret the numbers

| Measure | Interpretation |
| --- | --- |
| `ms` | Wall time at the gateway until a response is returned or the handler throws. Excludes user-to-edge time and subsequent body transfer. Exact nearest-rank p50, p95 and p99 in integer milliseconds. A rank above 120 seconds is `null` and fails any corresponding time target. `overflow` counts these slow requests. |
| `serverFailures`, `clientErrors` and `rateLimited` | HTTP 5xx plus thrown requests, HTTP 4xx, and HTTP 429 respectively. A 429 is also a client error. Watch RPC refusals separately. |
| `toolErrors` and `rpcErrors` | Gateway-classified tool refusals and JSON-RPC errors. Each rate divides by all requests in the selected operation group. Planned revocation or denial exercises should have a separate sample. A pending approval may be a successful result. |
| `directoryPages` and `partialPages` | Records with an observed catalog count, and the subset reporting at least one unavailable product. A continuation by itself is normal. The partial-page rate requires at least one observed directory page. Inspect the denominator even if a rule passes. |
| `metadata` | Reused lookups are hits plus waiters joining a live load. Attempts add new and capacity-rejected loads. No ratio is meaningful with zero attempts. An unavailable product can still have a fast response. |
| `events` and `reasons` | Counts over the entire window, independent of request totals. One request can emit several events. Background delivery may emit one later. Coarse reasons such as `deadline` and `definition_mismatch` are diagnostic hints. Check actual release state and protected audit evidence before acting. |

Rates use [exact integer comparisons](../adr/0103-mcp-telemetry.md#boundaries). A small number of observations can hide rare failures. Require appropriate duration, traffic mix and sample size, including independent runs for data locality, dependency failure and quota pressure. Keep deployment, policy, identity and action confirmation checks separate. For an uncertain write, use the [reconciliation procedure](../adr/0086-mcp-reconciliation.md#interpretation) and avoid resubmission.
