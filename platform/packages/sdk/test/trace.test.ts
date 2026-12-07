import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger, currentTrace, formatTraceparent, inTrace, parseTraceparent, startTrace, tracedFetch, withTrace } from "../src/trace.js";

const CALLER = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

afterEach(() => vi.restoreAllMocks());

describe("trace context", () => {
  it("continues a valid traceparent with a new span, and starts one otherwise", () => {
    const t = startTrace(CALLER);
    expect(t.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    expect(t.parentId).toBe("00f067aa0ba902b7");
    expect(t.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(t.spanId).not.toBe("00f067aa0ba902b7");
    for (const bad of [null, "", "garbage", "ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01", `00-${"0".repeat(32)}-00f067aa0ba902b7-01`, `00-4bf92f3577b34da6a3ce929d0e0e4736-${"0".repeat(16)}-01`]) {
      expect(parseTraceparent(bad), String(bad)).toBeUndefined();
      const fresh = startTrace(bad);
      expect(fresh.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(fresh.parentId).toBeUndefined();
    }
    expect(formatTraceparent(t)).toMatch(/^00-4bf92f3577b34da6a3ce929d0e0e4736-[0-9a-f]{16}-01$/);
  });

  it("logs JSON lines that name the trace, and carries it on outbound calls as a child span", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((l: string) => void lines.push(l));
    const seen: (string | null)[] = [];
    const outbound = tracedFetch(async (_input, init) => {
      seen.push(new Headers(init?.headers).get("traceparent"));
      return new Response("ok");
    });
    const handler = withTrace("test", async () => {
      createLogger("test").info("working", { orgId: "org_1" });
      await outbound("https://example.com/x");
      await outbound("https://example.com/y", { headers: { traceparent: CALLER } });
      return new Response("done", { status: 201 });
    });
    const res = await handler(new Request("https://svc.example/v1/thing?code=123456", { headers: { traceparent: CALLER } }));
    expect(res.status).toBe(201);
    const own = parseTraceparent(res.headers.get("traceparent"))!;
    expect(own.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");

    const parsed = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(parsed[0]).toMatchObject({ level: "info", service: "test", msg: "working", orgId: "org_1", traceId: own.traceId, spanId: own.parentId, parentSpanId: "00f067aa0ba902b7" });
    expect(parsed[1]).toMatchObject({ msg: "request", method: "GET", path: "/v1/thing", status: 201, traceId: own.traceId });
    // The query string is never logged: it can carry codes and tokens.
    expect(lines.join("\n")).not.toContain("123456");

    const child = parseTraceparent(seen[0])!;
    expect(child.traceId).toBe(own.traceId);
    // The outbound span is new: a child of this service's span, not this span itself.
    expect(child.parentId).not.toBe(own.parentId);
    // A call that sets its own traceparent keeps it.
    expect(seen[1]).toBe(CALLER);
    expect(currentTrace()).toBeUndefined();
  });

  it("keeps concurrent requests' traces apart", async () => {
    const ids = await Promise.all(
      [1, 2, 3].map((i) =>
        inTrace("test", async () => {
          await new Promise((r) => setTimeout(r, 5 * (4 - i)));
          return currentTrace()!.traceId;
        }),
      ),
    );
    expect(new Set(ids).size).toBe(3);
  });

  it("passes no trace outside one", async () => {
    let header: string | null = "unset";
    await tracedFetch(async (_i, init) => {
      header = new Headers(init?.headers).get("traceparent");
      return new Response();
    })("https://example.com");
    expect(header).toBeNull();
  });
});
