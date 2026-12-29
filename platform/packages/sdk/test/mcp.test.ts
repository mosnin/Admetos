import { describe, expect, it, vi } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { z } from "zod";
import { MCP_ACCESS_KEY_CLIENT, mcpDigest, mcpIssuedPermit, MCP_COMMAND_STATUS, mcpOperationReference, mcpStatusPermit, IDEMPOTENCY_META, IF_MATCH_META, MCP_STATELESS_VERSION, RECEIPT_ID_HEADER, mcpListCatalog, mcpPermit, McpPermit, mcpDefinitionDigest, MCP_DEFINITION_META } from "@admetos/contracts";
import { productAdapter, statelessParams } from "../src/mcp-wire.js";
import { admetosVerifier, appAudience } from "../src/auth.js";
import { type McpReadRedemptions, bindMcpReadCatalog, defineMcpRead, createMcpProduct, defineMcpCatalog, defineMcpTool, mcpInputSchema } from "../src/mcp.js";

const pair = await generateKeyPair("ES256");
const jwks = createLocalJWKSet({ keys: [{ ...await exportJWK(pair.publicKey), alg: "ES256", kid: "local" }] });
const app = { id: "notes", mcp: "https://notes.test/mcp", scopes: ["context:read", "context:write"] };
const issuer = "https://accounts.test";
const org = { id: "org_12345678", slug: "acme", name: "Acme", role: "owner" };
const receipt = "receipt-1";
const api = admetosVerifier({ issuer, jwks, audience: app.id });
const input = z.strictObject({ text: z.string().max(30) });
const output = z.strictObject({ text: z.string() });
const def = {
  description: "Read one note",
  input, output,
  policy: {
    name: "read_note", effect: "read" as const, output: "untrusted" as const,
    access: { principals: ["person" as const], scopes: ["context:read" as const] },
  },
  execute: async () => ({ text: "hello" }),
};
const tool = defineMcpTool(def);
const catalog = defineMcpCatalog(app.id, app.mcp, [tool]);

async function sign(permit?: McpPermit, scope = "context:read", ttl = 60, role = org.role, selection?: unknown) {
  const names = Array.isArray(selection) ? selection as string[] : [tool.declaration.name];
  const view = selection === false ? undefined : selection !== undefined && !Array.isArray(selection)
    ? selection : permit?.purpose === "list" ? await mcpListCatalog(app.id, names).issue(names) : undefined;
  return new SignJWT({ org: { ...org, role }, client_id: "client", scope, ...(permit ? { admetos_mcp: permit } : {}),
    ...(view ? { admetos_mcp_selection: view } : {}) })
    .setProtectedHeader({ alg: "ES256", kid: "local", typ: "at+jwt" })
    .setSubject("usr_example1").setAudience(appAudience(app.id)).setIssuer(issuer).setJti(crypto.randomUUID())
    .setIssuedAt().setExpirationTime(ttl + "s").sign(pair.privateKey);
}
const params = { name: "read_note", arguments: { text: "input" }, _meta: { [IDEMPOTENCY_META]: "key", [IF_MATCH_META]: '"v1"' } };
const rpc = (token: string, method: string, args: unknown = {}, headers: Record<string, string> = {}, url = app.mcp) => new Request(url, {
  method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token, [RECEIPT_ID_HEADER]: receipt, ...headers },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: args }),
});

it("reuses only immutable product-defined argument schemas and preserves input semantics", () => {
  const schema = z.strictObject({ required: z.string(), name: z.string().default("anonymous") });
  const compiled = mcpInputSchema(schema);
  expect(compiled).toEqual(z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" }));
  expect(compiled.required).toEqual(["required"]);
  expect(mcpInputSchema(schema)).toBe(compiled);
  expect(mcpInputSchema(schema.extend({ extra: z.number() }))).not.toBe(compiled);
  expect(Object.isFrozen(compiled)).toBe(true);
  expect(Object.isFrozen(compiled.properties!.name)).toBe(true);
  expect(() => mcpInputSchema(z.object({ name: z.string() }))).toThrow(/closed/);
});

describe("binding reviewed reads", () => {
  const candidate = {
    manifestVersion: 1, id: app.id, name: "Notes", description: "Workspace notes.",
    homepage: "https://notes.test", publisher: { name: "Example", url: "https://example.org" },
    auth: {
      scopes: ["openid", ...app.scopes, "research:read", "connections:use"],
      redirectUris: ["https://notes.test/callback"], backchannelLogoutUri: "https://notes.test/logout",
    },
    mcp: {
      url: app.mcp, protocolVersion: MCP_STATELESS_VERSION,
      tools: [{ ...def.policy, name: "read.note", output: undefined, target: { argument: "text" }, extension: "local" }],
    },
  };
  const { policy, ...handler } = def;
  const read = defineMcpRead(handler);
  const handlers = { "read.note": read };

  it("takes policy only from the reviewed declaration and still requires current access to each record", async () => {
    let allowed = false;
    let calls = 0;
    const deployed = bindMcpReadCatalog(candidate, { "read.note": defineMcpRead({
      ...handler, async execute(ctx, args) {
        calls++;
        expect(ctx.principal.org.id).toBe(org.id);
        return { text: args.text.toUpperCase() };
      },
    }) });
    const server = createMcpProduct({
      issuer, jwks, version: "1", catalog: deployed,
      authorize: async (p, a) => p.org.id === org.id && allowed && a.purpose === "call",
    });
    expect(deployed.tools[0]?.declaration).toEqual({ ...policy, name: "read.note", target: { argument: "text" } });
    expect(Object.isFrozen(deployed.tools[0]?.declaration.access.scopes)).toBe(true);
    expect(deployed.tools[0]?.wire).toMatchObject({ name: "read.note", annotations: { readOnlyHint: true, openWorldHint: false } });
    const run = async (name: string, args: unknown = { text: "one" }) => {
      const data = statelessParams({ name, arguments: args });
      const grant = { ...app, protocolVersion: deployed.mcp.protocolVersion, tools: deployed.mcp.tools };
      const permit = await mcpPermit(grant, { params: data, receipt });
      const res = await server.fetch(rpc(await sign(permit), "tools/call", data, {
        "mcp-method": "tools/call", "mcp-name": name, "mcp-protocol-version": MCP_STATELESS_VERSION,
      }));
      return res.json();
    };
    expect(await run("read.note")).toMatchObject({ result: { isError: true } });
    allowed = true;
    expect(await run("read.note", { text: "one", org: "elsewhere" })).toMatchObject({ result: { isError: true } });
    expect(calls).toBe(0);
    expect(await run("read.note")).toMatchObject({ result: { structuredContent: { text: "ONE" } } });
    allowed = false;
    expect(await run("read.note")).toMatchObject({ result: { isError: true } });
    expect(calls).toBe(1);
  });

  it("rejects mixed, paid, missing, stale and unreviewed authority or missing policy arguments", () => {
    const changed = (delta: object) => ({ ...candidate, mcp: { ...candidate.mcp, tools: [{ ...candidate.mcp.tools[0], ...delta }] } });
    expect(() => bindMcpReadCatalog({ ...candidate, mcp: { ...candidate.mcp, protocolVersion: undefined } }, handlers)).toThrow();
    for (const delta of [
      { access: undefined }, { access: { scopes: [], principals: ["person"] } },
      ...["context:write", "research:read", "connections:use"].map(scope => ({ access: { scopes: [scope], principals: ["person"] } })),
      { access: { scopes: ["context:read"], principals: ["agent"] } }, { effect: "write" }, { effect: "destructive" },
      { effect: "external" }, { credential: true }, { irreversible: true }, { output: "trusted" }, { areas: ["secrets"] },
      { target: { argument: "absent" } },
    ]) expect(() => bindMcpReadCatalog(changed(delta), handlers)).toThrow();
    expect(() => defineMcpRead(def)).toThrow();
    expect(() => defineMcpRead({ ...handler, ...{ supportsIfMatch: false } })).toThrow();
  });

  it("requires one own enumerable SDK implementation per local name and never reads a getter", () => {
    const getter = vi.fn(() => read);
    const fake = Object.freeze({ ...read });
    const invalid = [
      {}, { ...handlers, extra: read }, { other: read }, { ...handlers, [Symbol()]: read }, { "read.note": fake },
      Object.create(handlers), Object.defineProperty({}, "read.note", { value: read }),
      Object.defineProperty({}, "read.note", { enumerable: true, get: getter }),
    ];
    for (const bindings of invalid) expect(() => bindMcpReadCatalog(candidate, bindings)).toThrow(/handler/);
    expect(getter).not.toHaveBeenCalled();
    expect(bindMcpReadCatalog(candidate, Object.assign(Object.create(null), handlers)).tools).toHaveLength(1);
  });
});

describe("Accounts-bound MCP credentials", () => {
  it("keeps discovery, one exact call and ordinary access disjoint", async () => {
    const list = await sign(await mcpPermit(app));
    const call = await sign(await mcpPermit(app, { params, receipt }));
    await expect(api.verifyAccessToken(list, [], rpc(list, "tools/list"))).resolves.toMatchObject({ org });
    await expect(api.verifyAccessToken(call, [], rpc(call, "tools/call", { ...params, arguments: { text: "input" } }))).resolves.toMatchObject({ org });
    await expect(api.verifyAccessToken(call)).rejects.toThrow();
    await expect(api.verifyAccessToken(list, [], rpc(list, "tools/call", params))).rejects.toThrow();
    for (const req of [
      rpc(call, "tools/list"),
      rpc(call, "tools/call", { ...params, name: "rename_note" }),
      rpc(call, "tools/call", { ...params, arguments: { text: "changed" } }),
      rpc(call, "tools/call", { ...params, _meta: { [IDEMPOTENCY_META]: "key" } }),
      rpc(call, "tools/call", { ...params, _meta: { ...params._meta, [IDEMPOTENCY_META]: "new" } }),
      rpc(call, "tools/call", params, { [RECEIPT_ID_HEADER]: "receipt-2" }),
      rpc(call, "tools/call", params, {}, app.mcp + "/another"),
    ]) await expect(api.verifyAccessToken(call, [], req)).rejects.toThrow();
    await expect(api.verifyAccessToken(await sign())).resolves.toMatchObject({ org });
  });

  it("separates product observations from list permits, execution, receipts and REST", async () => {
    const tool = { ...def.policy, name: "write_note", effect: "write" as const, access: {
      principals: ["person" as const], scopes: ["context:write" as const],
    } };
    const grant = { ...app, protocolVersion: MCP_STATELESS_VERSION as typeof MCP_STATELESS_VERSION, tools: [tool] };
    const reference = await mcpOperationReference(org.id, { kind: "person", id: "usr_example1" }, app.id, tool.name, "random-operation");
    const body = statelessParams({ name: tool.name, reference });
    const permit = await mcpStatusPermit(grant, body);
    const status = await sign(permit, "context:write");
    const headers = { "mcp-method": MCP_COMMAND_STATUS, "mcp-protocol-version": MCP_STATELESS_VERSION };
    const check = (token: string, method = MCP_COMMAND_STATUS as string, payload: unknown = body, addReceipt = false) => {
      const req = rpc(token, method, payload, headers);
      if (!addReceipt) req.headers.delete(RECEIPT_ID_HEADER);
      return api.verifyAccessToken(token, [], req);
    };
    await expect(check(status)).resolves.toMatchObject({ org });
    await expect(api.verifyAccessToken(status)).rejects.toThrow();
    await expect(check(status, MCP_COMMAND_STATUS, body, true)).rejects.toThrow();
    await expect(check(await sign(permit, "context:write", 70))).rejects.toThrow();
    await expect(check(await sign(await mcpPermit(grant)))).rejects.toThrow();
    await expect(check(await sign(await mcpPermit(grant, { params: body })))).rejects.toThrow();
    for (const method of ["tools/list", "tools/call", "initialize", "server/discover", "ping"]) {
      await expect(check(status, method)).rejects.toThrow();
    }
    for (const changed of [{ ...body, name: "read_note" }, { ...body, reference: "sha256:" + "f".repeat(64) },
      { ...body, _meta: {} }, { ...body, arguments: {} }]) {
      await expect(check(status, MCP_COMMAND_STATUS, changed)).rejects.toThrow();
    }
  });

  it("requires a permit and an exact, short-lived principal at a product built from the SDK", async () => {
    const server = createMcpProduct({ issuer, jwks, catalog, version: "1", authorize: async () => true });
    expect((await server.fetch(rpc(await sign(), "tools/list"))).status).toBe(401);
    const cap = await mcpPermit(app);
    expect((await server.fetch(rpc(await sign(cap, undefined, 301), "tools/list"))).status).toBe(401);
    const listed = await server.fetch(rpc(await sign(cap), "tools/list"));
    expect(listed.status).toBe(200);
    expect(listed.headers.get("cache-control")).toBe("no-store");
    expect(await listed.json()).toMatchObject({ result: { tools: [{ name: "read_note", annotations: { readOnlyHint: true } }] } });
    const narrowed = await server.fetch(rpc(await sign(cap, "context:write"), "tools/list"));
    expect(await narrowed.json()).toMatchObject({ result: { tools: [] } });
  });

  it("runs modern discovery, authenticates requests and bounds caching", async () => {
    const server = createMcpProduct({ issuer, jwks, catalog, version: "1", authorize: async () => false });
    const token = await sign(await mcpPermit(app));
    const meta = { "io.modelcontextprotocol/protocolVersion": MCP_STATELESS_VERSION, "io.modelcontextprotocol/clientCapabilities": {} };
    const headers = { "mcp-protocol-version": MCP_STATELESS_VERSION, "mcp-method": "server/discover" };
    const res = await server.fetch(rpc(token, "server/discover", { _meta: meta }, headers));
    expect(await res.json()).toMatchObject({ result: { resultType: "complete", ttlMs: 0, cacheScope: "private",
      _meta: { "io.modelcontextprotocol/serverInfo": { name: app.id } } } });
    expect((await server.fetch(rpc(token, "tools/list", { _meta: meta }, headers))).status).toBe(400);
    expect(await (await server.fetch(rpc(token, "tools/list"))).json()).toMatchObject({ result: { tools: [] } });
  });

  it("applies schemas and ACLs at call time, withholding private details", async () => {
    let enabled = false;
    let calls = 0;
    const definition = defineMcpTool({ ...def, execute: async (_, args) => {
      calls++;
      if (args.text === "throw") throw new Error("private error");
      return { text: args.text };
    } });
    const server = createMcpProduct({
      issuer, jwks, version: "1", catalog: defineMcpCatalog(app.id, app.mcp, [definition]),
      authorize: async (p, a) => p.org.id === org.id && enabled && a.purpose === "call",
    });
    const run = async (args: unknown, drift = false) => {
      const data = { name: "read_note", arguments: args };
      const grant = { ...app, tools: [{ ...definition.declaration, effect: drift ? "write" as const : "read" as const }] };
      const res = await server.fetch(rpc(await sign(await mcpPermit(grant, { params: data, receipt })), "tools/call", data));
      return res.json();
    };
    expect(await run({ text: "one" })).toMatchObject({ result: { isError: true } });
    enabled = true;
    expect(await run({ text: "one" }, true)).toMatchObject({ result: { isError: true } });
    expect(await run({ text: "one", workspace: "extra" })).toMatchObject({ result: { isError: true } });
    expect(calls).toBe(0);
    expect(await run({ text: "one" })).toMatchObject({ result: { structuredContent: { text: "one" } } });
    expect(JSON.stringify(await run({ text: "throw" }))).not.toContain("private error");
    expect(calls).toBe(2);
  });
});

describe("one product contract", () => {
  it("rejects a missing scope, open input, unsafe URL, drifting fields, duplicate and overlong names", () => {
    expect(() => defineMcpTool({ ...def, input: z.looseObject({}) })).toThrow();
    expect(() => defineMcpTool({ ...def, input: z.strictObject({ admetosOperationKey: z.string() }) })).toThrow(/reserved/);
    expect(() => defineMcpTool({ ...def, input: z.strictObject({ idempotencyKey: z.number() }) })).toThrow(/string/);
    expect(() => defineMcpTool({ ...def, policy: { ...def.policy, credential: true } })).toThrow(/credential/);
    expect(() => defineMcpTool({ ...def, policy: { ...def.policy, access: { scopes: ["openid"], principals: ["person"] } } })).toThrow();
    expect(() => defineMcpTool({ ...def, policy: { ...def.policy, target: { argument: "missing" } } })).toThrow();
    expect(() => defineMcpCatalog(app.id, app.mcp + "?data=1", [tool])).toThrow();
    expect(() => defineMcpCatalog(app.id, app.mcp, [tool, tool])).toThrow();
    expect(() => defineMcpCatalog(app.id, app.mcp, [defineMcpTool({ ...def, policy: { ...def.policy, name: "n".repeat(60) } })])).toThrow();
  });

  it("requires durable admission for a mutation at startup", () => {
    const write = defineMcpTool({ ...def, policy: { ...def.policy, name: "write_note", effect: "write" } });
    expect(() => createMcpProduct({ catalog: defineMcpCatalog(app.id, app.mcp, [write]), version: "1", authorize: async () => true })).toThrow(/durable/);
  });
});
it("keeps dotted names on the product hop and across product cursors", async () => {
  const api = createMcpProduct({
    issuer, jwks, version: "1", authorize: async () => true,
    catalog: defineMcpCatalog(app.id, app.mcp, Array.from({ length: 101 }, (_, i) =>
      defineMcpTool({ ...def, policy: { ...def.policy, name: "note.read_" + String(i).padStart(3, "0") } }))),
  });
  const token = await sign(await mcpPermit(app), undefined, 60, org.role,
    Array.from({ length: 101 }, (_, i) => "note.read_" + String(i).padStart(3, "0")));
  const first = await (await api.fetch(rpc(token, "tools/list"))).json() as { result: { nextCursor: string } };
  expect(first.result.nextCursor).toBe("note.read_099");
  expect(await (await api.fetch(rpc(token, "tools/list", { cursor: first.result.nextCursor }))).json())
    .toMatchObject({ result: { tools: [{ name: "note.read_100" }] } });
});
describe("product permission snapshots", () => {
  const base = { issuer, jwks, catalog, version: "1" };
  const large = defineMcpCatalog(app.id, app.mcp, Array.from({ length: 202 }, (_, i) =>
    defineMcpTool({ ...def, policy: { ...def.policy, name: "note.read_" + String(i).padStart(3, "0") } })));
  const list = async (api: ReturnType<typeof createMcpProduct>, token: string, cursor?: string) => {
    const res = await api.fetch(rpc(token, "tools/list", { cursor }));
    expect(res.status).toBe(200);
    const { result } = await res.json() as { result: { tools: { name: string }[]; nextCursor?: string } };
    return { names: result.tools.map(t => t.name), cursor: result.nextCursor };
  };

  it("loads once per signed page, repeats decisions and immediately observes changed membership", async () => {
    const reads: string[][] = [];
    let excluded = "";
    let member = true;
    const server = createMcpProduct({
      ...base, catalog: large,
      async loadAuthorization(p, request) {
        expect(p.org.id).toBe(org.id);
        expect(request.purpose).toBe("list");
        const names: string[] = [];
        reads.push(names);
        if (!member) return null;
        const skip = excluded;
        return action => {
          expect(action.signal).toBe(request.signal);
          names.push(action.tool.name);
          return action.tool.name !== skip;
        };
      },
    });
    const token = await sign(await mcpPermit({ ...app, tools: large.mcp.tools }), undefined, 60, org.role, large.mcp.tools.map(t => t.name));
    expect((await list(server, await sign(await mcpPermit(app), "context:write", 60, org.role, large.mcp.tools.map(t => t.name)))).names).toEqual([]);
    expect((await list(server, token, "zzz")).names).toEqual([]);
    expect(reads).toHaveLength(0);
    const a = await list(server, token);
    expect(a.cursor).toBe("note.read_099");
    const b = await list(server, token, a.cursor);
    expect(b.cursor).toBe("note.read_199");
    const c = await list(server, token, b.cursor);
    expect(c.cursor).toBeUndefined();
    expect([...a.names, ...b.names, ...c.names]).toEqual(large.mcp.tools.map(t => t.name));
    expect(reads.map(xs => xs.length)).toEqual([104, 102, 2]);
    excluded = "note.read_200";
    expect((await list(server, token, b.cursor)).names).toEqual(["note.read_201"]);
    member = false;
    expect((await list(server, token, a.cursor)).names).toEqual([]);
    expect(reads.map(xs => xs.length)).toEqual([104, 102, 2, 2, 0]);
  });

  it("isolates simultaneous requests even for the same principal and permit", async () => {
    const seen = new Set<AbortSignal>();
    let release!: () => void;
    const other = new Promise<void>(resolve => { release = resolve; });
    const server = createMcpProduct({
      ...base, catalog: large,
      async loadAuthorization(_, { signal }) {
        const first = seen.size === 0;
        seen.add(signal);
        if (first) await other;
        else release();
        return ({ tool }) => tool.name === (first ? "note.read_201" : "note.read_200");
      },
    });
    const token = await sign(await mcpPermit({ ...app, tools: large.mcp.tools }), undefined, 60, org.role, large.mcp.tools.map(t => t.name));
    const results = await Promise.all([list(server, token), list(server, token)]);
    expect(seen.size).toBe(2);
    expect(results.map(x => x.names).sort()).toEqual([["note.read_200"], ["note.read_201"]]);
  });

  it("requires exactly one handler, shares failures in a wave and never returns a partial page", async () => {
    // Exercise JavaScript callers of the published package as well.
    const construct = createMcpProduct as (opts: unknown) => unknown;
    const deny = async () => null;
    for (const extra of [{}, { authorize: null }, { loadAuthorization: 1 },
      { authorize: () => true, loadAuthorization: deny }]) {
      expect(() => construct({ ...base, ...extra })).toThrow(/exactly one/);
    }
    let loads = 0;
    const server = createMcpProduct({
      ...base, catalog: large,
      async loadAuthorization() {
        if (++loads === 1) throw Error("policy store offline");
        return ({ tool }) => {
          if (tool.name === "note.read_090") throw Error("stop listing");
          return true;
        };
      },
    });
    const token = await sign(await mcpPermit({ ...app, tools: large.mcp.tools }), undefined, 60, org.role, large.mcp.tools.map(t => t.name));
    for (let n = 1; n <= 2; n++) {
      const res = await server.fetch(rpc(token, "tools/list"));
      expect([res.status, await res.text(), loads]).toEqual([503, "", n]);
    }
  });

  it("rechecks the tool, arguments and current membership for calls and observation", async () => {
    const history: string[] = [];
    let enabled = true;
    const change = defineMcpTool({ ...def, policy: { ...def.policy, effect: "write", name: "change_note", access: {
      principals: ["person"], scopes: ["context:write"], personRoles: ["owner"],
    } }, execute: async () => { history.push("execute"); return { text: "saved" }; } });
    const catalog = defineMcpCatalog(app.id, app.mcp, [change]);
    const grant = { ...app, tools: catalog.mcp.tools, protocolVersion: catalog.mcp.protocolVersion };
    const server = createMcpProduct({
      ...base, catalog,
      commands: {
        async reserve() { history.push("reserve"); return "start"; },
        async complete() { history.push("complete"); },
        async observe(operation) { history.push("observe"); return { operation, state: "absent" }; },
      },
      async loadAuthorization(_, { purpose }) {
        history.push("load " + purpose);
        if (!enabled) return null;
        return ({ tool, args }) => tool.name === "change_note" && (purpose !== "call" || args?.text === "permitted");
      },
    });
    const call = async (text: string, role = org.role) => {
      const data = { name: "change_note", arguments: { text }, _meta: { [IDEMPOTENCY_META]: "op" } };
      const token = await sign(await mcpPermit(grant, { params: data, receipt }), "context:write", 60, role);
      return (await server.fetch(rpc(token, "tools/call", data))).json();
    };
    const reference = await mcpOperationReference(org.id, { kind: "person", id: "usr_example1" }, app.id, "change_note", "op");
    const body = statelessParams({ name: "change_note", reference });
    const status = await mcpStatusPermit(grant, body);
    const observe = async (role = org.role) => {
      const token = await sign(status, "context:write", 60, role);
      const req = rpc(token, MCP_COMMAND_STATUS, body, { "mcp-method": MCP_COMMAND_STATUS, "mcp-protocol-version": MCP_STATELESS_VERSION });
      req.headers.delete(RECEIPT_ID_HEADER);
      return (await server.fetch(req)).status;
    };
    const listPermit = await mcpPermit(grant);
    expect((await list(server, await sign(listPermit, "context:write", 60, "admin", ["change_note"]))).names).toEqual([]);
    expect(await observe("admin")).toBe(404);
    expect(await call("permitted", "admin")).toMatchObject({ error: { code: -32602 } });
    expect(history).toEqual([]);
    expect((await list(server, await sign(listPermit, "context:write", 60, org.role, ["change_note"]))).names).toEqual(["change_note"]);
    enabled = false;
    expect(await call("permitted")).toMatchObject({ result: { isError: true } });
    expect(await observe()).toBe(404);
    enabled = true;
    expect(await observe()).toBe(200);
    expect(await call("private")).toMatchObject({ result: { isError: true } });
    expect(await call("permitted")).toMatchObject({ result: { structuredContent: { text: "saved" } } });
    expect(history).toEqual(["load list", "load call", "load status", "load status", "observe", "load call", "load call",
      "reserve", "execute", "complete"]);
  });

  it("stops after a cancellation or a deadline during the load", async () => {
    const token = await sign(await mcpPermit(app));
    for (const abort of [true, false]) {
      const controller = new AbortController();
      let checks = 0;
      const server = createMcpProduct({
        ...base, async loadAuthorization() {
          if (abort) controller.abort();
          else vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_000);
          return () => { checks++; return true; };
        },
      });
      try {
        expect((await server.fetch(new Request(rpc(token, "tools/list"), { signal: controller.signal }))).status).toBe(503);
        expect(checks).toBe(0);
      } finally {
        vi.restoreAllMocks();
      }
    }
  });
});

it("checks the signed role again on an existing product adapter before calling or opening its command log", async () => {
  const tool = { name: "change_note", effect: "write" as const, access: {
    principals: ["person" as const], scopes: ["context:write" as const], personRoles: ["admin" as const],
  } };
  const grant = { ...app, protocolVersion: MCP_STATELESS_VERSION as typeof MCP_STATELESS_VERSION, tools: [tool] };
  const adapter = productAdapter(app.id, [tool]);
  const db = { prepare: vi.fn((): never => { throw Error("Unexpected database access"); }) };
  const domain = vi.fn(async () => ({ result: { isError: false } }));
  const checked = async (permit: McpPermit, method: string, data: unknown, role = "member") => {
    const token = await sign(permit, "context:write", 60, role, [tool.name]);
    const status = method === MCP_COMMAND_STATUS;
    const req = rpc(token, method, data, status ? {
      "mcp-method": MCP_COMMAND_STATUS, "mcp-protocol-version": MCP_STATELESS_VERSION,
    } : {});
    if (status) req.headers.delete(RECEIPT_ID_HEADER);
    await api.verifyAccessToken(token, [], req);
    return req;
  };
  const data = { ...params, name: tool.name };
  const call = await checked(await mcpPermit(grant, { params: data, receipt }), "tools/call", data);
  expect(await adapter.dispatch(call, { method: "tools/call", params: data }, db, domain)).toMatchObject({ result: { isError: true } });
  const reference = await mcpOperationReference(org.id, { kind: "person", id: "usr_example1" }, app.id, tool.name, "op");
  const body = statelessParams({ name: tool.name, reference });
  const status = await checked(await mcpStatusPermit(grant, body), MCP_COMMAND_STATUS, body);
  expect(await adapter.dispatch(status, { method: MCP_COMMAND_STATUS, params: body }, db, domain)).toMatchObject({ error: { code: -32601 } });
  expect(db.prepare).not.toHaveBeenCalled();
  expect(domain).not.toHaveBeenCalled();
  for (const role of ["admin", "member", "owner"]) {
    const list = await checked(await mcpPermit(grant), "tools/list", {}, role);
    const wire = { name: tool.name, _meta: { "com.admetos/scopes": ["context:write"] } };
    expect(await adapter.dispatch(list, { method: "tools/list" }, db, async () => ({ result: { tools: [wire] } })))
      .toMatchObject({ result: { tools: role === "admin" ? [wire] : [] } });
  }
});
it("requires signed names before ACL evaluation and narrows a live legacy provider on the same scope", async () => {
  const second = defineMcpTool({ ...def, policy: { ...def.policy, name: "note.second" } });
  const catalog = defineMcpCatalog(app.id, app.mcp, [tool, second]);
  const names = catalog.mcp.tools.map(t => t.name);
  const namespace = mcpListCatalog(app.id, names);
  const cap = await mcpPermit({ ...app, tools: catalog.mcp.tools });
  const selection = await namespace.issue(["note.second"]);
  const earlier = await mcpListCatalog(app.id, ["other", "note.second"]).issue(["note.second"]);
  const observed: string[] = [];
  let current = true;
  const server = createMcpProduct({ issuer, jwks, catalog, version: "1", authorize(_, action) {
    observed.push(action.tool.name);
    return current;
  } });
  const adapter = productAdapter(app.id, catalog.mcp.tools);
  const db = { prepare: vi.fn((): never => { throw Error("Unexpected database access"); }) };
  const provider = vi.fn(async () => ({ result: { tools: [tool.wire, second.wire] } }));
  for (const value of [false, earlier, { ...selection, bits: "CA" }, { ...selection, bits: "AA" }]) {
    const token = await sign(cap, undefined, 60, org.role, value);
    expect((await server.fetch(rpc(token, "tools/list"))).status).toBe(401);
    const req = rpc(token, "tools/list");
    await api.verifyAccessToken(token, [], req);
    await expect(adapter.dispatch(req, { method: "tools/list" }, db, provider)).resolves.toMatchObject({ error: { code: -32001 } });
  }
  expect(observed).toEqual([]);
  expect(provider).not.toHaveBeenCalled();
  const token = await sign(cap, undefined, 60, org.role, selection);
  expect(await (await server.fetch(rpc(token, "tools/list"))).json()).toMatchObject({ result: { tools: [second.wire] } });
  current = false;
  expect(await (await server.fetch(rpc(token, "tools/list"))).json()).toMatchObject({ result: { tools: [] } });
  expect(observed).toEqual(["note.second", "note.second"]);
  const req = rpc(token, "tools/list");
  await api.verifyAccessToken(token, [], req);
  expect(await adapter.dispatch(req, { method: "tools/list" }, db, provider)).toMatchObject({ result: { tools: [second.wire] } });
  expect(db.prepare).not.toHaveBeenCalled();
  expect(provider).toHaveBeenCalledOnce();
  expect(provider).toHaveBeenCalledWith(new Set(["note.second"]));
  // A product prefilter cannot widen the independent postfilter.
  expect(await adapter.dispatch(req, { method: "tools/list" }, db, async selection => {
    (selection as Set<string>).add(tool.declaration.name);
    return { result: { tools: [tool.wire, second.wire] } };
  })).toMatchObject({ result: { tools: [second.wire] } });
  for (const permit of [undefined, await mcpPermit(app, { params, receipt })]) {
    const unrelated = await sign(permit, undefined, 60, org.role, selection);
    await expect(api.verifyAccessToken(unrelated, [], rpc(unrelated, "tools/call", params))).rejects.toThrow();
  }
});

describe("single-use read dispatch in both SDK paths", () => {
  const issuer = "https://accounts.example.org";
  const api = admetosVerifier({ issuer, jwks, audience: app.id });
  const call = statelessParams({ name: def.policy.name, arguments: { text: "input" } });
  const wire = { ...app, protocolVersion: MCP_STATELESS_VERSION as typeof MCP_STATELESS_VERSION, tools: [def.policy] };
  const headers = { "mcp-method": "tools/call", "mcp-name": def.policy.name, "mcp-protocol-version": MCP_STATELESS_VERSION };
  const jti = "fixture".padEnd(32, "0");
  async function signed(id = jti, client = MCP_ACCESS_KEY_CLIENT, once = true) {
    const bound = mcpIssuedPermit(await mcpPermit(wire, { params: call, receipt }), once);
    return new SignJWT({ org, client_id: client, scope: "context:read", admetos_mcp: bound })
      .setProtectedHeader({ alg: "ES256", kid: "local", typ: "at+jwt" })
      .setSubject("usr_example1").setAudience(appAudience(app.id)).setIssuer(issuer).setJti(id)
      .setIssuedAt().setExpirationTime("60s").sign(pair.privateKey);
  }
  const request = (token: string) => rpc(token, "tools/call", call, headers);
  function server(execute: () => void, redemptions?: McpReadRedemptions, allow = true) {
    const one = defineMcpTool({ ...def, execute: async () => { execute(); return { text: "visible" }; } });
    return createMcpProduct({
      catalog: defineMcpCatalog(app.id, app.mcp, [one]), issuer, jwks, version: "1",
      authorize: () => allow, redemptions,
    });
  }
  it("shares the exact same ticket across products on different adapter versions", async () => {
    const token = await signed();
    const start = vi.fn();
    const tickets = new Set<string>();
    function claim(ticket: string) {
      if (tickets.has(ticket)) return false;
      tickets.add(ticket);
      return true;
    }
    const one = server(start, { redeem: async ticket => claim(ticket) });
    const two = productAdapter(app.id, [def.policy]);
    const db = { prepare: () => ({ bind: (ticket: string | number) => ({
      first: async <T>() => claim(String(ticket)) ? { ticket } as T : null,
    }) }) };
    const attempt = async (i: number) => {
      const req = request(token);
      if (i % 2) return (await one.fetch(req)).json();
      await api.verifyAccessToken(token, [], req);
      return two.dispatch(req, await req.json() as Record<string, unknown>, db, async () => {
        start();
        return { result: { content: [{ type: "text", text: "visible" }] } };
      });
    };
    const replies = await Promise.all(Array.from({ length: 32 }, (_, i) => attempt(i)));
    expect(start).toHaveBeenCalledTimes(1);
    expect(replies.filter(r => JSON.stringify(r).includes("visible"))).toHaveLength(1);
    expect(tickets).toEqual(new Set([await mcpDigest(["admetos.mcp-read-ticket/v1", issuer, app.id, jti])]));
    expect([...tickets]).toEqual(["sha256:1d8b0f840fb654c5089cc6efa1e7f026cf31cd79dcd03a7caa839d8e3c6452ef"]);
  });
  it("fails closed on a missing store, malformed grant, cancellation or an uncertain commit", async () => {
    const token = await signed();
    const start = vi.fn();
    const deny = async (store?: McpReadRedemptions, req = request(token), allowed = true) => {
      const answer = await server(start, store, allowed).fetch(req);
      expect(await answer.text()).not.toContain("visible");
      expect(start).not.toHaveBeenCalled();
    };
    const redeem = vi.fn(async () => true);
    await deny();
    await deny({ redeem }, request(await signed("short")));
    await deny({ redeem }, request(await signed(jti, "oauth")));
    await deny({ redeem }, request(token), false);
    await deny({ redeem }, rpc(token, "ping", {}, headers));
    await deny({ redeem }, rpc(token, "tools/call", call, { ...headers, [RECEIPT_ID_HEADER]: "elsewhere" }));
    expect(redeem).not.toHaveBeenCalled();
    await deny({ redeem: async () => false });
    await deny({ redeem: async () => 1 as unknown as boolean });
    const lost = vi.fn(async () => { throw Error("unknown"); });
    await deny({ redeem: lost });
    expect(lost).toHaveBeenCalledTimes(1);
    const signal = new AbortController();
    await deny({ redeem: async () => { signal.abort(); return true; } }, new Request(request(token), { signal: signal.signal }));
    const ordinary = await signed(jti, MCP_ACCESS_KEY_CLIENT, false);
    await server(start, { redeem }).fetch(request(ordinary));
    expect(redeem).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledTimes(1);
  });
});

describe("exact definition on a signed change", () => {
  const name = "change_note";
  const change = (description: string, execute = vi.fn(async () => ({ text: "saved" }))) => defineMcpTool({
    ...def, description, policy: { ...def.policy, name, effect: "write", access: {
      principals: ["person"], scopes: ["context:write"],
    } }, execute,
  });
  const v1 = change("Store the note in this workspace");
  const listing = defineMcpCatalog(app.id, app.mcp, [v1]);
  const current = { ...app, tools: listing.mcp.tools, protocolVersion: listing.mcp.protocolVersion };
  const key = "reviewed";
  const parameters = (digest: string) => statelessParams({ name, arguments: { text: "ok" },
    _meta: { [IDEMPOTENCY_META]: key, [MCP_DEFINITION_META]: digest } });
  const headers = { "mcp-method": "tools/call", "mcp-name": name, "mcp-protocol-version": MCP_STATELESS_VERSION };
  async function grant() {
    const digest = await mcpDefinitionDigest(v1.wire);
    const args = parameters(digest);
    const cap = await mcpPermit(current, { params: args, definition: digest, receipt });
    expect(cap).toMatchObject({ purpose: "call", definition: digest, effect: "write" });
    const token = await sign(cap, "context:write");
    return { digest, args, cap, token, request: () => rpc(token, "tools/call", args, headers) };
  }

  it("refuses to create an unsigned, partial or unsupported definition binding", async () => {
    const { digest, args, cap } = await grant();
    const ordinary = statelessParams({ name, arguments: args.arguments, _meta: { [IDEMPOTENCY_META]: key } });
    for (const call of [
      { params: args, receipt }, { params: ordinary, receipt, definition: digest },
      { params: args, receipt, definition: await mcpDigest("another") }, { params: args, definition: digest },
    ]) await expect(mcpPermit(current, call)).rejects.toThrow();
    await expect(mcpPermit({ ...current, protocolVersion: undefined }, { params: args, definition: digest, receipt })).rejects.toThrow();
    for (const patch of [{ effect: "read" }, { singleUse: true }, { definition: "x" }, { purpose: "list" }, { purpose: "status" }]) {
      expect(McpPermit.safeParse({ ...cap, ...patch }).success).toBe(false);
    }
    const stripped = await sign({ ...cap, definition: undefined } as McpPermit, "context:write");
    await expect(api.verifyAccessToken(stripped, [], rpc(stripped, "tools/call", args, headers))).rejects.toThrow();
  });

  it("checks signed request identity, canonical body and exact live definition before command reservation", async () => {
    const { args, token, request } = await grant();
    const execute = vi.fn(async () => ({ text: "saved" }));
    const reserve = vi.fn(async () => "start" as const), complete = vi.fn(async () => {});
    const serve = (description: string) => createMcpProduct({
      catalog: defineMcpCatalog(app.id, app.mcp, [change(description, execute)]), version: "1", issuer, jwks,
      authorize: async () => true, commands: { reserve, complete },
    });
    const changed = serve("Store the note and notify another user");
    expect(await (await changed.fetch(request())).json()).toMatchObject({ result: { isError: true } });
    const service = serve("Store the note in this workspace");
    const copy = (msg: string) => new Request(app.mcp, { method: "POST", headers: request().headers, body: msg });
    const original = await request().text();
    for (const invalid of [
      rpc(token, "tools/call", args), rpc(token, "tools/call", args, { ...headers, "mcp-name": "other" }),
      rpc(token, "tools/call", args, { ...headers, [RECEIPT_ID_HEADER]: "other" }),
      rpc(token, "tools/call", { ...args, arguments: { text: "other" } }, headers),
      copy(original.replace('"text":"ok"', '"text":"different","text":"ok"')),
      copy(original.replace('"id":1', '"id":0')), copy(original.replace('"id":1', '"id":1,"other":1')),
    ]) expect((await service.fetch(invalid)).status).toBe(401);
    expect([reserve.mock.calls.length, execute.mock.calls.length]).toEqual([0,0]);
    expect(await (await service.fetch(request())).json()).toMatchObject({ result: { structuredContent: { text: "saved" } } });
    expect([reserve.mock.calls.length, execute.mock.calls.length, complete.mock.calls.length]).toEqual([1,1,1]);
  });

  it("requires an independent listing port on an existing product and never substitutes the mutation handler", async () => {
    const { args, token, request } = await grant();
    const adapter = productAdapter(app.id, current.tools);
    const db = { prepare: vi.fn((): never => { throw Error("Stop before executing"); }) };
    const execute = vi.fn(async () => ({ result: { isError: false } }));
    const msg = { method: "tools/call", params: args };
    const observe = async (list?: Parameters<typeof adapter.dispatch>[4], message = msg) => {
      const req = request();
      await api.verifyAccessToken(token, [], req);
      return adapter.dispatch(req, message, db, execute, list);
    };
    const tool = v1.wire;
    const reply = { jsonrpc: "2.0", id: 1, result: { tools: [tool] } };
    for (const result of [
      undefined, {}, { error: {}, ...reply }, { ...reply, id: 2 }, { ...reply, jsonrpc: "1.0" },
      { ...reply, result: { tools: [] } }, { ...reply, result: { tools: [tool, tool] } },
      { ...reply, result: { tools: [{ ...tool, inputSchema: { type: "object" } }] } },
      { ...reply, result: { tools: [{ ...tool, description: "changed" }] } },
      { ...reply, result: { tools: [{ ...tool, extension: "new" }] } },
      { ...reply, result: { tools: [tool], nextCursor: "partial" } },
    ]) expect(await observe(async () => result)).toMatchObject({ result: { isError: true } });
    expect(await observe()).toMatchObject({ result: { isError: true } });
    expect(await observe(async () => { throw Error("Unavailable"); })).toMatchObject({ result: { isError: true } });
    expect(await observe(async () => reply, { ...msg, params: { ...args, arguments: { text: "changed" } } }))
      .toMatchObject({ result: { isError: true } });
    expect(db.prepare).not.toHaveBeenCalled();
    const list = vi.fn(async () => reply);
    expect(await observe(list)).toMatchObject({ result: { isError: true } });
    expect(list).toHaveBeenCalledWith({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, new Set([name]));
    expect(db.prepare).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
  });
});
