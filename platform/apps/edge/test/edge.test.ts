import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CSP, SECURITY_HEADERS } from "@admetos/sdk/headers";
import { installRecorder, tracingFromEnv, tracingStats } from "@admetos/sdk/spans";
import { parseTraceparent } from "@admetos/sdk/trace";
import edge from "../src/index.js";
import { addBaselineHeaders, PROXY_REFERRER_POLICY } from "../src/router.js";

const env = {
  ROUTES: JSON.stringify({
    hosts: {
      "operate.to": { site: "https://operate-site.pages.dev", app: "https://operate-app.example.net" },
    },
  }),
};

const INCOMING = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

let upstream: ReturnType<typeof vi.fn>;
let lines: Record<string, unknown>[];

/** What the upstream saw on its last call. */
const sent = () => {
  const [url, init] = upstream.mock.calls.at(-1)! as [URL, RequestInit];
  return { url: url.toString(), headers: new Headers(init.headers) };
};

function answer(response: () => Response) {
  upstream = vi.fn(async () => response());
  vi.stubGlobal("fetch", upstream);
}

beforeEach(() => {
  answer(() => new Response("ok", { status: 200, headers: { "content-type": "text/html" } }));
  lines = [];
  for (const level of ["log", "error", "warn"] as const)
    vi.spyOn(console, level).mockImplementation((line: string) => void lines.push(JSON.parse(line)));
});
afterEach(() => {
  installRecorder(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const get = (url: string, headers: Record<string, string> = {}) => edge.fetch(new Request(url, { headers }), env);

describe("tracing begins at edge", () => {
  it("continues a valid client traceparent and forwards a child span upstream", async () => {
    const res = await get("https://operate.to/dashboard", { traceparent: INCOMING, tracestate: "vendor=1" });
    const up = parseTraceparent(sent().headers.get("traceparent"))!;
    const back = parseTraceparent(res.headers.get("traceparent"))!;
    expect(back.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    expect(back.parentId).not.toBe("00f067aa0ba902b7");
    expect(up.traceId).toBe(back.traceId);
    expect(up.parentId).not.toBe(back.parentId);
    expect(up.sampled).toBe(true);
    expect(sent().headers.get("tracestate")).toBe("vendor=1");
  });

  it("starts a trace when the client sent none", async () => {
    const res = await get("https://operate.to/pricing");
    const back = parseTraceparent(res.headers.get("traceparent"))!;
    const up = parseTraceparent(sent().headers.get("traceparent"))!;
    expect(back.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(up.traceId).toBe(back.traceId);
  });

  it("never trusts a malformed traceparent: a new trace, and the client's tracestate dropped", async () => {
    for (const bad of ["garbage", "ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01", "00-00000000000000000000000000000000-00f067aa0ba902b7-01"]) {
      const res = await get("https://operate.to/dashboard", { traceparent: bad, tracestate: "vendor=1" });
      const back = parseTraceparent(res.headers.get("traceparent"))!;
      expect(back.traceId).not.toBe("4bf92f3577b34da6a3ce929d0e0e4736");
      expect(sent().headers.get("traceparent")).not.toBe(bad);
      expect(parseTraceparent(sent().headers.get("traceparent"))!.traceId).toBe(back.traceId);
      expect(sent().headers.has("tracestate")).toBe(false);
    }
  });

  it("gives the app fallback its own child span in the same trace", async () => {
    let n = 0;
    answer(() => new Response(null, { status: n++ === 0 ? 404 : 200 }));
    const res = await get("https://operate.to/unlisted", { traceparent: INCOMING });
    expect(upstream).toHaveBeenCalledTimes(2);
    const [first, second] = upstream.mock.calls.map(([, init]) => parseTraceparent(new Headers((init as RequestInit).headers).get("traceparent"))!);
    expect(first!.traceId).toBe(second!.traceId);
    expect(first!.parentId).not.toBe(second!.parentId);
    expect(parseTraceparent(res.headers.get("traceparent"))!.traceId).toBe(first!.traceId);
    expect(res.status).toBe(200);
    expect(lines.at(-1)).toMatchObject({ upstream: "operate-app.example.net" });
  });

  it("logs one line per request with no query string, headers or body", async () => {
    await get("https://operate.to/sign-in?code=secret123", { traceparent: INCOMING, cookie: "session=abc", authorization: "Bearer tok" });
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line).toMatchObject({
      level: "info",
      service: "edge",
      msg: "request",
      method: "GET",
      host: "operate.to",
      path: "/sign-in",
      upstream: "operate-app.example.net",
      status: 200,
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
    });
    expect(typeof line.ms).toBe("number");
    const text = JSON.stringify(line);
    for (const leak of ["secret123", "session=abc", "Bearer", "code="]) expect(text).not.toContain(leak);
  });
});

describe("security headers on proxied responses", () => {
  it("never overwrites what the product set, CSP included", async () => {
    const productCsp = "default-src 'self'; frame-ancestors https://partner.example";
    answer(
      () =>
        new Response("<html>", {
          headers: {
            "content-security-policy": productCsp,
            "referrer-policy": "origin",
            "strict-transport-security": "max-age=300",
            "permissions-policy": "camera=(self)",
          },
        }),
    );
    const res = await get("https://operate.to/app");
    expect(res.headers.get("content-security-policy")).toBe(productCsp);
    expect(res.headers.get("referrer-policy")).toBe("origin");
    expect(res.headers.get("strict-transport-security")).toBe("max-age=300");
    expect(res.headers.get("permissions-policy")).toBe("camera=(self)");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    // The product chose who may frame it; edge adds no X-Frame-Options to contradict it.
    expect(res.headers.has("x-frame-options")).toBe(false);
  });

  it("fills the baseline where the product set nothing, and adds no CSP or Permissions-Policy", async () => {
    const res = await get("https://operate.to/");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("strict-transport-security")).toBe(SECURITY_HEADERS["strict-transport-security"]);
    expect(res.headers.get("referrer-policy")).toBe(PROXY_REFERRER_POLICY);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.has("content-security-policy")).toBe(false);
    expect(res.headers.has("permissions-policy")).toBe(false);
    expect(await res.text()).toBe("ok");
  });

  it("denies framing when a product CSP has no frame-ancestors, and keeps a product X-Frame-Options", () => {
    const a = new Headers({ "content-security-policy": "default-src 'self'" });
    addBaselineHeaders(a);
    expect(a.get("x-frame-options")).toBe("DENY");
    expect(a.get("content-security-policy")).toBe("default-src 'self'");
    const b = new Headers({ "x-frame-options": "SAMEORIGIN" });
    addBaselineHeaders(b);
    expect(b.get("x-frame-options")).toBe("SAMEORIGIN");
  });

  it("keeps a rewritten origin redirect's location and adds the baseline", async () => {
    answer(() => new Response(null, { status: 302, headers: { location: "https://operate-app.example.net/dashboard" } }));
    const res = await get("https://operate.to/sign-in");
    expect(res.headers.get("location")).toBe("https://operate.to/dashboard");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.has("traceparent")).toBe(true);
  });
});

describe("responses edge writes itself", () => {
  const full = (res: Response) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) expect(res.headers.get(name)).toBe(value);
    expect(res.headers.get("content-security-policy")).toBe(DEFAULT_CSP);
    expect(parseTraceparent(res.headers.get("traceparent"))).toBeDefined();
  };

  it("421 for an unknown host", async () => {
    const res = await get("https://evil.example/");
    expect(res.status).toBe(421);
    full(res);
    expect(upstream).not.toHaveBeenCalled();
    expect(lines.at(-1)).toMatchObject({ status: 421, upstream: "edge" });
  });

  it("308 from www to the apex", async () => {
    const res = await get("https://www.operate.to/a?b=1");
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://operate.to/a?b=1");
    full(res);
  });

  it("502 when the upstream cannot be reached, logged without the error leaking to the client", async () => {
    upstream = vi.fn(async () => {
      throw new TypeError("connect failed");
    });
    vi.stubGlobal("fetch", upstream);
    const res = await get("https://operate.to/dashboard", { traceparent: INCOMING });
    expect(res.status).toBe(502);
    expect(await res.text()).toBe("Bad gateway");
    full(res);
    expect(lines.find((l) => l.msg === "upstream failed")).toMatchObject({ level: "error", error: "connect failed", traceId: "4bf92f3577b34da6a3ce929d0e0e4736" });
    expect(lines.at(-1)).toMatchObject({ msg: "request", status: 502, upstream: "operate-app.example.net" });
  });

  it("500 when ROUTES does not parse", async () => {
    const res = await edge.fetch(new Request("https://operate.to/"), { ROUTES: "{" });
    expect(res.status).toBe(500);
    full(res);
  });
});

/** A fake OTLP/HTTP collector, as in the SDK's span tests: every export request and the spans in it. */
function collector() {
  const requests: { url: string; body: string }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), body: String(init?.body) });
    return new Response("{}");
  }) as typeof fetch;
  type OtlpSpan = { traceId: string; spanId: string; parentSpanId?: string; name: string; kind: number; attributes: { key: string; value: Record<string, unknown> }[] };
  const spans = () =>
    requests.flatMap((r) => (JSON.parse(r.body) as { resourceSpans: { scopeSpans: { spans: OtlpSpan[] }[] }[] }).resourceSpans.flatMap((rs) => rs.scopeSpans.flatMap((ss) => ss.spans)));
  const attr = (span: OtlpSpan, key: string) => {
    const v = span.attributes.find((a) => a.key === key)?.value;
    return v ? Object.values(v)[0] : undefined;
  };
  return { fetch: fetcher, requests, spans, attr };
}

/** A Workers-like execution context that keeps what it is asked to wait for. */
function context() {
  const waits: Promise<unknown>[] = [];
  return { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException() {}, props: {}, waits } as unknown as ExecutionContext & { waits: Promise<unknown>[] };
}

const COLLECTED = "https://collector.example";

describe("spans at edge", () => {
  it("head-samples a new root at OTEL_TRACES_SAMPLER_ARG: an unsampled root stays unsampled upstream and records nothing", async () => {
    const c = collector();
    const traced = { ...env, OTEL_EXPORTER_OTLP_ENDPOINT: COLLECTED, OTEL_TRACES_SAMPLER_ARG: "0" };
    tracingFromEnv(traced, { fetch: c.fetch });
    const ctx = context();
    const res = await edge.fetch(new Request("https://operate.to/dashboard"), traced, ctx);
    expect(parseTraceparent(res.headers.get("traceparent"))!.sampled).toBe(false);
    expect(parseTraceparent(sent().headers.get("traceparent"))!.sampled).toBe(false);
    await Promise.all(ctx.waits);
    expect(c.requests).toHaveLength(0);
    expect(tracingStats()).toMatchObject({ queued: 0, exported: 0 });
  });

  it("decides new roots from OTEL_TRACES_SAMPLER_ARG even when edge exports nothing", async () => {
    const res = await edge.fetch(new Request("https://operate.to/dashboard"), { ...env, OTEL_TRACES_SAMPLER_ARG: "0" });
    expect(parseTraceparent(res.headers.get("traceparent"))!.sampled).toBe(false);
    expect(parseTraceparent(sent().headers.get("traceparent"))!.sampled).toBe(false);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("keeps a client's sampled flag over the rate, and records its server span and the upstream call", async () => {
    const c = collector();
    const traced = { ...env, OTEL_EXPORTER_OTLP_ENDPOINT: COLLECTED, OTEL_TRACES_SAMPLER_ARG: "0" };
    tracingFromEnv(traced, { fetch: c.fetch });
    const ctx = context();
    const res = await edge.fetch(new Request("https://operate.to/sign-in?code=secret123", { headers: { traceparent: INCOMING } }), traced, ctx);
    const own = parseTraceparent(res.headers.get("traceparent"))!;
    const up = parseTraceparent(sent().headers.get("traceparent"))!;
    expect(own.sampled).toBe(true);
    expect(up.sampled).toBe(true);
    expect(ctx.waits).toHaveLength(1);
    await Promise.all(ctx.waits);
    expect(c.requests.map((r) => r.url)).toEqual(["https://collector.example/v1/traces"]);
    const [client, server] = c.spans();
    expect(server).toMatchObject({ traceId: own.traceId, spanId: own.parentId, parentSpanId: "00f067aa0ba902b7", name: "GET", kind: 2 });
    expect(c.attr(server!, "url.path")).toBe("/sign-in");
    expect(client).toMatchObject({ traceId: own.traceId, spanId: up.parentId, parentSpanId: own.parentId, name: "GET", kind: 3 });
    expect(c.attr(client!, "server.address")).toBe("operate-app.example.net");
    expect(c.attr(client!, "url.path")).toBeUndefined();
    expect(c.requests[0]!.body).not.toContain("secret123");
  });

  it("makes no network call but the upstream one when tracing is off", async () => {
    const ctx = context();
    const res = await edge.fetch(new Request("https://operate.to/dashboard", { headers: { traceparent: INCOMING } }), env, ctx);
    expect(res.status).toBe(200);
    expect(upstream.mock.calls.map(([url]) => String(url))).toEqual(["https://operate-app.example.net/dashboard"]);
    expect(ctx.waits).toHaveLength(0);
    expect(tracingStats()).toBeUndefined();
    // Off, a new root stays sampled, as before tracing existed.
    await edge.fetch(new Request("https://operate.to/dashboard"), env, ctx);
    expect(parseTraceparent(sent().headers.get("traceparent"))!.sampled).toBe(true);
  });
});
