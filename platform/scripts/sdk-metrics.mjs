// Install and build the example first. Every SDK import comes from its private dependencies.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const project = resolve(process.argv[2]);
const require = createRequire(join(project, "package.json"));
const installed = name => {
  const path = require.resolve(name);
  assert(path.startsWith(project + sep), "Use the self-contained app");
  return import(pathToFileURL(path).href);
};
const { serviceMetrics } = await installed("@admetos/sdk/metrics");


// Synthetic cardinality bound, including valid dimension combinations absent from current handlers.
// The signed SDK conformance cases exercise the actual service paths separately.
const name = "field-notes";
const meter = serviceMetrics(name);
const snapshot = (target = meter) => ({ stats: target.stats(), body: target.otlp() });
const request = role => meter.onService({ role, phase: "request" });
const reserve = role => meter.onService({ role, phase: "reserve" });
const release = (role, durationMs, afterResponse) =>
  meter.onService({ role, phase: "release", durationMs, afterResponse });
const respond = (role, actor, operation, outcome, durationMs, reserved) =>
  meter.onService({ role, phase: "response", actor, operation, outcome, durationMs, reserved });

request("app");
reserve("app");
respond("app", "person", "read", "deadline", 15, true);
request("app");
reserve("app");
request("app");
const early = snapshot();
const detached = JSON.stringify(early);
release("app", 100, true);
respond("app", "unknown", "unknown", "busy", 0, false);
release("app", 2, false);
respond("app", "agent", "change", "ok", 4, false);

for (const role of ["app", "ingress", "owner"]) {
  for (const actor of ["unknown", "person", "agent"]) {
    for (const operation of ["unknown", "control", "read", "change"]) {
      for (const outcome of ["ok", "invalid", "denied", "refused", "busy", "upstream", "error", "deadline", "cancelled"]) {
        request(role);
        reserve(role);
        const late = outcome === "cancelled";
        if (!late) release(role, 9, false);
        respond(role, actor, operation, outcome, 10, late);
        if (late) release(role, 12, true);
      }
    }
  }
}

for (const operation of ["initialize", "initialized", "list", "call", "approval", "events", "publish", "token"]) {
  for (const result of [{status: 200}, {status: 403}, {status: 429}, {status: 503},
    {error: "aborted"}, {error: "deadline_exceeded"}]) {
    meter.onRequest({ operation, attempt: result.status === 503 ? 2 : 1,
      durationMs: 10, traceId: "never-export", ...result });
  }
}
function edge(durationMs) {
  meter.onRequest({ operation: "call", attempt: 1, status: 200, durationMs, traceId: "never-export" });
}
edge(0);
for (const ms of [1, 2.5, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, 60000, 120000]) {
  for (const d of [-0.25, 0, 0.25]) edge(ms + d);
}
// Neither an unknown phase nor a malformed attempt may create a series.
meter.onService({ role: "never-export", phase: "request" });
meter.onRequest({ operation: "never-export", durationMs: 1, attempt: 1, status: 200, traceId: "never-export" });
const full = snapshot(), restart = snapshot(serviceMetrics(name));
assert.equal(JSON.stringify(early), detached);
assert.equal(full.stats.series, 426);
const packets = { experiment: 1, node: process.version, early, full, restart };
assert(!JSON.stringify(packets).includes("never-export"));
console.log(JSON.stringify(packets));
