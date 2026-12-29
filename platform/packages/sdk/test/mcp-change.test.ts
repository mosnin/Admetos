import { expect, it, vi } from "vitest";
import {
  ACCEPT_CREDENTIAL_META, INDETERMINATE_META, MCP_CHANGE_RESPONSE_META, MCP_RECEIPT_META, MCP_NATIVE_OPERATION_KEY,
  McpApprovalFollow, MCP_APPROVAL_RESPONSE_META, mcpApprovalInspectionId, mcpApprovalDeliveryId,
  type McpApprovalObservation, type McpApprovalInspect, type McpApprovalResume,
  McpChangeRequest, PENDING_APPROVAL_META, RECEIPT_ID_HEADER, RETURNS_CREDENTIAL_META, UNTRUSTED_OUTPUT_META,
  mcpChangeCommitment, mcpChangeIntent, mcpChangeResponseId, mcpDigest,
} from "@admetos/contracts";
import { createGatewayClient, type GatewayChangeReview, type GatewayProofs } from "../src/mcp-client.js";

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
  url?: string; pending?: boolean; ttl?: number; trusted?: boolean; proofs?: GatewayProofs;
  inspect?: (data: Json) => unknown; stated?: (reply: Json) => void;
  submit?: (result: Json, meta: Json, headers: Headers, raw: Json) => void; lost?: boolean;
  follow?: (request: McpApprovalInspect | McpApprovalResume, result: Json, meta: Json, headers: Headers, raw: Json) => Promise<void>;
} = {}) {
  const seen: { name: string; args: Json; meta: Json }[] = [];
  const api = createGatewayClient({
    url: options.url ?? url, proofs: options.proofs, client: { name: "host", version: "1" }, acceptCredentials: true,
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
      } else if (params.name === "admetos_approval") {
        if (!options.follow) throw Error("Unexpected follow");
        await options.follow(McpApprovalFollow.parse(params.arguments), result, meta, headers, reply);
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
            ...(request.requireApprovalCheck && { requiresApprovalCheck: true }),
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

it("never arms a change with both a mandate and a mandatory Accounts approval", async () => {
  const w = fixture({ inspect(data) { data.requiresApproval = { people: 2, admins: 1 }; } });
  await expect(w.review()).rejects.toThrow(/mandate/);
  expect(w.seen.map(v => v.name)).toEqual(["admetos_describe"]);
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

it("requires explicit agreement on private resumption and never upgrades an ordinary hold", async () => {
  const w = fixture({ pending: true });
  const ordinary = await w.run();
  if (ordinary.status !== "pending_approval") throw Error();
  await expect(w.api.inspectApproval({ ...source(), pending: ordinary })).rejects.toThrow();
  for (const invalid of [undefined, null, "true", false, 1]) {
    await expect(w.api.reviewChange({ ...source(), change: draft(), requireApprovalCheck: invalid as true })).rejects.toThrow();
  }
  expect(w.seen.length).toBe(2);
  await expect(w.api.reviewChange({ ...source(), change: draft(), requireApprovalCheck: true })).rejects.toThrow();
  expect(w.seen.at(-1)?.args.previewChange).toHaveProperty("requireApprovalCheck", true);
  const extra = fixture({ inspect(data) { data.requiresApprovalCheck = true; } });
  await expect(extra.review()).rejects.toThrow();
  expect(extra.seen).toHaveLength(1);
  const absent = fixture({ pending: true, inspect(data) { data.requiresApprovalCheck = true; },
    submit(result) { delete (result.structuredContent as Json).requiresApprovalCheck; } });
  const required = await absent.api.reviewChange({ ...source(), change: draft(), requireApprovalCheck: true });
  expect((await absent.submit(required)).status).toBe("unconfirmed");
  const injected = fixture({ pending: true, submit(result) { (result.structuredContent as Json).requiresApprovalCheck = true; } });
  expect((await injected.run()).status).toBe("unconfirmed");
});

async function lockedFixture(
  inspect: (observation: McpApprovalObservation, result: Json, meta: Json, headers: Headers, rpc: Json) => void,
  deliver?: (result: Json, meta: Json, headers: Headers, rpc: Json) => void,
  proofs?: GatewayProofs,
) {
  let expiresAt = "";
  let resumes = 0;
  const w = fixture({
    pending: true, proofs,
    inspect(data) { data.requiresApprovalCheck = true; },
    submit(result) { expiresAt = String(((result.structuredContent as Json).approval as Json).expiresAt); },
    async follow(request, result, meta, headers, rpc) {
      if (request.mode === "resume") {
        resumes++;
        meta[MCP_CHANGE_RESPONSE_META] = await mcpApprovalDeliveryId(request);
        meta[UNTRUSTED_OUTPUT_META] = label;
        meta[MCP_RECEIPT_META] = receipt;
        headers.set(RECEIPT_ID_HEADER, receipt);
        result.content = [body];
        deliver?.(result, meta, headers, rpc);
        return;
      }
      const row: McpApprovalObservation = {
        id: handle, tool: draft().name, status: "approved", expiresAt, approvalCheck: 1,
        ifApprovalMatches: "a1." + (Date.now() + 60_000) + "." + "a".repeat(64),
        approvals: { given: 1, needed: [{ count: 1, credited: 1, approvers: ["person"] }] },
      };
      result.structuredContent = row;
      inspect(row, result, meta, headers, rpc);
      meta[MCP_APPROVAL_RESPONSE_META] ??= await mcpApprovalInspectionId(request, row);
      result.content ??= [{ type: "text", text: JSON.stringify(row) }];
    },
  });
  const review = await w.api.reviewChange({ ...source(), change: draft(), requireApprovalCheck: true });
  const pending = await w.submit(review);
  if (pending.status !== "pending_approval" || !pending.requiresApprovalCheck) throw Error("No check requested");
  return {
    ...w, pending, resumes: () => resumes,
    observe: () => w.api.inspectApproval({ ...source(), pending, signal: AbortSignal.timeout(120_000) }),
  };
}

it("returns a checked outcome only with the separate receipt, original labels and delivery identity", async () => {
  for (const mode of ["ok", "error", "subject", "pending", "credential", "receipt", "header", "request",
    "approval", "control", "label", "indeterminate", "content"] as const) {
    const w = await lockedFixture(() => {}, (r, m, h, rpc) => {
      if (mode === "error") r.isError = true;
      if (mode === "pending") m[PENDING_APPROVAL_META] = true;
      if (mode === "subject") m[MCP_CHANGE_RESPONSE_META] = "sha256:" + "2".repeat(64);
      if (mode === "credential") m[RETURNS_CREDENTIAL_META] = false;
      if (mode === "receipt") delete m[MCP_RECEIPT_META];
      if (mode === "header") h.delete(RECEIPT_ID_HEADER);
      if (mode === "request") rpc.id = 123;
      if (mode === "approval") m[MCP_APPROVAL_RESPONSE_META] = m[MCP_CHANGE_RESPONSE_META];
      if (mode === "control") m["com.admetos/unrecognized"] = false;
      if (mode === "label") m[UNTRUSTED_OUTPUT_META] = { ...label, tool: "other" };
      if (mode === "indeterminate") m[INDETERMINATE_META] = 1;
      if (mode === "content") r.content = [{ type: "text" }];
    });
    const inspection = await w.observe();
    const answer = await w.api.resumeChange({ inspection, ...source() });
    expect(answer.status, mode).toBe(mode === "ok" ? "returned" : mode === "error" ? "tool_error" : "unconfirmed");
    if (answer.status === "unconfirmed") expect(JSON.stringify(answer)).not.toContain("Saved");
    expect(w.seen.map(r => r.meta[ACCEPT_CREDENTIAL_META])).toEqual([false, false, false, false]);
    await expect(w.api.resumeChange({ inspection, ...source() })).rejects.toThrow();
    expect(w.resumes()).toBe(1);
  }
});

if (process.env.MCP_APPROVAL_REPLY_AUDIT === "1") it("checks every subset of sixteen independent inspection reply facts", async () => {
  let history = "";
  let mask = 0;
  const unexpected = "sha256:" + "b".repeat(64);
  const missing = (bit: number) => !(mask & (1 << bit));
  const w = await lockedFixture((row, r, m, h, rpc) => {
    if (missing(0)) rpc.id = 0;
    if (missing(1)) m[MCP_APPROVAL_RESPONSE_META] = unexpected;
    if (missing(2)) m[PENDING_APPROVAL_META] = true;
    if (missing(3)) h.set(RECEIPT_ID_HEADER, receipt);
    if (missing(4)) r.content = [{ type: "text", text: "{}" }];
    if (missing(5)) r.isError = true;
    if (missing(6)) row.id = "apr_" + "a".repeat(26);
    if (missing(7)) row.tool = "other_save";
    if (missing(8)) row.expiresAt = new Date(Date.parse(row.expiresAt) + 1000).toISOString();
    if (missing(9)) row.approvals!.needed[0]!.approvers = ["agent"];
    if (missing(10)) row.approvals!.needed[0]!.credited = 0;
    if (missing(11)) row.approvals!.given = 0;
    if (missing(12)) row.ifApprovalMatches = "a1." + Date.now() + "." + "0".repeat(64);
    if (missing(13)) row.status = "pending";
    if (missing(14)) row.approvals!.needed[0]!.role = "admin";
    if (missing(15)) (row as Json).votes = [];
  });
  for (mask = 0; mask < 65536; mask++) {
    const outcome = await w.observe();
    if (outcome.canResume !== (mask === 65535)) throw Error("Incorrect eligibility at " + mask);
    if (!outcome.canResume && (outcome.status !== "unconfirmed" || Object.keys(outcome).length !== 3)) {
      throw Error("Disclosed unverified status");
    }
    history += outcome.canResume ? "A" : "-";
    w.seen.length = 0;
  }
  expect(w.resumes()).toBe(0);
  console.log("MCP_APPROVAL_REPLY " + JSON.stringify({
    cases: history.length, resumable: history.split("A").length - 1, digest: await mcpDigest(history), deliveries: w.resumes(),
  }));
}, 180_000);

it("checks the deadline again after waiting for a proof, before the final POST", async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    let signs = 0;
    const unexpected = async (): Promise<never> => { throw Error("Unexpected proof"); };
    const w = await lockedFixture(() => {}, undefined, {
      url, tokenEndpoint: "https://issuer.example.org/oauth2/token", thumbprint: "fixture",
      tokenProof: unexpected, approval: unexpected, async resourceProof() {
        if (++signs === 4) clock.mockReturnValue(now + 60_000);
        return "proof";
      },
    });
    const inspection = await w.observe();
    expect(inspection.canResume).toBe(true);
    const task = { ...source(), inspection };
    expect(await w.api.resumeChange(task)).toEqual({ status: "unconfirmed", reason: "transport" });
    await expect(w.api.resumeChange(task)).rejects.toThrow();
    expect(signs).toBe(4);
    expect(w.seen).toHaveLength(3);
    expect(w.resumes()).toBe(0);
  } finally { clock.mockRestore(); }
});

it("checks private field hints locally before releasing any change inputs", async () => {
  const valid = [{ argument: "title", type: "enum" }];
  const change = { ...draft(), arguments: { ...draft().arguments, title: "private" } };
  const w = fixture({ inspect: info => { info.restrictedInputs = valid; } });
  const report = await w.api.reviewChange({ ...source(), change });
  expect(report.check.restrictedInputs).toEqual(valid);
  expect(Object.isFrozen(report.check.restrictedInputs?.[0])).toBe(true);
  expect(JSON.stringify(w.seen)).not.toContain('"private"');
  for (const restrictedInputs of [
    valid, [], [...valid, ...valid], [{ ...valid[0], allow: ["secret"] }], [{ argument: "missing", type: "enum" }],
    [{ argument: "rows", type: "count" }], [{ argument: "title", type: "amount" }],
  ]) {
    const refused = fixture({ inspect: info => { info.restrictedInputs = restrictedInputs; } });
    await expect(refused.run()).rejects.toThrow();
    expect(refused.seen.map(c => c.name)).toEqual(["admetos_describe"]);
    expect(JSON.stringify(refused.seen)).not.toContain("Project Alpha");
  }
});
