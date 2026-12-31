import { describe, expect, it, vi } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { z } from "zod";
import {
  AGENT_ROLE, MCP_STATELESS_VERSION, RECEIPT_ID_HEADER, agentSubject, mcpListCatalog, mcpPermit,
  type MemberRole,
} from "@admetos/contracts";
import { appAudience } from "../src/auth.js";
import { statelessParams } from "../src/mcp-wire.js";
import { bindMcpReadCatalog, createMcpProduct, defineMcpCatalog } from "../src/mcp.js";
import {
  createMcpReadAdapter, defineMcpLocalRead,
  type McpRecordGrant, type McpRecordTarget,
  type McpLocalContext, type McpLocalGrant, type McpLocalKey, type McpLocalRead, type McpLocalReadTarget, type McpReadSource,
} from "../src/mcp-local.js";

declare const process: { env: Record<string, string | undefined> };

const pair = await generateKeyPair("ES256");
const jwks = createLocalJWKSet({ keys: [{ ...await exportJWK(pair.publicKey), alg: "ES256", kid: "local" }] });
const appId = "notes";
const url = "https://notes.example.org/mcp";
const issuer = "https://accounts.example.org";
const orgId = "org_test0001";
const peer = "org_test0002";
const person = "usr_test0001";
const clientId = "local-conformance";
const names = ["read.note", "list_notes", "read_admin"];
const owner = "owner" as const;
const manifest = {
  manifestVersion: 1, id: appId, name: "Notes", description: "Workspace notes.",
  homepage: "https://notes.example.org", publisher: { name: "Example", url: "https://example.org" },
  auth: {
    scopes: ["openid", "context:read"], agents: { scopes: ["context:read"] },
    redirectUris: ["https://notes.example.org/callback"], backchannelLogoutUri: "https://notes.example.org/logout",
  },
  mcp: { url, protocolVersion: MCP_STATELESS_VERSION, tools: names.map((name, i) => ({
    name, effect: "read", output: "untrusted",
    access: { principals: i === 2 ? ["person"] : ["person", "agent"], scopes: ["context:read"],
      ...(i === 2 ? { personRoles: ["owner", "admin"] } : {}) },
  })) },
};
const receipt = "receipt-1";
const args = { id: "one" };
type Sign = {
  name?: string; org?: string; role?: MemberRole | "agent"; version?: number | null;
  scope?: string; data?: Record<string, unknown>; selection?: string[];
};
const seed = { issuer, appId, orgId, subject: person, clientId, kind: "person" as const };
function row(key: McpLocalKey, mark = "a"): McpLocalGrant {
  const link = { ...key, active: true as const, workspaceId: "space-" + mark, actorId: "local-" + mark,
    grantId: "grant-" + mark, revision: "7", tools: names };
  return key.kind === "person" ? { ...link, kind: "person", membershipVersion: 7, role: "admin" }
    : { ...link, kind: "agent", role: AGENT_ROLE, tools: names.slice(0, 2) };
}

const spec = {
  name: names[0]!, description: "Read local notes.", input: z.strictObject({ id: z.string().min(1), page: z.number().int().default(1) }),
  output: z.strictObject({ title: z.string() }),
};
function fixture(target = false, joined = false, input = spec.input) {
  const state = {
    grant: row(seed) as McpLocalGrant | null,
    amend: {} as Record<string, unknown>,
    admission: {} as Record<string, unknown>, floor: "admin" as MemberRole | typeof AGENT_ROLE,
    peer: false, empty: false, leak: false, fail: false, allow: true as unknown, pause: Promise.resolve(),
  };
  const lookup = vi.fn(async (key: McpLocalKey, signal: AbortSignal, _target?: McpLocalReadTarget) => {
    signal.throwIfAborted();
    if (state.fail) throw Error("private lookup failure");
    return state.peer && key.orgId === peer ? row(key, "b") : state.grant;
  });
  const lookupRecord = vi.fn(async (key: McpLocalKey, signal: AbortSignal, target: McpRecordTarget) => {
    signal.throwIfAborted();
    if (state.fail) throw Error("Record lookup failed");
    const grant = state.peer && key.orgId === peer ? row(key, "b") : state.grant;
    if (!grant || target.recordId === "absent") return null;
    return { grant, tool: names[0], recordId: target.recordId, granted: true,
      minimumRole: state.floor, ...state.admission } as McpRecordGrant;
  });
  const checks: Array<{ ctx: McpLocalContext; input: object }> = [];
  const calls: Array<{ ctx: McpLocalContext; input: object }> = [];
  const reads = names.map(name => defineMcpLocalRead({
    ...spec, name, input,
    ...(joined && name === names[0] && { recordIdField: "id" }),
    async authorize(ctx, input) {
      checks.push({ ctx, input });
      return input.id !== "hidden" && state.allow as boolean;
    },
    async query(ctx, input) {
      calls.push({ ctx, input });
      await state.pause;
      if (state.empty) return null;
      const mark = ctx.workspaceId === "space-b" ? "b" : "a";
      const source = { tool: name, granted: true, actorId: "local-" + mark, workspaceId: "space-" + mark,
        ...(joined && name === names[0] && { recordId: input.id, minimumRole: state.floor }),
        grantId: "grant-" + mark, revision: "7", ...state.amend } as McpReadSource;
      return { source, value: { title: mark + ":" + input.id + ":" + input.page, ...(state.leak ? { raw: "private" } : {}) } };
    },
  }));
  const adapter = createMcpReadAdapter({ appId, url, reads });
  const options = { manifest, issuer, jwks, version: "1", lookup, ...(joined && { lookupRecord }),
    ...(target && { includeReadTarget: true as const }) };
  const server = adapter.open(options);
  const { catalog } = server;
  async function sign({ name, org = orgId, role = owner, data = args, scope = "context:read",
    version = role === AGENT_ROLE ? null : 7, selection = names }: Sign) {
    const params = name ? statelessParams({ name, arguments: data }) : statelessParams({});
    const grant = { id: appId, mcp: url, protocolVersion: catalog.mcp.protocolVersion,
      scopes: scope.split(" "), tools: catalog.mcp.tools };
    const permit = await mcpPermit(grant, name ? { params: { ...params, name }, receipt } : undefined);
    const selected = name ? undefined : await mcpListCatalog(appId, names).issue(selection);
    const agent = { id: "agt_test0001", name: "Local agent" };
    const identity = role === AGENT_ROLE ? { client_id: "govern", app: "govern", agent } : { client_id: clientId };
    const token = await new SignJWT({
      ...identity, org: { id: org, slug: "test-org", name: "Test Org", role, ...(version == null ? {} : { membershipVersion: version }) },
      scope, admetos_mcp: permit, ...(selected ? { admetos_mcp_selection: selected } : {}),
    })
      .setProtectedHeader({ alg: "ES256", kid: "local", typ: "at+jwt" })
      .setSubject(role === AGENT_ROLE ? agentSubject(agent.id) : person)
      .setAudience(appAudience(appId)).setIssuer(issuer).setJti(crypto.randomUUID())
      .setIssuedAt().setExpirationTime("60s").sign(pair.privateKey);
    const method = name ? "tools/call" : "tools/list";
    return (signal?: AbortSignal) => new Request(url, {
      method: "POST", signal, headers: { "content-type": "application/json", authorization: "Bearer " + token,
        "mcp-method": method, "mcp-protocol-version": MCP_STATELESS_VERSION,
        ...(name ? { "mcp-name": name, [RECEIPT_ID_HEADER]: receipt } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  }
  const send = async (opts: Sign) => {
    const response = await server.fetch((await sign(opts))());
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.status).toBe(200);
    return (await response.json() as { result: {
      tools: Array<{ name: string }>; structuredContent?: { title: string }; isError?: boolean;
    } }).result;
  };
  const list = async (opts: Sign = {}) => (await send(opts)).tools.map(t => t.name);
  const read = async (opts: Sign = {}) => send({ name: names[0]!, ...opts });
  return { lookup, lookupRecord, checks, calls, adapter, server, options, reads, state, list, read, sign };
}

describe("product-local reads", () => {
  it("denies a rewritten signed identifier before calling the product", async () => {
    const input = spec.input.extend({ id: z.string().trim().toLowerCase() });
    const f = fixture(false, true, input);
    for (const id of [" one ", "One"]) {
      expect(await f.read({ data: { id } })).toMatchObject({ isError: true });
    }
    expect(f.lookup).not.toHaveBeenCalled();
    expect(f.lookupRecord).not.toHaveBeenCalled();
    expect(f.checks).toHaveLength(0);
    expect(f.calls).toHaveLength(0);
    expect(await f.read({ data: { id: "one" } })).toMatchObject({ structuredContent: { title: "a:one:1" } });
  });

  it("joins membership and one ID without sending the rest of the input to the resolver", async () => {
    const f = fixture(false, true);
    expect(await f.list()).toEqual([...names].sort());
    expect(f.lookupRecord).not.toHaveBeenCalled();
    expect(await f.read({ name: names[1] })).toMatchObject({ structuredContent: { title: "a:one:1" } });
    expect(f.lookupRecord).not.toHaveBeenCalled();
    expect(await f.read({ data: { id: "one", page: 4 } })).toMatchObject({ structuredContent: { title: "a:one:4" } });
    expect(f.lookup).toHaveBeenCalledTimes(2);
    expect(f.lookupRecord).toHaveBeenCalledTimes(1);
    const [key, signal, target] = f.lookupRecord.mock.calls[0]!;
    expect(key).toEqual(seed);
    expect(Object.isFrozen(key) && Object.isFrozen(target)).toBe(true);
    expect(target).toEqual({ tool: names[0], recordId: "one" });
    expect(f.checks[1]!.ctx.signal).toBe(signal);
    expect(f.calls[1]!.input).toBe(f.checks[1]!.input);
    expect(f.calls[1]!.input).toEqual({ id: "one", page: 4 });
    expect(await f.read({ data: { id: "hidden" } })).toMatchObject({ isError: true });
    expect(f.checks).toHaveLength(3);
    expect(f.calls).toHaveLength(2);
  });

  it("enforces each combination of signed, local and required person roles", async () => {
    const roles = ["member", "admin", "owner"] as const;
    const reports: number[][] = [];
    const f = fixture(false, true);
    for (const [i, signed] of roles.entries()) for (const [j, local] of roles.entries()) {
      f.state.grant = { ...row(seed), kind: "person", membershipVersion: 7, role: local };
      for (const [k, required] of roles.entries()) {
        f.state.floor = required;
        const before = f.calls.length;
        const res = await f.read({ role: signed });
        const expected = Math.min(i, j) >= k;
        expect(!!res.structuredContent).toBe(expected);
        expect(f.calls.length - before).toBe(Number(expected));
        reports.push([i, j, k, f.calls.length - before]);
      }
    }
    expect(f.lookupRecord).toHaveBeenCalledTimes(27);
    expect(f.lookup).not.toHaveBeenCalled();
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_TYPESCRIPT_RECORDS " + JSON.stringify(reports));
  });

  it("never falls back to a broader grant when a record check is missing or disagrees", async () => {
    const f = fixture(false, true);
    for (const id of [true, null, "", " ", "x\u0000y", "\u0085x", "x\u0085", "x".repeat(257), "😀".repeat(129)]) {
      expect(await f.read({ data: { id } })).toMatchObject({ isError: true });
    }
    expect(f.lookupRecord).not.toHaveBeenCalled();
    expect(await f.read({ data: { id: "absent" } })).toMatchObject({ isError: true });
    f.state.fail = true;
    const failure = await f.server.fetch((await f.sign({ name: names[0] }))());
    expect(failure.status).toBe(503);
    expect(await failure.text()).not.toContain("Record lookup failed");
    f.state.fail = false;
    for (const amendment of [
      { grant: null }, { grant: { ...row(seed), clientId: "other" } }, { extra: true },
      { grant: { ...row(seed), membershipVersion: 8 } }, { grant: { ...row(seed), tools: [names[1]] } },
      { tool: names[1] }, { recordId: "two" }, { minimumRole: "owner" }, { minimumRole: AGENT_ROLE },
      { minimumRole: undefined }, { granted: 1 }, { granted: false },
    ]) {
      f.state.admission = amendment;
      expect(await f.read()).toMatchObject({ isError: true });
    }
    f.state.admission = {};
    expect(await f.read({ role: "member" })).toMatchObject({ isError: true });
    f.state.grant = row({ ...seed, subject: "agt_test0001", kind: "agent", clientId: "govern" });
    expect(await f.read({ role: AGENT_ROLE })).toMatchObject({ isError: true });
    expect(f.checks).toEqual([]);
    expect(f.calls).toEqual([]);
    f.state.floor = AGENT_ROLE;
    expect(await f.read({ role: AGENT_ROLE })).toMatchObject({ structuredContent: { title: "a:one:1" } });
    expect(f.lookup).not.toHaveBeenCalled();
  });

  it("requires the same record and role in the final query for each concurrent request", async () => {
    const f = fixture(false, true);
    f.state.peer = true;
    const values = await Promise.all(["first", "second"].map((id, i) =>
      f.read({ data: { id }, org: i ? peer : orgId })));
    expect(values.map(r => r.structuredContent?.title)).toEqual(["a:first:1", "b:second:1"]);
    for (const amend of [
      { recordId: undefined }, { recordId: "two" }, { minimumRole: "member" },
      { minimumRole: "owner" }, { minimumRole: undefined }, { revision: "9" },
    ]) {
      f.state.amend = amend;
      const result = await f.read();
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
    }
    expect(f.calls).toHaveLength(8);
    expect(f.lookup).not.toHaveBeenCalled();
  });

  it("requires both sides of the record contract at startup", () => {
    const f = fixture(false, true), ordinary = fixture();
    expect(() => f.adapter.open(ordinary.options)).toThrow();
    expect(() => ordinary.adapter.open(f.options)).toThrow();
    expect(() => f.adapter.open({ ...f.options, includeReadTarget: true })).toThrow();
    for (const recordIdField of ["", "not_a_field", "page", "toString", "constructor"]) {
      expect(() => defineMcpLocalRead({ ...spec, recordIdField, authorize: () => true, query: async () => null })).toThrow();
    }
  });

  it("loads once per page and uses the same reduced identity and validated input for admission and execution", async () => {
    const f = fixture();
    expect(await f.list()).toEqual([...names].sort());
    expect(f.lookup).toHaveBeenCalledTimes(1);
    expect(f.checks).toEqual([]);
    expect(await f.read()).toMatchObject({ structuredContent: { title: "a:one:1" } });
    expect(f.lookup).toHaveBeenCalledTimes(2);
    expect(f.lookup.mock.calls[1]![0]).toEqual(seed);
    const { ctx, input } = f.calls[0]!;
    expect(ctx).toEqual({ role: "admin", kind: "person", tool: names[0], workspaceId: "space-a", actorId: "local-a",
      signal: expect.any(AbortSignal), grantId: "grant-a", revision: "7" });
    expect(input).toEqual({ ...args, page: 1 });
    expect(Object.isFrozen(input)).toBe(true);
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(f.checks[0]?.ctx).toBe(ctx);
    expect(f.checks[0]?.input).toBe(input);
  });

  it("only offers the parsed target of a verified call to an opted-in local lookup", async () => {
    const ordinary = fixture();
    await ordinary.read();
    expect(ordinary.lookup.mock.calls[0]).toHaveLength(2);
    const f = fixture(true);
    expect(await f.list()).toEqual([...names].sort());
    expect(f.lookup.mock.calls[0]).toHaveLength(2);
    expect(await f.read({ data: { id: args.id, extra: true } })).toMatchObject({ isError: true });
    expect(f.lookup).toHaveBeenCalledTimes(1);
    expect(await f.read()).toMatchObject({ structuredContent: { title: "a:" + args.id + ":1" } });
    const [key, signal, target] = f.lookup.mock.calls[1]!;
    expect(key).toEqual(seed);
    expect(Object.isFrozen(target)).toBe(true);
    expect(Object.isFrozen(target!.arguments)).toBe(true);
    expect(target).toEqual({ tool: names[0], arguments: { ...args, page: 1 } });
    expect(f.calls[0]!.input).toBe(target!.arguments);
    expect(f.checks[0]!.input).toBe(target!.arguments);
    expect(f.checks[0]!.ctx.signal).toBe(signal);
    f.state.grant = null;
    expect(await f.read()).toMatchObject({ isError: true });
    expect(f.lookup).toHaveBeenCalledTimes(3);
    expect(f.calls).toHaveLength(1);
    expect(f.checks).toHaveLength(1);
  });

  it("withholds a result if a product wrapper loses or switches the local read identity", async () => {
    const f = fixture(true);
    const { catalog, loadAuthorization } = f.adapter.connect(f.options);
    const request = await f.sign({ name: names[0] });
    for (const readTool of [undefined, "unregistered", names[1]]) {
      const forwarded = createMcpProduct({
        catalog, issuer, jwks, version: "1", includeReadContext: true,
        loadAuthorization: (p, input) => loadAuthorization(p, { ...input, readTool }),
      });
      expect(await (await forwarded.fetch(request())).json()).toMatchObject({ result: { isError: true } });
    }
    expect(f.calls).toEqual([]);
    expect(f.checks).toEqual([]);
  });

  it("keeps each read target subject to the local role, membership and source checks", async () => {
    const f = fixture(true);
    f.state.grant = { ...row(seed), actorId: "actor-other" };
    expect(await f.read()).toMatchObject({ isError: true });
    f.state.grant = row(seed);
    expect(await f.read({ version: null })).toMatchObject({ isError: true });
    expect(await f.read({ data: { id: "hidden" } })).toMatchObject({ isError: true });
    expect(f.calls).toHaveLength(1);
    expect(f.checks).toHaveLength(2);
    f.state.peer = true;
    const data = [{ id: "one" }, { id: "two" }];
    const result = await Promise.all(data.map((d, i) => f.read({ data: d, ...(i && { org: peer }) })));
    expect(result.map(r => r.structuredContent?.title)).toEqual(["a:one:1", "b:two:1"]);
    for (const call of f.calls.slice(1)) {
      const matches = f.lookup.mock.calls.filter(([, , hint]) => hint?.arguments === call.input);
      expect(matches).toHaveLength(1);
      expect(call.ctx.signal).toBe(matches[0]![1]);
    }
  });

  it("takes the lesser role and intersects the signed selection, local permissions and reviewed declaration", async () => {
    const f = fixture();
    expect(await f.list({ role: "member" })).toEqual(names.slice(0, 2).sort());
    expect(await f.read({ role: "member" })).toMatchObject({ structuredContent: { title: "a:one:1" } });
    expect(f.checks[0]?.ctx.role).toBe("member");
    expect(await f.list({ selection: [names[0]!] })).toEqual([names[0]]);
    f.state.grant = { ...row(seed), kind: "person", role: "member", membershipVersion: 7 };
    expect(await f.list()).toEqual(names.slice(0, 2).sort());
    expect(await f.read({ name: "read_admin" })).toMatchObject({ isError: true });
    f.state.grant = { ...row(seed), tools: ["list_notes"] };
    expect(await f.list()).toEqual(["list_notes"]);
    expect(await f.read()).toMatchObject({ isError: true });
    expect(await f.list({ selection: ["read.note"] })).toEqual([]);
    expect(f.calls).toHaveLength(1);
    f.state.grant = null;
    expect(await f.list()).toEqual([]);
    expect(await f.read()).toMatchObject({ isError: true });
    expect(f.checks).toHaveLength(1);
  });

  it("never assigns an agent a person's role, principal or membership watermark", async () => {
    const f = fixture();
    const agent = { role: AGENT_ROLE } as const;
    expect(await f.list(agent)).toEqual([]);
    const key = { ...seed, subject: "agt_test0001", kind: "agent", clientId: "govern" } as const;
    f.state.grant = row(key);
    expect(await f.list(agent)).toEqual(names.slice(0, 2).sort());
    expect(await f.read(agent)).toMatchObject({ structuredContent: { title: "a:one:1" } });
    expect(f.lookup.mock.calls.at(-1)![0]).toEqual(key);
    expect(f.calls[0]?.ctx).toMatchObject({ kind: "agent", role: AGENT_ROLE });
    expect(await f.list()).toEqual([]);
    expect(await f.read()).toMatchObject({ isError: true });
    expect(f.calls).toHaveLength(1);
  });

  it("denies wrong keys, ambiguous grants, membership drift and malformed local returns in discovery and execution", async () => {
    const f = fixture();
    for (const changed of [
      { issuer: issuer + "/" }, { appId: "another" }, { orgId: peer }, { subject: "usr_other0002" },
      { clientId: "other" }, { role: "manager" }, { membershipVersion: null }, { membershipVersion: undefined },
      { membershipVersion: 6 }, { membershipVersion: 8 }, { membershipVersion: "7" }, { kind: "agent" }, { active: false },
      { active: 1 }, { actorId: "" }, { workspaceId: " space-a" }, { revision: 7 }, { grantId: "c\u0000x" },
      { tools: [] }, { tools: ["*"] }, { tools: ["read.note", "other"] }, { tools: ["read.note", "read.note"] },
      { tools: names.concat(Array(500).fill("read.note")) }, { extra: "private" },
    ]) {
      f.state.grant = { ...row(seed), ...changed } as McpLocalGrant;
      expect(await f.list(), String(Object.keys(changed))).toEqual([]);
      expect(await f.read(), String(Object.keys(changed))).toMatchObject({ isError: true });
    }
    f.state.grant = row(seed);
    expect(await f.list({ version: null })).toEqual([]);
    expect(f.checks).toEqual([]);
    expect(f.calls).toEqual([]);
    f.state.grant = { ...row(seed), kind: "person", role: "admin", membershipVersion: null };
    expect(await f.list({ version: null })).toEqual([...names].sort());
    expect(await f.read({ version: null })).toMatchObject({ structuredContent: { title: "a:one:1" } });
  });

  it("does not enter the domain read on invalid data, an object refusal, a thrown lookup or a truthy non-decision", async () => {
    const f = fixture();
    for (const data of [{ id: 5 }, { id: "x", orgId: peer }, { id: "x", user: "y" }, { id: "" }]) {
      expect(await f.read({ data })).toMatchObject({ isError: true });
    }
    expect(f.lookup).not.toHaveBeenCalled();
    expect(await f.read({ data: { id: "hidden" } })).toMatchObject({ isError: true });
    f.state.allow = "yes";
    expect(await f.read()).toMatchObject({ isError: true });
    expect(f.checks).toHaveLength(2);
    f.state.fail = true;
    const response = await f.server.fetch((await f.sign({ name: names[0] }))());
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("");
    expect(f.calls).toEqual([]);
  });

  it("withholds unconfirmed reads including a record projection from a different grant, revision or tenant", async () => {
    const f = fixture();
    for (const change of [
      { workspaceId: "space-b" }, { actorId: "local-b" }, { grantId: "grant-b" }, { tool: "list_notes" },
      { revision: "8" }, { revision: undefined }, { granted: false }, { granted: 1 }, { debug: "private" },
    ]) {
      f.state.amend = change;
      const reply = await f.read();
      expect(reply).toMatchObject({ isError: true });
      expect(JSON.stringify(reply)).not.toMatch(/private|a:one|local-|grant-|space-/);
    }
    f.state.amend = {};
    f.state.leak = true;
    const reply = await f.read();
    expect(reply).toMatchObject({ isError: true });
    expect(JSON.stringify(reply)).not.toContain("private");
    f.state.leak = false;
    f.state.empty = true;
    expect(await f.read()).toMatchObject({ isError: true });
  });

  it("never shares one tenant's handoff across simultaneous calls or repeat presentations of a signed request", async () => {
    const f = fixture();
    f.state.peer = true;
    const [a, b] = await Promise.all([f.sign({ name: names[0] }), f.sign({ name: names[0], org: peer })]);
    const both = async () => Promise.all(Array.from({ length: 16 }, async (_, i) => {
      const res = await f.server.fetch((i % 2 ? b : a)());
      const body = await res.json() as { result: { structuredContent?: { title: string }; isError?: boolean } };
      return body.result.structuredContent?.title ?? (body.result.isError ? "denied" : "unexpected");
    }));
    expect(await both()).toEqual(Array.from({ length: 16 }, (_, i) => i % 2 ? "b:one:1" : "a:one:1"));
    f.state.grant = null;
    expect(await both()).toEqual(Array.from({ length: 16 }, (_, i) => i % 2 ? "b:one:1" : "denied"));
    expect(f.lookup).toHaveBeenCalledTimes(32);
    expect(f.calls).toHaveLength(24);
    expect(new Set(f.calls.map(item => item.ctx)).size).toBe(24);
    expect(new Set(f.calls.map(item => item.input)).size).toBe(24);
  });

  it("checks a late store refusal and a cancelled request before releasing data", async () => {
    for (const mode of ["abort", "revision", "revoked"]) {
      const f = fixture();
      const stop = new AbortController();
      let release!: () => void;
      f.state.pause = new Promise(resolve => { release = resolve; });
      const pending = f.server.fetch((await f.sign({ name: names[0] }))(stop.signal));
      try {
        await vi.waitFor(() => expect(f.calls).toHaveLength(1));
        if (mode === "abort") stop.abort();
        if (mode === "revision") f.state.amend.revision = "8";
        if (mode === "revoked") f.state.empty = true;
      } finally { release(); }
      const reply = await pending;
      expect(await reply.json()).toMatchObject({ result: { isError: true } });
      expect(f.calls).toHaveLength(1);
    }
  });

  it("requires a reviewed binding, a verified service and the original typed execution path", async () => {
    const f = fixture();
    const build = (reads: McpLocalRead[]) => createMcpReadAdapter({ appId, url, reads });
    for (const bad of [[], [...f.reads, f.reads[0]!], [Object.assign({}, f.reads[0]!)], [null as unknown as McpLocalRead]]) {
      expect(() => build(bad)).toThrow();
    }
    for (const extra of [{ authorize: undefined }, { query: undefined }, { execute: () => null }, { policy: {} }]) {
      expect(() => defineMcpLocalRead({ ...spec, authorize: () => true, query: async () => null, ...extra } as never)).toThrow();
    }
    for (const change of [{ url: url + "2" }, { appId: "another" }]) {
      const adapter = createMcpReadAdapter({ appId, url, reads: f.reads, ...change });
      expect(() => adapter.open(f.options)).toThrow(/Mismatched/);
    }
    expect(() => f.adapter.connect({ ...f.options, lookup: null! })).toThrow();
    const preview = bindMcpReadCatalog(manifest, f.adapter.bindings);
    const onlyListing = createMcpProduct({ issuer, jwks, version: "1", catalog: preview, authorize: () => true });
    const request = await f.sign({ name: names[0] });
    expect(await (await onlyListing.fetch(request())).json()).toMatchObject({ result: { isError: true } });
    const { catalog, loadAuthorization } = f.adapter.connect(f.options);
    const keys: string[][] = [];
    const missing = createMcpProduct({ catalog, issuer, jwks, version: "1",
      loadAuthorization: (p, r) => {
        keys.push(Object.keys(r).sort());
        return loadAuthorization(p, r);
      } });
    expect(await (await missing.fetch(request())).json()).toMatchObject({ result: { isError: true } });
    expect(keys).toEqual([["purpose", "signal"]]);
    const lostCallback = defineMcpCatalog(appId, url, catalog.tools.map(t => ({
      ...t, prepare: args => t.prepare(args),
    })));
    const dropped = createMcpProduct({ catalog: lostCallback, issuer, jwks, version: "1", loadAuthorization, includeReadContext: true });
    expect(await (await dropped.fetch(request())).json()).toMatchObject({ result: { isError: true } });
    const switched = createMcpProduct({ catalog: f.adapter.connect(f.options).catalog, issuer, jwks, version: "1", loadAuthorization, includeReadContext: true });
    expect(await (await switched.fetch(request())).json()).toMatchObject({ result: { isError: true } });
    expect(f.checks).toEqual([]);
    expect(f.calls).toEqual([]);
  });
});
