import { afterEach, describe, expect, it, vi } from "vitest";
import { CREDENTIAL_PREFIXES } from "@admetos/contracts";
import {
  activeRecorder,
  flushSpans,
  installRecorder,
  openSpan,
  otlpJson,
  parseOtlpHeaders,
  redactPath,
  redactValue,
  sampleRoot,
  sanitizeAttributes,
  spanRecorder,
  tracesEndpoint,
  tracingFromEnv,
  tracingStats,
  type FinishedSpan,
} from "../src/spans.js";
import { inTrace, parseTraceparent, setLogFields, setSpanAttributes, startTrace, tracedFetch, withTrace } from "../src/trace.js";

const COLLECTOR = "https://collector.example/v1/traces";
const SAMPLED = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
const NOT_SAMPLED = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00";

interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  attributes: { key: string; value: Record<string, unknown> }[];
  status: { code: number };
}

/** A fake OTLP/HTTP collector: records every export request and the spans in it. */
function collector(respond: () => Response | Promise<Response> = () => new Response("{}")) {
  const requests: { url: string; headers: Headers; body: string }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), headers: new Headers(init?.headers), body: String(init?.body) });
    return respond();
  }) as typeof fetch;
  const spans = () =>
    requests.flatMap((r) =>
      (JSON.parse(r.body) as { resourceSpans: { resource: { attributes: { key: string; value: { stringValue: string } }[] }; scopeSpans: { spans: OtlpSpan[] }[] }[] }).resourceSpans.flatMap((rs) =>
        rs.scopeSpans.flatMap((ss) => ss.spans.map((s) => ({ ...s, service: rs.resource.attributes.find((a) => a.key === "service.name")!.value.stringValue }))),
      ),
    );
  return { fetch: fetcher, requests, spans };
}

function attr(span: OtlpSpan, key: string): unknown {
  const v = span.attributes.find((a) => a.key === key)?.value;
  return v ? Object.values(v)[0] : undefined;
}

/** A Workers-like execution context that keeps what it is asked to wait for. */
function context() {
  const waits: Promise<unknown>[] = [];
  return { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException() {}, waits, settle: () => Promise.all(waits) };
}

afterEach(() => {
  installRecorder(undefined);
  vi.restoreAllMocks();
});

describe("spans", () => {
  it("uses a fixed private route label for both the server span and the request log", async () => {
    const c = collector();
    installRecorder(spanRecorder({ endpoint: COLLECTOR, fetch: c.fetch }));
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    const handler = withTrace("mcp", async (_req: Request, _ctx: unknown) => new Response("ok"), { pathLabel: "/:workspace" });
    const ctx = context();
    const req = new Request("https://gateway.example.org/tenant-xyz/approvals/private-handle", { headers: { traceparent: SAMPLED } });
    await handler(req, ctx);
    await ctx.settle();
    expect(attr(c.spans()[0]!, "url.path")).toBe("/:workspace");
    expect(JSON.stringify(logged.mock.calls)).toContain("/:workspace");
    expect(JSON.stringify([logged.mock.calls, c.spans()])).not.toMatch(/tenant-xyz|private-handle/);
  });

  it("records a server span and its outbound call when the caller sampled, and sends them through waitUntil", async () => {
    const c = collector();
    installRecorder(spanRecorder({ endpoint: COLLECTOR, headers: { "x-api-key": "k" }, fetch: c.fetch }));
    vi.spyOn(console, "log").mockImplementation(() => {});
    const seen: (string | null)[] = [];
    const outbound = tracedFetch(async (_i, init) => {
      seen.push(new Headers(init?.headers).get("traceparent"));
      return new Response("ok", { status: 202 });
    });
    const handler = withTrace("events", async (_r: Request, _env: unknown, _ctx: unknown) => {
      setSpanAttributes({ "admetos.org": "org_aaaaaaaa", "admetos.app": "operate" });
      await outbound("https://hooks.example.com/in/whsec_abc?x=1", { method: "POST" });
      return new Response("done");
    });
    const ctx = context();
    const res = await handler(new Request("https://events.admetos.org/v1/events?code=querysecret", { method: "POST", headers: { traceparent: SAMPLED } }), {}, ctx);
    expect(res.status).toBe(200);
    expect(ctx.waits).toHaveLength(1);
    await ctx.settle();

    expect(c.requests).toHaveLength(1);
    expect(c.requests[0]!.url).toBe(COLLECTOR);
    expect(c.requests[0]!.headers.get("x-api-key")).toBe("k");
    expect(c.requests[0]!.headers.get("content-type")).toBe("application/json");
    // The exporter's own request carries no trace: exporting is never traced.
    expect(c.requests[0]!.headers.get("traceparent")).toBeNull();

    const [client, server] = c.spans();
    const own = parseTraceparent(res.headers.get("traceparent"))!;
    expect(server).toMatchObject({ service: "events", traceId: own.traceId, spanId: own.parentId, parentSpanId: "00f067aa0ba902b7", name: "POST", kind: 2, status: { code: 0 } });
    expect(attr(server!, "url.path")).toBe("/v1/events");
    expect(attr(server!, "http.response.status_code")).toBe("200");
    expect(attr(server!, "admetos.org")).toBe("org_aaaaaaaa");
    const sent = parseTraceparent(seen[0])!;
    expect(client).toMatchObject({ traceId: own.traceId, spanId: sent.parentId, parentSpanId: own.parentId, name: "POST", kind: 3 });
    expect(attr(client!, "server.address")).toBe("hooks.example.com");
    expect(attr(client!, "http.response.status_code")).toBe("202");
    // Someone else's URL keeps its path and query to itself: a webhook path can hold a secret.
    expect(attr(client!, "url.path")).toBeUndefined();
    expect(c.requests[0]!.body).not.toContain("whsec_abc");
    expect(c.requests[0]!.body).not.toContain("querysecret");
  });

  it("records nothing, and passes the flag on, when the caller did not sample", async () => {
    const c = collector();
    installRecorder(spanRecorder({ endpoint: COLLECTOR, fetch: c.fetch }));
    vi.spyOn(console, "log").mockImplementation(() => {});
    const seen: (string | null)[] = [];
    const outbound = tracedFetch(async (_i, init) => {
      seen.push(new Headers(init?.headers).get("traceparent"));
      return new Response("ok");
    });
    const handler = withTrace("events", async (_r: Request, _env: unknown, _ctx: unknown) => {
      await outbound("https://hooks.example.com/x");
      return new Response("done");
    });
    const ctx = context();
    const res = await handler(new Request("https://events.admetos.org/v1/events", { headers: { traceparent: NOT_SAMPLED } }), {}, ctx);
    await ctx.settle();
    await flushSpans();
    expect(c.requests).toHaveLength(0);
    expect(tracingStats()).toMatchObject({ queued: 0, exported: 0 });
    expect(parseTraceparent(res.headers.get("traceparent"))!.sampled).toBe(false);
    expect(parseTraceparent(seen[0])!.sampled).toBe(false);
  });

  it("head-samples new roots at the configured rate, the same way everywhere for one trace id", async () => {
    installRecorder(spanRecorder({ endpoint: COLLECTOR, sampleRate: 0, fetch: collector().fetch }));
    expect(startTrace().sampled).toBe(false);
    // A caller's sampled flag wins over the rate.
    expect(startTrace(SAMPLED).sampled).toBe(true);
    installRecorder(spanRecorder({ endpoint: COLLECTOR, sampleRate: 1, fetch: collector().fetch }));
    expect(startTrace().sampled).toBe(true);
    installRecorder(undefined);
    // Off: every new root stays sampled, as before tracing existed.
    expect(startTrace().sampled).toBe(true);
    // A rate with no endpoint still decides new roots, so a service that only starts traces sets it for the rest.
    expect(tracingFromEnv({ OTEL_TRACES_SAMPLER_ARG: "0" })).toBeUndefined();
    expect(startTrace().sampled).toBe(false);
    expect(startTrace(SAMPLED).sampled).toBe(true);
    expect(tracingFromEnv({})).toBeUndefined();
    expect(startTrace().sampled).toBe(true);

    const low = "4bf92f3577b34da6a3c0000000000000";
    const high = "4bf92f3577b34da6a3cfffffffffffff";
    expect(sampleRoot(low, 0.25)).toBe(true);
    expect(sampleRoot(high, 0.25)).toBe(false);
    let kept = 0;
    for (let i = 0; i < 2000; i++) if (sampleRoot(startTrace().traceId, 0.25)) kept++;
    expect(kept).toBeGreaterThan(350);
    expect(kept).toBeLessThan(650);
  });

  it("keeps only allowed attributes and redacts tokens, emails and secret paths", async () => {
    const c = collector();
    installRecorder(spanRecorder({ endpoint: COLLECTOR, fetch: c.fetch }));
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const jwt = "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ1c3JfMSJ9.c2lnbmF0dXJl";
    const handler = withTrace("accounts", async (_r: Request, _env: unknown, _ctx: unknown) => {
      setSpanAttributes({ "admetos.org": "org_aaaaaaaa", "admetos.app": "ada@example.com", "admetos.event.id": `Bearer ${jwt}` });
      // Keys outside the list never leave, whatever they hold.
      setSpanAttributes({ "user.email": "ada@example.com", "http.request.header.authorization": `Bearer ${jwt}`, "event.data": "launch codes" } as never);
      throw new TypeError("could not read ada@example.com");
    });
    const ctx = context();
    await expect(handler(new Request(`https://accounts.admetos.org/invite/ada%40example.com/${jwt}/${"x".repeat(80)}/ok?token=${jwt}#frag`), {}, ctx)).rejects.toThrow(TypeError);
    await ctx.settle();

    const body = c.requests[0]!.body;
    for (const leak of ["ada@example.com", "ada%40example.com", jwt, "launch codes", "could not read", "token=", "frag", "x".repeat(80)]) expect(body).not.toContain(leak);
    const [span] = c.spans();
    expect(span!.attributes.map((a) => a.key).sort()).toEqual(["admetos.app", "admetos.event.id", "admetos.org", "error.type", "http.request.method", "url.path"]);
    expect(attr(span!, "admetos.app")).toBe("[redacted]");
    expect(attr(span!, "admetos.event.id")).toBe("[redacted]");
    expect(attr(span!, "url.path")).toBe("/invite/:redacted/:redacted/:redacted/ok");
    expect(attr(span!, "error.type")).toBe("TypeError");
    expect(span!.status.code).toBe(2);

    expect(redactPath("/api/v2/approvals/handle-123?workspace=secret")).toBe("/api/v2/approvals/:redacted");
    expect(redactPath("/acme/%61pprovals/abc")).toBe("/acme/%61pprovals/:redacted");
    expect(redactPath("/v1/subscriptions/sub_0123456789?x=1")).toBe("/v1/subscriptions/sub_0123456789");
    expect(sanitizeAttributes({ "http.response.status_code": Number.NaN, "admetos.delivery.attempt": 2, "url.path": "/a?b" })).toEqual({ "admetos.delivery.attempt": 2, "url.path": "/a" });
  });

  it("redacts MCP keys inside span values and URL components", () => {
    const secret = "amk_" + "Z".repeat(40);
    expect(redactValue("trace " + secret)).toBe("[redacted]");
    expect(redactPath(`/entry/ref-${secret}/view`)).toBe("/entry/:redacted/view");
    expect(sanitizeAttributes({ "admetos.event.id": "ref-" + secret })).toEqual({ "admetos.event.id": "[redacted]" });
    expect(redactPath("/entry/amk%5F" + "a".repeat(40))).toBe("/entry/:redacted");
  });
  it("redacts every credential prefix, as a value and as a path segment, and keeps ids that grant nothing", () => {
    expect(CREDENTIAL_PREFIXES.length).toBeGreaterThan(0);
    for (const prefix of CREDENTIAL_PREFIXES) {
      const secret = `${prefix}0123456789abcdef`;
      expect(redactValue(secret), prefix).toBe("[redacted]");
      expect(redactValue(secret.toUpperCase()), prefix).toBe("[redacted]");
      expect(redactPath(`/in/${secret}/x`), prefix).toBe("/in/:redacted/x");
      expect(sanitizeAttributes({ "admetos.event.id": secret }), prefix).toEqual({ "admetos.event.id": "[redacted]" });
    }
    // An API key in the documented shape, and the bus's own webhook secret.
    expect(redactValue(`adm_live_org_${"a".repeat(32)}`)).toBe("[redacted]");
    expect(redactPath(`/hooks/whsec_${"0".repeat(64)}`)).toBe("/hooks/:redacted");
    for (const id of ["apr_7k2mq9xa", "agt_0123456789abcdef", "org_aaaaaaaa", "usr_tester01", "sub_0123456789", "evt_0123456789"]) {
      expect(redactValue(id), id).toBe(id);
      expect(redactPath(`/v1/x/${id}`), id).toBe(`/v1/x/${id}`);
    }
  });

  it("adds a handler's fields to withTrace's one log line", async () => {
    const lines: Record<string, unknown>[] = [];
    vi.spyOn(console, "log").mockImplementation((l: string) => void lines.push(JSON.parse(l) as Record<string, unknown>));
    const handler = withTrace("edge", async () => {
      setLogFields({ upstream: "operate-app.example.net", host: "operate.to" });
      return new Response("ok");
    });
    await handler(new Request("https://operate.to/x?code=1"));
    expect(lines).toEqual([expect.objectContaining({ msg: "request", method: "GET", path: "/x", status: 200, upstream: "operate-app.example.net", host: "operate.to" })]);
    // Outside a request it does nothing.
    expect(() => setLogFields({ a: 1 })).not.toThrow();
  });

  it("holds a bounded queue: the oldest span goes first, and is counted and reported", async () => {
    const c = collector();
    const recorder = spanRecorder({ endpoint: COLLECTOR, maxQueue: 3, maxBatch: 100, fetch: c.fetch });
    const warns: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((l: string) => void warns.push(l));
    const span = (n: number): FinishedSpan => ({
      service: "events",
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: `00f067aa0ba902b${n}`,
      name: `s${n}`,
      kind: "internal",
      startMs: 1,
      endMs: 2,
      attributes: {},
      status: "unset",
    });
    for (let n = 1; n <= 5; n++) recorder.record(span(n));
    expect(recorder.stats()).toEqual({ queued: 3, dropped: 2, exported: 0, failed: 0 });
    await recorder.flush();
    expect(c.spans().map((s) => s.name)).toEqual(["s3", "s4", "s5"]);
    expect(recorder.stats()).toEqual({ queued: 0, dropped: 2, exported: 3, failed: 0 });
    expect(warns.map((w) => JSON.parse(w) as Record<string, unknown>)).toEqual([expect.objectContaining({ msg: "spans dropped: the queue was full", dropped: 2, total: 2 })]);
  });

  it("sends a full batch without being asked, and splits a flush into batches", async () => {
    const c = collector();
    const recorder = spanRecorder({ endpoint: COLLECTOR, maxQueue: 10, maxBatch: 2, fetch: c.fetch });
    const s: FinishedSpan = { service: "mcp", traceId: "4bf92f3577b34da6a3ce929d0e0e4736", spanId: "00f067aa0ba902b7", name: "x", kind: "internal", startMs: 1, endMs: 2, attributes: {}, status: "ok" };
    recorder.record(s);
    recorder.record(s);
    recorder.record(s);
    await recorder.flush();
    expect(c.requests.map((r) => (JSON.parse(r.body) as { resourceSpans: { scopeSpans: { spans: unknown[] }[] }[] }).resourceSpans[0]!.scopeSpans[0]!.spans.length)).toEqual([2, 1]);
  });

  it("never throws into a request when the collector fails, and counts what was lost", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const warns: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((l: string) => void warns.push(l));
    for (const respond of [() => Promise.reject(new TypeError("network down")), () => new Response("no", { status: 503 })]) {
      const c = collector(respond);
      installRecorder(spanRecorder({ endpoint: COLLECTOR, fetch: c.fetch }));
      const handler = withTrace("mcp", async (_r: Request, _env: unknown, _ctx: unknown) => new Response("fine"));
      const ctx = context();
      const res = await handler(new Request("https://mcp.admetos.org/acme"), {}, ctx);
      expect(res.status).toBe(200);
      await expect(ctx.settle()).resolves.toBeDefined();
      expect(tracingStats()).toMatchObject({ exported: 0, failed: 1, queued: 0 });
    }
    expect(warns.join("\n")).toMatch(/span export failed/);
    expect(warns.join("\n")).toMatch(/span export refused/);
  });

  it("makes no network call and records nothing when tracing is off", async () => {
    const c = collector();
    const appCalls: string[] = [];
    vi.spyOn(console, "log").mockImplementation(() => {});
    expect(tracingFromEnv({}, { fetch: c.fetch })).toBeUndefined();
    expect(tracingFromEnv({ OTEL_TRACES_SAMPLER_ARG: "0.5" }, { fetch: c.fetch })).toBeUndefined();
    expect(activeRecorder()).toBeUndefined();
    const outbound = tracedFetch(async (input) => {
      appCalls.push(String(input));
      return new Response("ok");
    });
    const handler = withTrace("events", async (_r: Request, _env: unknown, _ctx: unknown) => {
      setSpanAttributes({ "admetos.org": "org_aaaaaaaa" });
      await outbound("https://hooks.example.com/x");
      await inTrace("events", () => outbound("https://hooks.example.com/y"), SAMPLED, { name: "events.deliver" });
      return new Response("done");
    });
    const ctx = context();
    await handler(new Request("https://events.admetos.org/v1/events", { headers: { traceparent: SAMPLED } }), {}, ctx);
    openSpan(startTrace(SAMPLED), { service: "operate", name: "by hand" }).end();
    await flushSpans();
    expect(ctx.waits).toHaveLength(0);
    expect(c.requests).toHaveLength(0);
    expect(appCalls).toEqual(["https://hooks.example.com/x", "https://hooks.example.com/y"]);
    expect(tracingStats()).toBeUndefined();
  });

  it("records a named background span with its calls as children, and an unnamed one not at all", async () => {
    const c = collector();
    installRecorder(spanRecorder({ endpoint: COLLECTOR, fetch: c.fetch }));
    const outbound = tracedFetch(async () => new Response("ok"));
    await inTrace("events", () => outbound("https://hooks.example.com/a"));
    await inTrace("events", () => outbound("https://hooks.example.com/b"), SAMPLED, { name: "events.deliver", kind: "consumer", attributes: { "admetos.delivery.attempt": 1 } });
    await flushSpans();
    const spans = c.spans();
    expect(spans.map((s) => s.name)).toEqual(["GET", "events.deliver"]);
    const [call, work] = spans;
    expect(work).toMatchObject({ traceId: "4bf92f3577b34da6a3ce929d0e0e4736", parentSpanId: "00f067aa0ba902b7", kind: 5 });
    expect(attr(work!, "admetos.delivery.attempt")).toBe("1");
    expect(call!.parentSpanId).toBe(work!.spanId);
  });

  it("opens and ends a span by hand, for runtimes without AsyncLocalStorage", async () => {
    const c = collector();
    installRecorder(spanRecorder({ endpoint: COLLECTOR, fetch: c.fetch }));
    const span = openSpan(startTrace(SAMPLED), { service: "operate", name: "admetos.publish", kind: "client", attributes: { "admetos.org": "org_aaaaaaaa" } });
    span.setAttributes({ "http.response.status_code": 202 });
    span.setStatus("ok");
    span.end();
    span.end();
    await flushSpans();
    expect(c.spans()).toEqual([expect.objectContaining({ service: "operate", name: "admetos.publish", kind: 3, parentSpanId: "00f067aa0ba902b7", status: { code: 1 } })]);
  });

  it("is configured by the standard OpenTelemetry variables", async () => {
    expect(tracesEndpoint({ OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example/" })).toBe("https://collector.example/v1/traces");
    expect(tracesEndpoint({ OTEL_EXPORTER_OTLP_ENDPOINT: "https://a.example", OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "https://b.example/otlp/traces" })).toBe("https://b.example/otlp/traces");
    expect(tracesEndpoint({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318" })).toBe("http://localhost:4318/v1/traces");
    expect(tracesEndpoint({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.example" })).toBeUndefined();
    expect(tracesEndpoint({ OTEL_EXPORTER_OTLP_ENDPOINT: "https://u:p@collector.example" })).toBeUndefined();
    expect(parseOtlpHeaders("x-api-key=abc%3D%3D, Authorization=Basic%20dXNlcg==,broken,=x")).toEqual({ "x-api-key": "abc==", authorization: "Basic dXNlcg==" });

    const c = collector();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = { OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example", OTEL_EXPORTER_OTLP_HEADERS: "x-api-key=abc", OTEL_TRACES_SAMPLER_ARG: "0.5" };
    const r = tracingFromEnv(env, { fetch: c.fetch })!;
    expect(r.sampleRate).toBe(0.5);
    // Called on every request: the same configuration keeps the same recorder and its queue.
    expect(tracingFromEnv({ ...env }, { fetch: c.fetch })).toBe(r);
    openSpan(startTrace(SAMPLED), { service: "billing", name: "x" }).end();
    await flushSpans();
    expect(c.requests[0]).toMatchObject({ url: "https://collector.example/v1/traces" });
    expect(c.requests[0]!.headers.get("x-api-key")).toBe("abc");
    expect(tracingFromEnv({ OTEL_EXPORTER_OTLP_ENDPOINT: "ftp://collector.example" })).toBeUndefined();
    expect(activeRecorder()).toBeUndefined();
  });

  it("encodes OTLP JSON: hex ids, nanosecond strings, typed values, a resource per service", () => {
    const body = otlpJson([
      { service: "events", traceId: "4bf92f3577b34da6a3ce929d0e0e4736", spanId: "00f067aa0ba902b7", name: "a", kind: "consumer", startMs: 1700000000000, endMs: 1700000000250, attributes: { "admetos.delivery.attempt": 2, "url.path": "/x" }, status: "error" },
      { service: "mcp", traceId: "4bf92f3577b34da6a3ce929d0e0e4736", spanId: "00f067aa0ba902b8", parentSpanId: "00f067aa0ba902b7", name: "b", kind: "server", startMs: 5, endMs: 4, attributes: {}, status: "ok" },
    ]);
    expect(body.resourceSpans).toHaveLength(2);
    const [events, mcp] = body.resourceSpans as { resource: unknown; scopeSpans: { scope: unknown; spans: Record<string, unknown>[] }[] }[];
    expect(events!.resource).toEqual({ attributes: [{ key: "service.name", value: { stringValue: "events" } }, { key: "service.namespace", value: { stringValue: "admetos" } }] });
    expect(events!.scopeSpans[0]!.spans[0]).toEqual({
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7",
      name: "a",
      kind: 5,
      startTimeUnixNano: "1700000000000000000",
      endTimeUnixNano: "1700000000250000000",
      attributes: [
        { key: "admetos.delivery.attempt", value: { intValue: "2" } },
        { key: "url.path", value: { stringValue: "/x" } },
      ],
      status: { code: 2 },
    });
    // An end before its start is clamped, never negative.
    expect(mcp!.scopeSpans[0]!.spans[0]).toMatchObject({ parentSpanId: "00f067aa0ba902b7", kind: 2, startTimeUnixNano: "5000000", endTimeUnixNano: "5000000", status: { code: 1 } });
  });
});
describe("minimal request projection", () => {
  it("keeps reviewed counters without recording service locations, raw errors or custom dimensions", async () => {
    const c = collector();
    installRecorder(spanRecorder({ endpoint: COLLECTOR, fetch: c.fetch }));
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((v: string) => void logs.push(v));
    vi.spyOn(console, "error").mockImplementation((v: string) => void logs.push(v));
    const fault = Object.assign(Error("private response detail"), { name: "PrivateRecord" });
    const outbound = tracedFetch(async () => { throw fault; });
    const handle = withTrace("mcp", async (req: Request, _ctx: unknown) => {
      setSpanAttributes({ "admetos.org": "tenant-secret", "admetos.catalog.hits": 3 });
      setLogFields({ key: "secret-id", payload: "private input" });
      if (req.method !== "POST") await outbound("https://private-upstream.test/key");
      return new Response(null, { status: 202 });
    }, { pathLabel: "/:workspace", project: v => ({ "admetos.catalog.hits": Number(v["admetos.catalog.hits"]) }) });
    const ctx = context();
    const run = (method: string, traceparent: string) => handle(new Request("https://host.test/private-workspace",
      { method, headers: { traceparent } }), ctx);
    expect((await run("POST", NOT_SAMPLED)).status).toBe(202);
    expect(ctx.waits).toHaveLength(0);
    await expect(run("PRIVATE", SAMPLED)).rejects.toBe(fault);
    await ctx.settle();
    expect(c.spans()).toHaveLength(2);
    for (const span of c.spans()) {
      expect(attr(span, "error.type")).toBe("Error");
      expect(attr(span, "server.address")).toBeUndefined();
    }
    expect(attr(c.spans().find(s => s.kind === 2)!, "admetos.catalog.hits")).toBe("3");
    expect(logs.map(v => JSON.parse(v))).toMatchObject([
      { msg: "request", path: "/:workspace", status: 202, "admetos.catalog.hits": 3 },
      { msg: "request failed", path: "/:workspace", method: "HTTP", "admetos.catalog.hits": 3 },
    ]);
    expect(JSON.stringify({ logs, spans: c.spans() })).not.toMatch(/private|secret/i);
  });

  it("drops the extra fields if the projection fails and preserves responses", async () => {
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((v: string) => void logs.push(v));
    const handle = withTrace("mcp", async () => {
      setLogFields({ key: "should-never-appear" });
      return new Response("answer");
    }, { pathLabel: "/:workspace", project: () => { throw Error("failed projection"); } });
    expect(await (await handle(new Request("https://host.test/tenant"))).text()).toBe("answer");
    expect(logs).toHaveLength(1);
    expect(logs[0]).not.toMatch(/should-never|projection|tenant/);
  });
});
