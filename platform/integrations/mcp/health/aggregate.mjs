// The Worker and offline tools share one closed vocabulary. No user id,
// time, trace, location, query or free-form message is retained here.
import {
  gatewayEvents, gatewayCauses, gatewayOperations, MCP_LOG_SCHEMA, requestFields, requestCounts,
} from "../../../apps/mcp/src/telemetry.ts";

export const maxMillis = 120_000;
export const maxBytes = 256 * 1024 * 1024;
const maxLine = 64 * 1024;
const maxRecords = 1_000_000;
const categories = ["all", "unclassified", ...gatewayOperations];
const causes = new Set(gatewayCauses);
const eventNames = new Set(gatewayEvents);
const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HTTP"]);
const number = (value, ceiling) => Number.isInteger(value) && value >= 0 && value <= ceiling;
const object = v => v && typeof v === "object" && !Array.isArray(v);
const count = (out, key) => { out[key] = (out[key] ?? 0) + 1; };

// Exact integer milliseconds through the ceiling, then one overflow bin.
// Never substitute the ceiling for an observation above it.
function group(operation) {
  const bins = new Uint32Array(maxMillis + 2);
  let slowest = 0;
  const totals = {
    operation, requests: 0, serverFailures: 0, clientErrors: 0, rateLimited: 0,
    toolErrors: 0, rpcErrors: 0, directoryPages: 0, partialPages: 0,
    outcomes: {}, protocols: {}, principals: {}, policy: {}, reservations: {}, recovery: {}, counts: {},
  };
  function add(ms, status, f) {
    totals.requests++;
    const bucket = Math.min(ms, maxMillis + 1);
    bins[bucket]++;
    slowest = Math.max(slowest, bucket);
    if (status >= 500 || status === undefined) totals.serverFailures++;
    if (status >= 400 && status < 500) totals.clientErrors++;
    if (status === 429) totals.rateLimited++;
    const outcome = f["admetos.mcp.outcome"];
    if (outcome === "tool_error") totals.toolErrors++;
    if (outcome === "rpc_error") totals.rpcErrors++;
    if (f["admetos.catalog.apps"] !== undefined) {
      totals.directoryPages++;
      if (f["admetos.catalog.unavailable"] > 0) totals.partialPages++;
    }
    for (const [key, dest] of fields) {
      const value = f[key];
      if (value !== undefined) count(totals[dest], value);
    }
    for (const name of requestCounts) {
      if (f[name] !== undefined) totals.counts[name] = (totals.counts[name] ?? 0) + f[name];
    }
  }
  function finish() {
    const ms = { overflow: bins[maxMillis + 1] };
    let cumulative = 0, rank = 0;
    const percentiles = [50, 95, 99];
    for (let i = 0; i <= slowest && rank < percentiles.length; i++) {
      cumulative += bins[i];
      while (rank < percentiles.length && 100 * cumulative >= percentiles[rank] * totals.requests) {
        ms["p" + percentiles[rank]] = i > maxMillis ? null : i;
        rank++;
      }
    }
    const c = key => totals.counts["admetos.catalog." + key] ?? 0;
    const reused = c("hits") + c("joined");
    return { ...totals, ms, metadata: { reused, attempts: reused + c("loads") + c("busy") } };
  }
  return { add, finish };
}

const fields = [
  ["admetos.mcp.protocol", "protocols"], ["admetos.mcp.outcome", "outcomes"], ["admetos.mcp.principal", "principals"],
  ["admetos.mcp.policy", "policy"], ["admetos.mcp.reservation", "reservations"], ["admetos.mcp.recovery", "recovery"],
];

/** Accept raw UTF-8 NDJSON as an async byte stream. A report with no
 * requests, invalid records or unrelated lines is never a clean sample. */
export async function collectHealth(chunks) {
  const groups = new Map();
  const events = {}, reasons = {};
  const quality = { records: 0, invalid: 0, unrelated: 0, eventRecords: 0, requestRecords: 0 };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const buffer = new Uint8Array(maxLine);
  let bytes = 0, used = 0, oversized = false;
  function accept(row) {
    if (!object(row)) return false;
    if (row.schema !== MCP_LOG_SCHEMA || row.service !== "mcp") {
      quality.unrelated++;
      return true;
    }
    if (row.msg !== "request" && row.msg !== "request failed") {
      if (!eventNames.has(row.event) || (row.cause !== undefined && !causes.has(row.cause))) return false;
      count(events, row.event);
      if (causes.has(row.cause)) count(reasons, row.cause);
      quality.eventRecords++;
      return true;
    }
    if (!methods.has(row.method) || row.path !== "/:workspace" || !number(row.ms, Number.MAX_SAFE_INTEGER)) return false;
    if (row.msg === "request failed" ? row.status !== undefined :
        !number(row.status, 599) || row.status < 100) return false;
    const f = requestFields(row);
    // Unknown values in a known category must not enter any bucket,
    // particularly a rate denominator. Ignore unrelated envelope fields.
    for (const name of Object.keys(row)) if (name.startsWith("admetos.") && !Object.hasOwn(f, name)) return false;
    if (f["admetos.catalog.apps"] !== undefined) {
      if (f["admetos.catalog.unavailable"] === undefined || f["admetos.catalog.unavailable"] > f["admetos.catalog.apps"]) return false;
    } else if (f["admetos.catalog.unavailable"] !== undefined) return false;
    const operation = f["admetos.mcp.operation"] ?? "unclassified";
    for (const op of ["all", operation]) {
      if (!groups.has(op)) groups.set(op, group(op));
      groups.get(op).add(row.ms, row.status, f);
    }
    quality.requestRecords++;
    return true;
  }
  function line() {
    let row;
    if (!oversized) {
      try {
        const text = decoder.decode(buffer.subarray(0, used)).trim();
        if (!text) { used = 0; return; }
        row = JSON.parse(text);
      } catch { /* Count the invalid record without repeating it. */ }
    }
    if (++quality.records > maxRecords) throw Error("Record limit");
    if (!accept(row)) quality.invalid++;
    used = 0;
    oversized = false;
  }
  for await (const chunk of chunks) {
    if (!(chunk instanceof Uint8Array) || (bytes += chunk.byteLength) > maxBytes) throw Error("Byte limit");
    for (let i = 0; i < chunk.length;) {
      const newline = chunk.indexOf(10, i);
      const end = newline === -1 ? chunk.length : newline;
      if (used + end - i > maxLine) oversized = true;
      if (!oversized) {
        buffer.set(chunk.subarray(i, end), used);
        used += end - i;
      }
      if (newline !== -1) line();
      i = end + 1;
    }
  }
  if (used || oversized) line();
  return {
    schema: "admetos.mcp.health/v1", clean: quality.requestRecords > 0 && !quality.invalid && !quality.unrelated,
    quality, maxMillis, events, reasons,
    operations: categories.filter(k => groups.has(k)).map(k => groups.get(k).finish()),
  };
}
const rates = {
  maxServerFailurePpm: ["serverFailures", "requests"],
  maxToolErrorPpm: ["toolErrors", "requests"],
  maxRpcErrorPpm: ["rpcErrors", "requests"],
  maxRateLimitedPpm: ["rateLimited", "requests"],
  maxPartialPagePpm: ["partialPages", "directoryPages"],
};
const times = { maxP95Ms: "p95", maxP99Ms: "p99" };
const limits = [...Object.keys(times), ...Object.keys(rates)];
const exact = (v, keys) => object(v) && Object.keys(v).every(k => keys.includes(k));

/** Targets must come from an operator. No service-wide SLO is
 * manufactured from the local fixtures. Keep rate comparisons integral. */
export function checkBudget(report, budget) {
  const reject = () => { throw Error("Invalid operator budget"); };
  if (!exact(budget, ["schema", "rules", "maxEvents"]) || budget.schema !== "admetos.mcp.budget/v1" ||
      !Array.isArray(budget.rules) || !budget.rules.length || budget.rules.length > categories.length ||
      (budget.maxEvents !== undefined && !exact(budget.maxEvents, gatewayEvents))) reject();
  const seen = new Set();
  const checks = [];
  for (const rule of budget.rules) {
    if (!exact(rule, ["operation", "minimumRequests", ...limits]) || !categories.includes(rule.operation) ||
        seen.has(rule.operation) || !number(rule.minimumRequests, maxRecords) || !rule.minimumRequests ||
        !limits.some(k => rule[k] !== undefined)) reject();
    const operation = rule.operation;
    seen.add(operation);
    const row = report.operations.find(r => r.operation === operation);
    const count = row?.requests ?? 0;
    checks.push({ operation, target: "minimumRequests", required: rule.minimumRequests, measured: count, ok: count >= rule.minimumRequests });
    for (const target of limits) {
      const ceiling = rule[target];
      if (ceiling === undefined) continue;
      if (times[target]) {
        if (!number(ceiling, maxMillis)) reject();
        const measured = row?.ms[times[target]] ?? null;
        checks.push({ operation, target, ceiling, measured, ok: measured !== null && measured <= ceiling });
      } else {
        if (!number(ceiling, 1_000_000)) reject();
        const [bad, total] = rates[target];
        const numerator = row?.[bad] ?? 0;
        const denominator = row?.[total] ?? 0;
        checks.push({ operation, target, ceiling, numerator, denominator,
          ok: denominator > 0 && numerator * 1_000_000 <= ceiling * denominator });
      }
    }
  }
  for (const [event, ceiling] of Object.entries(budget.maxEvents ?? {})) {
    if (!number(ceiling, maxRecords)) reject();
    const measured = report.events[event] ?? 0;
    checks.push({ event, ceiling, measured, ok: measured <= ceiling });
  }
  return { ok: report.clean && checks.every(c => c.ok), checks };
}
