import { afterEach, describe, expect, it, vi } from "vitest";
import { installRecorder, tracingFromEnv, tracingStats } from "@admetos/sdk/spans";
import { parseTraceparent } from "@admetos/sdk/trace";
import worker, { type Env } from "../src/index.js";
import { ISS } from "./harness.js";
import { testD1 } from "./d1.js";

const SAMPLED = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

/** A fake OTLP/HTTP collector, as in the SDK's span tests. */
function collector() {
  const requests: { url: string; body: string }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), body: String(init?.body) });
    return new Response("{}");
  }) as typeof fetch;
  type OtlpSpan = { traceId: string; parentSpanId?: string; name: string; kind: number; attributes: { key: string; value: Record<string, unknown> }[] };
  const spans = () =>
    requests.flatMap((r) => (JSON.parse(r.body) as { resourceSpans: { scopeSpans: { spans: OtlpSpan[] }[] }[] }).resourceSpans.flatMap((rs) => rs.scopeSpans.flatMap((ss) => ss.spans)));
  const attr = (span: OtlpSpan, key: string) => {
    const v = span.attributes.find((a) => a.key === key)?.value;
    return v ? Object.values(v)[0] : undefined;
  };
  return { fetch: fetcher, requests, spans, attr };
}

function context() {
  const waits: Promise<unknown>[] = [];
  return { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException() {}, props: {}, waits } as unknown as ExecutionContext & { waits: Promise<unknown>[] };
}

function env(extra: Partial<Env> = {}): Env {
  return { DB: testD1().d1, ISSUER: ISS, PUBLIC_URL: "https://billing.admetos.org", ...extra };
}

const handler = worker;

afterEach(() => {
  installRecorder(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("billing spans", () => {
  it("records each request as a server span under the caller's, and the cron as billing.scheduled", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const c = collector();
    const e = env({ OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example" });
    tracingFromEnv(e, { fetch: c.fetch });
    const ctx = context();
    const res = await handler.fetch(new Request("https://billing.admetos.org/v1/wallet?x=1", { headers: { traceparent: SAMPLED } }) as never, e, ctx);
    expect(res.status).toBe(401);
    await Promise.all(ctx.waits);
    const [server] = c.spans();
    expect(server).toMatchObject({ traceId: "4bf92f3577b34da6a3ce929d0e0e4736", parentSpanId: "00f067aa0ba902b7", name: "GET", kind: 2 });
    expect(c.attr(server!, "url.path")).toBe("/v1/wallet");
    expect(c.attr(server!, "http.response.status_code")).toBe("401");
    expect(parseTraceparent(res.headers.get("traceparent"))!.traceId).toBe(server!.traceId);

    await handler.scheduled({} as ScheduledController, e);
    expect(c.spans().map((s) => s.name)).toEqual(["GET", "billing.scheduled"]);
  });

  it("makes no network call and records nothing when tracing is off", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const network = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", network);
    const e = env();
    const ctx = context();
    const res = await handler.fetch(new Request("https://billing.admetos.org/v1/wallet", { headers: { traceparent: SAMPLED } }) as never, e, ctx);
    expect(res.status).toBe(401);
    await handler.scheduled({} as ScheduledController, e);
    expect(ctx.waits).toHaveLength(0);
    expect(network).not.toHaveBeenCalled();
    expect(tracingStats()).toBeUndefined();
  });
});
