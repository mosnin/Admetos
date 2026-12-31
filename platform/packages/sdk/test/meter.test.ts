import { expect, it } from "vitest";
import { meterBinding, MeterRequest } from "@admetos/contracts/meter";
import { productMeter, METER_GRANT, type MeterAction, type MeterCheck, type ProductMeterOptions } from "../src/meter.js";

const origin = "https://billing.example.org/api";
const context = {
  baseUrl: origin + "/",
  appId: "reports",
  orgId: "org_00000001",
  agentId: "agt_00000001",
  grant: { installationId: "deployment-3", revision: 4 },
};
const usage = { kind: "usage", idempotencyKey: "report.2", meter: "report.rows", quantity: "0.3", micros: 300 } as const;
const entry = {
  id: "led_" + "A".repeat(24),
  micros: usage.micros,
  meter: usage.meter,
  quantity: usage.quantity,
  at: "2026-12-27T12:00:00Z",
  holdId: null,
  agentId: context.agentId,
};
const hold = {
  id: "hld_" + "B".repeat(24),
  state: "open",
  meter: "report.rows",
  amountMicros: 1000,
  capturedMicros: 300,
  remainingMicros: 700,
  agentId: context.agentId,
  expiresAt: "2026-12-27T14:00:00Z",
};
const line = { state: "recorded", kind: "usage", entry };
const receipt = async (init: RequestInit, observation: unknown, status = 200, replay?: string) => {
  const request = MeterRequest.parse(JSON.parse(String(init.body)));
  return Response.json(
    { meterVersion: 1, binding: await meterBinding(request), observation },
    {
      status,
      headers: replay ? { "idempotent-replayed": replay } : {},
    }
  );
};
function client(options: Partial<ProductMeterOptions> = {}) {
  return productMeter({
    ...context,
    token: () => "test-value",
    authorize: () => true,
    fetch: async () => {
      throw new Error("unexpected call");
    },
    ...options,
  });
}

it("keeps just one normalized, immutable product request across a private JSON restart", async () => {
  expect(METER_GRANT).toEqual({ resource: "urn:admetos:billing", scopes: ["wallet:charge"] });
  const grant = { ...context.grant };
  const action = { kind: "hold", idempotencyKey: "reserve", credits: 1 } as const;
  const producer = client({ grant });
  grant.revision++;
  const plan = producer.prepare(action);
  expect(plan.baseUrl).toBe(origin);
  expect(plan.request.action).toEqual({ ...action, ttlSeconds: 900 });
  expect(plan.grant.revision).toBe(4);
  expect([plan, plan.grant, plan.request, plan.request.action].every(Object.isFrozen)).toBe(true);
  expect(JSON.stringify(plan)).not.toContain("test-value");
  expect(client().restore(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
  for (const edit of [
    { orgId: "other" },
    { appId: "another" },
    { agentId: null },
    { baseUrl: origin + "/next" },
    { grant },
    { grant: { ...context.grant, installationId: "replacement" } },
  ])
    expect(() => client(edit).restore(plan)).toThrow();
  for (const edit of [{ format: 2 }, { request: { ...plan.request, callback: "no" } }, { credential: "no" }]) {
    expect(() => client().restore({ ...plan, ...edit })).toThrow();
  }
  expect(() => client({ baseUrl: "http://local/" })).toThrow();
  expect(() => client({ maxPending: 65 })).toThrow();
  expect(() => client({ agentId: undefined })).toThrow();
  for (const attempt of [
    { credits: 3 },
    { micros: 0 },
    { micros: 1.4 },
    { quantity: 0.3 },
    { quantity: "3e-1" },
    { agentId: null },
    { description: undefined },
  ])
    expect(() => producer.prepare({ ...usage, ...attempt } as MeterAction)).toThrow("invalid_argument");
  const getter = Object.defineProperty({ ...usage }, "description", {
    enumerable: true,
    get: () => {
      throw new Error("secret");
    },
  });
  expect(() => producer.prepare(getter)).toThrow("invalid_argument");
});

it("checks a frozen snapshot three times and traces one private send with no ambient credentials", async () => {
  const checks: MeterCheck[] = [];
  let calls = 0;
  const c = client({
    authorize: (check) => {
      checks.push(check);
      expect(Object.isFrozen(check)).toBe(true);
      return (
        check.mode === "submit" &&
        check.plan.request.action.kind === "usage" &&
        "micros" in check.plan.request.action &&
        check.plan.request.action.micros === 300
      );
    },
    fetch: async (url, init) => {
      calls++;
      expect(url).toBe(origin + "/v1/meter/submit");
      expect(init).toMatchObject({ method: "POST", redirect: "manual", credentials: "omit", cache: "no-store" });
      const h = new Headers(init!.headers);
      expect(h.get("authorization")).toBe("Bearer test-value");
      expect(h.get("traceparent")).toMatch(/^00-11111111111111111111111111111111-/);
      expect(JSON.parse(String(init!.body))).toEqual({
        meterVersion: 1,
        orgId: context.orgId,
        appId: context.appId,
        agentId: context.agentId,
        action: usage,
      });
      return receipt(init!, line, 201);
    },
  });
  const saved = structuredClone(c.prepare(usage));
  const call = c.submit(saved, { traceparent: "00-" + "1".repeat(32) + "-" + "2".repeat(16) + "-01" });
  Object.assign(saved.request.action, { micros: 800 });
  await expect(call).resolves.toEqual({ ...line, replayed: false });
  expect(checks.map((ch) => ch.phase)).toEqual(["beforeToken", "beforeRequest", "afterResponse"]);
  expect(calls).toBe(1);
  await expect(c.submit(saved)).rejects.toMatchObject({ code: "forbidden", sent: false });
});

it("withholds the result on withdrawal and sanitizes each host error", async () => {
  for (const phase of ["beforeToken", "token", "beforeRequest", "send", "afterResponse"]) {
    let issued = 0,
      sent = 0;
    function attempt(at: string) {
      if (at === phase) throw new Error("private marker");
      return true;
    }
    const c = client({
      token: () => {
        issued++;
        attempt("token");
        return "x";
      },
      authorize: (check) => attempt(check.phase),
      fetch: async (_, init) => {
        sent++;
        attempt("send");
        return receipt(init!, line, 201);
      },
    });
    const error = await c.submit(c.prepare(usage)).catch((err: unknown) => err);
    expect(issued).toBe(phase === "beforeToken" ? 0 : 1);
    expect(sent).toBe(["send", "afterResponse"].includes(phase) ? 1 : 0);
    expect(error).toMatchObject({
      code: phase === "token" ? "unauthenticated" : phase === "send" ? "unavailable" : "forbidden",
      sent: sent === 1,
    });
    expect(String(error) + JSON.stringify(error)).not.toContain("private marker");
  }
});

it("distinguishes a replay, a read, a bound refusal and a generic HTTP error", async () => {
  const get = (r: Response) => client({ fetch: async () => r });
  const plan = client().prepare(usage);
  const init = { body: JSON.stringify(plan.request) };
  const binding = await meterBinding(plan.request);
  const replay = await receipt(init, line, 200, "true");
  await expect(get(replay).submit(plan)).resolves.toEqual({ ...line, replayed: true });
  await expect(get(await receipt(init, line)).inspect(plan)).resolves.toEqual(line);
  await expect(get(await receipt(init, { state: "unseen" })).inspect(plan)).resolves.toEqual({ state: "unseen" });
  const denial = { meterVersion: 1, binding, error: "insufficient_funds" };
  await expect(get(Response.json(denial, { status: 402 })).submit(plan)).resolves.toEqual({
    state: "refused",
    code: denial.error,
  });
  for (const [status, code] of [
    [429, "rate_limited"],
    [403, "forbidden"],
    [402, "http_error"],
    [404, "not_found"],
    [503, "unavailable"],
  ] as const) {
    const reply = Response.json({ error: "private marker" }, { status, headers: { "retry-after": "4" } });
    const err = await get(reply)
      .submit(plan)
      .catch((e) => e);
    expect(err).toMatchObject({ code, status, sent: true, retryAfterMs: 4000 });
    expect(String(err)).not.toContain("private marker");
  }
  for (const r of [
    Response.json(denial, { status: 409 }),
    Response.json({ ...denial, error: "hold_not_open" }, { status: 409 }),
    Response.json({ ...denial, binding: "sha256:" + "0".repeat(64) }, { status: 402 }),
    await receipt(init, line, 200),
    await receipt(init, line, 201, "true"),
    await receipt(init, line, 200, "false"),
    await receipt(init, { state: "unseen" }, 201),
    await receipt(init, { state: "conflict" }, 201),
  ])
    await expect(get(r).submit(plan)).rejects.toMatchObject({ code: "invalid_response", sent: true });
});

it("checks the exact action, decimal quantity, amount, app binding and bounded reply", async () => {
  const plan = client().prepare(usage);
  const init = { body: JSON.stringify(plan.request) };
  const other = client({ appId: "other" }).prepare(usage);
  for (const r of [
    await receipt(init, line, 201),
    await receipt(init, line, 200, "true"),
    await receipt({ body: JSON.stringify(other.request) }, line),
    await receipt(init, { ...line, balance: 600 }),
    ...(await Promise.all(
      [
        { agentId: null },
        { micros: 301 },
        { meter: "other" },
        { quantity: "0.30" },
        { holdId: hold.id },
        { id: "unknown" },
      ].map((diff) => receipt(init, { ...line, entry: { ...entry, ...diff } }))
    )),
    new Response("x".repeat(17000), { headers: { "content-type": "application/json" } }),
    new Response(new Uint8Array([255]), { headers: { "content-type": "application/json" } }),
    new Response("<html>private marker</html>"),
  ])
    await expect(client({ fetch: async () => r }).inspect(plan)).rejects.toMatchObject({
      code: "invalid_response",
      sent: true,
    });
});

it("requires the capture ledger line even after the hold closes and checks its arithmetic", async () => {
  const plan = client().prepare({ ...usage, kind: "capture", holdId: hold.id, final: true });
  const data = {
    state: "recorded",
    kind: "capture",
    entry: { ...entry, holdId: hold.id },
    hold: { ...hold, state: "captured", remainingMicros: 0 },
  };
  const check = (edit: unknown) => client({ fetch: (_, i) => receipt(i!, edit) }).inspect(plan);
  await expect(check(data)).resolves.toEqual(data);
  for (const edit of [
    { hold },
    { entry },
    { state: "current", hold },
    { hold: { ...data.hold, capturedMicros: 299 } },
    { hold: { ...data.hold, state: "expired" } },
    { hold: { ...data.hold, remainingMicros: 1 } },
    { hold: { ...data.hold, id: "hld_" + "C".repeat(24) } },
    { hold: { ...data.hold, agentId: null } },
  ])
    await expect(check({ ...data, ...edit })).rejects.toMatchObject({ code: "invalid_response" });
  const release = client().prepare({ kind: "release", holdId: hold.id });
  const current = { state: "current", hold };
  const c = client({ fetch: (_, i) => receipt(i!, current) });
  await expect(c.inspect(release)).resolves.toEqual(current);
  await expect(c.submit(release)).rejects.toMatchObject({ code: "invalid_response" });
});

function pause() {
  let resume!: () => void;
  const promise = new Promise<void>((resolve) => {
    resume = resolve;
  });
  return { resume, promise };
}

it("keeps submitted keys and the per-mode bound until an uncancellable transport settles", async () => {
  const started = pause(),
    finish = pause(),
    discarded = pause();
  let writes = 0;
  const c = client({
    maxPending: 1,
    fetch: async (url, init) => {
      if (String(url).endsWith("/inspect")) return receipt(init!, { state: "unseen" });
      if (++writes === 1) {
        started.resume();
        await finish.promise;
        // The caller has stopped waiting. Signal when the SDK actually discards
        // this late response, after the asynchronous receipt binding completes.
        const late = await receipt(init!, line, 201);
        const bytes = new Uint8Array(await late.arrayBuffer());
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
          },
          cancel: discarded.resume,
        });
        return new Response(body, { status: late.status, headers: late.headers });
      }
      return receipt(init!, line, 201);
    },
  });
  const plan = c.prepare(usage);
  const stop = new AbortController();
  const first = c.submit(plan, { signal: stop.signal });
  await started.promise;
  stop.abort();
  await expect(first).rejects.toMatchObject({ code: "aborted", sent: true });
  await expect(c.submit(plan)).rejects.toMatchObject({ code: "capacity_exhausted", sent: false });
  await expect(c.submit(c.prepare({ ...usage, idempotencyKey: "other" }))).rejects.toMatchObject({
    code: "capacity_exhausted",
  });
  await expect(c.inspect(plan)).resolves.toEqual({ state: "unseen" });
  expect(writes).toBe(1);
  finish.resume();
  await discarded.promise;
  await expect(c.submit(plan)).resolves.toMatchObject({ state: "recorded" });
  expect(writes).toBe(2);
});

it("gates simultaneous writes on both request key and hold, independently of call capacity", async () => {
  const started = pause(),
    finish = pause();
  const c = client({
    fetch: async (_, i) => {
      started.resume();
      await finish.promise;
      return receipt(i!, { state: "recorded", kind: "capture", entry: { ...entry, holdId: hold.id }, hold }, 201);
    },
  });
  const action = { ...usage, kind: "capture", holdId: hold.id } as const;
  const pending = c.submit(c.prepare(action));
  await started.promise;
  for (const a of [usage, { ...action, idempotencyKey: "different" }, { kind: "release" as const, holdId: hold.id }]) {
    await expect(c.submit(c.prepare(a))).rejects.toMatchObject({ code: "capacity_exhausted", sent: false });
  }
  finish.resume();
  await expect(pending).resolves.toMatchObject({ state: "recorded" });
});

it("does not dispatch after a deadline in the host token provider", async () => {
  const p = pause();
  let calls = 0;
  const c = client({
    token: async () => {
      await p.promise;
      return "later";
    },
    fetch: async () => {
      calls++;
      throw new Error("no");
    },
  });
  await expect(c.submit(c.prepare(usage), { timeoutMs: 25 })).rejects.toMatchObject({
    code: "deadline_exceeded",
    sent: false,
  });
  p.resume();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(calls).toBe(0);
});
