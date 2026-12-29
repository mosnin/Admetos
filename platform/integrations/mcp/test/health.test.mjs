import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { eventFields, gatewayEvents, requestFields } from "../../../apps/mcp/src/telemetry.ts";
import { checkBudget, collectHealth, maxMillis } from "../health/aggregate.mjs";

const cli = fileURLToPath(new URL("../health/cli.mjs", import.meta.url));
const request = (ms, extra = {}) => ({
  level: "info", service: "mcp", msg: "request", method: "POST", path: "/:workspace", status: 200, ms,
  traceId: "private-reference", ...requestFields({ "admetos.mcp.operation": "admetos_search",
    "admetos.mcp.outcome": "result", "admetos.catalog.apps": 5, "admetos.catalog.unavailable": 0 }),
  ...extra,
});
const event = name => ({ service: "mcp", msg: "gateway", ...eventFields({ event: name, reason: "timed out" }) });
const ndjson = rows => Buffer.from(rows.map(v => JSON.stringify(v)).join("\r\n"));
const budget = rule => ({ schema: "admetos.mcp.budget/v1", rules: [{ operation: "all", minimumRequests: 1, ...rule }] });

test("can stop a canary on a policy mismatch independently of other service failures", async () => {
  const targets = { ...budget({ maxP95Ms: 20 }), maxEvents: { "mcp.policy_mismatch": 0 } };
  const rows = [request(10), event("mcp.policy_unavailable")];
  assert.equal(checkBudget(await collectHealth([ndjson(rows)]), targets).ok, true);
  const mismatch = { service: "mcp", msg: "gateway", ...eventFields({ event: "mcp.policy_mismatch", failed: "closed",
    caller: "private", receipt: "private", policy: "private", traceId: "private" }) };
  assert(!JSON.stringify(mismatch).includes("private"));
  const report = await collectHealth([ndjson([...rows, mismatch])]);
  assert(report.clean);
  assert.equal(report.events["mcp.policy_mismatch"], 1);
  assert.equal(checkBudget(report, targets).ok, false);
});

test("the vocabulary accounts for every gateway event emitted by the service", async () => {
  const found = new Set();
  for (const module of ["gateway", "autonomy", "decisions", "index", "journal"]) {
    const raw = await readFile(new URL("../../../apps/mcp/src/" + module + ".ts", import.meta.url), "utf8");
    for (const m of raw.matchAll(/"(mcp\.\w+)"/g)) found.add(m[1]);
  }
  assert.deepEqual([...found, "mcp.other"].sort(), [...gatewayEvents].sort());
});

test("streaming and sorting agree for every sample size, ties and overflow", async () => {
  for (const length of [1, 2, 3, 19, 20, 21, 99, 100, 101, 103, 2503]) {
    const series = Array.from({ length }, (_, i) => i % 89 === 0 ? maxMillis + 1 : (i * i * 617) % 147);
    const sorted = series.slice().sort((a,b) => a-b);
    const bytes = ndjson(series.map(t => request(t)));
    function* pieces() { for (let n = 0; n < bytes.length; n += 37) yield bytes.subarray(n, n + 37); }
    const report = await collectHealth(pieces());
    assert.equal(report.clean, true);
    assert.equal(report.quality.requestRecords, length);
    assert.equal(report.operations.length, 2);
    for (const { ms } of report.operations) {
      for (const q of [50, 95, 99]) {
        const truth = sorted[Math.ceil(q * length / 100) - 1];
        assert.equal(ms["p" + q], truth <= maxMillis ? truth : null);
      }
      assert.equal(ms.overflow, sorted.filter(t => t > maxMillis).length);
    }
    const target = checkBudget(report, budget({ maxP99Ms: maxMillis }));
    assert.equal(target.ok, report.operations[0].ms.p99 !== null);
  }
});

test("separates error classes, quality, availability and event counts without retaining raw values", async () => {
  const rows = [request(11, {
    "admetos.catalog.hits": 4, "admetos.catalog.busy": 1, "admetos.catalog.loads": 3, "admetos.catalog.joined": 2,
    "admetos.catalog.unavailable": 2, "admetos.mcp.outcome": "tool_error", "admetos.mcp.policy": "deny",
    private: "secret value Ω", user: "Alice", key: { nested: "customer demo" },
  }), request(12, { "admetos.mcp.operation": "admetos_describe", "admetos.mcp.outcome": "rpc_error", status: 429 }),
  request(13, { status: 503, "admetos.mcp.operation": "product_call", "admetos.mcp.outcome": "gateway_error" }),
  request(14, { msg: "request failed", status: undefined, "admetos.mcp.operation": undefined, "admetos.mcp.outcome": undefined }),
  event("mcp.operation_unacknowledged"), event("mcp.call_indeterminate")];
  const data = ndjson(rows);
  const report = await collectHealth([...data].map(n => Uint8Array.of(n)));
  assert.deepEqual(report, await collectHealth([data]));
  assert.doesNotMatch(JSON.stringify(report), /secret|Alice|Ω|customer|private/);
  const all = report.operations[0];
  assert.deepEqual([all.requests, all.serverFailures, all.clientErrors, all.rateLimited, all.toolErrors, all.rpcErrors], [4,2,1,1,1,1]);
  assert.deepEqual([all.partialPages, all.directoryPages, all.policy.deny], [1,4,1]);
  assert.deepEqual(all.metadata, { reused: 6, attempts: 10 });
  assert.equal(report.reasons.deadline, 2);
  assert.equal(report.events["mcp.call_indeterminate"], 1);
  assert.equal(report.operations.find(o => o.operation === "unclassified").requests, 1);
  const rule = { maxP95Ms: 14, maxServerFailurePpm: 500_000, maxPartialPagePpm: 250_000, maxToolErrorPpm: 250_000 };
  assert.equal(checkBudget(report, budget(rule)).ok, true);
  for (const k of Object.keys(rule)) assert.equal(checkBudget(report, budget({ ...rule, [k]: rule[k] - 1 })).ok, false);
  assert.equal(checkBudget(report, { ...budget(rule), maxEvents: { "mcp.call_indeterminate": 0 } }).ok, false);
  const fraction = await collectHealth([ndjson(rows.slice(0,3))]);
  assert.equal(checkBudget(fraction, budget({ maxServerFailurePpm: 333_333 })).ok, false);
  assert.equal(checkBudget(fraction, budget({ maxServerFailurePpm: 333_334 })).ok, true);
});

test("insufficient samples and missing denominators never meet a target", async () => {
  const report = await collectHealth([ndjson([request(1, { "admetos.catalog.apps": undefined, "admetos.catalog.unavailable": undefined })])]);
  for (const rule of [{ minimumRequests: 2, maxP95Ms: 10 }, { operation: "admetos_call", maxP95Ms: 10 }, { maxPartialPagePpm: 0 }]) {
    assert.equal(checkBudget(report, budget(rule)).ok, false);
  }
  for (const bad of [null, {}, budget({}), budget({ operation: "private-account", maxP95Ms: 3 }), budget({ maxP95Ms: maxMillis + 1 }),
    budget({ maxToolErrorPpm: 0.2 }), budget({ maxRateLimitedPpm: -1 }), budget({ maxServerFailurePpm: 1e7 }),
    { ...budget({ maxP95Ms: 10 }), maxEvents: { customer: 10 } }, { ...budget({}), rules: [] },
    { ...budget({}), rules: [...budget({ maxP95Ms: 2 }).rules, ...budget({ maxP99Ms: 3 }).rules] }]) {
    assert.throws(() => checkBudget(report, bad));
  }
});

test("rejects invalid UTF-8, oversized records, unrelated data and unsupported classifications without echo", async () => {
  const data = ndjson([request(0), request(0, { "admetos.mcp.operation": "private", status: 501 }),
    request(7, { status: null }), request(5, { "admetos.catalog.unavailable": 9 }), null, { different: "private" }]);
  const report = await collectHealth([Buffer.alloc(65537, 65), Buffer.from("\n\n"), Buffer.of(255, 10), data]);
  assert.deepEqual(report.quality, { records: 8, invalid: 6, unrelated: 1, requestRecords: 1, eventRecords: 0 });
  assert.equal(report.clean, false);
  assert.equal(checkBudget(report, budget({ maxP95Ms: 10 })).ok, false);
  assert.equal((await collectHealth([])).clean, false);
  assert.equal((await collectHealth([ndjson([event("mcp.policy_unavailable")])])).clean, false);
  assert.doesNotMatch(JSON.stringify(report), /private|AAAAA/);
});

test("local CLI accepts files and stdin and fails closed on missing, malformed or out-of-budget samples", async () => {
  const dir = await mkdtemp(join(tmpdir(), "health-"));
  const sample = ndjson([request(5), request(8)]);
  const run = (args, input = sample) => spawnSync(process.execPath, [cli, ...args], { input, encoding: "utf8", cwd: dir });
  try {
    await writeFile(join(dir, "raw.ndjson"), sample);
    await writeFile(join(dir, "pass"), JSON.stringify(budget({ maxP95Ms: 8 })));
    await writeFile(join(dir, "fail"), JSON.stringify(budget({ maxP95Ms: 7 })));
    const ok = run(["--input", "raw.ndjson", "--budget", "pass"]);
    assert.equal(ok.status, 0);
    assert.equal(JSON.parse(ok.stdout).evaluation.ok, true);
    assert.equal(run(["--input", "-", "--budget", "fail"]).status, 1);
    const invalid = run(["--input", "-"], "private raw input");
    assert.equal(invalid.status, 1);
    assert.doesNotMatch(invalid.stdout + invalid.stderr, /private/);
    const missing = run(["--input", "private-file"]);
    assert.equal(missing.status, 2);
    assert.doesNotMatch(missing.stdout + missing.stderr, /private-file/);
    assert.equal(run(["--input", "-", "--budget", "raw.ndjson"]).status, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
