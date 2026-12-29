import { expect, it, vi } from "vitest";
import {
  ACCEPT_CREDENTIAL_META, INDETERMINATE_META, MCP_CHANGE_RESPONSE_META, MCP_RECEIPT_META, MCP_NATIVE_OPERATION_KEY,
  McpChangeRequest, PENDING_APPROVAL_META, RECEIPT_ID_HEADER, RETURNS_CREDENTIAL_META, UNTRUSTED_OUTPUT_META,
  mcpChangeCommitment, mcpChangeIntent, mcpChangeResponseId, mcpDigest,
} from "@admetos/contracts";
import { createGatewayClient, type GatewayChangeReview } from "../src/mcp-client.js";

const url = "https://mcp.example.org/mount/acme";
const key = "review-key-1";
const source = () => ({ signal: AbortSignal.timeout(6000), token: "credential-value" });
const label = { app: "notes", tool: "save.note", since: "2026-12-28T10:00:00.000Z" };
const draft = () => ({ name: "notes_save.note", idempotencyKey: key,
  arguments: { title: "Project Alpha", rows: [1, 2, { amount: "120.65" }] },
  untrustedInput: { ...label, app: "other", tool: "read" }, mandate: "mnd_" + "a".repeat(26),
});
const receipt = "pdr_test";
const body = { type: "text", text: "Saved" };
const handle = "apr_" + "x".repeat(26);
type Json = Record<string, unknown>;

function fixture(options: {
  url?: string; pending?: boolean; ttl?: number; trusted?: boolean;
  inspect?: (data: Json) => unknown; stated?: (reply: Json) => void;
  submit?: (result: Json, meta: Json, headers: Headers, raw: Json) => void; lost?: boolean;
} = {}) {
  const seen: { name: string; args: Json; meta: Json }[] = [];
  const api = createGatewayClient({
    url: options.url ?? url, client: { name: "host", version: "1" }, acceptCredentials: true,
    fetch: async (input, init) => {
      const req = new Request(input, init);
      const { params, id } = await req.json() as { params: { name: string; arguments: Json; _meta: Json }; id: number };
      seen.push({ name: params.name, args: params.arguments, meta: params._meta });
      const headers = new Headers();
      const meta: Json = {};
      const result: Json = { resultType: "complete", _meta: meta };
      const reply: Json = { jsonrpc: "2.0", id, result };
      if (params.name === "admetos_describe") {
        const { name, idempotencyKey, previewChange } = params.arguments;
        const expires = Date.now() + (options.ttl ?? 300000);
        const info: Json = {
          name, app: "notes", changeCheck: 1, mode: "private", description: "Save a note",
          expiresAt: new Date(expires).toISOString(), ifChangeMatches: "c1." + expires + "." + "f".repeat(64),
          effect: "write", compensation: "none", irreversible: false, suppliesProductKey: false,
          operation: { state: "absent", retentionDays: 30 },
          intentId: await mcpChangeIntent(String(name), String(idempotencyKey), String((previewChange as Json).commitment)),
          details: {
            inputSchema: { type: "object", properties: { title: { type: "string" }, rows: { type: "array" } },
              required: ["title"], additionalProperties: false },
            areas: [], requiredScopes: ["context:write"], principals: ["person"], output: options.trusted ? "trusted" : "untrusted",
            returnsCredential: false, requiresIdempotencyKey: true,
          },
        };
        options.inspect?.(info);
        result.structuredContent = info;
        result.content = [{ type: "text", text: JSON.stringify(info) }];
        options.stated?.(result);
      } else {
        if (options.lost) throw Error("do not disclose credential-value");
        const request = McpChangeRequest.parse(params.arguments);
        meta[MCP_CHANGE_RESPONSE_META] = await mcpChangeResponseId(request);
        result.content = [body];
        if (options.pending) {
          const at = new Date().toISOString();
          const hash = await mcpDigest(request.arguments);
          meta[PENDING_APPROVAL_META] = true;
          result.isError = true;
          result.structuredContent = {
            status: "pending_approval", tool: request.name, argumentsHash: hash,
            reasons: [{ code: "policy.requires_approval" }], receipt: { id: receipt, at }, traceId: "2".repeat(32),
            obligations: [{ type: "approval", reason: "policy.requires_approval", count: 1, approvers: ["person"],
              distinctRoles: false, excludeRequester: true, argumentsHash: hash }],
            approval: { id: handle, expiresAt: new Date(Date.now() + 600000).toISOString(), url: url + "/approvals/" + handle },
          };
        } else {
          headers.set(RECEIPT_ID_HEADER, receipt);
          meta[MCP_RECEIPT_META] = receipt;
          if (!options.trusted) meta[UNTRUSTED_OUTPUT_META] = label;
        }
        options.submit?.(result, meta, headers, reply);
      }
      return Response.json(reply, { headers });
    },
  });
  const review = () => api.reviewChange({ change: draft(), ...source() });
  const submit = (review: GatewayChangeReview) => api.submitChange({ review, ...source() });
  const run = async () => submit(await review());
  return { seen, api, review, submit, run };
}

it("withholds fields until a one-use submission and snapshots the proposal before the first await", async () => {
  const w = fixture();
  const input = draft();
  const pending = w.api.reviewChange({ change: input, ...source() });
  input.arguments.title = "changed";
  input.arguments.rows.reverse();
  input.untrustedInput.app = "changed";
  input.idempotencyKey = "other";
  const report = await pending;
  expect(w.seen).toHaveLength(1);
  const req = w.seen[0]!;
  expect(req.name).toBe("admetos_describe");
  expect(req.args).toEqual({ name: draft().name, idempotencyKey: key, previewChange: { commitment: expect.stringMatching(/^sha256:/) } });
  expect(JSON.stringify(req)).not.toMatch(/Project Alpha|120\.65|mandate|privateNonce|untrustedInput|credential-value/);
  expect(JSON.stringify(report)).not.toMatch(/privateNonce|ifChangeMatches|credential-value/);
  expect(report.change).toEqual(draft());
  expect(report.server).toBe(url);
  for (const data of [report, report.change, report.change.arguments, report.change.arguments.rows,
    report.check.details.inputSchema.properties, report.change.untrustedInput]) expect(Object.isFrozen(data)).toBe(true);
  const result = w.submit(report);
  await expect(w.submit(report)).rejects.toThrow(TypeError);
  expect(await result).toMatchObject({ status: "returned", receipt, result: { content: [body], _meta: { [UNTRUSTED_OUTPUT_META]: label } } });
  expect(w.seen.map(m => m.name)).toEqual(["admetos_describe", "admetos_change"]);
  for (const m of w.seen) expect(m.meta[ACCEPT_CREDENTIAL_META]).toBe(false);
  const delivery = w.seen[1]!.args;
  expect(delivery).toMatchObject(draft());
  const { name: _n, idempotencyKey: _key, ...fields } = draft();
  expect(req.args.previewChange).toEqual({ commitment: await mcpChangeCommitment(fields, String(delivery.privateNonce)) });
  const second = await w.review();
  expect(second.check.intentId).not.toBe(report.check.intentId);
  expect(w.api.discardChange(second)).toBe(true);
  expect(w.api.discardChange(second)).toBe(false);
  await expect(w.submit(second)).rejects.toThrow(TypeError);
  expect(w.seen).toHaveLength(3);
});

it("rejects a different client, copied or expired review, token change, cancellation and invalid fields without a second delivery", async () => {
  const w = fixture(), other = fixture();
  const review = await w.review();
  await expect(other.submit(review)).rejects.toThrow(TypeError);
  expect(other.seen).toHaveLength(0);
  for (const fake of [{ ...review }, structuredClone(review), new Proxy(review, {}), Object.create(review)]) {
    await expect(w.submit(fake)).rejects.toThrow(TypeError);
  }
  await expect(w.api.submitChange({ review, ...source(), ...{ extra: true } })).rejects.toThrow(TypeError);
  await expect(w.api.submitChange({ review, ...source(), token: "changed" })).rejects.toThrow(TypeError);
  await expect(w.submit(review)).rejects.toThrow(TypeError);
  const cancelled = await w.review();
  await expect(w.api.submitChange({ review: cancelled, ...source(), signal: AbortSignal.abort() })).rejects.toThrow();
  await expect(w.submit(cancelled)).rejects.toThrow(TypeError);
  const expires = await w.review();
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse(expires.check.expiresAt));
  try { await expect(w.submit(expires)).rejects.toThrow(TypeError); }
  finally { now.mockRestore(); }
  await expect(w.submit(expires)).rejects.toThrow(TypeError);
  expect(w.seen.every(v => v.name === "admetos_describe")).toBe(true);
});

it("admits only checked data properties, bounded plain JSON and one canonical operation", async () => {
  const w = fixture();
  const getter = vi.fn(() => "private title");
  const hidden = Object.defineProperty({ title: "example" }, "hidden", { value: "x" });
  const accessor = Object.defineProperty({}, "title", { get: getter, enumerable: true });
  const cycle: Json = {};
  cycle.self = cycle;
  const holder = Object.defineProperty({}, "change", { enumerable: true, get: getter });
  const sparse = [1, , 3];
  const values = [undefined, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, -0, 2n, getter, new Date(),
    Symbol("x"), Object.create({ inherited: 1 }), hidden, accessor, sparse, cycle, { toJSON: getter }, JSON.parse('{"__proto__":1}')];
  const sourceInput = { ...source(), change: draft() };
  for (const inputs of [
    holder, { ...sourceInput, other: 1 },
    ...values.map(v => ({ ...sourceInput, change: { ...draft(), arguments: { title: "ok", rows: [v] } } })),
    ...[MCP_NATIVE_OPERATION_KEY, "idempotencyKey", "ifChangeMatches", "privateNonce"].map(k =>
      ({ ...sourceInput, change: { ...draft(), arguments: { [k]: "x" } } })),
    ...[{ arguments: { title: "🙂".repeat(16384) } }, { name: "D_notes_save_note" }, { name: "admetos_read" },
      { idempotencyKey: "with spaces" }, { privateNonce: "00".repeat(32) }, { unknown: 1 },
      { untrustedInput: { ...label, hidden: 1 } }].map(row => ({ ...sourceInput, change: { ...draft(), ...row } })),
  ]) await expect(w.api.reviewChange(inputs as typeof sourceInput)).rejects.toThrow();
  expect(getter).not.toHaveBeenCalled();
  expect(w.seen).toHaveLength(0);
});

it("does not expose a review on a mixed, malformed, unsafe or expired preview", async () => {
  const wrong = await mcpDigest("different");
  for (const patch of [
    { intentId: wrong }, { changeCheck: 0 }, { ifChangeMatches: wrong }, { mode: "inline" }, { unexpected: 1 },
    { name: "notes_other" }, { app: "new" }, { effect: "read" }, { effect: "destructive", irreversible: false },
    { operation: { state: "complete", retentionDays: 30 } }, { suppliesProductKey: true },
    { expiresAt: "2026-12-29T12:00:00.000Z" },
  ]) {
    const w = fixture({ inspect: data => Object.assign(data, patch) });
    await expect(w.review()).rejects.toThrow();
    expect(w.seen).toHaveLength(1);
  }
  for (const details of [
    { returnsCredential: true }, { requiredScopes: undefined }, { principals: [] },
    { inputSchema: { type: "object", required: ["other"] } }, { inputSchema: { type: "object", additionalProperties: false } },
    { inputSchema: { type: "object", properties: { title: { "x-mcp-header": "x-copy" } } } },
    { outputSchema: { $ref: "https://outside.example.org" } },
  ]) await expect(fixture({ inspect: data => Object.assign(data.details as Json, details) }).review()).rejects.toThrow();
  for (const stated of [
    { content: [] }, { content: [{ type: "text", text: "ignored" }] }, { isError: true },
    { _meta: { [MCP_RECEIPT_META]: receipt } }, { _meta: { [RETURNS_CREDENTIAL_META]: true } },
  ]) await expect(fixture({ stated: result => Object.assign(result, stated) }).review()).rejects.toThrow();
  for (const ttl of [-100, 600000]) await expect(fixture({ ttl }).review()).rejects.toThrow();
});

it("does not infer success from missing, conflicting or cross-action evidence", async () => {
  for (const submit of [
    (_: Json, m: Json) => { delete m[MCP_CHANGE_RESPONSE_META]; },
    (_: Json, m: Json) => { m[MCP_CHANGE_RESPONSE_META] = "sha256:" + "0".repeat(64); },
    (_: Json, m: Json) => { delete m[MCP_RECEIPT_META]; },
    (_: Json, m: Json) => { m[MCP_RECEIPT_META] = "pdr_other"; },
    (_: Json, m: Json, h: Headers) => { h.delete(RECEIPT_ID_HEADER); },
    (_: Json, m: Json, h: Headers) => { h.set(RECEIPT_ID_HEADER, "pdr_other"); },
    (_: Json, m: Json) => { delete m[UNTRUSTED_OUTPUT_META]; },
    (_: Json, m: Json) => { m[UNTRUSTED_OUTPUT_META] = { ...label, app: "other" }; },
    (_: Json, m: Json) => { m[UNTRUSTED_OUTPUT_META] = { ...label, tool: "other" }; },
    (_: Json, m: Json) => { m[UNTRUSTED_OUTPUT_META] = { ...label, extra: true }; },
    (_: Json, m: Json) => { m[RETURNS_CREDENTIAL_META] = true; },
    (_: Json, m: Json) => { m[INDETERMINATE_META] = true; },
    (_: Json, m: Json) => { m[PENDING_APPROVAL_META] = true; },
    (r: Json) => { r.content = "wrong"; },
    (r: Json) => { r.content = [{ type: "text", data: "wrong" }]; },
    (r: Json) => { r.structuredContent = "wrong"; },
    (_: Json, m: Json) => { m["COM.ADMETOS/pending"] = true; },
    (r: Json) => { r.isError = "false"; },
    (_: Json, __: Json, ___: Headers, raw: Json) => { raw.id = 999; },
  ]) {
    const w = fixture({ submit });
    const seen = await w.review();
    const reply = await w.submit(seen);
    expect(reply.status).toBe("unconfirmed");
    expect(reply).not.toHaveProperty("result");
    await expect(w.submit(seen)).rejects.toThrow();
    expect(w.seen).toHaveLength(2);
  }
  expect((await fixture({ trusted: true }).run()).status).toBe("returned");
  expect((await fixture({ trusted: true, submit: (_, m) => { m[UNTRUSTED_OUTPUT_META] = label; } }).run()).status).toBe("unconfirmed");
  expect((await fixture({ submit: r => { r.isError = true; } }).run()).status).toBe("tool_error");
  const w = fixture({ lost: true });
  const review = await w.review();
  expect(await w.submit(review)).toEqual({ status: "unconfirmed", reason: "transport" });
  await expect(w.submit(review)).rejects.toThrow(TypeError);
  expect(w.seen).toHaveLength(2);
});

it("requires the correct approval obligation, handle, operation and route", async () => {
  const pending = await fixture({ pending: true }).run();
  expect(pending).toMatchObject({ status: "pending_approval", approval: { id: handle }, receipt });
  for (const alter of [
    (data: Json) => { data.tool = "other"; },
    (data: Json) => { data.approval = undefined; },
    (data: Json) => { (data.approval as Json).id = "other"; },
    (data: Json) => { (data.approval as Json).url = "https://other.example.org/approvals/" + handle; },
    (data: Json) => { data.argumentsHash = "sha256:" + "0".repeat(64); },
    (data: Json) => { (data.obligations as Json[])[0]!.argumentsHash = "sha256:" + "0".repeat(64); },
    (data: Json) => { (data.receipt as Json).id = "wrong value"; },
    (data: Json) => { (data.receipt as Json).at = "Dec 27 2026"; },
    (data: Json) => { (data.approval as Json).expiresAt = "2020-01-01T00:00:00.000Z"; },
    (data: Json) => { (data.approval as Json).extra = true; },
    (data: Json) => { (data.reasons as Json[])[0]!.extra = "other"; },
  ]) expect((await fixture({ pending: true, submit: r => alter(r.structuredContent as Json) }).run()).status).toBe("unconfirmed");
});

declare const process: { env: Record<string, string | undefined> };

if (process.env.MCP_CHANGE_REPLY_AUDIT === "1") it("separates completed, errored, held and unconfirmed replies across two fourteen-fact tables", async () => {
  const wrong = "sha256:" + "0".repeat(64);
  const tally: Record<string, number> = {};
  let history = "";
  let requests = 0;
  const count = 1 << 14;
  async function inspect(mask: number, pending: boolean) {
    const missing = (bit: number) => !(mask & (1 << bit));
    const w = fixture({ pending, submit(r, m, h, rpc) {
      if (missing(0)) rpc.id = 0;
      if (missing(1)) m[MCP_CHANGE_RESPONSE_META] = wrong;
      if (missing(2)) m[INDETERMINATE_META] = true;
      if (missing(3)) m[RETURNS_CREDENTIAL_META] = false;
      if (missing(4)) r.content = [{ type: "text" }];
      if (pending) {
        const data = r.structuredContent as Json;
        if (missing(5)) r.isError = false;
        if (missing(6)) m[PENDING_APPROVAL_META] = false;
        if (missing(7)) h.set(RECEIPT_ID_HEADER, "bad receipt");
        if (missing(8)) data.tool = "other";
        if (missing(9)) data.argumentsHash = wrong;
        if (missing(10)) (data.obligations as Json[])[0]!.argumentsHash = wrong;
        if (missing(11)) (data.receipt as Json).id = "";
        if (missing(12)) (data.approval as Json).id = "wrong";
        if (missing(13)) (data.approval as Json).url = "https://elsewhere.example.org/approvals/" + handle;
      } else {
        if (missing(5)) m[PENDING_APPROVAL_META] = true;
        if (missing(6)) h.set(RECEIPT_ID_HEADER, "other");
        if (missing(7)) delete m[MCP_RECEIPT_META];
        if (missing(8)) delete m[UNTRUSTED_OUTPUT_META];
        const provenance = m[UNTRUSTED_OUTPUT_META] as Json | undefined;
        if (provenance && missing(9)) m[UNTRUSTED_OUTPUT_META] = { ...provenance, tool: "unknown" };
        if (missing(10)) m["com.admetos/extra"] = true;
        if (missing(11)) r.structuredContent = [];
        if (missing(12)) r.isError = true;
        if (missing(13)) r.isError = "false";
      }
    } });
    const answer = await w.run();
    requests += w.seen.length;
    if (answer.status === "unconfirmed") {
      if ("receipt" in answer || "result" in answer || "approval" in answer) throw Error("Unverified payload released");
      return "-";
    }
    if (answer.receipt !== receipt) throw Error("Different receipt");
    if (answer.status === "pending_approval") {
      if (answer.approval.id !== handle) throw Error("Different handle");
      return "H";
    }
    return answer.status === "returned" ? "S" : "E";
  }
  for (const pending of [false, true]) for (let start = 0; start < count; start += 32) {
    const rows = await Promise.all(Array.from({ length: 32 }, (_, i) => inspect(start + i, pending)));
    for (const row of rows) tally[row] = (tally[row] ?? 0) + 1;
    history += rows.join("");
  }
  expect(tally).toEqual({ "-": 32765, E: 1, S: 1, H: 1 });
  expect(requests).toBe(65536);
  console.log("MCP_CHANGE_REPLY " + JSON.stringify({ cases: history.length, requests, tally, digest: await mcpDigest(history) }));
}, 180_000);
