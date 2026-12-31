import { expect, it } from "vitest";
import {
  ACCEPT_CREDENTIAL_META, IDEMPOTENCY_META, IF_MATCH_META, MANDATE_META, MCP_DEFINITION_META, MCP_NATIVE_OPERATION_KEY,
  MCP_RECEIPT_META, MCP_CHANGE_RESPONSE_META, mcpChangeResponseId, MCP_REVIEWED_ROUTES, MCP_STATELESS_VERSION, MCP_TOOL_SCOPES_META, McpChangeCheck, PendingApproval,
  RECEIPT_ID_HEADER, UNTRUSTED_INPUT_META, canonicalJson, mcpCallDigest, mcpChangeCommitment, mcpChangeIntent,
  mcpDefinitionDigest, mcpDigest, nativeMcpName, type McpExchangePermit, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { runWithTrace, startTrace } from "@admetos/sdk/trace";
import { CORE_TOOLS, createGateway, type Caller, type CatalogApp } from "../src/gateway.js";
import { DEFAULT_GATEWAY_LIMITS } from "../src/limits.js";
import { memoryGatewayLimiter } from "../src/rate-counter.js";
import { productRoutes } from "../src/routes.js";
import { memoryPolicy } from "../src/policy.js";
import { memoryOperations } from "../src/operations.js";
import { memoryApprovals } from "../src/govern.js";
import { memoryWaitpoints } from "../src/waitpoint.js";

const name = "notes_save.note", key = "review.private-01";
const base = { name, idempotencyKey: key };
const payload = { arguments: { title: "Private title", body: { x: 1, y: "sensitive" } } };
const label = { since: "2026-12-28T02:00:00.000Z", app: "drive", tool: "read_document" };
const nonce = "6b".repeat(32);
const origin = "https://mcp.example.org";
const issuer = "https://accounts.example.org";
const caller = (): Caller => ({
  kind: "person", sub: "usr_test00001", scope: "context:write",
  org: { id: "org_test0001", slug: "team", name: "Team", role: "member", membershipVersion: 4 },
  connection: { client: "client_reviewed", keyId: "key_first" },
  delegation: [{ kind: "client", id: "client_reviewed" }],
});
type Reply = { isError?: boolean; content: { text: string }[]; _meta?: Record<string, unknown>; structuredContent?: Record<string, unknown> };
async function fixture(options: {
  audit?: boolean; native?: boolean; issuer?: string; origin?: string; title?: string; url?: string; approval?: boolean;
  mandate?: () => boolean;
} = {}) {
  const server = options.origin ?? origin;
  const url = options.url ?? "https://notes.example.org/mcp";
  const declared: ToolPolicyDeclaration = {
    name: "save.note", effect: "write", output: "untrusted",
    access: { principals: ["person", "agent"], scopes: ["context:write"] },
  };
  const app: CatalogApp = { id: "notes", name: "Notes", mcp: url, protocolVersion: MCP_STATELESS_VERSION,
    scopes: ["context:write"], tools: [declared] };
  const tool = {
    name: declared.name, description: options.title ?? "Save this note",
    inputSchema: { type: "object", properties: { title: { type: "string" }, body: { type: "object" },
      ...(options.native ? { idempotencyKey: { type: "string" } } : {}) },
      required: options.native ? ["title", "idempotencyKey"] : ["title"], additionalProperties: false },
    _meta: { [MCP_TOOL_SCOPES_META]: ["context:write"] },
  };
  const live = { caller: caller(), listed: true, available: true, decision: options.approval ? "require_approval" as const :
    "allow" as "allow" | "deny" | "require_approval", discovery: 0, lookups: 0, now: Date.parse("2026-12-29T12:00:00Z") };
  const permits: McpExchangePermit[] = [], calls: { params: Record<string, unknown>; receipt: string | null }[] = [];
  const logs: unknown[] = [], requests: unknown[] = [];
  const binding = {
    async fetch(req: Request) {
      const { method, id, params } = await req.json() as { method: string; id: number; params: Record<string, unknown> };
      requests.push(params);
      if (method === "tools/list") {
        live.discovery++;
        if (!live.available) return new Response(null, { status: 503 });
      } else if (method === "tools/call") calls.push({ params, receipt: req.headers.get(RECEIPT_ID_HEADER) });
      else throw Error("Unexpected product method");
      return Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...(method === "tools/list"
        ? { tools: live.listed ? [tool] : [] } : { content: [{ type: "text", text: "Saved" }] }) } });
    },
  };
  const routes = productRoutes(MCP_REVIEWED_ROUTES, { MCP_PRODUCT_NOTES: binding }, {
    format: "admetos.mcp-definitions/v2", products: [
      { app: "notes", url, transport: "service", tools: [{ name: tool.name,
        digest: await mcpDefinitionDigest(tool, true), providerInput: true }] },
    ],
  });
  const directory = async () => { live.lookups++; return [structuredClone(app)]; };
  const unexpected = async (): Promise<never> => { throw Error("Unexpected network call"); };
  const now = () => live.now;
  const policy = memoryPolicy({ now, ...(options.mandate && { mandate: options.mandate }), rule: () => live.decision === "allow" ? undefined : ({ decision: live.decision,
    reasons: [{ code: live.decision === "deny" ? "policy.denied" : "policy.requires_approval" }] }) });
  const operations = memoryOperations(), approvals = memoryApprovals({ now }), waitpoints = memoryWaitpoints();
  const gateway = createGateway({
    origin: server, issuer: options.issuer ?? issuer, routes, policy, metadataCache: "token", enterprise: true,
    ...(options.audit ? {
      limiter: memoryGatewayLimiter(() => 5000),
      limits: { ...DEFAULT_GATEWAY_LIMITS, orgs: { [live.caller.org.id]: { call: { principal: 65537, org: 65537 } } } },
    } : {}),
    now, operations, waitpoints, approvals, log: message => logs.push(message), resolve: unexpected, fetch: unexpected,
    verify: async () => structuredClone(live.caller),
    accounts: {
      catalog: directory, catalogSet: directory, graphToken: unexpected,
      exchange: async (_, _app, _signal, permit) => {
        if (!permit) throw Error();
        permits.push(permit);
        return { access_token: "fixture-" + permit.purpose, scope: "context:write" };
      },
    },
  });
  async function rpc(args: object, core = "admetos_change", meta: object = {}, path = "") {
    const res = await gateway.fetch(new Request(server + "/team" + path, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer fixture" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: core, arguments: args, _meta: meta } }),
    }));
    if (!res.ok) throw Error("Unexpected HTTP " + res.status);
    return (await res.json() as { result: Reply }).result;
  }
  const preview = async (fields: object = payload) => {
    const reply = await rpc({ ...base, previewChange: fields }, "admetos_describe");
    if (reply.isError) throw Error(reply.content[0]!.text);
    expect(reply.structuredContent).toEqual(JSON.parse(reply.content[0]!.text));
    return McpChangeCheck.parse(reply.structuredContent);
  };
  const prepare = async () => ({ ...base, ...payload, ifChangeMatches: (await preview()).ifChangeMatches });
  return { gateway, rpc, prepare, preview, operations, waitpoints, approvals, tool, declared, app, live, calls, logs, requests, policy, permits };
}

it("refuses a policy response below the local floor before any exchange or hold", async () => {
  for (const variant of ["allow", "veto", "wrongTrace", "invalidReceipt", "production", "conflict"] as const) {
    const w = await fixture();
    w.declared.areas = variant === "conflict" ? [] : ["billing"];
    if (variant === "production") {
      w.declared.environment = "production";
      w.live.caller.delegation = [{ kind: "agent", id: "agt_other" }];
    }
    const decide = w.policy.decide;
    w.policy.decide = async (...args) => {
      const d = await decide(...args);
      if (variant === "conflict") return { ...d, decision: "allow", obligations: [], reasons: [{ code: "policy.denied" }] };
      if (variant === "wrongTrace") return { ...d, traceId: "1".repeat(32) };
      if (variant === "invalidReceipt") return { ...d, receipt: { ...d.receipt, id: "invalid id" } };
      if (variant === "veto") return { ...d, obligations: [{ ...d.obligations[0]!, team: "tem_" + "a".repeat(26), count: 2 }] };
      return { ...d, decision: "allow", obligations: [] };
    };
    expect(await w.rpc(await w.prepare()), variant).toMatchObject({
      isError: true, structuredContent: { error: { code: -32031 } },
    });
    expect(w.logs).toContainEqual({ schema: "admetos.mcp.telemetry/v1", event: "mcp.policy_mismatch", failed: "closed" });
    expect(w.policy.requests).toHaveLength(1);
    expect(w.calls.length + w.approvals.opened.length).toBe(0);
    expect(w.permits.every(p => p.purpose === "list")).toBe(true);
  }
});

it("uses a fresh enterprise trace and repeats the policy floor check before claiming a hold", async () => {
  const w = await fixture();
  w.declared.areas = ["billing"];
  const trace = startTrace();
  await runWithTrace("mcp", trace, async () => {
    const opened = await w.rpc(await w.prepare());
    const id = PendingApproval.parse(opened.structuredContent).approval!.id;
    expect(w.approvals.vote(id, { principal: { kind: "person", id: "usr_otheradmin", role: "admin" },
      decision: "approve", at: new Date(w.live.now).toISOString() })).toBe("approved");
    const follow = () => w.rpc({ id, mode: "execute" }, "admetos_approval");
    const decide = w.policy.decide;
    w.policy.decide = async (...args) => ({ ...await decide(...args), decision: "allow", obligations: [] });
    await follow();
    expect(w.calls).toHaveLength(0);
    expect(w.permits.every(p => p.purpose === "list")).toBe(true);
    w.policy.decide = decide;
    await follow();
    expect(w.calls).toHaveLength(1);
    expect(w.policy.requests).toHaveLength(3);
    expect(new Set([trace.traceId, ...w.policy.requests.map(r => r.context.traceId)]).size).toBe(4);
  });
});

it("inspects one complete action without policy, logging its inputs or reserving the command, then binds the private delivery", async () => {
  expect(CORE_TOOLS.find(t => t.name === "admetos_change")?.annotations).toMatchObject({
    destructiveHint: true, openWorldHint: true, idempotentHint: false, readOnlyHint: false,
  });
  const w = await fixture({ native: true });
  const check = await w.preview();
  expect(check).toMatchObject({
    name, mode: "inline", changeCheck: 1, operation: { state: "absent" }, suppliesProductKey: true,
    intentId: await mcpChangeIntent(name, key, await mcpChangeCommitment(payload)),
    effect: "write", irreversible: false, details: { requiredScopes: ["context:write"], returnsCredential: false },
  });
  expect(Date.parse(check.expiresAt) - w.live.now).toBe(300000);
  expect(w.live.discovery).toBe(1);
  expect(w.calls.length + w.approvals.opened.length + w.policy.requests.length).toBe(0);
  expect(JSON.stringify([w.logs, w.requests, check])).not.toMatch(/usr_test|org_test|review\.private|Private title|sensitive|example\.org/);
  const request = { ...base, arguments: { body: { y: "sensitive", x: 1 }, title: "Private title" }, ifChangeMatches: check.ifChangeMatches };
  const reply = await w.rpc(request, "admetos_change", { [ACCEPT_CREDENTIAL_META]: false }, "/all");
  expect(reply.content[0]?.text).toBe("Saved");
  expect(w.live.discovery).toBe(2);
  expect(w.calls).toHaveLength(1);
  const { receipt, params } = w.calls[0]!;
  const definition = await mcpDefinitionDigest(w.tool);
  expect(receipt).toBe(reply._meta?.[MCP_RECEIPT_META]);
  expect(reply._meta?.[MCP_CHANGE_RESPONSE_META]).toBe(await mcpChangeResponseId(request));
  expect(params).toMatchObject({ name: "save.note", arguments: { ...payload.arguments, idempotencyKey: key },
    _meta: { [IDEMPOTENCY_META]: key, [MCP_DEFINITION_META]: definition } });
  expect(w.permits.at(-1)).toMatchObject({ purpose: "call", effect: "write", definition, request: await mcpCallDigest(params, receipt) });
  expect(JSON.stringify(w.requests)).not.toContain(check.ifChangeMatches);
  expect((await w.rpc(request)).isError).toBe(true);
  expect((await w.rpc({ ...base, previewChange: payload }, "admetos_describe")).isError).toBe(true);
  expect((await w.rpc(base, "admetos_describe")).structuredContent?.operation).toMatchObject({ state: "complete" });
  expect(w.calls).toHaveLength(1);
  expect(w.policy.requests).toHaveLength(1);
});

it("checks the withheld nonce, arguments, mandate and provenance without forwarding the comparison", async () => {
  const w = await fixture();
  const fields = { ...payload, untrustedInput: label, mandate: "mnd_" + "a".repeat(26) };
  const commitment = await mcpChangeCommitment(fields, nonce);
  const check = await w.preview({ commitment });
  expect(check.mode).toBe("private");
  expect(check.intentId).toBe(await mcpChangeIntent(name, key, commitment));
  const submit = { ...base, ...fields, ifChangeMatches: check.ifChangeMatches, privateNonce: nonce };
  for (const altered of [
    { privateNonce: undefined }, { privateNonce: "01".repeat(32) }, { idempotencyKey: "other" },
    { mandate: undefined }, { mandate: "mnd_" + "b".repeat(26) }, { untrustedInput: undefined },
    { untrustedInput: { ...label, since: "2026-12-29T11:59:59.000Z" } },
    { untrustedInput: { ...label, tool: "other" } }, { arguments: { title: "Changed" } },
    { arguments: { ...payload.arguments, body: { x: 2, y: "sensitive" } } },
    { ifChangeMatches: (await w.preview(fields)).ifChangeMatches },
  ]) expect((await w.rpc({ ...submit, ...altered })).isError).toBe(true);
  expect(w.policy.requests).toHaveLength(0);
  expect(w.calls).toHaveLength(0);
  expect((await w.rpc(submit)).content[0]?.text).toBe("Saved");
  expect(w.policy.requests[0]?.context).toMatchObject({ mandate: fields.mandate, taint: { ...label, since: new Date(w.live.now).toISOString() } });
  expect(w.calls[0]?.params.arguments).toEqual(payload.arguments);
  const minimal = JSON.stringify([w.requests, w.permits, w.logs]);
  for (const value of [fields.mandate, nonce, check.intentId, check.ifChangeMatches, label.tool, commitment]) expect(minimal).not.toContain(value);
  for (const value of [key, "Private title", "sensitive"]) expect(JSON.stringify(w.logs)).not.toContain(value);
});

it("refuses aliases, nesting, conflicting controls, invalid JSON fields, secret output and reads before dispatch", async () => {
  const w = await fixture();
  const submit = await w.prepare();
  const alias = nativeMcpName("notes", "save.note");
  for (const meta of [IF_MATCH_META, IDEMPOTENCY_META, ACCEPT_CREDENTIAL_META, MANDATE_META, UNTRUSTED_INPUT_META,
    MCP_DEFINITION_META, "ifChangeMatches", "privateNonce", "ifReadMatches", "previewChange"]) {
    expect((await w.rpc(submit, "admetos_change", { [meta]: true })).isError).toBe(true);
    expect((await w.rpc({ ...base, previewChange: payload }, "admetos_describe", { [meta]: true })).isError).toBe(true);
  }
  for (const value of [null, true, 0, "false", {}]) {
    expect((await w.rpc(submit, "admetos_change", { [ACCEPT_CREDENTIAL_META]: value })).isError).toBe(true);
  }
  for (const bad of [
    { ...base, previewChange: { ...payload, commitment: await mcpDigest("one") } },
    { ...base, previewChange: {} }, { ...base, previewChange: { arguments: { extra: "x" } } },
    { ...base, previewChange: { ...payload, other: 1 } }, { ...base, previewChange: payload, checkProduct: false },
    { ...base, previewChange: payload, name: alias }, { ...base, previewChange: payload, name: "admetos_change" },
    { name, previewChange: payload }, { ...base, previewChange: { ...payload, untrustedInput: { ...label, extra: true } } },
  ]) expect((await w.rpc(bad, "admetos_describe")).isError).toBe(true);
  for (const altered of [
    { name: alias }, { name: "admetos_call" }, { ifChangeMatches: undefined },
    { idempotencyKey: undefined }, { privateNonce: "x" }, { arguments: undefined },
    { arguments: [] }, { arguments: { title: "x".repeat(65536) } }, { arguments: { title: "x", body: 1e80 } },
    { arguments: { title: "x", ...JSON.parse('{"__proto__":{"ok":true}}') } },
    { extra: true }, { ifReadMatches: await mcpDigest("") },
    ...[MCP_NATIVE_OPERATION_KEY, "idempotencyKey", "ifReadMatches", "ifChangeMatches", "privateNonce", "previewChange"]
      .map(field => ({ arguments: { ...payload.arguments, [field]: key } })),
  ]) expect((await w.rpc({ ...submit, ...altered })).isError).toBe(true);
  for (const outer of ["admetos_call", "admetos_read", "admetos_read_group"]) {
    expect((await w.rpc(submit, outer)).isError).toBe(true);
    expect((await w.rpc({ name: "admetos_change", arguments: submit }, outer)).isError).toBe(true);
  }
  expect((await w.rpc({ name: "admetos_describe", arguments: { ...base, previewChange: payload } }, "admetos_call")).isError).toBe(true);
  const count = w.live.discovery;
  for (const updates of [{ credential: true }, { effect: "read", credential: undefined }, { effect: "write", access: undefined }]) {
    Object.assign(w.declared, updates);
    expect((await w.rpc({ ...base, previewChange: payload }, "admetos_describe")).isError).toBe(true);
    expect((await w.rpc(submit)).isError).toBe(true);
  }
  expect(w.live.discovery).toBe(count);
  expect(w.calls.length + w.approvals.opened.length + w.policy.requests.length).toBe(0);
});

it("binds the complete native input and live authority across instances and does not trust an earlier cache hit", async () => {
  const w = await fixture();
  await w.rpc({ name }, "admetos_describe");
  const request = await w.prepare();
  expect(w.live.discovery).toBe(2);
  for (const options of [
    { title: "Save and send" }, { native: true }, { origin: "https://other.example.org" },
    { issuer: "https://id.example.org" }, { url: "https://new.example.org/mcp" },
  ]) {
    const other = await fixture(options);
    expect((await other.rpc(request)).isError).toBe(true);
    expect(other.policy.requests.length + other.calls.length).toBe(0);
  }
  const original = caller();
  for (const update of [
    { sub: "usr_different" }, { kind: "agent" as const }, { scope: "context:write context:read" },
    { org: { ...original.org, membershipVersion: 5 } }, { org: { ...original.org, role: "admin" as const } },
    { org: { ...original.org, id: "org_other123" } }, { org: { ...original.org, teams: ["team_other"] } },
    { connection: undefined }, { connection: { client: "different" } }, { connection: { ...original.connection!, keyId: "other" } },
    { delegation: [] },
  ]) {
    w.live.caller = { ...original, ...update };
    expect((await w.rpc(request)).isError).toBe(true);
  }
  w.live.caller = original;
  w.tool.inputSchema.properties.title.type = "integer";
  expect((await w.rpc(request)).isError).toBe(true);
  w.tool.inputSchema.properties.title.type = "string";
  w.declared.irreversible = true;
  expect((await w.rpc(request)).isError).toBe(true);
  delete w.declared.irreversible;
  w.live.listed = false;
  expect((await w.rpc(request)).isError).toBe(true);
  w.live.listed = true;
  w.live.available = false;
  expect((await w.rpc(request)).isError).toBe(true);
  w.live.available = true;
  expect(w.policy.requests.length + w.calls.length).toBe(0);
  w.live.decision = "deny";
  expect((await w.rpc(request)).isError).toBe(true);
  expect(w.policy.requests).toHaveLength(1);
  expect(w.calls).toHaveLength(0);
  const fresh = await fixture();
  expect((await fresh.rpc(request)).content[0]?.text).toBe("Saved");
});

it("accepts the last millisecond only, and keeps a single operation reservation across replicas of a review", async () => {
  const w = await fixture();
  const request = await w.prepare();
  const start = w.live.now;
  for (const offset of [-5001, 300000, 300001]) {
    w.live.now = start + offset;
    expect((await w.rpc(request)).isError).toBe(true);
  }
  expect(w.live.discovery).toBe(1);
  w.live.now = start + 299999;
  const replies = await Promise.all(Array.from({ length: 16 }, () => w.rpc(request)));
  expect(replies.filter(r => !r.isError)).toHaveLength(1);
  expect(w.calls).toHaveLength(1);
  expect(w.calls[0]?.params.arguments).toEqual(payload.arguments);
  expect(w.policy.requests.length).toBeGreaterThanOrEqual(1);
});

async function approved(required = false) {
  const w = await fixture({ approval: true });
  if (required) enforce(w.app);
  const fields = { ...payload, untrustedInput: { ...label, since: new Date(w.live.now - 2000).toISOString() } };
  const check = await w.preview({ commitment: await mcpChangeCommitment(fields, nonce) });
  const pending = await w.rpc({ ...base, ...fields, ifChangeMatches: check.ifChangeMatches, privateNonce: nonce });
  if (pending.structuredContent?.status !== "pending_approval") throw Error(JSON.stringify([pending, w.logs.slice(-2)]));
  const id = PendingApproval.parse(pending.structuredContent).approval!.id;
  const held = (await w.waitpoints.get(id))!;
  const digest = await mcpDefinitionDigest(w.tool);
  expect(held.authority?.review).toMatchObject({ definition: digest, source: { app: label.app, tool: label.tool } });
  expect(held.idempotencyKey).toBe(key);
  expect(held.arguments).toBe(canonicalJson(payload.arguments));
  const client = JSON.stringify([w.logs, w.approvals.opened, held.authority]);
  for (const value of [check.ifChangeMatches, nonce, key, "sensitive"]) expect(client).not.toContain(value);
  expect(w.calls).toHaveLength(0);
  const follow = (mode: "execute" | "status" = "execute") => w.rpc({ id, mode }, "admetos_approval");
  await follow("status");
  await follow();
  expect(w.live.discovery).toBe(2);
  expect(w.approvals.vote(id, { principal: { kind: "person", id: "usr_bob00002", role: "admin" },
    decision: "approve", at: new Date(w.live.now).toISOString() })).toBe("approved");
  return { w, id, follow, digest };
}

function enforce(app: CatalogApp) {
  app.restricted = true;
  app.requireChangeReview = true;
}

it("removes native routes and refuses direct actions before listing, marking input, policy or holds", async () => {
  const w = await fixture({ approval: true });
  const client = createGatewayClient({
    url: origin + "/team/all", client: { name: "test", version: "1" },
    fetch: (url, init) => w.gateway.fetch(new Request(url, init)),
  });
  const auth = () => ({ signal: AbortSignal.timeout(5000), token: "fixture" });
  const request = (method: "tools/call" | "tools/list", params: Record<string, unknown>) =>
    client.request({ ...auth(), method, id: 3, params });
  const native = nativeMcpName("notes", "save.note")!;
  const list = async () => ((await request("tools/list", {})).result!.tools as { name: string }[]).map(t => t.name);
  expect(await list()).toContain(native);
  const before = await w.prepare();
  enforce(w.app);
  const discovery = w.live.discovery;
  for (const surface of ["", "/all"]) for (const spelling of [name, native]) {
    const refusal = await w.rpc({ ...base, name: spelling, ...payload, untrustedInput: label }, "admetos_call", {}, surface);
    expect(refusal.isError).toBe(true);
    expect(refusal.content[0]!.text).toContain("matching previewChange");
  }
  const direct = await request("tools/call", { name: native, arguments: { ...payload.arguments, [MCP_NATIVE_OPERATION_KEY]: key } });
  expect(JSON.stringify(direct)).toContain("matching previewChange");
  expect(w.live.discovery).toBe(discovery);
  expect(await list()).not.toContain(native);
  expect(w.live.discovery).toBeGreaterThan(discovery);
  const descriptor = (await w.rpc({ name }, "admetos_describe")).structuredContent;
  expect(descriptor).toMatchObject({ name, requiresChangeReview: true });
  expect(descriptor).not.toHaveProperty("nativeName");
  for (const includeSchemas of [true, false]) {
    const hits = (await client.search({ query: "save", ...auth(), includeSchemas })).hits;
    expect(hits).toMatchObject([{ name, requiresChangeReview: true }]);
    expect(hits[0]).not.toHaveProperty("nativeName");
  }
  expect((await w.rpc(before)).isError).toBe(true);
  expect(w.calls.length + w.approvals.opened.length + w.policy.requests.length).toBe(0);
  const hold = await w.rpc(await w.prepare());
  expect(hold.structuredContent?.status).toBe("pending_approval");
  expect(w.approvals.opened).toHaveLength(1);
});

it("retains status but stops an old direct approval, and admits a reviewed hold after the preview window", async () => {
  const w = await fixture({ approval: true });
  const pending = await w.rpc({ ...base, ...payload }, "admetos_call");
  const id = PendingApproval.parse(pending.structuredContent).approval!.id;
  expect(w.approvals.vote(id, { principal: { kind: "person", id: "usr_bob00002", role: "admin" },
    decision: "approve", at: new Date(w.live.now).toISOString() })).toBe("approved");
  enforce(w.app);
  const follow = (mode: "status" | "execute") => w.rpc({ id, mode }, "admetos_approval");
  expect((await follow("status")).structuredContent?.status).toBe("approved");
  expect((await follow("execute")).isError).toBe(true);
  expect(w.live.discovery).toBe(1);
  expect(w.policy.requests).toHaveLength(1);
  expect(w.calls).toHaveLength(0);
  const ok = await approved(true);
  ok.w.live.now += 300001;
  expect((await ok.follow()).content[0]?.text).toBe("Saved");
  expect(ok.w.calls).toHaveLength(1);
});

it("checks identity on status, then refreshes the definition and input source after approval before one delivery", async () => {
  const { w, follow, digest } = await approved();
  w.live.caller.org.membershipVersion = 5;
  for (const mode of ["execute", "status"] as const) expect((await follow(mode)).isError).toBe(true);
  w.live.caller = caller();
  w.live.now += 300001;
  expect((await follow("status")).structuredContent?.status).toBe("approved");
  expect(w.live.discovery).toBe(2);
  expect((await follow()).content[0]?.text).toBe("Saved");
  expect(w.live.discovery).toBe(3);
  expect(w.policy.requests).toHaveLength(2);
  expect(w.policy.requests[1]?.context.taint).toEqual({ ...label, since: new Date(w.live.now).toISOString() });
  expect(w.permits.at(-1)).toMatchObject({ purpose: "call", definition: digest });
  expect(w.calls[0]?.params).toMatchObject({ arguments: payload.arguments, _meta: {
    [MCP_DEFINITION_META]: digest, [IDEMPOTENCY_META]: key,
  } });
  await follow();
  expect(w.calls).toHaveLength(1);
});

it("never substitutes a cached provider input after approval, and closes a changed review", async () => {
  const { w, id, follow } = await approved();
  w.live.available = false;
  await follow();
  expect((await w.waitpoints.get(id))?.status).toBe("held");
  w.live.available = true;
  w.tool.inputSchema.properties.title.type = "integer";
  await follow();
  expect((await w.waitpoints.get(id))?.status).toBe("ended");
  expect(w.approvals.reports[0]?.outcome).toMatchObject({ outcome: "refused" });
  w.tool.inputSchema.properties.title.type = "string";
  await follow();
  expect(w.calls).toHaveLength(0);
  expect(w.policy.requests).toHaveLength(1);
});

it("fails closed if a stored hold loses its comparison or the same key was submitted while waiting", async () => {
  const { w, id, follow } = await approved();
  const held = w.waitpoints.calls.get(id)!;
  const reviewed = held.authority!.review!;
  delete held.authority!.review;
  expect((await follow()).isError).toBe(true);
  held.authority!.review = reviewed;
  w.operations.status = async () => "submitted";
  await follow();
  expect(w.calls.length).toBe(0);
  expect(w.policy.requests).toHaveLength(1);
  expect((await w.waitpoints.get(id))?.status).toBe("ended");
});

it("never reinterprets commitment mode or drops conditions on another route", async () => {
  const w = await fixture();
  const rejected = await w.preview({ commitment: await mcpChangeCommitment(payload) });
  expect((await w.rpc({ ...base, ...payload, ifChangeMatches: rejected.ifChangeMatches })).isError).toBe(true);
  const good = await w.prepare();
  for (const field of ["ifChangeMatches", "privateNonce", "previewChange", MCP_DEFINITION_META,
    "ifApprovalMatches", "ifHeldMatches", "requireApprovalCheck", "checkNonce"]) {
    const meta = { [field]: good.ifChangeMatches, [IDEMPOTENCY_META]: key };
    expect((await w.rpc({ ...base, ...payload }, "admetos_call", meta)).isError).toBe(true);
    expect((await w.rpc(payload.arguments, name, meta)).isError).toBe(true);
    expect((await w.rpc({ ...payload.arguments, [field]: "x" }, name, { [IDEMPOTENCY_META]: key })).isError).toBe(true);
  }
  expect(w.calls.length + w.policy.requests.length).toBe(0);
  for (const permit of w.permits) expect(permit).toMatchObject({ purpose: "list", onlyChange: "save.note" });
});

if (process.env.MCP_CHANGE_AUDIT === "1") it("exercises every assignment of sixteen facts across a reviewed change", async () => {
  const w = await fixture({ audit: true });
  const fields = { ...payload, untrustedInput: label, mandate: "mnd_" + "b".repeat(26) };
  const { ifChangeMatches } = await w.preview({ commitment: await mcpChangeCommitment(fields, nonce) });
  const time = w.live.now;
  let cursor = 0, statuses = 0, reserves = 0;
  const bit = (n: number) => !!(cursor & (1 << n));
  w.operations.status = async () => { statuses++; return bit(13) ? "absent" : "submitted"; };
  w.operations.reserve = async () => { reserves++; return bit(15) ? "start" : "conflict"; };
  w.operations.complete = async () => {};
  const original = caller();
  const tally: Record<string, number> = {};
  let decisions = "";
  for (; cursor < 65536; cursor++) {
    const { lookups, discovery } = w.live;
    const reads = statuses, writes = reserves, policies = w.policy.requests.length, calls = w.calls.length;
    w.live.now = bit(1) ? time : time + 300000;
    w.live.caller = { ...original,
      connection: bit(2) ? original.connection : undefined,
      org: { ...original.org, membershipVersion: bit(5) ? 4 : 5 },
      delegation: bit(6) ? original.delegation : [],
    };
    w.declared.effect = bit(3) ? "write" : "read";
    w.live.listed = bit(4);
    w.tool.inputSchema.properties.title.type = bit(7) ? "string" : "integer";
    w.live.decision = bit(14) ? "allow" : "deny";
    const result = await w.rpc({
      name, ifChangeMatches, ...(bit(0) ? {} : { unknown: true }),
      idempotencyKey: bit(8) ? key : "different",
      arguments: bit(9) ? payload.arguments : { title: "changed" },
      mandate: bit(10) ? fields.mandate : undefined,
      untrustedInput: bit(11) ? label : undefined,
      privateNonce: bit(12) ? nonce : "c1".repeat(32),
    });
    const decision = w.calls.length > calls ? "C" : reserves > writes ? "R" : w.policy.requests.length > policies ? "P"
      : statuses > reads ? "S" : w.live.discovery > discovery ? "L" : w.live.lookups > lookups ? "D" : "-";
    if ((cursor === 65535) !== !result.isError || (decision === "C") !== !result.isError) throw Error("Unexpected result at " + cursor);
    tally[decision] = (tally[decision] ?? 0) + 1;
    decisions += decision;
    w.requests.length = w.logs.length = w.permits.length = 0;
  }
  expect(tally).toEqual({ "-": 49152, D: 12288, L: 4088, S: 4, P: 2, R: 1, C: 1 });
  expect(w.calls).toHaveLength(1);
  console.log("MCP_CHANGE_ADMISSION " + JSON.stringify({ cases: cursor, tally, digest: await mcpDigest(decisions) }));
}, 180_000);

it("gives a typed host the exact held handle and receipt, including injected product keys", async () => {
  for (const surface of ["", "/all"]) {
    const w = await fixture({ native: true, approval: true });
    w.live.now = Date.now();
    const client = createGatewayClient({
      url: origin + "/team" + surface, client: { name: "review", version: "1" }, acceptCredentials: true,
      fetch: async (url, init) => w.gateway.fetch(new Request(url, init)),
    });
    const source = { signal: AbortSignal.timeout(8000), token: "test-subject" };
    const review = await client.reviewChange({ ...source, change: { ...base, ...payload } });
    expect(review.check.suppliesProductKey).toBe(true);
    const result = await client.submitChange({ ...source, review });
    expect(result).toMatchObject({ status: "pending_approval", approval: { id: w.approvals.opened[0]?.handle },
      receipt: "pdr_memory_1" });
    expect(result).not.toHaveProperty("approval.url");
    expect(w.calls).toHaveLength(0);
  }
});

it("refuses a mismatched opening without exposing a live approval handle or touching the product", async () => {
  const w = await fixture({ approval: true });
  const original = w.approvals.open;
  w.approvals.open = async (...args) => ({ ...await original(...args), argumentsHash: "sha256:" + "0".repeat(64) });
  const response = await w.rpc(await w.prepare());
  expect(response.isError).toBe(true);
  expect(JSON.stringify(response)).not.toContain("apr_");
  const handle = w.approvals.opened[0]!.handle;
  expect(await w.waitpoints.get(handle)).toMatchObject({ status: "ended", reason: "unavailable" });
  expect(w.calls).toHaveLength(0);
  expect(w.policy.requests).toHaveLength(1);
});

it("requires recorded votes for original obligations even if current policy would now allow", async () => {
  for (const defect of ["missing", "requester", "role", "changed", "deny", "workspace", "expiry", "time", "handle"]) {
    const { w, id, follow } = await approved();
    w.live.decision = "allow";
    const read = w.approvals.state;
    w.approvals.state = async (...args) => {
      const state = (await read(...args))!;
      const original = state.votes[0]!;
      switch (defect) {
        case "missing": state.votes = []; break;
        case "requester": original.principal.id = w.live.caller.sub; break;
        case "role": original.principal.role = "member"; break;
        case "changed": delete state.obligations[0]!.role; break;
        case "deny": state.votes.push({ ...original, decision: "deny", principal: { ...original.principal, id: "another" } }); break;
        case "workspace": state.orgId = "other"; break;
        case "expiry": state.expiresAt = new Date(w.live.now + 3600000).toISOString(); break;
        case "time": original.at = new Date(w.live.now - 3600000).toISOString(); break;
        case "handle": state.handle = "apr_" + "a".repeat(26); break;
      }
      return state;
    };
    for (const mode of ["status", "execute"] as const) {
      expect((await follow(mode)).structuredContent, defect).toMatchObject({ id, status: "mismatch" });
    }
    expect(w.live.discovery).toBe(2);
    expect(w.policy.requests).toHaveLength(1);
    expect(w.calls).toHaveLength(0);
  }
  const { w, follow } = await approved();
  w.live.decision = "allow";
  expect((await follow("status")).structuredContent?.approvals).toMatchObject({ given: 1, needed: [{ count: 1, credited: 1 }] });
  expect((await follow()).content[0]?.text).toBe("Saved");
  expect(w.calls).toHaveLength(1);
});

const two = { people: 2, admins: 1 };
const higher = { people: 3, admins: 2 };
const thresholds = () => ({ changes: { ...two }, irreversible: { ...higher } });

async function withMinimum(approval = false) {
  const w = await fixture({ approval });
  enforce(w.app);
  w.app.changeApproval = thresholds();
  async function hold() {
    const reply = await w.rpc(await w.prepare());
    const pending = PendingApproval.parse(reply.structuredContent);
    const id = pending.approval!.id;
    const follow = (mode: "execute" | "status" = "execute") => w.rpc({ id, mode }, "admetos_approval");
    function vote(voter: string, role: string, kind: "person" | "agent" = "person") {
      return w.approvals.vote(id, { principal: { kind, id: voter, role }, decision: "approve",
        at: new Date(w.live.now).toISOString() });
    }
    return { pending, id, follow, vote };
  }
  return { ...w, hold };
}

function agent(w: Awaited<ReturnType<typeof fixture>>) {
  const { org, scope } = w.live.caller;
  w.live.caller = { kind: "agent", sub: "agent:agt_bounded01", org: { ...org, role: "agent" }, scope, connection: { client: "cl_govern" } };
}

it("never asks to spend a mandate on a change that must wait for an Accounts approval", async () => {
  const w = await withMinimum();
  agent(w);
  const change = { ...payload, mandate: "mnd_" + "a".repeat(26) };
  const inline = await w.rpc({ ...base, previewChange: change }, "admetos_describe");
  expect(inline.isError).toBe(true);
  // An opaque commitment cannot expose the conflict until submission.
  const check = await w.preview({ commitment: await mcpChangeCommitment(change, nonce) });
  expect(check.requiresApproval).toEqual(two);
  const result = await w.rpc({ ...base, ...change, privateNonce: nonce, ifChangeMatches: check.ifChangeMatches });
  expect(result).toMatchObject({ isError: true, structuredContent: { error: { code: -32602 } } });
  expect(w.calls.length + w.policy.requests.length + w.approvals.opened.length).toBe(0);
  expect(w.permits.every(p => p.purpose === "list")).toBe(true);
});

it("rechecks approved work without asking for another mandate decision", async () => {
  let charged = 0;
  const w = await fixture({ approval: true, mandate: () => { charged++; return true; } });
  agent(w);
  const change = { ...payload, mandate: "mnd_" + "a".repeat(26) };
  const preview = await w.preview(change);
  const opening = await w.rpc({ ...base, ...change, ifChangeMatches: preview.ifChangeMatches });
  const id = PendingApproval.parse(opening.structuredContent).approval!.id;
  expect(w.policy.requests[0]?.context.mandate).toBe(change.mandate);
  expect(w.approvals.vote(id, { principal: { kind: "person", id: "usr_another01", role: "admin" },
    decision: "approve", at: new Date(w.live.now).toISOString() })).toBe("approved");
  await w.rpc({ id, mode: "execute" }, "admetos_approval");
  expect(w.policy.requests).toHaveLength(2);
  expect(w.policy.requests[1]?.context.approval).toBe(id);
  expect(w.policy.requests[1]?.context).not.toHaveProperty("mandate");
  expect(w.calls).toHaveLength(1);
  expect(charged).toBe(0);
});

it("requires fresh, non-cacheable evidence before a mandate lifts an irreversible change", async () => {
  for (const variant of ["ok", "omitted", "reusable", "blocked"] as const) {
    let charged = 0;
    const w = await fixture({ mandate: () => { charged++; return true; } });
    agent(w);
    w.declared.irreversible = true;
    if (variant === "blocked") w.live.decision = "deny";
    const decide = w.policy.decide;
    w.policy.decide = async (req, signal) => {
      const reply = await decide(req, signal);
      if (variant === "omitted") reply.reasons = [{ code: "policy.allowed" }];
      if (variant === "reusable") reply.maxAgeSeconds = 1;
      return reply;
    };
    const change = { ...payload, mandate: "mnd_" + "a".repeat(26) };
    const result = await w.rpc({ ...base, ...change, ifChangeMatches: (await w.preview(change)).ifChangeMatches });
    expect(w.policy.requests).toHaveLength(1);
    expect(w.policy.requests[0]?.principal.id).toBe("agt_bounded01");
    expect(charged).toBe(variant === "blocked" ? 0 : 1);
    expect(w.calls, variant).toHaveLength(variant === "ok" ? 1 : 0);
    if (variant !== "ok") expect(result.isError).toBe(true);
    expect(w.approvals.opened).toHaveLength(0);
  }
});

it("projects the minima on search, description and preview, including irreversible writes", async () => {
  const w = await withMinimum();
  const client = createGatewayClient({
    url: origin + "/team/all", client: { name: "test", version: "1" },
    fetch: (url, init) => w.gateway.fetch(new Request(url, init)),
  });
  for (const irreversible of [false, true]) {
    w.declared.irreversible = irreversible;
    const minimum = irreversible ? higher : two;
    const route = { requiresChangeReview: true, requiresApproval: minimum };
    expect((await w.rpc({ name }, "admetos_describe")).structuredContent).toMatchObject(route);
    expect((await client.search({ query: "save", token: "fixture", signal: AbortSignal.timeout(5000) })).hits).toMatchObject([route]);
    expect((await w.preview()).requiresApproval).toEqual(minimum);
  }
  expect(w.permits.every(p => p.purpose === "list" && !("approval" in p))).toBe(true);
  expect(w.approvals.opened).toHaveLength(0);
});

it("escalates a remote allow, credits independent people and hands only one minimal attestation to the issuer", async () => {
  const w = await withMinimum();
  const { pending, follow, vote } = await w.hold();
  expect(pending.reasons.at(-1)?.policy).toBe("admetos.mcp.changeApproval");
  expect(pending.obligations).toMatchObject([{ count: 2, approvers: ["person"] }, { count: 1, role: "admin" }]);
  expect(w.approvals.opened[0]?.obligations).toEqual(pending.obligations);
  expect(vote(w.live.caller.sub, "owner")).toBe("pending");
  expect(vote("client_reviewed", "admin")).toBe("pending");
  expect(vote("agent_other", "admin", "agent")).toBe("pending");
  expect(vote("usr_ordinary", "member")).toBe("pending");
  expect(vote("usr_ordinary", "member")).toBe("pending");
  const status = await follow();
  expect(status.structuredContent?.status).toBe("pending");
  expect(w.calls).toHaveLength(0);
  expect(vote("usr_elevated", "owner")).toBe("approved");
  const responses = await Promise.all(Array.from({ length: 8 }, () => follow()));
  expect(responses.some(r => r.content[0]?.text === "Saved")).toBe(true);
  expect(w.calls).toHaveLength(1);
  const sent = w.permits.filter(p => p.purpose === "call");
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ approval: { people: ["usr_elevated", "usr_ordinary"], admins: 1,
    expiresAt: Date.parse(pending.approval!.expiresAt) / 1000 } });
  const outward = JSON.stringify([w.calls, w.logs, status, pending, responses, w.requests]);
  for (const id of ["agent_other", "usr_ordinary", "usr_elevated"]) expect(outward).not.toContain(id);
});

it("keeps the organization's requirements, declines a fresh denial or a stricter check, and adds no change route", async () => {
  for (const variant of ["before", "after", "stricter", "same", "additional"] as const) {
    const w = await withMinimum(variant === "same" || variant === "additional");
    if (variant === "before") {
      w.live.decision = "deny";
      const reply = await w.rpc(await w.prepare());
      expect(reply?.structuredContent?.status).not.toBe("pending_approval");
      expect(w.approvals.opened).toHaveLength(0);
    } else {
      if (variant === "additional" || variant === "stricter") w.app.changeApproval!.changes = { people: 2, admins: 0 };
      const { vote, follow, pending } = await w.hold();
      expect(pending.obligations).toHaveLength(variant === "stricter" ? 1 : 2);
      expect(vote("usr_ordinary", "member")).toBe("pending");
      if (variant === "additional") expect(vote("usr_ordinary2", "member")).toBe("pending");
      expect(vote("usr_last", variant === "stricter" ? "member" : "admin")).toBe("approved");
      if (variant === "after") w.live.decision = "deny";
      if (variant === "stricter") w.live.decision = "require_approval";
      await follow();
    }
    const expected = variant === "same" || variant === "additional" ? 1 : 0;
    expect(w.permits.filter(p => p.purpose === "call")).toHaveLength(expected);
    expect(w.calls).toHaveLength(expected);
  }
});

it("invalidates a preview or hold on either a stronger or a weaker local rule", async () => {
  for (const transition of ["remove", "higher", "otherRisk"] as const) {
    for (const stage of ["preview", "hold"] as const) {
      const w = await withMinimum();
      const review = await w.prepare();
      const held = stage === "hold" ? await w.hold() : undefined;
      if (held) {
        held.vote("usr_member", "member");
        expect(held.vote("usr_admin", "admin")).toBe("approved");
      }
      if (transition === "remove") delete w.app.changeApproval;
      else if (transition === "higher") w.app.changeApproval!.changes = higher;
      else w.app.changeApproval!.irreversible = two;
      if (held) await held.follow();
      else expect((await w.rpc(review)).isError).toBe(true);
      expect(w.policy.requests).toHaveLength(held ? 1 : 0);
      expect(w.permits.some(p => p.purpose === "call")).toBe(false);
      expect(w.calls).toHaveLength(0);
    }
  }
});

/** Capture the host boundary only in this fixture. Secrets never leave
 * the host in ordinary return values or reach Govern or the application. */
async function guarded(surface = "", wrap?: (r: Response, args: Record<string, unknown>) => Promise<Response>) {
  const w = await withMinimum();
  w.live.now = Date.now();
  const sent: Record<string, unknown>[] = [];
  const client = createGatewayClient({
    url: origin + "/team" + surface, client: { name: "guarded", version: "1" }, acceptCredentials: true,
    fetch: async (url, init) => {
      const req = new Request(url, init);
      const body = await req.clone().json() as { params: { arguments: Record<string, unknown> } };
      const args = body.params.arguments;
      sent.push(args);
      const response = await w.gateway.fetch(req);
      return wrap ? wrap(response, args) : response;
    },
  });
  const source = { signal: AbortSignal.timeout(8000), token: "subject-token" };
  const review = await client.reviewChange({ ...source, change: { ...base, ...payload }, requireApprovalCheck: true });
  expect(review.check.requiresApprovalCheck).toBe(true);
  const pending = await client.submitChange({ ...source, review });
  if (pending.status !== "pending_approval" || !pending.requiresApprovalCheck) throw Error(JSON.stringify(pending));
  const { id } = pending.approval;
  const inspect = () => client.inspectApproval({ ...source, pending });
  const vote = (voter: string, role = "member") => w.approvals.vote(id, {
    principal: { kind: "person", id: voter, role }, decision: "approve", at: new Date(w.live.now).toISOString(),
  });
  const approve = () => { vote("usr_staff"); vote("usr_chief", "admin"); };
  const follow = (args: object) => w.rpc({ id, ...args }, "admetos_approval");
  return { ...w, source, client, pending, review, sent, id, inspect, approve, vote, follow };
}

it("ties a private hold to its latest inspection, refreshes policy and returns a product reply once", async () => {
  for (const surface of ["", "/all"]) {
    const w = await guarded(surface);
    const { review, pending, source, client, sent, id } = w;
    const waiting = await w.inspect();
    expect(waiting).toMatchObject({ status: "pending", id, tool: name, canResume: false,
      approvals: { given: 0, needed: [{ count: 2, credited: 0 }, { count: 1, credited: 0 }] } });
    await expect(client.resumeChange({ ...source, inspection: waiting })).rejects.toThrow();
    w.vote("usr_chief", "admin");
    expect(await w.inspect()).toMatchObject({ status: "pending", approvals: { given: 1 } });
    w.vote("usr_staff");
    const earlier = await w.inspect();
    expect(earlier).toMatchObject({ status: "approved", canResume: true });
    for (const args of [{ mode: "execute" }, { mode: "execute", ...sent[2], ifApprovalMatches: "bad" }]) {
      expect((await w.follow(args)).isError).toBe(true);
    }
    expect((await w.follow({ mode: "status" })).structuredContent).toMatchObject({
      status: "approved", requiresApprovalCheck: true,
    });
    const inspection = await w.inspect();
    expect(inspection).toMatchObject({ status: "approved", canResume: true, id, tool: name,
      approvals: { given: 2, needed: [{ count: 2, credited: 2 }, { count: 1, credited: 1 }] } });
    expect(Object.isFrozen(inspection)).toBe(true);
    const before = sent.length;
    for (const unusable of [earlier, structuredClone(inspection), { ...inspection }]) {
      await expect(client.resumeChange({ ...source, inspection: unusable })).rejects.toThrow();
    }
    await expect(client.inspectApproval({ ...source, pending: structuredClone(pending) })).rejects.toThrow();
    expect(sent.length).toBe(before);
    expect(w.calls).toHaveLength(0);
    const [delivered, race] = await Promise.allSettled([0, 1].map(() => client.resumeChange({ ...source, inspection })));
    expect(race?.status).toBe("rejected");
    expect(delivered).toMatchObject({ status: "fulfilled", value: { status: "returned", receipt: expect.any(String),
      result: { content: [{ type: "text", text: "Saved" }] } } });
    expect(sent.length).toBe(before + 1);
    const resume = sent.at(-1)!;
    expect(resume).toMatchObject({ mode: "resume", ifApprovalMatches: expect.stringMatching(/^a1\./),
      ifHeldMatches: expect.stringMatching(/^h1\./), checkNonce: sent.at(-2)!.checkNonce });
    for (const args of [resume, { mode: "execute" }]) {
      const replay = await w.follow(args);
      expect(replay.isError).toBe(true);
      expect(JSON.stringify(replay)).not.toContain("Saved");
    }
    const done = await w.inspect();
    expect(done).toEqual({ id, tool: name, status: "executed", expiresAt: pending.approval.expiresAt, canResume: false });
    expect(w.calls).toHaveLength(1);
    const held = await w.waitpoints.get(id);
    expect(held?.result).toBeUndefined();
    expect(held).toMatchObject({ status: "ran", resultKept: false, resultHash: expect.any(String) });
    for (const value of [sent[1]!.privateNonce, resume.ifApprovalMatches, resume.ifHeldMatches,
      resume.checkNonce, held!.authority!.review!.approval!.binding, held!.authority!.review!.approval!.salt]) {
      expect(typeof value).toBe("string");
      expect(JSON.stringify([w.logs, w.requests, w.approvals.opened, w.permits, review, inspection,
        waiting, done, pending, delivered])).not.toContain(value);
    }
    expect(JSON.stringify([done, inspection, pending, waiting])).not.toMatch(/usr_chief|usr_staff|Private title|argumentsHash|traceId/);
  }
});

it("requires the same ballot history, expiry, decision time and private conditions on resume", async () => {
  for (const change of ["reordered", "voter", "time", "decision", "extra", "late", "last", "policy", "expiry-during-policy"] as const) {
    const w = await guarded();
    w.approve();
    const inspection = await w.inspect();
    expect(inspection.status).toBe("approved");
    const original = w.approvals.state;
    w.approvals.state = async (...args) => {
      const state = structuredClone((await original(...args))!);
      const later = new Date(w.live.now + 1).toISOString();
      switch (change) {
        case "reordered": state.votes.reverse(); state.obligations.reverse(); break;
        case "voter": state.votes[0]!.principal.id = "usr_other"; break;
        case "time": state.votes[1]!.at = later; break;
        case "decision": state.decidedAt = later; break;
        case "extra": state.votes.push({ ...state.votes[0]!, principal: { kind: "person", id: "usr_other", role: "admin" } }); break;
      }
      return state;
    };
    if (change === "late") w.live.now += 60_000;
    if (change === "last") w.live.now += 59_999;
    if (change === "policy") w.live.decision = "deny";
    if (change === "expiry-during-policy") {
      const decide = w.policy.decide;
      w.policy.decide = async (...args) => { w.live.now += 60_000; return decide(...args); };
    }
    const delivered = await w.client.resumeChange({ ...w.source, inspection });
    const ok = change === "reordered" || change === "last";
    expect(delivered.status, change).toBe(ok ? "returned" : "unconfirmed");
    expect(w.calls, change).toHaveLength(ok ? 1 : 0);
    expect(w.permits.filter(p => p.purpose === "call")).toHaveLength(ok ? 1 : 0);
    await expect(w.client.resumeChange({ ...w.source, inspection })).rejects.toThrow();
    if (!ok) expect((await w.inspect()).canResume).toBe(false);
  }
});

it("declines mixed modes and proofs without consuming another hold, and lets only one replica deliver", async () => {
  const w = await guarded("", async (res, args) => {
    if (args.mode !== "inspect") return res;
    const copy = await res.clone().json() as { result: Reply };
    captured = { ...args, mode: "resume", ifApprovalMatches: copy.result.structuredContent!.ifApprovalMatches };
    return res;
  });
  let captured: Record<string, unknown> = {};
  w.approve();
  const inspection = await w.inspect();
  expect(inspection.canResume).toBe(true);
  const request = captured;
  const check = w.sent.at(-1)!;
  const before = w.live.discovery;
  for (const args of [
    { ...check, mode: "resume" }, { ...check, mode: "execute" }, { ...check, mode: undefined },
    { ...request, mode: "status" }, { ...request, mode: "inspect" },
    { ...request, checkNonce: crypto.randomUUID() }, { ...request, checkNonce: 3 },
    { ...request, ifHeldMatches: "h1." + "0".repeat(64) }, { ...request, ifApprovalMatches: "a1.1893456000000." + "0".repeat(64) },
    { ...request, privateNonce: nonce }, { ...request, arguments: payload.arguments },
    { ...request, ifApprovalMatches: undefined }, { ...request, ifHeldMatches: undefined },
  ]) expect((await w.follow(args)).isError).toBe(true);
  const second = await w.hold();
  expect((await w.follow({ ...request, id: second.id })).isError).toBe(true);
  expect((await second.follow("status")).structuredContent?.status).toBe("pending");
  for (const key of [IDEMPOTENCY_META, MANDATE_META, ACCEPT_CREDENTIAL_META, "checkNonce", "ifReadMatches"]) {
    expect((await w.rpc(request, "admetos_approval", { [key]: true })).isError).toBe(true);
  }
  expect(w.live.discovery).toBe(before + 2); // second preview and submission only
  const original = w.live.caller;
  w.live.caller = { ...original, connection: { ...original.connection!, keyId: "key_second" } };
  expect((await w.follow(request)).isError).toBe(true);
  w.live.caller = original;
  expect(w.calls).toHaveLength(0);
  const competitors = await Promise.all(Array.from({ length: 12 }, () => w.follow(request)));
  expect(competitors.filter(reply => !reply.isError)).toHaveLength(1);
  expect(competitors.filter(reply => JSON.stringify(reply).includes("Saved"))).toHaveLength(1);
  expect((await w.client.resumeChange({ ...w.source, inspection })).status).toBe("unconfirmed");
  expect(w.calls).toHaveLength(1);
  expect(w.approvals.reports).toHaveLength(1);
});

it("spends a check locally across cancellation, lost replies, token drift, newer checks and disposal", async () => {
  for (const fault of ["inspect", "lost", "token", "cancel", "discard", "superseded"] as const) {
    let first: Response | undefined;
    const w = await guarded("", async (r, args) => {
      if (fault === "lost" && args.mode === "resume") throw Error("Ambiguous delivery");
      if (fault === "inspect" && args.mode === "inspect") {
        if (first) return first;
        first = r.clone();
      }
      return r;
    });
    const { client, pending, source } = w;
    w.approve();
    const inspection = await w.inspect();
    const before = w.sent.length;
    if (fault === "inspect") expect(await w.inspect()).toEqual({ status: "unconfirmed", canResume: false, reason: "reply" });
    if (fault === "discard") client.discardApproval(pending);
    if (fault === "superseded") await expect(client.inspectApproval({ ...source, pending, token: "different" })).rejects.toThrow();
    const attempt = client.resumeChange({ ...source, inspection, ...(fault === "token" && { token: "different" }),
      ...(fault === "cancel" && { signal: AbortSignal.abort() }) });
    if (fault === "lost") expect(await attempt).toMatchObject({ status: "unconfirmed", reason: "transport" });
    else await expect(attempt).rejects.toThrow();
    await expect(client.resumeChange({ ...source, inspection })).rejects.toThrow();
    expect(w.sent).toHaveLength(before + Number(fault === "lost" || fault === "inspect"));
    if (fault === "lost") expect(await w.inspect()).toMatchObject({ status: "executed", canResume: false });
    if (fault === "discard") await expect(w.inspect()).rejects.toThrow();
    if (fault === "token" || fault === "cancel") expect(await w.inspect()).toMatchObject({ status: "approved", canResume: false });
    expect(w.calls).toHaveLength(fault === "lost" ? 1 : 0);
  }
});

it("binds the optional approval check at preview and never adds or removes it silently", async () => {
  const w = await withMinimum();
  const commitment = await mcpChangeCommitment(payload, nonce);
  const plain = await w.preview({ commitment });
  const guarded = await w.preview({ commitment, requireApprovalCheck: true });
  expect(plain).not.toHaveProperty("requiresApprovalCheck");
  expect(guarded.requiresApprovalCheck).toBe(true);
  expect(guarded.intentId).toBe(plain.intentId);
  expect(guarded.ifChangeMatches).not.toBe(plain.ifChangeMatches);
  const request = { ...base, ...payload, privateNonce: nonce };
  for (const previewChange of [{ commitment, requireApprovalCheck: false }, { ...payload, requireApprovalCheck: true }]) {
    expect((await w.rpc({ ...base, previewChange }, "admetos_describe")).isError).toBe(true);
  }
  for (const bad of [
    { ...request, ifChangeMatches: guarded.ifChangeMatches },
    { ...request, ifChangeMatches: plain.ifChangeMatches, requireApprovalCheck: true },
    { ...base, ...payload, ifChangeMatches: guarded.ifChangeMatches, requireApprovalCheck: true },
    { ...request, ifChangeMatches: plain.ifChangeMatches, requireApprovalCheck: false },
  ]) expect((await w.rpc(bad)).isError).toBe(true);
  expect(w.approvals.opened).toHaveLength(0);
  expect(w.policy.requests).toHaveLength(0);
  expect(w.calls).toHaveLength(0);
});

it("distinguishes pending, unconfirmed, interrupted and terminal holds without exposing retained results", async () => {
  for (const fault of ["denied", "interrupted", "expired", "unavailable", "missing", "previous"] as const) {
    const w = await guarded();
    if (fault === "interrupted") {
      await w.waitpoints.claim(w.id, w.live.now);
      expect((await w.inspect()).status).toBe("running");
      w.live.now += 5 * 60_000;
    }
    if (fault === "expired") w.live.now = Date.parse(w.pending.approval.expiresAt);
    if (fault === "unavailable") w.approvals.state = async () => { throw Error("Unavailable"); };
    if (fault === "missing") w.approvals.state = async () => null;
    if (fault === "denied") w.approvals.vote(w.id, { decision: "deny", at: new Date(w.live.now).toISOString(),
      principal: { id: "usr_staff", kind: "person", role: "member" } });
    if (fault === "previous") {
      const held = w.waitpoints.calls.get(w.id)!;
      delete held.authority!.review!.approval;
    }
    const inspection = await w.inspect();
    expect(inspection.status, fault).toBe(fault === "missing" ? "unknown" :
      fault === "unavailable" || fault === "previous" ? "unconfirmed" : fault);
    expect(inspection.canResume).toBe(false);
    expect(inspection).not.toHaveProperty("approvals");
    await expect(w.client.resumeChange({ ...w.source, inspection })).rejects.toThrow();
    expect(w.calls).toHaveLength(0);
  }
});

const limitedPayload = { arguments: { title: "internal" } };
const limitedFields = [{ argument: "title", type: "enum" }];
function limit(w: Awaited<ReturnType<typeof fixture>>, allow = ["internal"]) {
  enforce(w.app);
  w.declared.facts = [{ name: "tier", argument: "title", type: "enum", values: ["confidential", "internal", "open"] }];
  w.app.inputLimits = [{ tool: w.declared.name, type: "enum", name: "tier", allow }];
}

it("exposes field names alone, keys caches by restrictions and requires the exact reviewed grant", async () => {
  const w = await fixture();
  const client = createGatewayClient({
    url: origin + "/team/all", client: { name: "test", version: "1" },
    fetch: (url, init) => w.gateway.fetch(new Request(url, init)),
  });
  const search = async (includeSchemas: boolean) =>
    (await client.search({ query: "save", token: "fixture", signal: AbortSignal.timeout(5000), includeSchemas })).hits;
  expect((await search(true))[0]).not.toHaveProperty("restrictedInputs");
  limit(w, ["confidential", "internal"]);
  const before = await w.preview(limitedPayload);
  const descriptor = (await w.rpc({ name }, "admetos_describe")).structuredContent;
  for (const result of [before, descriptor, (await search(true))[0], (await search(false))[0]]) {
    expect(result).toMatchObject({ name, restrictedInputs: limitedFields });
    expect(JSON.stringify(result)).not.toContain("confidential");
  }
  expect((await w.rpc({ ...base, ...limitedPayload }, "admetos_call")).isError).toBe(true);
  limit(w, ["internal"]);
  expect((await w.rpc({ ...base, ...limitedPayload, ifChangeMatches: before.ifChangeMatches })).isError).toBe(true);
  expect(w.calls.length + w.approvals.opened.length + w.policy.requests.length).toBe(0);
  const check = await w.preview(limitedPayload);
  const result = await w.rpc({ ...base, ...limitedPayload, ifChangeMatches: check.ifChangeMatches });
  expect(result.content[0]?.text).toBe("Saved");
  expect(w.calls).toHaveLength(1);
  expect(w.permits.filter(p => p.purpose === "call")).toMatchObject([
    { inputs: { fields: ["title"], digest: expect.stringMatching(/^sha256:/) }, selection: [0] },
  ]);
  expect(JSON.stringify([w.logs, w.permits])).not.toMatch(/confidential|internal/);
});

it("denies missing, mistyped and out-of-list fields before operations, policy, listing or change exchange", async () => {
  const w = await fixture();
  limit(w);
  for (const fields of [{}, { title: "open" }, { title: ["internal"] }, { title: "INTERNAL" }, { title: null }]) {
    const change = { arguments: fields };
    const start = w.live.discovery;
    expect((await w.rpc({ ...base, previewChange: change }, "admetos_describe")).isError).toBe(true);
    expect(w.live.discovery).toBe(start);
    const preview = await w.preview({ commitment: await mcpChangeCommitment(change, nonce) });
    expect(preview.restrictedInputs).toEqual(limitedFields);
    const listings = w.live.discovery;
    const result = await w.rpc({ ...base, ...change, privateNonce: nonce, ifChangeMatches: preview.ifChangeMatches });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("restricts change inputs");
    expect(result.content[0]!.text).not.toContain("internal");
    expect(w.live.discovery).toBe(listings);
  }
  expect(w.calls.length + w.policy.requests.length + w.approvals.opened.length).toBe(0);
  expect(w.permits.every(p => p.purpose === "list")).toBe(true);
  const after = await w.preview(limitedPayload);
  expect((await w.rpc({ ...base, ...limitedPayload, ifChangeMatches: after.ifChangeMatches })).isError).not.toBe(true);
  expect(w.calls).toHaveLength(1);
});

it("combines the live approval witness and input selection, refusing an edited limit even when the value still fits", async () => {
  for (const edit of ["deny", "remove", "tighten", "none"]) {
    const w = await withMinimum();
    limit(w, ["confidential", "internal"]);
    const preview = await w.preview(limitedPayload);
    const reply = await w.rpc({ ...base, ...limitedPayload, ifChangeMatches: preview.ifChangeMatches });
    const id = PendingApproval.parse(reply.structuredContent).approval!.id;
    for (const [i, role] of ["member", "admin"].entries()) {
      w.approvals.vote(id, { principal: { kind: "person", id: "usr_other00" + i, role }, decision: "approve",
        at: new Date(w.live.now).toISOString() });
    }
    if (edit === "deny") limit(w, ["confidential"]);
    if (edit === "remove") delete w.app.inputLimits;
    if (edit === "tighten") limit(w);
    const follow = () => w.rpc({ id, mode: "execute" }, "admetos_approval");
    await Promise.all([follow(), follow()]);
    const issued = w.permits.filter(p => p.purpose === "call");
    if (edit === "none") {
      expect(w.calls).toHaveLength(1);
      expect(issued).toMatchObject([{ inputs: { fields: ["title"] }, selection: [1], approval: { admins: 1 } }]);
      expect(JSON.stringify(w.requests)).not.toContain("confidential");
    } else {
      expect(w.calls, edit).toHaveLength(0);
      expect(issued, edit).toHaveLength(0);
    }
  }
});
