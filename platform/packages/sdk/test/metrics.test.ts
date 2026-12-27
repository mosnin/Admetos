import { afterEach, expect, it, vi } from "vitest";
import { address, admission, geometry, homeOf } from "../src/geometry.js";
import { rangeAdmission } from "../src/ranges.js";
import { measureAdmission, serviceMetrics, type ServiceMetric } from "../src/metrics.js";
import { requestJson } from "../src/transport.js";

const org = "org_example1";
const a = "urn:admetos:demo:profile:3642";
const b = "urn:admetos:demo:profile:6899";
const all = { total: 3, perWorkspace: 3, perCell: 3 };
const other = Array.from({ length: 32 }, (_, i) => "urn:admetos:demo:profile:" + i)
  .find(id => homeOf(org, id) >>> 23 !== homeOf(org, a) >>> 23)!;
afterEach(() => vi.restoreAllMocks());

it("separates unplaced and busy work and never converts a released charge into another offer", () => {
  const meter = measureAdmission(admission({ ...all, perWorkspace: 1 }), 3);
  const slot = meter.prepare()!, denied = meter.prepare()!, loose = meter.prepare()!;
  expect(meter.prepare()).toBeUndefined();
  expect(slot.identify(org)).toBe(true);
  expect(denied.identify(org)).toBe(false);
  denied.release();
  const held = meter.snapshot();
  expect(held).toMatchObject({ offered: 4, totalDenied: 1, workspaceDenied: 1, pending: 2, active: 2, peak: 3 });
  const charge = slot.enter(a);
  expect(charge.ok).toBe(true);
  loose.release();
  loose.release();
  expect(meter.snapshot(0)).toMatchObject({ pending: 0, unplaced: 1, active: 1,
    cells: [{ accepted: 1, refused: 0, active: 1, peak: 1 }] });
  if (charge.ok) charge.release();
  slot.release();
  expect(meter.snapshot(0).cells[0]!.active).toBe(0);
  expect(held.pending).toBe(2);
  expect(() => slot.enter(a)).toThrow();
  expect(() => meter.snapshot(4)).toThrow();
  expect(() => measureAdmission(admission(all), 13)).toThrow();
});

it("compares simultaneous and disjoint peaks without changing the base cut", () => {
  function run(overlap: boolean) {
    const gate = admission(all);
    const watched = measureAdmission(gate, 12);
    const place = (id: string) => {
      const held = watched.prepare()!;
      expect(held.identify(org)).toBe(true);
      expect(held.enter(id).ok).toBe(true);
      return held;
    };
    const left = place(a);
    const initial = geometry();
    expect(gate.regroup(initial.layout.revision, initial.split("")).kind).toBe("applied");
    if (!overlap) left.release();
    const right = place(other);
    left.release();
    expect(gate.stats().active).toBe(1);
    const result = [watched.snapshot(0), watched.snapshot(1)];
    right.release();
    expect(watched.snapshot().cells.length).toBe(4096);
    expect(gate.stats().active).toBe(0);
    return result.map(s => s.cells);
  }
  const [same, one] = run(true), [different, two] = run(false);
  expect(one).toEqual(two);
  expect(same).toEqual([{ accepted: 2, refused: 0, active: 1, peak: 2 }]);
  expect(different).toEqual([{ accepted: 2, refused: 0, active: 1, peak: 1 }]);
});

it("charges colliding records on their respective interval gates and retains the private app binding", () => {
  const partition = { rangeVersion: 1 as const, appId: "demo", prefix: "", boundaries: [address(org, b)] };
  const gate = rangeAdmission(admission(all), { revision: 1, partition, limits: [1, 1] });
  const observed = measureAdmission(gate, 12);
  expect(observed.appId).toBe("demo");
  const place = (name: string) => {
    const slot = observed.prepare()!;
    slot.identify(org);
    return slot.enter(name);
  };
  const one = place(a), two = place(b);
  expect(place(a)).toEqual({ ok: false, reason: "cell" });
  expect(observed.snapshot().cells.filter(cell => cell.accepted)).toEqual([{ accepted: 2, refused: 1, active: 2, peak: 2 }]);
  expect(gate.stats().byPosition).toEqual([1, 1]);
  gate.retire();
  expect(observed.prepare()).toBeUndefined();
  if (one.ok) one.release();
  if (two.ok) two.release();
  expect(gate.stats().phase).toBe("retired");
  expect(observed.snapshot(0)).toMatchObject({ offered: 4, totalDenied: 1, active: 0, unplaced: 0 });
});

it("accounts for a failed placement without changing the exception or holding capacity", () => {
  const broken = new Error("failed before handoff");
  const watch = measureAdmission({ prepare: () => { throw broken; } });
  expect(() => watch.prepare()).toThrow(broken);
  expect(watch.snapshot()).toMatchObject({ unplaced: 1, active: 0 });
  const gate = admission(all), obs = measureAdmission(gate);
  const first = obs.prepare()!;
  expect(() => first.identify("")).toThrow();
  const next = obs.prepare()!;
  expect(next.identify(org)).toBe(true);
  expect(() => next.enter("")).toThrow();
  expect(obs.snapshot()).toMatchObject({ offered: 2, unplaced: 2, active: 0 });
  expect(gate.stats().active).toBe(0);
});

it("never assigns a mismatched custom ticket to the wrong cell", () => {
  const bad = { ...geometry().route(org, a), home: 2 ** 24 };
  let releases = 0;
  const gate = measureAdmission({ prepare: () => ({
    identify: () => true,
    enter: () => ({ ok: true, route: bad, release: () => { releases++; } }),
    release() { releases++; },
  }) }, 2);
  const slot = gate.prepare()!;
  slot.identify(org);
  const ticket = slot.enter(a);
  expect(ticket.ok && ticket.route).toBe(bad);
  expect(gate.snapshot(0)).toMatchObject({ active: 1, pending: 1, cells: [{ accepted: 0, active: 0 }] });
  expect(() => slot.enter(a)).toThrow();
  if (ticket.ok) ticket.release();
  slot.release();
  expect(gate.snapshot()).toMatchObject({ active: 0, unplaced: 1, offered: 1 });
  expect(releases).toBe(1);
});

const role = "app";
const begin = { role, phase: "request" } as const;
const reserve = { role, phase: "reserve" } as const;
const reply = { role, phase: "response", actor: "agent", operation: "read", outcome: "ok", reserved: false, durationMs: 1 } as const;
const release = { role, phase: "release", durationMs: 2, afterResponse: false } as const;

it("keeps cumulative observations private and earlier exports detached even on repeated wall time", () => {
  vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const meter = serviceMetrics("field-notes");
  const body = () => JSON.parse(JSON.stringify(meter.otlp())).resourceMetrics[0];
  const series = (name: string) => body().scopeMetrics[0].metrics.find((m: { name: string }) => m.name === "admetos.sdk." + name);
  const events = [begin, reserve, { ...reply, reserved: true, outcome: "cancelled" } as const];
  events.forEach(meter.onService);
  expect(meter.stats()).toMatchObject({ received: 1, outstanding: 0, afterResponse: 1, reserved: 1, dropped: 0 });
  const prior = meter.otlp(), before = JSON.stringify(prior);
  const data = series("mcp.after_response").gauge.dataPoints[0];
  expect(data.asInt).toBe("1");
  meter.onService({ ...release, afterResponse: true });
  expect(meter.stats()).toMatchObject({ afterResponse: 0, reserved: 0 });
  const later = series("mcp.after_response").gauge.dataPoints[0];
  expect(later.asInt).toBe("0");
  expect(BigInt(later.timeUnixNano)).toBeGreaterThan(BigInt(data.timeUnixNano));
  expect(JSON.stringify(prior)).toBe(before);
  const resource = body().resource;
  expect(resource.attributes[0].value.stringValue).toBe("field-notes");
  expect(resource).not.toEqual(JSON.parse(JSON.stringify(serviceMetrics("field-notes").otlp())).resourceMetrics[0].resource);
});

it("bins exact edges inclusively in seconds and counts a read retry once per attempt", async () => {
  const meter = serviceMetrics("client");
  for (const durationMs of [0, 1, 1.01, 2.5, 2.501, 5, 120_000, 120_001]) {
    meter.onRequest({ durationMs, operation: "list", status: 200, traceId: "private", attempt: 1 });
  }
  let tries = 0;
  const client = { token: "test", onRequest: meter.onRequest, fetch: async () =>
    ++tries === 1 ? new Response(null, { status: 503, headers: { "Retry-After": "0" } }) : Response.json({ ok: true }) };
  expect(await requestJson(client, { operation: "events", url: "https://events.example/v1" })).toEqual({ ok: true });
  const results = JSON.parse(JSON.stringify(meter.otlp())).resourceMetrics[0].scopeMetrics[0].metrics;
  const find = (suffix: string) => results.find((m: { name: string }) => m.name.endsWith(suffix));
  const [rows, first, second] = find("attempt.duration").histogram.dataPoints;
  expect(rows.explicitBounds.slice(0, 3)).toEqual([0.001, 0.0025, 0.005]);
  expect(rows.bucketCounts.slice(0, 3)).toEqual(["2", "2", "2"]);
  expect(rows.bucketCounts.slice(-2)).toEqual(["1", "1"]);
  expect(rows.bucketCounts).toHaveLength(rows.explicitBounds.length + 1);
  expect(rows.count).toBe("8");
  expect(rows.sum).toBeCloseTo(240.013011);
  expect([first.count, second.count]).toEqual(["1", "1"]);
  expect(find("client.retries").sum.dataPoints[0].asInt).toBe("1");
  expect(meter.stats()).toMatchObject({ attempts: 10, dropped: 0 });
  expect(JSON.stringify(results)).not.toContain("private");
});

it("never grows a stream from an unknown dimension, release order or non-finite time", () => {
  expect(() => serviceMetrics("Test@invalid.example")).toThrow();
  const meter = serviceMetrics("notes");
  const invalid = (event: unknown) => meter.onService(event as ServiceMetric);
  for (const event of [null, { role, phase: "private" }, { ...begin, role: "private" }, release, reply, reserve]) invalid(event);
  meter.onService(begin);
  meter.onService(reserve);
  meter.onService(reserve);
  meter.onService(reply);
  meter.onService({ ...release, afterResponse: true });
  meter.onService(release);
  for (const event of [{ actor: "private" }, { operation: "private" }, { outcome: "private" }, { durationMs: Infinity }]) {
    invalid({ ...reply, ...event });
  }
  meter.onService(reply);
  meter.onRequest({ traceId: "private", operation: "list", durationMs: NaN, status: 200, attempt: 1 });
  meter.onRequest({ traceId: "private", operation: "private" as "list", durationMs: 0, status: 200, attempt: 1 });
  expect(meter.stats()).toMatchObject({ dropped: 15, outstanding: 0, afterResponse: 0, reserved: 0, received: 1, attempts: 0 });
  expect(JSON.stringify(meter.otlp())).not.toContain("private");
});
