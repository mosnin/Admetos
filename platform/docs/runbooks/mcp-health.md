# Review gateway health

Use this guide to compare an authorized canary export with an agreed release budget. Continue to follow the [rollout and incident runbook](mcp.md). A passing sample cannot establish end-to-end correctness or authorize expansion. If a controlled independent trial is appropriate, [size it before measurement](#plan-a-fixed-trial).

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
  "maxEvents": { "mcp.call_indeterminate": 0, "mcp.operation_unacknowledged": 0, "mcp.decisions_dropped": 0, "mcp.policy_mismatch": 0 }
}
```

Each rule requires a unique operation, positive integer `minimumRequests` and at least one upper bound. Use `all`, `unclassified` or a [reviewed operation](../../apps/mcp/src/telemetry.ts). Unknown keys fail. All ceilings are inclusive integers. Times range from 0 to 120,000 ms. Event counts and rates range from 0 to 1,000,000. Available ceilings are shown in the example. `maxEvents` applies to the entire window. A missing event counts as zero, so a separate source-coverage check matters. Avoid training targets on the same data used to validate them.

## Interpret the numbers

Check `mcp.policy_mismatch` even if availability and latency pass. It signals that Govern returned a decision the gateway could not reconcile. It also contributes to `mcp.policy_unavailable`. A timeout can contribute only to the latter. Treat a mismatch as a reason to stop expansion and [verify the policy service](mcp.md#verify-the-policy-service). The event contains no decision details.

| Measure | Interpretation |
| --- | --- |
| `ms` | Wall time at the gateway until a response is returned or the handler throws. Excludes user-to-edge time and subsequent body transfer. Exact nearest-rank p50, p95 and p99 in integer milliseconds. A rank above 120 seconds is `null` and fails any corresponding time target. `overflow` counts these slow requests. |
| `serverFailures`, `clientErrors` and `rateLimited` | HTTP 5xx plus thrown requests, HTTP 4xx, and HTTP 429 respectively. A 429 is also a client error. Watch RPC refusals separately. |
| `toolErrors` and `rpcErrors` | Gateway-classified tool refusals and JSON-RPC errors. Each rate divides by all requests in the selected operation group. Planned revocation or denial exercises should have a separate sample. A pending approval may be a successful result. |
| `directoryPages` and `partialPages` | Records with an observed catalog count, and the subset reporting at least one unavailable product. A continuation by itself is normal. The partial-page rate requires at least one observed directory page. Inspect the denominator even if a rule passes. |
| `metadata` | Reused lookups are hits plus waiters joining a live load. Attempts add new and capacity-rejected loads. No ratio is meaningful with zero attempts. An unavailable product can still have a fast response. |
| `events` and `reasons` | Counts over the entire window, independent of request totals. One request can emit several events. Background delivery may emit one later. Coarse reasons such as `deadline` and `definition_mismatch` are diagnostic hints. Check actual release state and protected audit evidence before acting. |

Rates use [exact integer comparisons](../adr/0103-mcp-telemetry.md#boundaries). A small number of observations can hide rare failures. Require appropriate duration, traffic mix and sample size, including independent runs for data locality, dependency failure and quota pressure. Keep deployment, policy, identity and action confirmation checks separate. For an uncertain write, use the [reconciliation procedure](../adr/0086-mcp-reconciliation.md#interpretation) and avoid resubmission.

## Plan a fixed trial

Use this option for a **single, predeclared population** where independent observations with a stable failure probability can be justified. Most production streams contain bursts and shared failures. Keep the ordinary version 1 report for such traffic. Consult the service owner and a statistician before making a population claim. Do not infer a service-wide reliability guarantee from local test data.

An example operator wants evidence below 1,000 server failures and 2,000 rate-limited requests per million. They will accept at most zero server failures and one HTTP 429 in a trial. The maximum combined chance of falsely clearing any selected rate at or above its boundary is 50,000 per million, or 5%, under the [trial assumptions](../adr/0148-mcp-fixed-sample.md#trial-model). This risk limit is a design choice. It says nothing about the chance of accepting a healthy service. Review power and traffic cost separately.

Save the approved targets before recording a trial. Use ordinary UTF-8 JSON with unescaped protocol labels, unique keys and plain decimal integers. The example is illustrative.

```json
{
  "schema": "admetos.mcp.budget/v2",
  "rules": [
    { "operation": "all", "minimumRequests": 1, "maxServerFailurePpm": 1000, "maxRateLimitedPpm": 2000 }
  ],
  "sample": {
    "operation": "all",
    "riskPpm": 50000,
    "maxBad": { "maxServerFailurePpm": 0, "maxRateLimitedPpm": 1 }
  }
}
```

1. Run the planner before data collection. It reads only the targets. In the offline toolkit choose **Release checks → Check a gateway log → Plan a sample**, open the targets and save the plan. Alternatively use the command below. Record the plan, approved target file, version and fingerprint in the protected change system. Confirm who approved them and when.
2. Check `feasible`, the selected population, the exact `trials` count and the allowance for each named rate. The example requires **3,688 requests**. The rate-specific minima are 3,688 and 2,784. The larger count applies to both. Do not exceed the file and record limits. Events and unselected requests also occupy space. If a plan is infeasible, stop and review the design before collecting data.
3. Independently fix the sampling method, workload, mix, region, time limits, missing-data procedure and release criteria. Retries or concurrent actions affected by the same incident can be dependent. Never test by replaying live business actions or by creating production traffic without approval. Never drop, duplicate, shorten or extend an export in response to the measured result.
4. Collect one complete trial. Reconcile counts with the independent source. Include all errors and related events. Missing records, a broken assumption, a changed build or a different count make the trial unsuitable. Keep the evidence even if it fails. Treat another attempt as a new decision with its own risk review.
5. Compare the export with the same targets. In the toolkit, keep the plan open, select **Open gateway log**, then **Check planned targets** and save the report. On the CLI supply the approved fingerprint from the independent record. Verify `evaluation.sample` against the original plan and inspect every check.

```sh
umask 077
node integrations/mcp/health/cli.mjs --plan targets.json > plan.json
```

In the measurement step, `APPROVED_BUDGET` must contain `sha256:` and 64 lowercase hexadecimal digits from the controlled approval record. Pinning compares the file bytes, including whitespace. The CLI checks the targets and optional digest before processing log records.

```sh
: "${APPROVED_BUDGET:?Supply the approved targets digest}"
node integrations/mcp/health/cli.mjs --input canary.ndjson --budget targets.json \
  --expect-budget "$APPROVED_BUDGET" > health.json
```

The planner exits 0 for a count within the mathematical limit, 1 when it cannot certify a supported count and 2 for an invalid request. The evaluator uses the [usual return codes](#read-the-report). A wrong digest is an input error. `record_limit` means the tail still exceeds the allocated risk at one million observations. `precision` means no decision was taken at the available precision. Neither can pass.

Choose one operation with a matching rule and one or more rate targets in `maxBad`. Each must be present in that rule with a ceiling from 1 to 999,999 ppm. Use integer counts from 0 to 64 and `riskPpm` from 1 to 100,000. The planner divides that risk among the selected rates. All request-based targets share a denominator. `maxPartialPagePpm` must be selected alone and counts directory pages. That estimate is conditional on observing a page. Separately check errors that prevent a page from being returned. `minimumRequests` also sets a floor for the planned count, including a page trial. Extra empirical rules can still block acceptance. Latency, event counts and unselected rates receive no statistical claim.
