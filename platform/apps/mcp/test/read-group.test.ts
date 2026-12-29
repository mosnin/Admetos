import { describe, expect, it, vi } from "vitest";
import {
  IDEMPOTENCY_META, IF_MATCH_META, MANDATE_META, MCP_NATIVE_OPERATION_KEY, MCP_RECEIPT_META,
  MCP_READ_GROUP_SUMMARY_META, MCP_REVIEWED_ROUTES, MCP_STATELESS_VERSION, MCP_TOOL_SCOPES_META, UNTRUSTED_INPUT_META,
  UNTRUSTED_OUTPUT_META, mcpDefinitionDigest, type McpExchangePermit, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import type { RateLimiter } from "@admetos/sdk/ratelimit";
import { createGateway, type Caller, type CatalogApp } from "../src/gateway.js";
import { DEFAULT_GATEWAY_LIMITS } from "../src/limits.js";
import { productRoutes } from "../src/routes.js";
import { memoryPolicy } from "../src/policy.js";
import { memoryGatewayLimiter } from "../src/rate-counter.js";
import { memoryTaintLabels } from "../src/taint.js";

const auth = () => ({ token: "verified-session", signal: AbortSignal.timeout(8000) });
const origin = "https://mcp.example.org/tools/mcp";
const url = "https://notes.example.org/mcp";
const names = ["notes_alpha", "notes_beta", "notes_gamma"];
const reads = names.map(name => ({ name, arguments: { id: name + "-private-record" } }));
const indexOf = (tool: string) => names.indexOf("notes_" + tool);
const input = { since: new Date().toISOString(), app: "drive", tool: "list_files" };

type Mode = "deny" | "approval" | "down" | "repeated" | "bad_receipt" | "good";
type Delivery = "normal" | "too_large" | "row_limit" | "deep" | "binary" | "error" | "rpc_error" | "exchange" | "no_label";
async function fixture(options: { limiter?: RateLimiter; capacity?: number; acceptCredentials?: boolean; delay?: Promise<void> } = {}) {
  const caller: Caller = { kind: "person", sub: "usr_first0001", scope: "context:read",
    org: { id: "org_test0001", slug: "team", name: "Team", role: "member", membershipVersion: 4 },
    connection: { client: "client_reviewed", keyId: "key_first" } };
  const declarations: ToolPolicyDeclaration[] = ["alpha", "beta", "gamma"].map(name => ({
    name, effect: "read", output: name === "beta" ? "untrusted" : "trusted",
    access: { principals: ["person"], scopes: ["context:read"] },
  }));
  const app: CatalogApp = { id: "notes", name: "Notes", mcp: url, protocolVersion: MCP_STATELESS_VERSION,
    scopes: ["context:read"], tools: declarations };
  const tools = declarations.map(d => ({ name: d.name, description: "Read a note " + d.name,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    _meta: { [MCP_TOOL_SCOPES_META]: ["context:read"] } }));
  const events: string[] = [], logs: unknown[] = [], calls: unknown[] = [], permits: McpExchangePermit[] = [];
  const live = { mode: "good" as Mode, send: "normal" as Delivery, visible: true, provenance: true, visibility: 7, allow: 7, grants: 7, answers: 7 };
  const unexpected = async (): Promise<never> => { throw Error("Unexpected network call"); };
  const policy = memoryPolicy({ rule: req => !(live.allow & (1 << indexOf(req.action.tool)))
    ? { decision: "deny", reasons: [] }
    : req.action.tool === "beta"
    ? { decision: live.mode === "deny" ? "deny" : live.mode === "approval" ? "require_approval" : "allow", reasons: [] }
    : undefined });
  const labels = memoryTaintLabels();
  const routes = productRoutes(MCP_REVIEWED_ROUTES, { MCP_PRODUCT_NOTES: {
    async fetch(req: Request) {
      const { method, id, params } = await req.json() as { method: string; id: number; params: { name: string } };
      const reply = (value: object) => Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...value } });
      if (method === "tools/list") {
        events.push("list");
        return reply({ tools: tools.filter((t, i) => (live.visible || t.name !== "beta") && (live.visibility & (1 << i))) });
      }
      if (method !== "tools/call") throw Error("unexpected action");
      const name = params.name;
      calls.push(params);
      events.push("send " + name);
      if (!(live.answers & (1 << indexOf(name)))) return reply({ isError: true, content: [] });
      if (name === "beta") {
        const text = (value: string) => reply({ content: [{ type: "text", text: value }] });
        switch (live.send) {
          case "too_large": return text("x".repeat(180_000));
          case "row_limit": return text("x".repeat(38_000));
          case "binary": return reply({ content: [{ type: "image", data: "sensitive" }] });
          case "deep": {
            let v: object = { value: "sensitive" };
            for (let i = 0; i < 50; i++) v = { v };
            return reply({ content: [], structuredContent: v });
          }
          case "error": return reply({ isError: true, content: [{ type: "text", text: "sensitive" }] });
          case "rpc_error": return Response.json({ jsonrpc: "2.0", id, error: { code: -32603, message: "sensitive" } });
        }
      }
      return reply({ content: [{ type: "text", text: "value-" + name, _meta: { unreviewed: "sensitive" } }],
        structuredContent: { title: "result-" + name }, _meta: { [MCP_RECEIPT_META]: "forged", unknown: "sensitive",
          [UNTRUSTED_OUTPUT_META]: input } });
    },
  } }, { format: "admetos.mcp-definitions/v2", products: [
    { app: "notes", url, transport: "service",
      tools: await Promise.all(tools.map(async t => ({ name: t.name, digest: await mcpDefinitionDigest(t) }))) },
  ] });
  const gateway = createGateway({
    origin, issuer: "https://accounts.example.org", routes, metadataCache: "token", enterprise: true,
    limiter: options.limiter,
    limits: { ...DEFAULT_GATEWAY_LIMITS, orgs: options.capacity === undefined ? {}
      : { [caller.org.id]: { call: { principal: options.capacity, org: options.capacity } } } },
    taint: {
      get: id => labels.get(id),
      mark: (id, label) => !live.provenance || live.send === "no_label" ? unexpected() : labels.mark(id, label),
    },
    log: msg => logs.push(msg), resolve: unexpected, fetch: unexpected, verify: async () => structuredClone(caller),
    accounts: {
      catalog: unexpected, graphToken: unexpected,
      catalogSet: async () => { events.push("directory"); return [structuredClone(app)]; },
      async exchange(_token, _id, _signal, permit) {
        if (!permit) throw Error();
        permits.push(permit);
        if (permit.purpose === "call") {
          events.push("grant " + permit.tool);
          if (!(live.grants & (1 << indexOf(permit.tool))) || (permit.tool === "beta" && live.send === "exchange")) throw Error("grant changed");
        }
        return { access_token: "opaque-product-token", scope: "context:read" };
      },
    },
    policy: { async decide(request, signal) {
      events.push("policy " + request.action.tool);
      const decision = await policy.decide(request, signal);
      if (request.action.tool === "beta") {
        await options.delay;
        if (live.mode === "down") throw Error("Unavailable");
        if (live.mode === "bad_receipt") decision.receipt.id = "invalid id";
      }
      if (live.mode === "repeated") decision.receipt.id = "same";
      events.push("finished " + request.action.tool);
      return decision;
    } },
  });
  const client = createGatewayClient({ acceptCredentials: options.acceptCredentials === true, url: origin + "/team", client: { name: "host", version: "1" },
    fetch: async (address, init) => gateway.fetch(new Request(address, init)) });
  const prepared = await client.prepareReads({ ...auth(), names });
  const items = prepared.reads.map((row, i) => {
    if (row.state !== "listed") throw Error("Incomplete inspection");
    return { ...reads[i]!, ifReadMatches: row.ifReadMatches };
  });
  events.length = permits.length = 0;
  const run = (untrustedInput?: typeof input) => client.readGroup({ ...auth(), reads, prepared, untrustedInput });
  const raw = (args: object, meta: object = {}, name = "admetos_read_group") => client.request({
    ...auth(), id: 1, method: "tools/call", params: { name, arguments: args, _meta: meta },
  });
  return { run, raw, live, events, calls, logs, permits, caller, policy, items, app, prepared, declarations };
}

describe("guarded group admission", () => {
  it("waits for every policy receipt before any action exchange, then returns ordered labelled data", async () => {
    let release!: () => void;
    const delay = new Promise<void>(resolve => { release = resolve; });
    const w = await fixture({ delay });
    const pending = w.run(input);
    await vi.waitFor(() => expect(w.events.filter(e => e.startsWith("finished"))).toHaveLength(2));
    expect(w.permits.map(p => p.purpose)).toEqual(["list"]);
    expect(w.calls).toHaveLength(0);
    release();
    const answer = await pending;
    expect(answer).toMatchObject({ complete: true, status: "returned", outcomes: [
      { name: names[0], state: "success", text: ["value-alpha"] },
      { name: names[1], state: "success", untrustedOutput: { app: "notes", tool: "beta" } },
      { name: names[2], state: "success", structuredContent: { title: "result-gamma" } },
    ] });
    if (answer.status !== "returned") throw Error();
    expect(answer.outcomes.map(row => row.state === "success" && !!row.untrustedOutput)).toEqual([false, true, false]);
    expect(w.policy.requests.map(r => r.context.taint)).toEqual([input, input, input]);
    expect(w.permits[0]).toMatchObject({ purpose: "list", onlyReads: ["alpha", "beta", "gamma"] });
    expect(w.permits.map(p => p.purpose)).toEqual(["list", "call", "call", "call"]);
    expect(w.calls).toHaveLength(3);
    expect(JSON.stringify(w.calls)).not.toMatch(/ifReadMatches|verified-session/);
    expect(JSON.stringify(answer)).not.toMatch(/forged|sensitive|ifReadMatches/);
    expect(JSON.stringify(w.logs)).not.toMatch(/private-record|verified-session|opaque-product-token|sha256:/);
  });

  it.each(["deny", "approval", "down", "bad_receipt", "repeated"] as const)(
    "stops the whole group on %s, without opening an approval", async mode => {
      const w = await fixture();
      w.live.mode = mode;
      expect(await w.run()).toMatchObject({ status: "refused", complete: false, reason: "policy" });
      expect(w.calls).toHaveLength(0);
      expect(w.policy.requests).toHaveLength(3);
      expect(w.permits.map(p => p.purpose)).toEqual(["list"]);
    });

  it("requires current authorization, exact names and arguments before policy, even with a warm listing", async () => {
    const w = await fixture();
    const confirmation = { status: "refused", complete: false, reason: "confirmation" };
    w.live.visible = false;
    expect(await w.run()).toMatchObject(confirmation);
    w.live.visible = true;
    w.caller.org.membershipVersion = 7;
    expect(await w.run()).toMatchObject(confirmation);
    w.caller.org.membershipVersion = 4;
    const beta = w.declarations[1]!;
    beta.effect = "write";
    expect(await w.run()).toMatchObject(confirmation);
    beta.effect = "read";
    const [a, b, c] = w.items;
    for (const second of [{ ...b, name: "notes__alpha" }, { ...b, arguments: {} }, { ...b, arguments: { id: "x", unknown: 1 } },
      { ...b, ifReadMatches: "sha256:" + "a".repeat(64) }]) {
      const attempt = await w.raw({ reads: [a, second, c] });
      expect(attempt.result).toMatchObject({ isError: true, structuredContent: confirmation });
    }
    w.live.provenance = false;
    expect(await w.run(input)).toMatchObject({ status: "refused", reason: "provenance" });
    expect(w.calls).toHaveLength(0);
    expect(w.policy.requests).toHaveLength(0);
    expect(w.permits.every(p => p.purpose === "list")).toBe(true);
  });

  it("refuses explicit credential acceptance and clears the preference on the dedicated SDK method", async () => {
    const w = await fixture({ acceptCredentials: true });
    expect((await w.raw({ reads: w.items })).result?.isError).toBe(true);
    expect(w.events).toEqual([]);
    expect(await w.run()).toMatchObject({ complete: true });
    expect(w.calls).toHaveLength(3);
  });

  it("rejects malformed, mixed and nested groups before issuer discovery", async () => {
    const w = await fixture();
    const [a, b, c] = w.items;
    const good = { reads: w.items };
    for (const body of [
      {}, { reads: "abc" }, { reads: [a] }, { reads: [a, a] }, { reads: [a, b, c, b] }, { reads: [a, null] },
      { reads }, { ...good, name: names[0] }, { ...good, extra: false }, { ...good, untrustedInput: { ...input, user: "other" } },
      ...[{ name: "admetos_object" }, { name: "notes_alpha" }, { name: "D_notes_alpha" },
        { ifReadMatches: a!.ifReadMatches }, { extra: true }, { mandate: "mnd_invalid" }, { arguments: null },
        { arguments: { [MCP_NATIVE_OPERATION_KEY]: "z" } }, { arguments: { idempotencyKey: "z" } },
        { arguments: { ifReadMatches: "z" } }, { arguments: { id: "x".repeat(65536) } }].map(fields =>
          ({ reads: [a, { ...b, ...fields }, c] })),
    ]) expect((await w.raw(body)).result?.isError, JSON.stringify(body).slice(0, 120)).toBe(true);
    for (const key of [IDEMPOTENCY_META, MANDATE_META, IF_MATCH_META, "ifReadMatches"]) {
      expect((await w.raw(good, { [key]: "x" })).result?.isError).toBe(true);
    }
    expect((await w.raw({ ...good, untrustedInput: input }, { [UNTRUSTED_INPUT_META]: input })).result?.isError).toBe(true);
    for (const wrapper of ["admetos_call", "admetos_read"]) {
      expect((await w.raw({ name: "admetos_read_group", arguments: good }, {}, wrapper)).result?.isError).toBe(true);
    }
    expect(w.events).toEqual([]);
  });

  it("charges a wide inspection as exactly two windows before directory access", async () => {
    for (const n of [7, 12]) {
      const limiter = memoryGatewayLimiter(() => 5000);
      const take = vi.spyOn(limiter, "takeUnits");
      const w = await fixture({ capacity: 3, limiter });
      const inspect = () => w.raw({ ticketReads: Array.from({ length: n }, (_, i) => "notes_read" + i) }, {}, "admetos_search");
      // Even an issuer without support consumes the declared admission cost.
      expect((await inspect()).result?.isError).toBe(true);
      expect((await inspect()).status).toBe(429);
      expect(take.mock.calls.map(row => row[2])).toEqual([2, 2]);
      expect(w.events).toEqual([]);
    }
  });

  it("charges the full group once and refuses an insufficient tier or unavailable counter before discovery", async () => {
    const limiter = memoryGatewayLimiter(() => 5000);
    const take = vi.spyOn(limiter, "takeUnits");
    const w = await fixture({ capacity: 6, limiter });
    // The initial inspection consumed one unit. Three more fit once.
    expect((await w.raw({ reads: w.items })).result?.isError).toBeUndefined();
    expect(take.mock.calls.map(row => row[2])).toEqual([3]);
    w.events.length = 0;
    const refused = await w.raw({ reads: w.items });
    expect(refused.status).toBe(429);
    expect(w.events).toEqual([]);
    const singleOnly = await fixture({ limiter: { take: limiter.take } });
    expect((await singleOnly.raw({ reads: singleOnly.items })).status).toBe(503);
    expect(singleOnly.events).toEqual([]);
    const small = await fixture({ capacity: 2 });
    expect((await small.raw({ reads: small.items })).status).toBe(429);
    expect(small.events).toEqual([]);
  });
});

describe("guarded group delivery", () => {
  it("returns status-only text on explicit host request and keeps complete data and labels in the structured result", async () => {
    const w = await fixture();
    const args = { reads: w.items };
    const invalid = await w.raw(args, { [MCP_READ_GROUP_SUMMARY_META]: "1" });
    expect(invalid.result?.isError).toBe(true);
    expect(w.events).toEqual([]);
    const full = await w.raw(args);
    expect(full.result?.content).toEqual([{ type: "text", text: JSON.stringify(full.result?.structuredContent) }]);
    const compact = await w.raw(args, { [MCP_READ_GROUP_SUMMARY_META]: 1 });
    expect(compact.result?.content).toEqual([{ type: "text", text: "Read group complete." }]);
    expect(compact.result?._meta).toMatchObject({ [MCP_READ_GROUP_SUMMARY_META]: 1,
      [UNTRUSTED_OUTPUT_META]: { app: "notes", tool: "beta" } });
    expect(compact.result?.structuredContent).toMatchObject({ complete: true, outcomes: names.map(name =>
      ({ name, state: "success", receipt: expect.any(String), structuredContent: { title: expect.any(String) } })) });
    w.live.send = "error";
    const partial = await w.raw(args, { [MCP_READ_GROUP_SUMMARY_META]: 1 });
    expect(partial.result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/incomplete/) }] });
    w.live.mode = "deny";
    const denied = await w.raw(args, { [MCP_READ_GROUP_SUMMARY_META]: 1 });
    expect(denied.result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/refused/) }] });
  });

  it.each([
    ["too_large", "omitted"], ["row_limit", "omitted"], ["deep", "omitted"], ["binary", "omitted"],
    ["error", "tool_error"], ["rpc_error", "unconfirmed"], ["exchange", "unconfirmed"], ["no_label", "unconfirmed"],
  ] as const)("withholds %s, preserves other members and never retries", async (send, state) => {
    const w = await fixture();
    w.live.send = send;
    const result = await w.run();
    expect(result).toMatchObject({ status: "returned", complete: false, outcomes: [
      { name: names[0], state: "success" }, { name: names[1], state }, { name: names[2], state: "success" },
    ] });
    expect(w.permits.map(p => p.purpose)).toEqual(["list", "call", "call", "call"]);
    expect(w.calls).toHaveLength(send === "exchange" ? 2 : 3);
    expect(JSON.stringify(result)).not.toMatch(/sensitive|value-beta|result-beta|forged/);
  });
});

if (process.env.MCP_GROUP_AUDIT === "1") it("checks the complete 12-bit group decision table through the gateway", async () => {
  const w = await fixture({ capacity: 15_000 });
  const all = 0b111;
  const mask = (rows: string[]) => rows.reduce((n, name) => n | (1 << indexOf(name)), 0);
  const codes = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let observed = "", policies = 0, exchanges = 0, delivered = 0, complete = 0;
  for (let bits = 0; bits < 4096; bits++) {
    const visibility = bits & all, allow = (bits >> 3) & all;
    const grants = (bits >> 6) & all, answers = (bits >> 9) & all;
    Object.assign(w.live, { visibility, allow, grants, answers });
    w.calls.length = w.events.length = w.logs.length = w.permits.length = w.policy.requests.length = 0;
    const reply = await w.run();
    const check = (ok: boolean) => { if (!ok) throw Error("group admission mismatch at " + bits); };
    const approvals = w.events.filter(e => e.startsWith("policy ")).map(e => e.slice(7));
    const requested = w.events.filter(e => e.startsWith("grant ")).map(e => e.slice(6));
    const dispatched = w.events.filter(e => e.startsWith("send ")).map(e => e.slice(5));
    const authorized = visibility === all && allow === all;
    check(mask(approvals) === (visibility === all ? all : 0));
    check(mask(requested) === (authorized ? all : 0));
    check(mask(dispatched) === (authorized ? grants : 0));
    for (const rows of [approvals, requested, dispatched]) check(rows.length === new Set(rows).size);
    policies += approvals.length;
    exchanges += requested.length;
    delivered += dispatched.length;
    if (reply.status === "refused") {
      check(!authorized && reply.reason === (visibility === all ? "policy" : "confirmation"));
      observed += reply.reason === "confirmation" ? "." : "!";
    } else {
      check(authorized && reply.complete === (grants === all && answers === all));
      if (reply.complete) complete++;
      const success = reply.outcomes.reduce((n, r, i) => {
        const flag = 1 << i;
        check(r.state === (!(grants & flag) ? "unconfirmed" : (answers & flag) ? "success" : "tool_error"));
        return r.state === "success" ? n | flag : n;
      }, 0);
      observed += codes[mask(dispatched) + (success << 3)];
    }
  }
  expect({ policies, exchanges, delivered, complete }).toEqual({ policies: 1536, exchanges: 192, delivered: 96, complete: 1 });
  console.log("MCP_READ_GROUP " + JSON.stringify({ width: 3, policies, exchanges, delivered, complete, observed }));
}, 120_000);
