import { SDK_VERSION } from "./version.js";
import type { RequestMetric } from "./transport.js";
import type { ServiceMetric, ServiceRole, ServiceActor, ServiceOperation, ServiceOutcome } from "./service-observation.js";

export type { RequestMetric, ServiceMetric, ServiceRole, ServiceActor, ServiceOperation, ServiceOutcome };
export { measureAdmission, type AdmissionPressure, type PrefixPressure } from "./pressure.js";

// Each array is also the runtime boundary on data-point cardinality.
const roles: ServiceRole[] = ["app", "ingress", "owner"];
const actors: ServiceActor[] = ["unknown", "person", "agent"];
const operations: ServiceOperation[] = ["unknown", "control", "read", "change"];
const outcomes: ServiceOutcome[] = ["ok", "invalid", "denied", "refused", "busy", "upstream", "error", "deadline", "cancelled"];
const requests: RequestMetric["operation"][] = ["initialize", "initialized", "list", "call", "approval", "events", "publish", "token"];
const bounds = [1, 2.5, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, 60000, 120000];
const validTime = (ms: number) => Number.isFinite(ms) && ms >= 0 && ms <= Number.MAX_SAFE_INTEGER;
const wallTime = () => BigInt(Date.now()) * 1_000_000n;
const label = (key: string, stringValue: string) => ({ key, value: { stringValue } });
const attributes = (keys: string[], tuple: string) => {
  const values = tuple.split("/");
  return keys.map((k, i) => label("admetos." + k, values[i]!));
};

class Histogram {
  count = 0;
  ms = 0;
  readonly buckets = new Float64Array(bounds.length + 1);

  add(ms: number) {
    let index = 0;
    while (index < bounds.length && ms > bounds[index]!) index++;
    this.buckets[index]! += 1;
    this.count++;
    this.ms += ms;
  }
}

function observe(series: Map<string, Histogram>, key: string, duration: number) {
  let h = series.get(key);
  if (!h) {
    h = new Histogram();
    series.set(key, h);
  }
  h.add(duration);
}

type Live = { started: number; pending: number; held: number; late: number };
const point = () => ({ started: 0, pending: 0, held: 0, late: 0 });

export interface ServiceStats {
  /** Matched MCP requests. */
  received: number;
  /** Waiting for this endpoint's reply. */
  outstanding: number;
  /** Reservations still in use, including afterResponse. */
  reserved: number;
  /** A reply has already been produced while work continues. */
  afterResponse: number;
  attempts: number;
  dropped: number;
  /** Distinct data points in one OTLP collection, independent of the number of users. */
  series: number;
}

/** One process-local meter per service instance. No timers, network, spans, event archive or global registration. */
export interface ServiceMetrics {
  /** Attach to serveApp or routeApp for the entire lifetime of that endpoint. */
  onService(event: ServiceMetric): void;
  /** Attach to typed clients. Counts the reported attempts. Does not retain trace ids. */
  onRequest(event: RequestMetric): void;
  stats(): ServiceStats;
  /** A new OTLP/HTTP JSON metrics request body. Serialize and ship privately with the host's exporter. */
  otlp(): { resourceMetrics: unknown[] };
}

/**
 * Create a bounded set of cumulative OpenTelemetry metrics. Pick a fixed service name
 * from deployment configuration. A fresh instance starts a separate stream.
 */
export function serviceMetrics(service: string): ServiceMetrics {
  if (typeof service !== "string" || !/^[a-z][a-z0-9-]{1,39}$/.test(service)) {
    throw new TypeError("Expected a fixed deployment service name");
  }
  const instance = crypto.randomUUID();
  const start = wallTime();
  let last = start;
  const live = new Map<ServiceRole, Live>();
  const replies = new Map<string, number>();
  const responseTime = new Map<string, Histogram>();
  const reservations = new Map<string, Histogram>();
  const clientTime = new Map<string, Histogram>();
  const retries = new Map<string, number>();
  let attempts = 0, dropped = 0;

  function server(event: ServiceMetric): boolean {
    const { role } = event;
    if (!roles.includes(role)) return false;
    let local = live.get(role);
    if (event.phase === "request") {
      if (!local) live.set(role, local = point());
      local.started++;
      local.pending++;
      return true;
    }
    if (!local) return false;
    const heldBeforeReply = local.held - local.late;
    switch (event.phase) {
      case "reserve":
        if (heldBeforeReply >= local.pending) return false;
        local.held++;
        return true;
      case "release": {
        const { durationMs, afterResponse } = event;
        if (!validTime(durationMs) || typeof afterResponse !== "boolean" ||
            (afterResponse ? local.late : heldBeforeReply) < 1) return false;
        observe(reservations, role + (afterResponse ? "/after" : "/before"), durationMs);
        local.held--;
        if (afterResponse) local.late--;
        return true;
      }
      case "response": {
        const { actor, operation, outcome, durationMs, reserved } = event;
        if (!actors.includes(actor) || !operations.includes(operation) || !outcomes.includes(outcome) ||
            !validTime(durationMs) || typeof reserved !== "boolean" ||
            (reserved ? heldBeforeReply : local.pending - heldBeforeReply) < 1) return false;
        const key = role + "/" + actor + "/" + operation + "/" + outcome;
        replies.set(key, (replies.get(key) ?? 0) + 1);
        observe(responseTime, role + "/" + outcome, durationMs);
        local.pending--;
        if (reserved) local.late++;
        return true;
      }
      default: return false;
    }
  }

  function client(event: RequestMetric): boolean {
    const { operation, status, attempt, durationMs, error } = event;
    if (!requests.includes(operation) || !Number.isSafeInteger(attempt) || attempt < 1 ||
        !validTime(durationMs) || (status === undefined ? error === undefined :
          !Number.isInteger(status) || status < 100 || status > 599)) return false;
    // No transport error or status is ever used verbatim as a label.
    const result = error === "aborted" ? "cancelled" : error === "deadline_exceeded" ? "deadline"
      : status === 429 || error === "rate_limited" ? "busy"
      : status !== undefined && status >= 400 && status < 500 ? "rejected"
      : error === undefined && status !== undefined && status >= 200 && status < 300 ? "ok" : "error";
    observe(clientTime, operation + "/" + result, durationMs);
    attempts++;
    if (attempt > 1) retries.set(operation, (retries.get(operation) ?? 0) + 1);
    return true;
  }

  function stats(): ServiceStats {
    let received = 0, outstanding = 0, reserved = 0, afterResponse = 0;
    for (const item of live.values()) {
      received += item.started;
      outstanding += item.pending;
      reserved += item.held;
      afterResponse += item.late;
    }
    return { received, outstanding, reserved, afterResponse, attempts, dropped,
      series: live.size * 4 + replies.size + responseTime.size + reservations.size + clientTime.size + retries.size + 1 };
  }

  function otlp() {
    const time = wallTime();
    // A coarse wall clock may repeat or move backwards. Keep a strict local collection order.
    last = time > last ? time : last + 1n;
    const timeUnixNano = String(last);
    const interval = { startTimeUnixNano: String(start), timeUnixNano };
    const metrics: object[] = [];
    function add(name: string, unit: string, data: object) {
      metrics.push({ name: "admetos.sdk." + name, unit, ...data });
    }
    function histogram(name: string, series: Map<string, Histogram>, keys: string[]) {
      if (!series.size) return;
      const dataPoints = Array.from(series, ([tuple, row]) => ({
        ...interval, attributes: attributes(keys, tuple), count: String(row.count), sum: row.ms / 1000,
        bucketCounts: Array.from(row.buckets, String), explicitBounds: bounds.map(ms => ms / 1000),
      }));
      add(name, "s", { histogram: { aggregationTemporality: 2, dataPoints } });
    }
    function counter(name: string, unit: string, entries: Iterable<[string, number]>, keys: string[]) {
      const dataPoints = Array.from(entries, ([tuple, n]) => ({
        ...interval, attributes: attributes(keys, tuple), asInt: String(n),
      }));
      if (dataPoints.length) add(name, unit, { sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints } });
    }
    function gauge(name: string, field: keyof Live) {
      const dataPoints = Array.from(live, ([role, row]) => ({
        timeUnixNano, attributes: attributes(["role"], role), asInt: String(row[field]),
      }));
      if (dataPoints.length) add("mcp." + name, "{request}", { gauge: { dataPoints } });
    }
    counter("mcp.requests", "{request}", Array.from(live, ([role, row]) => [role, row.started]), ["role"]);
    gauge("outstanding", "pending");
    gauge("reserved", "held");
    gauge("after_response", "late");
    counter("mcp.responses", "{response}", replies, ["role", "actor", "operation", "outcome"]);
    histogram("mcp.response.duration", responseTime, ["role", "outcome"]);
    histogram("mcp.reservation.duration", reservations, ["role", "release"]);
    histogram("client.attempt.duration", clientTime, ["operation", "outcome"]);
    counter("client.retries", "{attempt}", retries, ["operation"]);
    counter("metrics.dropped", "{observation}", [["", dropped]], []);
    return {
      resourceMetrics: [{
        resource: { attributes: [
          label("service.name", service), label("service.namespace", "admetos"), label("service.instance.id", instance),
        ] },
        scopeMetrics: [{ scope: { name: "@admetos/sdk", version: SDK_VERSION }, metrics }],
      }],
    };
  }
  return Object.freeze({
    onService(event: ServiceMetric) { try { if (!server(event)) dropped++; } catch { dropped++; } },
    onRequest(event: RequestMetric) { try { if (!client(event)) dropped++; } catch { dropped++; } },
    stats, otlp,
  });
}
