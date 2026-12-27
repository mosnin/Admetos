import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { IDEMPOTENCY_META } from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import { AdmetosError, routeApp, serveApp, ToolRefusal, type Handlers } from "@admetos/sdk/app";
import { admission } from "@admetos/sdk/geometry";
import { serviceMetrics, measureAdmission, type ServiceMetric } from "@admetos/sdk/metrics";
import { app, urn } from "./sdk-fixture.js";
import { mockIssuer, TEST_AGENT, TEST_ORG, type MockIssuer } from "../src/issuer.js";

let issuer: MockIssuer, person: string, agent: string;
const title = "Private field observation";
const secretKey = "local-key";
const grant = { installationId: "ins_example", revision: 1 };
const handlers: Handlers<typeof app.tools> = {
  read: () => ({ title }), private: () => ({ title }),
  write: () => { throw new ToolRefusal("conflict"); },
  change: () => ({ version: 1 }), remove: () => ({ version: 0 }),
};
beforeAll(async () => {
  issuer = await mockIssuer();
  const args = { audience: appAudience("demo"), scope: "context:read context:write" };
  person = await issuer.accessToken(args);
  agent = await issuer.agentToken(args);
});
afterEach(() => vi.useRealTimers());

function send(token: string, method: string, params: object, signal?: AbortSignal) {
  return new Request(app.manifest.mcp.url, {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token }, signal,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}
const read = (signal?: AbortSignal) => send(person, "tools/call", { name: "read", arguments: { urn } }, signal);
const write = () => send(agent, "tools/call", { name: "write", arguments: { urn, title, version: 0 },
  _meta: { [IDEMPOTENCY_META]: secretKey } });

function watch() {
  const meter = serviceMetrics("demo");
  const events: ServiceMetric[] = [];
  const options = {
    jwks: issuer.jwks, authorize: () => grant,
    onService(m: ServiceMetric) { events.push(m); meter.onService(m); },
  };
  return { options, events, meter, responses: () => events.filter(e => e.phase === "response") };
}

it("separates HTTP 200 refusals and invalid RPCs from actual accepted calls", async () => {
  const { options, responses, events, meter } = watch();
  const api = serveApp(app, { ...options, handlers });
  const discovery = await api.fetch(new Request("https://demo.example/.well-known/admetos-app.json"));
  expect(discovery.status).toBe(200);
  expect(events).toEqual([]);
  const calls = [read(), write(), send(agent, "tools/call", { name: "missing" }),
    send(agent, "tools/list", {}), send(person, "ping", {}), send(person, "initialize", {})];
  for (const request of calls) expect((await api.fetch(request)).status).toBe(200);
  expect(responses()).toMatchObject([
    { role: "app", outcome: "ok", actor: "person", operation: "read" },
    { role: "app", outcome: "refused", actor: "agent", operation: "change" },
    { role: "app", outcome: "invalid", actor: "agent", operation: "unknown" },
    ...Array.from({ length: 3 }, () => ({ role: "app", outcome: "ok", operation: "control" })),
  ]);
  expect(meter.stats()).toMatchObject({ received: 6, outstanding: 0, afterResponse: 0, reserved: 0, dropped: 0 });
  expect(events.every(e => Object.isFrozen(e))).toBe(true);
  const text = JSON.stringify([events, meter.otlp()]);
  for (const value of [urn, person, agent, title, secretKey, TEST_ORG.id, TEST_AGENT.id, grant.installationId,
      "traceId", "authorization", "missing", "demo.example"]) expect(text).not.toContain(value);
});

it("counts each MCP hop with its own response and distinguishes a forwarded timeout", async () => {
  const { options, responses, meter } = watch();
  const owner = serveApp(app, { ...options, handlers, owns: () => true });
  const ingress = routeApp(app, { ...options, owner: () => owner });
  const away = routeApp(app, { ...options, owner: () => ({ fetch: async () => new Response(null, { status: 504 }) }) });
  expect((await ingress.fetch(read())).status).toBe(200);
  expect((await ingress.fetch(write())).status).toBe(200);
  expect((await away.fetch(read())).status).toBe(504);
  expect(responses()).toMatchObject([
    { role: "owner", outcome: "ok" }, { role: "ingress", outcome: "ok" },
    { role: "owner", outcome: "refused" }, { role: "ingress", outcome: "refused" },
    { role: "ingress", outcome: "upstream" },
  ]);
  expect(meter.stats()).toMatchObject({ received: 5, reserved: 0, dropped: 0 });
});

it.each(["deadline", "cancelled"] as const)("keeps late work visible on %s, even with no unanswered calls", async outcome => {
  const { options, events, responses, meter } = watch();
  const gate = measureAdmission(admission({ total: 1, perWorkspace: 1, perCell: 1 }), 4);
  let finish!: () => void, entered!: () => void;
  const open = new Promise<void>(resolve => { entered = resolve; });
  const hold = new Promise<void>(resolve => { finish = resolve; });
  let invocations = 0;
  const api = serveApp(app, { ...options, admission: gate, timeoutMs: 9000,
    handlers: { ...handlers, async read() { invocations++; entered(); await hold; return { title }; } },
  });
  const controller = new AbortController();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const call = api.fetch(read(controller.signal));
    await Promise.race([open, call.then(() => { throw Error("Unexpected reply before handler"); })]);
    expect(meter.stats()).toMatchObject({ received: 1, outstanding: 1, reserved: 1, afterResponse: 0 });
    if (outcome === "deadline") await vi.advanceTimersByTimeAsync(9000);
    else controller.abort();
    expect((await call).status).toBe(504);
    expect((await api.fetch(read())).status).toBe(429);
    expect(meter.stats()).toMatchObject({ received: 2, outstanding: 0, reserved: 1, afterResponse: 1, dropped: 0 });
    expect(gate.snapshot(0)).toMatchObject({ active: 1, pending: 0, offered: 2, totalDenied: 1,
      cells: [{ accepted: 1, refused: 0, active: 1 }] });
    expect(responses()).toMatchObject([{ outcome, reserved: true }, { outcome: "busy", reserved: false }]);
    expect(invocations).toBe(1);
  } finally {
    vi.useRealTimers();
    finish();
  }
  await expect.poll(() => meter.stats().reserved).toBe(0);
  expect(gate.snapshot().active).toBe(0);
  expect(meter.stats()).toMatchObject({ outstanding: 0, reserved: 0, afterResponse: 0, dropped: 0 });
  expect(responses()).toHaveLength(2);
  expect(events.at(-1)).toMatchObject({ phase: "release", afterResponse: true });
});

it("does not report a local cancellation for a failed nested call", async () => {
  const { options, responses } = watch();
  for (const code of ["aborted", "deadline_exceeded"] as const) {
    const api = serveApp(app, { ...options, handlers: { ...handlers, read() { throw new AdmetosError(code); } } });
    expect((await api.fetch(read())).status).toBe(504);
  }
  expect(responses().map(r => r.outcome)).toEqual(["upstream", "upstream"]);
});

it("records no reservation for a request already cancelled before entering", async () => {
  const { options, events, meter } = watch();
  const api = serveApp(app, { ...options, handlers });
  const response = await api.fetch(read(AbortSignal.abort()));
  expect(response.status).toBe(504);
  expect(events).toMatchObject([{ phase: "request" }, { phase: "response", outcome: "cancelled", reserved: false }]);
  expect(meter.stats()).toMatchObject({ received: 1, reserved: 0, afterResponse: 0, dropped: 0 });
});

it("never lets synchronous or asynchronous observer failures change delivery", async () => {
  let writes = 0;
  const gate = admission({ total: 1, perWorkspace: 1, perCell: 1 });
  const broken = () => { throw Error("bad observer"); };
  for (const onService of [broken, async () => broken()]) {
    const api = serveApp(app, { jwks: issuer.jwks, admission: gate, authorize: () => grant, onService,
      handlers: { ...handlers, write: () => ({ version: ++writes }) },
    });
    const res = await api.fetch(write());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ result: { structuredContent: { version: writes } } });
    expect(gate.stats().active).toBe(0);
  }
  expect(writes).toBe(2);
});
