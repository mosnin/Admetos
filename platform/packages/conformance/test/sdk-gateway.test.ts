import { describe, expect, expectTypeOf, it } from "vitest";
import {
  ETAG_META, MCP_APPROVAL_META, IDEMPOTENCY_META, INDETERMINATE_META, JOURNAL_META, MANDATE_META, MCP_TOOL_ERROR_META, MCP_QUALIFIED_META, PENDING_APPROVAL_META,
  UNTRUSTED_INPUT_META, UNTRUSTED_OUTPUT_META, argumentsHash,
} from "@admetos/contracts";
import { connectGateway, type GatewayOptions, type RequestMetric } from "@admetos/sdk/gateway";
import { app, urn } from "./sdk-fixture.js";

const id = "apr_" + "a".repeat(26), journal = "jrn_" + "b".repeat(26), mandate = "mnd_" + "c".repeat(26);
const traceId = "1".repeat(32);
const expiresAt = "2030-01-01T00:00:00.000Z";
const label = { app: "demo", tool: "read", since: "2026-08-01T00:00:00.000Z" };
const content = [{ type: "text", text: "ok" }];
const change = { urn, title: "Hello", version: 0 };
const body = { content, structuredContent: { title: "Hello" } };
type Args = { id: number; params: Record<string, unknown>; method: string };
const reply = (msg: Args, result: unknown) => Response.json({ jsonrpc: "2.0", id: msg.id, result });

async function open(
  respond: (msg: Args, req: Request) => Response | Promise<Response>,
  opts: Partial<GatewayOptions> = {},
  experimental: Record<string, unknown> = {},
) {
  const seen: Request[] = [];
  const gateway = await connectGateway({
    slug: "acme", token: "gateway-key", baseUrl: "https://gateway.example/proxy/", ...opts,
    fetch: async (url, init) => {
      const req = new Request(url, init);
      seen.push(req);
      const msg = req.body ? await req.json() as Args : { method: "GET", id: 0, params: {} };
      if (msg.method === "initialize") return reply(msg, { protocolVersion: "2025-06-18", capabilities: { tools: {}, experimental } });
      if (msg.method === "notifications/initialized") return new Response(null, { status: 202 });
      return respond(msg, req);
    },
  });
  return { gateway, seen };
}

describe("typed gateway", () => {
  it("negotiates once, takes fresh credentials, carries traces and labels and validates both directions", async () => {
    let n = 0;
    const metrics: RequestMetric[] = [];
    const { gateway, seen } = await open((msg, req) => {
      expect(req.url).toBe("https://gateway.example/proxy/acme");
      expect(req.headers.get("authorization")).toBe("Bearer k" + n);
      expect(req.headers.get("mcp-protocol-version")).toBe("2025-06-18");
      expect(req.headers.get("traceparent")?.split("-")[1]).toBe(traceId);
      expect(req.credentials).toBe("omit");
      expect(req.redirect).toBe("manual");
      if (msg.params.name === "demo_read") {
        expect(msg.params).toEqual({ name: "demo_read", arguments: { urn } });
        return reply(msg, { ...body, _meta: { [ETAG_META]: '"v2"', [UNTRUSTED_OUTPUT_META]: label } });
      }
      expect(msg.params).toEqual({ name: "demo_write", arguments: change, _meta: {
        [IDEMPOTENCY_META]: "op-1", [MANDATE_META]: mandate, [UNTRUSTED_INPUT_META]: label,
      } });
      return reply(msg, { content, structuredContent: { version: 1 }, _meta: { [JOURNAL_META]: journal } });
    }, {
      token: () => "k" + ++n,
      onRequest: (metric) => { metrics.push(metric); throw new Error("telemetry failure"); },
    });
    const traceparent = "00-" + traceId + "-1111111111111111-01";
    const read = await gateway.call(app, "read", { urn }, { traceparent });
    expect(read).toMatchObject({ kind: "result", etag: '"v2"', value: { title: "Hello" }, untrusted: label });
    if (read.kind !== "result") throw new Error("not read");
    expectTypeOf(read.value.title).toEqualTypeOf<string>();
    const result = await gateway.call(app, "write", change, { traceparent, untrusted: read.untrusted, mandate, idempotencyKey: "op-1" });
    expect(result).toMatchObject({ kind: "result", value: { version: 1 }, journal });
    expect(seen.length).toBe(4);
    expect(n).toBe(4);
    expect(metrics.map((m) => m.operation)).toEqual(["initialize", "initialized", "call", "call"]);
    expect(JSON.stringify(metrics)).not.toMatch(/Hello|urn:admetos|gateway-key|op-1/);
    if (false) {
      // @ts-expect-error mutation requires a key
      await gateway.call(app, "write", change);
      // @ts-expect-error unknown tool
      await gateway.call(app, "wrong", { urn });
      // @ts-expect-error the read contract only has a string URN
      await gateway.call(app, "read", { urn: 1 });
    }
  });

  it("refuses malformed and lossy arguments before transmission", async () => {
    const { gateway, seen } = await open(() => { throw new Error(); });
    for (const bad of [undefined, NaN, Infinity, () => 0, new Date(), 1n, Array(5)]) {
      await expect(gateway.invoke("demo_read", { bad })).rejects.toMatchObject({ code: "invalid_argument", sent: false });
    }
    await expect(gateway.call(app, "write", change, { idempotencyKey: "bad key" })).rejects.toThrow();
    await expect(gateway.call(app, "change", { ...change, requestId: "a" }, { idempotencyKey: "b" })).rejects.toThrow();
    await expect(gateway.invoke("demo_read", { blob: "x".repeat(262144) })).rejects.toMatchObject({ code: "payload_too_large", sent: false });
    await expect(gateway.invoke("admetos_approval", { id })).rejects.toThrow();
    await expect(gateway.approval("../redirect")).rejects.toThrow();
    await expect(gateway.list({ signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "aborted", sent: false });
    expect(seen).toHaveLength(2);
    for (const baseUrl of ["http://gateway.example", "https://name:pw@gateway.example", "https://gateway.example?dest=/"]) {
      await expect(connectGateway({ baseUrl, token: "k", slug: "acme" })).rejects.toThrow();
    }
  });

  it("uses an argument key for generic clients and retains labelled failures", async () => {
    const { gateway } = await open((msg) => {
      expect(msg.params._meta).toEqual({ [IDEMPOTENCY_META]: "turn-1" });
      return Response.json({ jsonrpc: "2.0", id: msg.id, error: {
        code: -32603, message: "secret", data: { _meta: { [UNTRUSTED_OUTPUT_META]: label } },
      } });
    });
    const result = await gateway.call(app, "change", { ...change, requestId: "turn-1" });
    expect(result).toEqual({ kind: "tool_error", rpcCode: -32603, content: [], untrusted: label });
  });

  it.each([false, true])("distinguishes holds, explicit resume and uncertain action (error metadata %s)", async metadata => {
    const failure = (detail: object, marker: string) => ({
      isError: true, content,
      ...(metadata ? { _meta: { [marker]: true, [MCP_TOOL_ERROR_META]: detail } }
        : { _meta: { [marker]: true }, structuredContent: detail }),
    });
    const argumentsDigest = await argumentsHash(change);
    const fields = { tool: "demo_remove", argumentsHash: argumentsDigest, traceId };
    const reason = "floor.irreversible_two_agents";
    const pending = {
      ...fields, status: "pending_approval", reasons: [{ code: reason }],
      obligations: [{ type: "approval", reason, count: 2, approvers: ["agent", "person"], distinctRoles: true,
        excludeRequester: true, argumentsHash: argumentsDigest }],
      receipt: { id: "r", at: expiresAt }, approval: { id, expiresAt, url: "https://elsewhere.example/" },
    };
    let reads = 0;
    const { gateway, seen } = await open((msg, req) => {
      if (msg.method === "GET") {
        expect(req.url).toBe("https://gateway.example/proxy/acme/approvals/" + id + "/status");
        if (++reads === 1) return new Response(null, { status: 429, headers: { "retry-after": "0" } });
        if (reads === 3) return Response.json({ title: "unlabelled result" });
        return Response.json({ observationVersion: 1, ...fields, status: "approved", id, expiresAt,
          approvals: { given: 2, needed: [{ count: 2, approvers: ["agent", "person"] }] } });
      }
      if (msg.params.name === "admetos_approval") {
        expect(msg.params.arguments).toEqual({ id });
        return reply(msg, failure({ ...fields, status: "indeterminate", effect: "destructive" }, INDETERMINATE_META));
      }
      return reply(msg, failure(pending, PENDING_APPROVAL_META));
    }, { mode: "all" });
    const held = await gateway.call(app, "remove", change, { idempotencyKey: "one" });
    expect(held).toMatchObject({ kind: "pending_approval", pending });
    expect((await gateway.approval(id))).toMatchObject({ kind: "approval", state: { id, status: "approved" } });
    expect(seen.filter((req) => req.method === "POST")).toHaveLength(3);
    expect(await gateway.resume(id)).toMatchObject({ kind: "indeterminate", reason: "gateway", call: fields });
    expect(await gateway.approval(id)).toEqual({ kind: "result_withheld" });
    expect(seen.every((req) => new URL(req.url).host === "gateway.example")).toBe(true);
    const undo = async (marker?: string) => {
      const { gateway } = await open(msg => {
        const result = failure(pending, PENDING_APPROVAL_META);
        return reply(msg, { ...result, _meta: { ...result._meta, [JOURNAL_META]: marker } });
      });
      return gateway.invoke("admetos_undo", { call: journal });
    };
    expect(await undo(journal)).toMatchObject({ kind: "pending_approval", pending });
    expect((await undo()).kind).toBe("indeterminate");
    expect((await undo("jrn_" + "z".repeat(26))).kind).toBe("indeterminate");
    pending.argumentsHash = await argumentsHash({});
    expect((await gateway.call(app, "remove", change, { idempotencyKey: "two" })).kind).toBe("indeterminate");
  });

  it("reads only the status projection and withholds arbitrary or unversioned app answers", async () => {
    const fields = { observationVersion: 1, tool: "demo_notes.edit", argumentsHash: await argumentsHash(change), traceId, id, expiresAt };
    const approvals = { given: 1, needed: [{ count: 1, approvers: ["person"], role: "admin" }] };
    const approved = { ...fields, status: "approved", approvals };
    const answers = [
      { ...approved, observationVersion: undefined }, { ...approved, observationVersion: 2 },
      { ...approved, note: "private text" }, { ...approved, approvals: { ...approvals, identities: ["person"] } },
      { ...approved, approvals: { given: 1, needed: [{ ...approvals.needed[0], role: "product" }] } },
      { ...approved, tool: "admetos_approval" }, { ...approved, status: "executed" },
      { ...approved, result: change }, { ...fields, status: "committed" },
    ];
    let value: unknown;
    const { gateway, seen } = await open(() => Response.json(value));
    for (value of answers) expect(await gateway.approval(id)).toEqual({ kind: "result_withheld" });
    value = { ...approved, id: "apr_" + "b".repeat(26) };
    await expect(gateway.approval(id)).rejects.toMatchObject({ code: "invalid_response" });
    for (const status of ["running", "interrupted", "expired", "denied", "unavailable"]) {
      value = { ...fields, status };
      expect(await gateway.approval(id)).toMatchObject({ kind: "approval", state: { status, id } });
    }
    expect(seen.slice(2).every(r => r.method === "GET" && r.url.endsWith("/approvals/" + id + "/status"))).toBe(true);
  });

  it("never downgrades a status read or attempts to resume when an older gateway lacks the route", async () => {
    const { gateway, seen } = await open(() => Response.json({ error: "not_found" }, { status: 404 }));
    await expect(gateway.approval(id)).rejects.toMatchObject({ status: 404, code: "not_found" });
    expect(seen.slice(2).map(r => [r.method, r.url])).toEqual([
      ["GET", "https://gateway.example/proxy/acme/approvals/" + id + "/status"],
    ]);
  });

  it("accepts a status during resume only with the gateway marker and the same handle", async () => {
    const status = { tool: "demo_remove", status: "denied", traceId, expiresAt, id, argumentsHash: await argumentsHash(change) };
    let answer: object;
    const { gateway, seen } = await open(msg => reply(msg, answer));
    const meta = { [MCP_APPROVAL_META]: 1 };
    answer = { content, _meta: meta, isError: true, structuredContent: status };
    expect(await gateway.resume(id)).toEqual({ kind: "approval", state: status });
    for (const value of [
      { structuredContent: status },
      { structuredContent: status, _meta: { [MCP_APPROVAL_META]: 2 } },
      { structuredContent: status, _meta: { ...meta, [UNTRUSTED_OUTPUT_META]: label } },
      { structuredContent: { ...status, id: "apr_" + "b".repeat(26) }, _meta: meta },
      { structuredContent: status, _meta: { ...meta, [PENDING_APPROVAL_META]: true }, isError: true },
    ]) {
      answer = { content, ...value };
      expect(await gateway.resume(id)).toMatchObject({ kind: "indeterminate", reason: "invalid_response" });
    }
    answer = { content, structuredContent: status, _meta: { [UNTRUSTED_OUTPUT_META]: label } };
    expect(await gateway.resume(id)).toMatchObject({ kind: "result", value: status, untrusted: label });
    expect(seen.slice(2).map(r => r.method)).toEqual(Array(7).fill("POST"));
  });

  it("checks the exact qualified call, including an uncertain result and a response for the wrong target", async () => {
    const name = "demo_notes.remove";
    const hash = await argumentsHash(change);
    const reason = "floor.irreversible_two_agents";
    const wrapper = { name, arguments: change };
    const pending = {
      status: "pending_approval", tool: name, argumentsHash: hash, traceId,
      reasons: [{ code: reason }], receipt: { id: "r", at: expiresAt }, approval: { id, expiresAt, url: "https://example.test/" },
      obligations: [{ type: "approval", reason, count: 2, approvers: ["agent", "person"], distinctRoles: true,
        excludeRequester: true, argumentsHash: hash }],
    };
    const uncertain = { status: "indeterminate", effect: "destructive", argumentsHash: hash, tool: name, traceId };
    const cases = [
      pending, { ...pending, tool: "demo_other" },
      { ...pending, tool: "admetos_call", argumentsHash: await argumentsHash(wrapper) },
      { ...pending, argumentsHash: await argumentsHash({}) },
      { ...pending, obligations: [{ ...pending.obligations[0], argumentsHash: await argumentsHash({}) }] },
      uncertain, { ...uncertain, tool: "demo_other" }, { ...uncertain, argumentsHash: await argumentsHash({}) },
    ];
    const requests: unknown[] = [];
    const { gateway } = await open(msg => {
      requests.push(msg.params);
      const detail = cases.shift()!;
      const marker = detail.status === "pending_approval" ? PENDING_APPROVAL_META : INDETERMINATE_META;
      return reply(msg, { content, isError: true, _meta: { [marker]: true, [MCP_TOOL_ERROR_META]: detail } });
    });
    const first = { ...wrapper, arguments: { ...change } };
    const submitted = gateway.invoke("admetos_call", first);
    first.arguments.title = "Different";
    first.name = "demo_another";
    expect(await submitted).toMatchObject({ kind: "pending_approval", pending });
    const issue = () => gateway.invoke("admetos_call", wrapper);
    const invalid = { kind: "indeterminate", reason: "invalid_response" };
    for (let i = 0; i < 4; i++) expect(await issue()).toMatchObject(invalid);
    expect(await issue()).toMatchObject({ kind: "indeterminate", reason: "gateway", call: uncertain });
    for (let i = 0; i < 2; i++) expect(await issue()).toMatchObject(invalid);
    expect(requests).toEqual(Array(8).fill({ name: "admetos_call", arguments: wrapper }));
  });

  it("keeps explicit qualified invocation separate from core commands, metadata conflicts and unsupported versions", async () => {
    const name = "demo_long.name";
    for (const offered of [undefined, null, 1, { callVersion: 2 }, { callVersion: "1" }]) {
      const { gateway, seen } = await open(msg => reply(msg, body), {}, { [MCP_QUALIFIED_META]: offered });
      for (const args of [
        {}, { name: "admetos_approval", arguments: { id } }, { name: "admetos_call" }, { name: "admetos_undo" },
        { name: "v1/" + name }, { name: "NONE_a" }, { name: "demo_" }, { name, arguments: null },
        { name, arguments: [] }, { name, params: {} }, { name, mandate: "invalid" },
      ]) await expect(gateway.invoke("admetos_call", args)).rejects.toMatchObject({ code: "invalid_argument", sent: false });
      await expect(gateway.invoke("admetos_call", { name, mandate }, { mandate: "mnd_" + "d".repeat(26) }))
        .rejects.toMatchObject({ code: "invalid_argument", sent: false });
      for (const options of [{ idempotencyKey: "key" }, { untrusted: label }]) {
        await expect(gateway.invoke("admetos_call", { name }, options)).rejects.toMatchObject({ code: "unavailable", sent: false });
      }
      expect(seen).toHaveLength(2);
      expect(await gateway.invoke("admetos_call", { name }, { mandate })).toMatchObject({ kind: "result" });
      expect(seen).toHaveLength(3);
    }
  });

  it("sends the mandate in an older gateway's supported field and never retries a protected submission", async () => {
    const name = "demo_long.name";
    const requests: unknown[] = [];
    const { gateway } = await open(msg => {
      requests.push(msg.params);
      if (requests.length > 1) throw new TypeError("no reply");
      return reply(msg, body);
    }, {}, { [MCP_QUALIFIED_META]: { callVersion: 1 } });
    expect(await gateway.invoke("admetos_call", { name }, { mandate })).toMatchObject({ kind: "result" });
    expect(await gateway.invoke("admetos_call", { name, arguments: change }, { mandate, untrusted: label, idempotencyKey: "k" }))
      .toMatchObject({ kind: "indeterminate" });
    expect(requests).toEqual([
      { name: "admetos_call", arguments: { name, mandate } },
      { name: "admetos_call", arguments: { name: "v1/" + name, mandate,
        arguments: { input: change, untrusted: label, idempotencyKey: "k" } } },
    ]);
  });

  it("reads either wire format without relying on human text, carrying the label in both", async () => {
    const detail = { error: { code: "conflict" } };
    for (const metadata of [true, false]) {
      const { gateway } = await open(msg => reply(msg, {
        content, isError: true, ...(!metadata && { structuredContent: detail }),
        _meta: { [UNTRUSTED_OUTPUT_META]: label, ...(metadata && { [MCP_TOOL_ERROR_META]: detail }) },
      }));
      expect(await gateway.call(app, "write", change, { idempotencyKey: "key" })).toEqual({
        kind: "tool_error", content, code: "conflict", untrusted: label,
      });
    }
  });

  it("never retries a POST or mistakes a mismatched, missing or malformed reply for a commit", async () => {
    const cases: ((m: Args) => Response)[] = [
      () => { throw new Error("lost reply"); },
      () => Response.redirect("https://elsewhere.example"),
      () => new Response(null, { status: 503 }),
      () => Response.json({ jsonrpc: "2.0", id: "wrong", result: body }),
      () => new Response("", { headers: { "content-length": "9999999" } }),
      () => new Response("invalid json"),
      (m) => reply(m, body),
      (m) => reply(m, { content, isError: true, _meta: { [MCP_TOOL_ERROR_META]: "bad" } }),
      (m) => reply(m, { content, isError: true, structuredContent: {}, _meta: { [MCP_TOOL_ERROR_META]: {} } }),
      (m) => reply(m, { content, structuredContent: { version: 1 }, _meta: { [MCP_TOOL_ERROR_META]: {} } }),
      (m) => reply(m, { content, structuredContent: { version: 1 }, _meta: { [UNTRUSTED_OUTPUT_META]: false } }),
      (m) => reply(m, { content, structuredContent: { version: 1 }, _meta: { [INDETERMINATE_META]: true } }),
    ];
    for (const f of cases) {
      const { gateway, seen } = await open(f);
      expect(await gateway.call(app, "write", change, { idempotencyKey: "k" })).toMatchObject({ kind: "indeterminate" });
      expect(seen).toHaveLength(3);
    }
    const { gateway } = await open(() => new Response(null, { status: 429, headers: { "retry-after": "2" } }));
    expect(await gateway.invoke("demo_change", {})).toMatchObject({ kind: "refused", code: 429, retryAfterMs: 2000 });
  });

  it("distinguishes cancellation before and after send even with a non-cooperative provider", async () => {
    let pause = false;
    const metrics: RequestMetric[] = [];
    const { gateway, seen } = await open(() => new Promise(() => {}), {
      token: () => pause ? new Promise(() => {}) : "ok", onRequest: (m) => { metrics.push(m); },
    });
    pause = true;
    await expect(gateway.invoke("demo_write", {}, { timeoutMs: 15 })).rejects.toMatchObject({ code: "deadline_exceeded", sent: false });
    expect(seen).toHaveLength(2);
    pause = false;
    expect(await gateway.invoke("demo_write", {}, { timeoutMs: 15 })).toMatchObject({ kind: "indeterminate", reason: "deadline_exceeded" });
    expect(seen).toHaveLength(3);
    expect(metrics.slice(2).map((m) => m.error)).toEqual(["deadline_exceeded", "deadline_exceeded"]);
  });

  it("pulls discovery lazily and stops a cyclic cursor", async () => {
    const { gateway, seen } = await open((msg) => reply(msg, {
      tools: [{ name: "demo_read", inputSchema: { type: "object" } }], nextCursor: "page-2",
    }), { mode: "all" });
    const items = gateway.tools();
    expect(seen).toHaveLength(2);
    expect((await items.next()).value.name).toBe("demo_read");
    expect(seen[2]!.url).toBe("https://gateway.example/proxy/acme/all");
    expect(seen).toHaveLength(3);
    await items.next();
    await expect(items.next()).rejects.toThrow(/invalid_response/);
    expect(seen).toHaveLength(4);
  });
});
