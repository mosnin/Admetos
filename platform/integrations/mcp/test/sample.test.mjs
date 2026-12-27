import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { requestFields } from "../../../apps/mcp/src/telemetry.ts";
import { minimumTrials } from "../health/sample.mjs";
import { checkBudget, collectHealth, openBudget, planBudget } from "../health/aggregate.mjs";

const cli = fileURLToPath(new URL("../health/cli.mjs", import.meta.url));
const base = {
  schema: "admetos.mcp.budget/v2",
  rules: [{ operation: "all", minimumRequests: 1, maxServerFailurePpm: 1000, maxRateLimitedPpm: 2000 }],
  sample: { operation: "all", riskPpm: 50_000, maxBad: { maxServerFailurePpm: 0, maxRateLimitedPpm: 1 } },
};
const trial = (rule, maxBad) => ({ ...base, rules: [{ ...base.rules[0], ...rule }], sample: { ...base.sample, maxBad } });
const request = (status, props = {}) => JSON.stringify({
  service: "mcp", msg: "request", method: "POST", path: "/:workspace", ms: 1, status,
  ...requestFields({ "admetos.mcp.operation": "admetos_search", "admetos.mcp.outcome": "result", ...props }),
}) + "\n";
const data = (n, extra = "") => Buffer.from(request(200).repeat(n) + extra);
const read = (n, extra) => collectHealth([data(n, extra)]);

// A direct integer sum, with separate powers for each term. No rounding,
// factorization of the polynomial, small-tail approximation or factorials.
function accepts(n, ppm, k, risk, m) {
  const M = 1_000_000n, p = BigInt(ppm);
  let sum = 0n;
  for (let i = 0; i <= Math.min(k, n); i++) {
    let choose = 1n;
    for (let j = 1; j <= i; j++) choose = choose * BigInt(n - j + 1) / BigInt(j);
    sum += choose * p ** BigInt(i) * (M - p) ** BigInt(n - i);
  }
  return sum * M * BigInt(m) <= BigInt(risk) * M ** BigInt(n);
}

test("integer binomial tails certify both sides of the minimum, including exact ties", () => {
  for (const ppm of [25_000, 125_000, 333_333, 500_000, 900_000, 999_999]) {
    for (const k of [0, 1, 3, 8]) {
      for (const risk of [1, 10_000, 50_000, 100_000]) {
        for (const m of [1, 2, 4]) {
          const { minimumTrials: n } = minimumTrials(ppm, k, risk, m);
          assert.ok(n > k && n < 2000);
          assert.equal(accepts(n, ppm, k, risk, m), true);
          assert.equal(accepts(n - 1, ppm, k, risk, m), false);
        }
      }
    }
  }
  assert.equal(minimumTrials(900_000, 0, 100_000, 1).minimumTrials, 1);
  assert.equal(minimumTrials(900_000, 0, 99_999, 1).minimumTrials, 2);
  assert.equal(minimumTrials(1000, 0, 50_000, 1).minimumTrials, 2995);
  assert.equal(minimumTrials(1000, 1, 50_000, 1).minimumTrials, 4742);
  assert.equal(minimumTrials(100, 64, 50_000, 1).minimumTrials, 788043);
  assert.equal(minimumTrials(999_999, 64, 1, 5).minimumTrials, 66);
  assert.deepEqual(minimumTrials(1, 0, 50_000, 1), { minimumTrials: null, issue: "record_limit" });
});

test("one approved trial must meet its exact count, bad counts and all ordinary gates", async () => {
  const plan = planBudget(base);
  assert.deepEqual(plan.targets.map(r => r.minimumTrials), [3688, 2784]);
  assert.equal(plan.trials, 3688);
  assert.equal(plan.comparisons, 2);
  const good = await read(3687, request(429));
  assert.equal(checkBudget(good, base).ok, true);
  const legacy = { schema: "admetos.mcp.budget/v1", rules: base.rules };
  for (const altered of [await read(3687), await read(3689), await read(3687, request(500)),
    await read(3686, request(429).repeat(2)), await read(1)]) {
    assert.ok(checkBudget(altered, legacy).ok);
    assert.equal(checkBudget(altered, base).ok, false);
  }
  assert.equal(checkBudget(await read(3688, "malformed\n"), base).ok, false);
  const other = { ...base, rules: [...base.rules, { operation: "admetos_call", minimumRequests: 1, maxP95Ms: 4 }] };
  assert.equal(checkBudget(good, other).ok, false);
  assert.equal(checkBudget(good, trial({ maxP95Ms: 0 }, base.sample.maxBad)).ok, false);
  const more = trial({ minimumRequests: 4000 }, base.sample.maxBad);
  assert.equal(planBudget(more).trials, 4000);
  assert.equal(checkBudget(good, more).ok, false);
  const tooLarge = trial({ maxServerFailurePpm: 1 }, { maxServerFailurePpm: 0 });
  assert.equal(planBudget(tooLarge).feasible, false);
  assert.equal(checkBudget(await read(1), tooLarge).ok, false);
});

test("partial pages have a distinct denominator and cannot be replaced by successful requests", async () => {
  const budget = trial({ maxPartialPagePpm: 500_000 }, { maxPartialPagePpm: 0 });
  const plan = planBudget(budget);
  assert.equal(plan.denominator, "directoryPages");
  assert.equal(plan.trials, 5);
  const page = n => request(200, { "admetos.catalog.apps": 3, "admetos.catalog.unavailable": n });
  assert.ok(checkBudget(await read(30, page(0).repeat(5)), budget).ok);
  assert.equal(checkBudget(await read(5), budget).ok, false);
  assert.equal(checkBudget(await read(30, page(0).repeat(4) + page(1)), budget).ok, false);
  assert.throws(() => planBudget(trial({ maxPartialPagePpm: 500_000 }, { maxServerFailurePpm: 0, maxPartialPagePpm: 0 })));
});

test("empty, mismatched, unbounded and ambiguous trial definitions fail", async () => {
  for (const selection of [null, {}, { ...base.sample, operation: "admetos_call" }, { ...base.sample, riskPpm: 0 },
    { ...base.sample, riskPpm: 100001 }, { ...base.sample, unexpected: true },
    ...[{}, { maxP95Ms: 1 }, { maxToolErrorPpm: 2 }, { maxServerFailurePpm: 0.1 }, { maxServerFailurePpm: 65 },
      { maxServerFailurePpm: -1 }].map(maxBad => ({ ...base.sample, maxBad }))]) {
    assert.throws(() => planBudget({ ...base, sample: selection }));
  }
  for (const ppm of [0, 1_000_000]) assert.throws(() => planBudget(trial({ maxServerFailurePpm: ppm }, base.sample.maxBad)));
  assert.throws(() => planBudget({ ...base, schema: "admetos.mcp.budget/v1" }));
  assert.throws(() => planBudget({ schema: "admetos.mcp.budget/v1", rules: base.rules }));
  const text = JSON.stringify(base);
  for (const change of ['"riskPpm":1,"riskPpm":50000', '"riskPpm":5e4', '"riskPpm":50000.000000000001',
    '"risk\\u0050pm":50000']) {
    await assert.rejects(openBudget(Buffer.from(text.replace('"riskPpm":50000', change))));
  }
  await assert.rejects(openBudget(Buffer.alloc(65537)));
});

test("CLI plans without logs and checks exactly the approved bytes before consuming stdin", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "mcp-sample-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const run = args => spawnSync(process.execPath, [cli, ...args], { cwd, input: data(5), encoding: "utf8" });
  const target = trial({ maxServerFailurePpm: 500_000 }, { maxServerFailurePpm: 0 });
  const bytes = Buffer.from(JSON.stringify(target, null, 2));
  const path = join(cwd, "private.json");
  await writeFile(path, bytes);
  const planned = run(["--plan", path]);
  assert.equal(planned.status, 0);
  const before = JSON.parse(planned.stdout);
  assert.equal(before.budgetId, "sha256:" + createHash("sha256").update(bytes).digest("hex"));
  const stored = await openBudget(bytes);
  assert.deepEqual(before, stored.plan);
  stored.plan.trials = 1;
  assert.equal(stored.check(await read(1)).ok, false);
  stored.check(await read(5)).sample.trials = 2;
  assert.equal(stored.check(await read(2)).ok, false);
  assert.equal(before.trials, 5);
  const args = ["--input", "-", "--budget", path, "--expect-budget", before.budgetId];
  const after = run(args);
  assert.equal(after.status, 0);
  assert.deepEqual(JSON.parse(after.stdout).evaluation.sample, before);
  await writeFile(path, Buffer.concat([bytes, Buffer.from("\n")]));
  const changed = run(args);
  assert.equal(changed.status, 2);
  assert.equal(changed.stdout, "");
  assert.doesNotMatch(changed.stderr, /private|sha256:/);
  await writeFile(path, JSON.stringify(trial({ maxServerFailurePpm: 1 }, { maxServerFailurePpm: 0 })));
  assert.equal(run(["--plan", path]).status, 1);
  await writeFile(path, JSON.stringify({ schema: "admetos.mcp.budget/v1", rules: base.rules }));
  assert.equal(run(["--plan", path]).status, 2);
  await writeFile(path, "private raw input");
  for (const argv of [["--plan", path], ["--input", "-", "--budget", path]]) {
    const failed = run(argv);
    assert.equal(failed.status, 2);
    assert.equal(failed.stdout, "");
    assert.doesNotMatch(failed.stderr, /private|sha256:|SyntaxError|file:\/\//);
  }
});
