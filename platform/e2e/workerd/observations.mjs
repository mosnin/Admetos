// Verify the real Worker console, including both replicas. Keep only bounded
// gateway messages in this fixture. Never repeat raw records in a test failure.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { collectHealth } from "../../integrations/mcp/health/aggregate.mjs";
import { gatewayCauses, requestFields, eventFields } from "../../apps/mcp/src/telemetry.ts";

const envelope = new Set(["service", "time", "level", "msg", "traceId", "spanId", "parentSpanId"]);
const http = new Set(["method", "path", "status", "ms"]);
const kinds = new Set(["gateway", "journal", "decisions", "meters", "approval state unavailable for the console"]);
const valid = (v, length) => v === undefined || (typeof v === "string" && v.length === length && /^[0-9a-f]+$/.test(v));

function check(row, request) {
  if (!valid(row.traceId, 32) || !valid(row.spanId, 16) || !valid(row.parentSpanId, 16) ||
      !["info", "error", "warn"].includes(row.level) ||
      typeof row.time !== "string" || !/^[\d-]{10}T[\d:.]{12}Z$/.test(row.time)) return false;
  if (!request && (!kinds.has(row.msg) || row.event === "mcp.other")) return false;
  const allowed = request ? requestFields(row) : eventFields(row);
  if (!request && gatewayCauses.includes(row.cause)) allowed.cause = row.cause;
  return Object.keys(row).every(k => envelope.has(k) || (request && http.has(k)) ||
    (Object.hasOwn(allowed, k) && row[k] === allowed[k]));
}

export function observations() {
  let expected = 0, seen = 0, invalid = 0;
  const lines = [];
  return {
    request() { expected++; },
    capture({ message }) {
      if (!message.startsWith("{")) return;
      let row;
      try { row = JSON.parse(message); } catch { invalid++; return; }
      if (row.service !== "mcp") return;
      const request = row.msg === "request" || row.msg === "request failed";
      if (request) seen++;
      if (message.length > 4096 || lines.length >= 4096 || !check(row, request)) { invalid++; return; }
      lines.push(new TextEncoder().encode(message + "\n"));
    },
    async health() {
      // The workerd console travels on a pipe independent of dispatchFetch.
      for (let i = 0; seen < expected && !invalid && i < 100; i++) await delay(25);
      assert.equal(invalid, 0, "Unexpected fields in local gateway telemetry");
      assert.equal(seen, expected, "Expected one request summary per local dispatch");
      const report = await collectHealth(lines);
      assert.equal(report.clean, true, "Local gateway emitted invalid records");
      assert.equal(report.quality.requestRecords, expected);
      return report;
    },
  };
}
