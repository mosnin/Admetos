import { beforeAll, describe, expect, it } from "vitest";
import {
  ETAG_META, IDEMPOTENCY_META, IF_MATCH_META, MCP_TOOL_ERROR_META, MANIFEST_WELL_KNOWN_PATH, RECEIPT_ID_HEADER, argumentsHash,
} from "@admetos/contracts";
import { defineApp, serveApp, ToolRefusal, withEtag, z, type ToolContext, type Handlers } from "@admetos/sdk/app";
import { appAudience } from "@admetos/sdk/auth";
import { records } from "@admetos/sdk/records";
import { memoryStore } from "@admetos/sdk/storage";
import { admission } from "@admetos/sdk/geometry";
import { mockIssuer, TEST_AGENT, TEST_ORG, type MockIssuer } from "../src/issuer.js";
import { rateLimitedResponseProblems } from "../src/ratelimit.js";
import { app, manifest, urn } from "./sdk-fixture.js";

const audience = appAudience("demo");
const scope = "context:read context:write";
const change = { urn, title: "First", version: 0 };
const url = app.manifest.mcp.url;
let issuer: MockIssuer, person: string, agent: string;

beforeAll(async () => {
  issuer = await mockIssuer();
  person = await issuer.accessToken({ audience, scope });
  agent = await issuer.agentToken({ audience, scope });
});

function make(override: Partial<Handlers<typeof app.tools>> = {}, timeoutMs?: number, jwks = issuer.jwks) {
  const calls: ToolContext[] = [];
  const grant = { installationId: "x", revision: 1 };
  const gate = admission({ total: 3, perWorkspace: 1, perCell: 3 });
  const service = serveApp(app, {
    jwks, admission: gate, timeoutMs,
    authorize: ({ principal }) => principal.org.id === TEST_ORG.id ? grant : null,
    handlers: {
      read: (ctx) => { calls.push(ctx); return withEtag({ title: "ok" }, '"v1"'); },
      write: (ctx, data) => { calls.push(ctx); return { version: data.version + 1 }; },
      change: (ctx) => { calls.push(ctx); return { version: 1 }; },
      private: () => ({ title: "private" }),
      remove: (ctx) => { calls.push(ctx); return { version: 0 }; },
      ...override,
    },
  });
  const send = (token: string, body: string, headers?: Record<string, string>) =>
    service.fetch(new Request(url, { method: "POST", body, headers: { "content-type": "application/json", authorization: "Bearer " + token, ...headers } }));
  const rpc = async (token: string, method: string, params: object = {}, headers?: Record<string, string>) => {
    const res = await send(token, JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), headers);
    const data = (res.ok ? await res.json() : {}) as {
      result: { protocolVersion: string; tools: unknown[]; _meta: Record<string, string>; isError: boolean; structuredContent?: unknown };
      error: { code: number };
    };
    return { status: res.status, headers: res.headers, ...data };
  };
  const call = (name: string, args: object, meta: object = {}, token = person, headers?: Record<string, string>) =>
    rpc(token, "tools/call", { name, arguments: args, _meta: meta }, headers);
  return { calls, service, gate, send, rpc, call };
}

describe("SDK app contract", () => {
  it("derives an immutable matching policy, manifest and catalog", async () => {
    const { service, rpc } = make();
    const res = await service.fetch(new Request(new URL(MANIFEST_WELL_KNOWN_PATH, app.manifest.homepage)));
    expect(await res.json()).toEqual(app.manifest);
    expect(Object.isFrozen(app.manifest.mcp.tools[0])).toBe(true);
    expect(app.catalog.map((t) => t.name)).toEqual(app.manifest.mcp.tools.map((t) => t.name));
    expect(app.catalog[0]!.inputSchema).toMatchObject({ additionalProperties: false, properties: { requestId: { type: "string" } } });
    const r = await rpc(person, "initialize", { protocolVersion: "2025-06-18" });
    expect(r.result.protocolVersion).toBe("2025-06-18");
    expect(r.headers.get("traceparent")).toMatch(/^00-[a-f0-9]{32}-[a-f0-9]{16}-0[01]$/);
    expect((await rpc(person, "tools/list")).result.tools).toEqual(app.catalog);
    expect((await rpc(agent, "tools/list")).result.tools).toEqual(app.catalog.filter((t) => t.name !== "private"));
    expect((await rpc(agent, "tools/list", { cursor: "private" })).error.code).toBe(-32602);
  });

  it("refuses authority, policy and schema drift before serving", () => {
    const read = app.tools.read;
    const bad = (opts: object) => () => defineApp({ manifest, tools: { read: { ...read, ...opts } } });
    expect(bad({ scopes: ["openid"] })).toThrow(/scope/);
    expect(bad({ scopes: ["org:admin"] })).toThrow(/scope/);
    expect(bad({ scopes: ["events:publish"] })).toThrow(/agent/);
    expect(bad({ scopes: [] })).toThrow(/scope/);
    expect(bad({ policy: { effect: "read", target: { argument: "missing" } } })).toThrow(/missing/);
    expect(bad({ policy: { effect: "read", unknown: true } })).toThrow();
    expect(bad({ keyArgument: "urn" })).toThrow(/keyArgument/);
    expect(bad({ description: "" })).toThrow();
    expect(bad({ policy: { effect: "external", irreversible: false } })).toThrow(/irreversible/);
    expect(() => defineApp({ manifest, tools: { "not.portable": read } })).toThrow();
    expect(() => defineApp({ manifest, tools: { read: { ...read, output: z.object({ title: z.string().transform((s) => s.trim()) }) } } })).toThrow();
  });

  it("rechecks the verified principal and refuses other audiences, token classes and workspaces", async () => {
    const { rpc, call, calls } = make();
    for (const token of [
      "", await issuer.accessToken({ audience: "elsewhere" }), await issuer.accessToken({ audience, typ: "JWT" }),
      await issuer.accessToken({ audience, act: { sub: "other" } }), await issuer.accessToken({ audience, expiresIn: "-1s" }),
      await issuer.agentToken({ audience, scope: "org:admin" }), await issuer.agentToken({ audience, expiresIn: "6m" }),
      await issuer.accessToken({ audience, org: { ...TEST_ORG, role: "app" } }),
      await issuer.accessToken({ audience, sub: "agent:" + TEST_AGENT.id }),
    ]) expect((await rpc(token, "tools/list")).status).toBe(401);
    expect((await rpc(await issuer.agentToken({ audience, scope, org: "org_another1" }), "tools/list")).status).toBe(403);
    const few = await issuer.accessToken({ audience, scope: "context:read" });
    expect((await call("write", change, { [IDEMPOTENCY_META]: "k" }, few)).error.code).toBe(-32602);
    expect((await call("private", { urn }, {}, agent)).error.code).toBe(-32602);
    expect(calls).toHaveLength(0);
    const result = await call("read", { urn }, {}, agent);
    expect(result.result._meta[ETAG_META]).toBe('"v1"');
    expect(calls[0]!.principal).toMatchObject({ id: TEST_AGENT.id, kind: "agent", role: "agent" });
    expect(Object.isFrozen(calls[0]!.principal.org)).toBe(true);
    expect(JSON.stringify(calls[0])).not.toContain(agent);
  });

  it("keeps keys, record names, conditional versions and policy facts bound to one call", async () => {
    const { call, calls } = make();
    const refused = (await call("write", change)).result;
    expect(refused).toEqual({
      isError: true, _meta: { [MCP_TOOL_ERROR_META]: { error: { code: "idempotency_key_required" } } },
      content: [{ type: "text", text: "idempotency_key_required" }],
    });
    expect((await call("write", change, { [IF_MATCH_META]: 'W/"v1"' })).result.isError).toBe(true);
    expect((await call("change", { ...change, requestId: "a" }, { [IDEMPOTENCY_META]: "b" })).error.code).toBe(-32602);
    for (const args of [{ ...change, extra: "no" }, { ...change, version: "0" }, { ...change, urn: urn.replace("demo", "other") },
      { ...change, urn: urn.replace("profile", "secret") }]) expect((await call("write", args)).error.code).toBe(-32602);
    const meta = { [IDEMPOTENCY_META]: "turn-1", [IF_MATCH_META]: '"v1"' };
    const r = await call("write", change, meta, person, { [RECEIPT_ID_HEADER]: "receipt" });
    expect(r.result.structuredContent).toEqual({ version: 1 });
    expect(calls[0]).toMatchObject({
      principal: { id: "usr_test0001", kind: "person", role: "admin" }, grant: { revision: 1 },
      action: { target: urn, argumentsHash: await argumentsHash(change), effect: "write" },
      route: { subject: urn, orgId: TEST_ORG.id }, receiptId: "receipt", idempotencyKey: "turn-1", ifMatch: '"v1"',
    });
    await call("change", { ...change, requestId: "turn-2" }, {}, agent);
    expect(calls[1]!.idempotencyKey).toBe("turn-2");
    // Neither caller metadata nor a receipt reference establishes approval.
    const denied = await call("remove", change, { [IDEMPOTENCY_META]: "turn-3", approved: true }, agent, { [RECEIPT_ID_HEADER]: "approved" });
    expect(denied.result._meta[MCP_TOOL_ERROR_META]).toEqual({ error: { code: "forbidden" } });
    expect(denied.result.structuredContent).toBeUndefined();
    expect(calls).toHaveLength(2);
  });

  it("never executes notifications or trusts a foreign origin and caps request bodies", async () => {
    const { send, calls, service } = make();
    const msg = JSON.stringify({ jsonrpc: "2.0", method: "tools/call", params: { name: "read", arguments: { urn } } });
    expect((await send(person, msg)).status).toBe(202);
    expect((await send(person, msg, { origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await send(person, msg, { "mcp-protocol-version": "unknown" })).status).toBe(400);
    expect((await send(person, msg, { "content-type": "text/plain" })).status).toBe(415);
    expect((await send(person, " ".repeat(256 * 1024 + 1))).status).toBe(413);
    expect((await service.fetch(new Request(url))).status).toBe(405);
    expect((await service.fetch(new Request(url + "/other"))).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("keeps the permit until a timed-out handler actually drains", async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const { call, gate } = make({ read: async (ctx) => {
      await blocked;
      expect(ctx.signal.aborted).toBe(true);
      return { title: "late" };
    } }, 100);
    try {
      expect((await call("read", { urn })).status).toBe(504);
      expect(gate.stats().active).toBe(1);
      expect((await call("read", { urn })).status).toBe(429);
    } finally { release(); }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(gate.stats().active).toBe(0);
  });

  it("closes contexts on return and never treats a post-commit refusal as permission to retry", async () => {
    let retained!: ToolContext;
    const db = records({
      app, kind: "profile", schema: z.strictObject({ title: z.string() }), schemaVersion: 1,
      store: memoryStore(), current: (_, ctx) => ctx.grant,
    });
    const { call, gate } = make({
      write: async (ctx, args) => {
        retained = ctx;
        await db.change(ctx, args.version, { title: args.title });
        throw new ToolRefusal("conflict");
      },
      read: (ctx) => ({ title: db.read(ctx).value!.title }),
    });
    const res = await call("write", change, { [IDEMPOTENCY_META]: "committed" });
    expect(res.status).toBe(500);
    expect(gate.stats().active).toBe(0);
    expect(retained.signal.aborted).toBe(true);
    await expect(db.change(retained, 0, { title: "First" })).rejects.toThrow();
    expect((await call("read", { urn })).result.structuredContent).toEqual({ title: "First" });
  });

  it("separates known refusals from broken or uncertain replies without leaking exceptions", async () => {
    const { call, gate } = make({
      read: () => { throw new ToolRefusal("not_found"); },
      private: () => { throw new Error("private data"); },
      write: () => ({ version: NaN }),
    });
    expect((await call("read", { urn })).result._meta[MCP_TOOL_ERROR_META]).toEqual({ error: { code: "not_found" } });
    expect((await call("private", { urn })).status).toBe(500);
    expect((await call("write", change, { [IDEMPOTENCY_META]: "k" })).status).toBe(500);
    expect(gate.stats().active).toBe(0);
  });
});

const ping = JSON.stringify({ jsonrpc: "2.0", id: "sample", method: "ping" });

it("reserves before credential verification and keeps the slot after a timeout until lookup settles", async () => {
  let release!: () => void, count = 0;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const { send, gate } = make({}, 120, async (header, signed) => {
    count++;
    await held;
    return issuer.jwks(header, signed);
  });
  const delayed = [send(person, ping), send(person, ping), send(person, ping)];
  try {
    const limit = await send(person, ping);
    expect(await rateLimitedResponseProblems(limit)).toEqual([]);
    expect(await limit.json()).toMatchObject({ id: null });
    expect(gate.stats()).toMatchObject({ active: 3, workspaces: 0, cells: 0 });
    expect((await Promise.all(delayed)).map((r) => r.status)).toEqual([504, 504, 504]);
    expect((await send(person, ping)).status).toBe(429);
    expect(count).toBe(3);
  } finally { release(); }
  await expect.poll(() => gate.stats().active).toBe(0);
  expect((await send(person, ping)).ok).toBe(true);
  expect(gate.stats().active).toBe(0);
});

it("binds a verified workspace before body reads and releases it after cancellation or malformed input", async () => {
  const { service, gate, send } = make();
  let reading!: () => void;
  const started = new Promise<void>((resolve) => { reading = resolve; });
  const controller = new AbortController();
  const stream = new ReadableStream({ pull() { reading(); } }, { highWaterMark: 0 });
  const first = service.fetch(new Request(url, {
    method: "POST", body: stream, duplex: "half", signal: controller.signal,
    headers: { "content-type": "application/json", authorization: "Bearer " + person },
  } as RequestInit));
  try {
    await started;
    expect(gate.stats()).toMatchObject({ active: 1, workspaces: 1, cells: 0 });
    const refused = await send(agent, ping);
    expect(await rateLimitedResponseProblems(refused)).toEqual([]);
    expect(await refused.json()).toMatchObject({ id: null });
    // An independent workspace reaches its own policy rather than the other workspace's cap.
    const other = await issuer.accessToken({ audience, scope, org: { ...TEST_ORG, id: "org_elsewhere" } });
    expect((await send(other, ping)).status).toBe(403);
    expect((await send("invalid", ping)).status).toBe(401);
  } finally { controller.abort(); }
  expect((await first).status).toBe(504);
  await expect.poll(() => gate.stats().active).toBe(0);
  expect((await send(person, "{")).status).toBe(200);
  expect((await send(person, ping)).ok).toBe(true);
  expect(gate.stats()).toMatchObject({ active: 0, workspaces: 0, cells: 0 });
});
