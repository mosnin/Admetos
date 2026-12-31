import { beforeAll, expect, it } from "vitest";
import { IDEMPOTENCY_META, IF_MATCH_META, RECEIPT_ID_HEADER } from "@admetos/contracts";
import { defineApp, routeApp, serveApp, ToolRefusal, type Handlers, type ToolContext } from "@admetos/sdk/app";
import { appAudience } from "@admetos/sdk/auth";
import { address, admission, geometry, homeName, homeOf, type RecordAddress } from "@admetos/sdk/geometry";
import { rangeAdmission, rangeDirectory } from "@admetos/sdk/ranges";
import { openFleetGate, reviewFleet, type FleetWindow } from "@admetos/sdk/fleet";
import { mockIssuer, TEST_ORG, type MockIssuer } from "../src/issuer.js";
import { rateLimitedResponseProblems } from "../src/ratelimit.js";
import { app, manifest, urn } from "./sdk-fixture.js";

let issuer: MockIssuer, token: string;
const grant = { installationId: "lifetime", revision: 1 };
const args = { urn, title: "Title", version: 0 };
const meta = { [IDEMPOTENCY_META]: "key", [IF_MATCH_META]: '"V1"', extra: "discard" };
const point = homeName(homeOf(TEST_ORG.id, urn));
const auth = () => ({ jwks: issuer.jwks, authorize: () => grant });
const tools = (write: Handlers<typeof app.tools>["write"]): Handlers<typeof app.tools> => ({
  write, change: write, remove: write, read: () => ({ title: "test" }), private: () => ({ title: "test" }),
});

beforeAll(async () => {
  issuer = await mockIssuer();
  token = await issuer.agentToken({ audience: appAudience("demo"), scope: "context:write" });
});

function request(method = "tools/call", name = "write", bearer = token, target = urn) {
  return new Request(app.manifest.mcp.url, {
    method: "POST",
    headers: {
      authorization: "Bearer " + bearer, cookie: "private", "x-debug": "secret",
      "content-type": "application/json", [RECEIPT_ID_HEADER]: "ref1",
      "admetos-internal-route": "caller-provided",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 17, method, params: { name, arguments: { ...args, urn: target }, _meta: meta } }),
  });
}

it("does discovery locally and rebuilds a single minimal verified owner request", async () => {
  const received: ToolContext[] = [];
  const names: string[] = [];
  const seen: Request[] = [];
  const owner = serveApp(app, {
    ...auth(), owns: (name) => name === point,
    handlers: tools((ctx) => { received.push(ctx); return { version: 1 }; }),
  });
  const gate = admission({ total: 4, perCell: 4, perWorkspace: 4 }, geometry().split(""));
  const router = routeApp(app, {
    ...auth(), admission: gate,
    owner(name) {
      names.push(name);
      return { async fetch(req) {
        seen.push(req.clone());
        const reply = await owner.fetch(req);
        reply.headers.set("set-cookie", "private");
        return reply;
      } };
    },
  });
  expect((await router.fetch(request("tools/list"))).ok).toBe(true);
  expect((await router.fetch(request("tools/call", "remove"))).ok).toBe(true);
  expect((await owner.fetch(request())).status).toBe(403);
  expect(names).toHaveLength(0);
  const res = await router.fetch(request());
  expect(names).toEqual([point]);
  expect(seen).toHaveLength(1);
  const req = seen[0]!;
  expect(req.redirect).toBe("manual");
  expect(req.headers.has("cookie") || req.headers.has("x-debug")).toBe(false);
  expect(req.headers.get("admetos-internal-route")).not.toBe("caller-provided");
  expect(await req.text()).not.toContain("discard");
  expect(received).toHaveLength(1);
  expect(received[0]).toMatchObject({ idempotencyKey: "key", ifMatch: '"V1"', receiptId: "ref1", route: { cell: "" } });
  expect(received[0]!.traceparent.split("-")[1]).toBe(res.headers.get("traceparent")!.split("-")[1]);
  expect(JSON.stringify(received)).not.toContain(token);
  expect(res.headers.has("set-cookie")).toBe(false);
  expect(await res.json()).toMatchObject({ result: { structuredContent: { version: 1 } } });
  expect(gate.stats().active).toBe(0);
});

it("rejects incompatible rolling definitions and missing owner checks", async () => {
  const changed = defineApp({ manifest, tools: { ...app.tools, private: { ...app.tools.private, agents: true } } });
  let effects = 0;
  const handlers = tools(() => { effects++; return { version: 1 }; });
  const owners = [
    serveApp(changed, { ...auth(), handlers, owns: () => true }),
    serveApp(app, { ...auth(), handlers }),
    serveApp(app, { ...auth(), handlers, owns: () => false }),
    serveApp(app, { ...auth(), handlers, owns: () => true, authorize: () => ({ ...grant, revision: 2 }) }),
  ];
  for (const owner of owners) {
    const res = await routeApp(app, { ...auth(), owner: () => owner }).fetch(request());
    expect(res.status).toBe(403);
  }
  expect(effects).toBe(0);
  const untargeted = defineApp({ manifest, tools: { check: { ...app.tools.read, policy: { effect: "read" } } } });
  expect(() => routeApp(untargeted, { ...auth(), owner: () => owners[0]! })).toThrow(/target/);
});

it("treats an unusable reply as ambiguous, drops private details and never retries", async () => {
  const replies = [
    async () => Response.redirect("https://redirect.example"),
    async () => { throw new ToolRefusal("conflict"); },
    async () => Response.json({ jsonrpc: "2.0", id: 17, result: { content: [], structuredContent: { secret: 1 } } }),
    async () => new Response("secret", { status: 503, headers: { "x-debug": "secret" } }),
  ];
  for (const deliver of replies) {
    let sends = 0;
    const router = routeApp(app, {
      ...auth(), owner: () => ({ fetch: () => { sends++; return deliver(); } }),
    });
    const res = await router.fetch(request());
    expect(sends).toBe(1);
    expect(res.status).toBe(502);
    expect(res.headers.has("location") || res.headers.has("x-debug")).toBe(false);
    expect(await res.text()).toBe("");
  }
});

it("binds the same principal, conditional tag, key and decision reference at both private hops", async () => {
  const alternative = await issuer.agentToken({
    audience: appAudience("demo"), scope: "context:write", agent: { id: "agt_other0002", name: "Another agent" },
  });
  let effects = 0;
  const service = serveApp(app, {
    ...auth(), owns: (name) => name === point,
    handlers: tools(() => { effects++; return { version: 1 }; }),
  });
  expect((await service.verify(alternative)).id).toBe("agt_other0002");
  for (const field of ["actor", "tag", "key", "decision"]) {
    const res = await routeApp(app, {
      ...auth(), owner: () => ({ async fetch(req) {
        const headers = new Headers(req.headers);
        const rpc = await req.json() as { params: { _meta: Record<string, string> } };
        if (field === "actor") headers.set("authorization", "Bearer " + alternative);
        if (field === "decision") headers.set(RECEIPT_ID_HEADER, "ref2");
        if (field === "tag") rpc.params._meta[IF_MATCH_META] = '"V2"';
        if (field === "key") rpc.params._meta[IDEMPOTENCY_META] = "other";
        return service.fetch(new Request(req.url, { headers, method: "POST", body: JSON.stringify(rpc) }));
      } }),
    }).fetch(request());
    expect(res.status, field).toBe(403);
  }
  expect(effects).toBe(0);
});

it("returns the common overload envelope for a busy private owner and preserves only a valid wait", async () => {
  for (const [raw, wait] of [["12", 12], ["0", 1], ["unknown", 1], ["4.2", 1], ["9".repeat(46), 1]] as const) {
    const ingress = routeApp(app, {
      ...auth(), owner: () => ({ async fetch() {
        return new Response("private", { status: 429, headers: { "retry-after": raw, "x-internal": "private" } });
      } }),
    });
    const reply = await ingress.fetch(request());
    expect(await rateLimitedResponseProblems(reply)).toEqual([]);
    expect(reply.headers.has("x-internal")).toBe(false);
    expect(reply.headers.get("cache-control")).toBe("no-store");
    expect(reply.headers.get("retry-after")).toBe(String(wait));
    expect(await reply.json()).toMatchObject({ jsonrpc: "2.0", id: 17,
      error: { code: -32029, data: { error: "rate_limited", retryAfter: wait } } });
  }
});

it("keeps an aborted agent request charged until its handler settles during fleet retirement", async () => {
  const profile = {
    layout: { geometryVersion: 1 as const, depth: 12, splits: [], revision: 1 },
    limits: { total: 2, perWorkspace: 2, perCell: 1 },
  };
  const input: FleetWindow = {
    fleetVersion: 1, appId: "demo", domain: "production", reference: "first",
    expected: { before: 0, after: 1 }, budget: profile,
    groups: [{ name: "west", copies: 1, handoff: "overlap", before: null, after: profile }],
  };
  const gate = await openFleetGate(input, {
    appId: "demo", domain: "production", windowHash: (await reviewFleet(input)).windowHash,
    group: "west", side: "after", index: 0,
  });
  let ready!: (ctx: ToolContext) => void, release!: () => void;
  const entered = new Promise<ToolContext>((resolve) => { ready = resolve; });
  const done = new Promise<void>((resolve) => { release = resolve; });
  const handlers = tools(async (ctx) => {
    ready(ctx);
    await done;
    return { version: 1 };
  });
  expect(() => serveApp(app, { ...auth(), handlers, admission: { ...gate, appId: "other" } })).toThrow("another app");
  const service = serveApp(app, { ...auth(), handlers, admission: gate });
  const stop = new AbortController();
  const first = new Request(request(), { signal: stop.signal });
  first.headers.delete("admetos-internal-route");
  const pending = service.fetch(first);
  try {
    const ctx = await Promise.race([entered, pending.then((res) => { throw Error("Unexpected reply " + res.status); })]);
    expect(ctx.principal.kind).toBe("agent");
    expect(ctx.route.cell.length).toBe(12);
    stop.abort();
    expect((await pending).status).toBe(504);
    gate.retire();
    expect(gate.stats()).toMatchObject({ active: 1, cells: 1, phase: "draining" });
    expect(await rateLimitedResponseProblems(await service.fetch(request()))).toEqual([]);
  } finally {
    release();
  }
  await expect.poll(() => gate.stats().phase).toBe("retired");
  const router = routeApp(app, { ...auth(), admission: gate, owner() { throw Error("retired"); } });
  expect((await router.fetch(request())).status).toBe(429);
  expect(gate.stats().active).toBe(0);
});

it("routes colliding keys to different private writers and keeps an actor-independent address at both hops", async () => {
  const orgId = "org_example1";
  const left = address(orgId, "urn:admetos:demo:profile:136335");
  const right = address(orgId, "urn:admetos:demo:profile:165658");
  expect(left.home).toBe(right.home);
  const map = rangeDirectory({ rangeVersion: 1, appId: "demo", prefix: "", boundaries: [right] });
  const access = { audience: appAudience("demo"), scope: "context:write" };
  const person = await issuer.accessToken({ ...access, org: { ...TEST_ORG, id: orgId } });
  const agent = await issuer.agentToken({ ...access, org: orgId });
  const observed: RecordAddress[] = [], checks: RecordAddress[] = [];
  const effects: string[] = [];
  const owners = [0,1].map(i => serveApp(app, {
    ...auth(),
    ownsRecord(point) { checks.push(point); return map.locate(point) === i; },
    handlers: tools(ctx => { effects.push(i + "-" + ctx.principal.kind); return { version: 1 }; }),
  }));
  const ingress = routeApp(app, {
    ...auth(),
    ownerFor(point) {
      expect(Object.isFrozen(point)).toBe(true);
      observed.push(point);
      return owners[map.locate(point)]!;
    },
  });
  const send = (bearer: string, p: RecordAddress) => ingress.fetch(request("tools/call","write",bearer,p.subject));
  expect((await ingress.fetch(request("tools/list"))).ok).toBe(true);
  expect(observed).toHaveLength(0);
  for (const bearer of [agent,person]) for (const p of [left,right]) {
    const reply = await send(bearer,p);
    expect(reply.status).toBe(200);
    expect(await reply.json()).toMatchObject({ result: { structuredContent: { version: 1 } } });
  }
  expect(observed).toEqual([left,right,left,right]);
  expect(checks).toEqual(observed);
  expect(effects).toEqual(["0-agent","1-agent","0-person","1-person"]);
  const wrong = routeApp(app, { ...auth(), ownerFor: () => owners[0]! });
  expect((await wrong.fetch(request("tools/call","write",agent,right.subject))).status).toBe(403);
  expect((await owners[1]!.fetch(request("tools/call","write",agent,right.subject))).status).toBe(403);
  const retired = routeApp(app, { ...auth(), ownerFor: () => owners[1]!, authorize: () => null });
  expect((await retired.fetch(request("tools/call","write",person,right.subject))).status).toBe(403);
  expect(effects).toHaveLength(4);
});

it("declines a weaker handoff in either direction and disallows mixed private binding modes", async () => {
  let effects = 0;
  const handlers = tools(()=>{ effects++; return { version: 1 }; });
  const coarse = serveApp(app, { ...auth(), handlers, owns:()=>true });
  const exact = serveApp(app, { ...auth(), handlers, ownsRecord:()=>true });
  const mixed = { ...auth(), owner:()=>coarse, ownerFor:()=>exact };
  expect(() => routeApp(app,mixed as never)).toThrow(/one private/);
  expect(() => routeApp(app,{...auth()} as never)).toThrow(/one private/);
  expect(() => serveApp(app,{ ...auth(), handlers, owns:()=>true, ownsRecord:()=>true })).toThrow(/one owner/);
  expect(() => serveApp(app,{ ...auth(), handlers, ownsRecord:null as never })).toThrow(/one owner/);
  for (const ingress of [
    routeApp(app,{...auth(),owner:()=>exact}),
    routeApp(app,{...auth(),ownerFor:()=>coarse}),
    routeApp(app,{...auth(),ownerFor:()=>serveApp(app,{...auth(),handlers})}),
  ]) expect((await ingress.fetch(request())).status).toBe(403);
  expect(effects).toBe(0);
});

it("rejects a ticket for a different record even when it refers to the same logical home", async () => {
  const org = "org_example1", a = "urn:admetos:demo:profile:3642", b = "urn:admetos:demo:profile:6899";
  expect(homeOf(org,a)).toBe(homeOf(org,b));
  const agent = await issuer.agentToken({ audience: appAudience("demo"), scope:"context:write", org });
  const gate = admission({ total:1, perCell:1, perWorkspace:1 });
  let routes = 0;
  const ingress = routeApp(app, {
    ...auth(),
    admission: { prepare() {
      const slot = gate.prepare()!;
      return { ...slot, enter:()=>slot.enter(b) };
    } },
    ownerFor() { routes++; throw Error("different subject"); },
  });
  expect((await ingress.fetch(request("tools/call","write",agent,a))).status).toBe(403);
  expect(routes).toBe(0);
  expect(gate.stats().active).toBe(0);
});

it("retains interval pressure after client abort and preserves the existing throttle envelope", async () => {
  const org = "org_example1", left = "urn:admetos:demo:profile:3642", right = "urn:admetos:demo:profile:6899";
  const agent = await issuer.agentToken({ audience:appAudience("demo"), scope:"context:write", org });
  const partition = { rangeVersion:1 as const, appId:"demo", prefix:"", boundaries:[address(org,right)] };
  const base = admission({ total:3, perWorkspace:3, perCell:2 });
  const gate = rangeAdmission(base,{revision:1,partition,limits:[1,1]});
  let start!: () => void, finish!: () => void;
  const running = new Promise<void>(resolve=>{ start=resolve; });
  const done = new Promise<void>(resolve=>{ finish=resolve; });
  const calls: string[] = [];
  const handlers = tools(async ctx=>{
    calls.push(ctx.route.subject);
    if (ctx.route.subject===left) {
      start();
      await done;
    }
    return {version:1};
  });
  const service=serveApp(app,{...auth(),admission:gate,handlers});
  function editing(subject: string) {
    const req=request("tools/call","write",agent,subject);
    req.headers.delete("admetos-internal-route");
    return req;
  }
  const abort = new AbortController();
  const result = service.fetch(new Request(editing(left),{signal:abort.signal}));
  try {
    await Promise.race([running,result.then(r=>{throw Error("Unexpected response "+r.status);})]);
    abort.abort();
    expect((await result).status).toBe(504);
    expect(gate.stats().byPosition).toEqual([1,0]);
    expect(gate.regroup(1,{revision:2,partition,limits:[0,1]}).kind).toBe("hold");
    const denied = await service.fetch(editing(left));
    expect(await rateLimitedResponseProblems(denied.clone())).toEqual([]);
    expect(await denied.json()).toMatchObject({id:17,error:{code:-32029}});
    expect((await service.fetch(editing(right))).status).toBe(200);
    expect(calls).toEqual([left,right]);
    expect(base.stats().active).toBe(1);
  } finally {
    finish();
  }
  await expect.poll(()=>gate.stats().active).toBe(0);
  expect(base.stats().active).toBe(0);
});
