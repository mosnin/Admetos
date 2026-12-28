import { describe, expect, it } from "vitest";
import { ACCEPT_CREDENTIAL_META, RECEIPT_ID_HEADER } from "@admetos/contracts";
import { createGatewayClient, type GatewayRead } from "../src/mcp-client.js";
import { runReads, MCP_READ_REPLY_BYTES } from "../src/mcp-reads.js";

const client = (fetch: typeof globalThis.fetch) => createGatewayClient({
  client: { name: "readonly", version: "1" }, url: "https://mcp.example.org/demo", acceptCredentials: true, fetch,
});
const base = () => ({ signal: AbortSignal.timeout(10_000), token: "client-token" });
const reads = (n: number) => Array.from({ length: n }, (_, index) => ({ name: "notes_get.note", arguments: { index } }));
const response = (id: number, flags: Record<string, unknown> = {}, withReceipt = true) => Response.json({
  jsonrpc: "2.0", id, result: { resultType: "complete", content: [], structuredContent: { id }, ...flags },
}, { headers: withReceipt ? { [RECEIPT_ID_HEADER]: "pdr_result_" + id } : {} });
const input = { since: "2026-10-01T10:12:14.123Z", app: "notes", tool: "get.note" };

describe("bounded product reads", () => {
  it("prepares the complete group before sending, caps active requests and keeps the input order", async () => {
    const queued = new Map<number, () => void>();
    const completed: number[] = [];
    const sent: Record<string, unknown>[] = [];
    const rows = reads(8);
    const api = client(async (url, init) => {
      const req = new Request(url, init);
      const packet = await req.json() as { id: number; params: { name: string; _meta: Record<string, unknown>; arguments: unknown } };
      sent.push({ method: req.headers.get("mcp-method"), tool: req.headers.get("mcp-name"),
        auth: req.headers.get("authorization"), name: packet.params.name,
        credentials: packet.params._meta[ACCEPT_CREDENTIAL_META], args: packet.params.arguments });
      await new Promise<void>(resolve => queued.set(packet.id, resolve));
      completed.push(packet.id);
      return response(packet.id);
    });
    const pending = api.readMany({ ...base(), reads: rows, untrustedInput: { ...input } });
    rows[6]!.arguments.index = 999;
    rows[7]!.name = "notes_save";
    for (const id of [3, 4, 5, 6, 7, 8, 2, 1]) {
      await expect.poll(() => queued.has(id), { interval: 5 }).toBe(true);
      expect(queued.size).toBeLessThanOrEqual(3);
      queued.get(id)!();
      queued.delete(id);
    }
    const result = await pending;
    expect(sent).toEqual(reads(8).map(item => ({ method: "tools/call", tool: "admetos_read",
      auth: "Bearer client-token", name: "admetos_read", credentials: false, args: { ...item, untrustedInput: input } })));
    expect(completed).toEqual([3, 4, 5, 6, 7, 8, 2, 1]);
    expect(result.complete).toBe(true);
    expect(result.outcomes).toMatchObject(reads(8).map(({ name }, index) =>
      ({ state: "success", name, index, receipt: "pdr_result_" + (index + 1), result: { structuredContent: { id: index + 1 } } })));
  });

  it("rejects an invalid later item, a control or an oversized input without sending an earlier item", async () => {
    let sent = 0;
    const api = client(async () => { sent++; return response(1); });
    const bad = (args: unknown) => ({ name: "notes_item", arguments: args });
    for (const item of [undefined, {}, null, bad([0]), bad(null), bad({ x: "\u00e8".repeat(33_000) }),
      bad({ y: 1n }), bad({ y: NaN }), bad({ x: undefined }), bad({ idempotencyKey: "key" }),
      bad({ admetosOperationKey: "key" }), { name: "admetos_undo" }, { name: "notes_bad:name" },
      { name: "notes_item", mandate: "mnd_123" }, { name: "notes_item", _meta: {} }]) {
      await expect(api.readMany({ ...base(), reads: [...reads(1), item as GatewayRead] })).rejects.toThrow(TypeError);
    }
    for (const key of [0, 1.75, 4, NaN]) await expect(api.readMany({ ...base(), reads: reads(2), concurrency: key })).rejects.toThrow(TypeError);
    for (const value of [[], reads(9), new Array<GatewayRead>(3)]) await expect(api.readMany({ ...base(), reads: value })).rejects.toThrow(TypeError);
    await expect(api.readMany({ ...base(), reads: reads(1), untrustedInput: { ...input, app: "" } })).rejects.toThrow(TypeError);
    const abort = new AbortController();
    abort.abort();
    await expect(api.readMany({ ...base(), signal: abort.signal, reads: reads(2) })).rejects.toThrow();
    expect(sent).toBe(0);
  });

  it("reports each error, never repeats a request, and requires a receipt and bounded reply", async () => {
    let sent = 0;
    const api = client(async () => {
      switch (++sent) {
        case 1: return response(1);
        case 2: return response(2, { isError: true });
        case 3: return new Response(null, { status: 503 });
        case 4: return response(4, { value: "x".repeat(MCP_READ_REPLY_BYTES) });
        case 5: return response(5, {}, false);
        case 6: return response(1);
        case 7: throw Error("Do not forward detailed transport exceptions");
        case 8: return Response.json({ jsonrpc: "2.0", id: 8, error: { code: -32602, message: "unknown" } });
        default: throw Error();
      }
    });
    const results = await api.readMany({ ...base(), reads: reads(8), concurrency: 1 });
    expect(sent).toBe(8);
    expect(results.complete).toBe(false);
    expect(results.outcomes.map(o => o.state)).toEqual([
      "success", "tool_error", "http_error", "too_large", "unconfirmed", "unconfirmed", "unconfirmed", "rpc_error",
    ]);
    expect(JSON.stringify(results)).not.toMatch(/transport exceptions|client-token/);
  });

  it("preserves all slots for every completion order and quota position at five reads", async () => {
    // Enumerate all permutations independently, then keep the ones
    // realizable by a work-conserving queue with the given width.
    function* permutations(remaining: number[]): Generator<number[]> {
      if (!remaining.length) yield [];
      for (const id of remaining) {
        for (const rest of permutations(remaining.filter(x => x !== id))) yield [id, ...rest];
      }
    }
    const order = [1, 2, 3, 4, 5];
    const count = [0, 0, 0];
    for (const concurrency of [1, 2, 3]) {
      for (const schedule of permutations(order)) {
        if (schedule.some((id, i) => id > i + concurrency)) continue;
        for (let quota = 0; quota <= order.length; quota++) {
          count[concurrency - 1]!++;
          const dispatched: number[] = [];
          const pending = new Map<number, (blocked: boolean) => void>();
          const report = runReads({ ...base(), reads: reads(5), concurrency }, id => new Promise(resolve => {
            dispatched.push(id);
            pending.set(id, blocked => resolve(blocked ? { status: 429 } :
              { status: 200, result: { content: [id] }, receipt: "pdr_" + id }));
          }));
          const sent = order.slice(0, quota + concurrency);
          for (const [i, id] of schedule.entries()) {
            if (!sent.includes(id)) continue;
            expect(pending.size).toBeLessThanOrEqual(concurrency);
            pending.get(id)!(i === quota);
            pending.delete(id);
            await Promise.resolve();
          }
          const result = await report;
          expect(dispatched).toEqual(sent);
          expect(pending.size).toBe(0);
          expect(result.complete).toBe(quota === 5);
          expect(result.outcomes).toMatchObject(order.map(id => ({
            index: id - 1, ...(!sent.includes(id) ? { state: "not_sent" } :
              id === schedule[quota] ? { state: "http_error", status: 429 } :
              { state: "success", result: { content: [id] }, receipt: "pdr_" + id }),
          })));
        }
      }
    }
    expect(count).toEqual([6, 96, 324]);
  });

  it("stops the queue on authorization, quota, unsupported tools or cancellation", async () => {
    for (const status of [401, 403, 404, 429, -32029, -32601, 0]) {
      const abort = new AbortController();
      let calls = 0;
      const api = client(async () => {
        calls++;
        if (status > 0) return new Response(null, { status });
        if (status < 0) return Response.json({ jsonrpc: "2.0", id: 1, error: { code: status, message: "refused" } });
        abort.abort();
        throw Error();
      });
      const res = await api.readMany({ ...base(), reads: reads(4), concurrency: 1, signal: abort.signal });
      expect(calls).toBe(1);
      expect(res.outcomes.map(o => o.state)).toEqual([
        status ? status < 0 ? "rpc_error" : "http_error" : "interrupted", "not_sent", "not_sent", "not_sent",
      ]);
    }
  });
});

describe("exact read metadata", () => {
  const details = {
    areas: [], output: "untrusted", inputSchema: { type: "object", additionalProperties: false },
    requiredScopes: ["context:read"], principals: ["person"], returnsCredential: false,
  };
  const names = ["notes_get.note", "plans_show", "notes_list"];
  const rows = names.map(name => ({ name, effect: "read", state: "listed", details }));
  const complete = { readCheck: 1, complete: true, reads: rows };
  const partial = { readCheck: 1, complete: false, reads: [
    rows[0], { name: names[1], state: "schema_omitted", effect: "read" }, { name: names[2], state: "unavailable" },
  ] };

  it("snapshots one search, opts out of credentials and returns only the checked ordered report", async () => {
    let calls = 0;
    const api = client(async (input, init) => {
      const req = new Request(input, init);
      expect(req.headers.get("mcp-name")).toBe("admetos_search");
      const { id, params } = await req.json() as { id: number; params: { arguments: unknown; _meta: Record<string, unknown> } };
      expect(params.arguments).toEqual({ reads: names });
      expect(params._meta[ACCEPT_CREDENTIAL_META]).toBe(false);
      return response(id, { structuredContent: ++calls === 1 ? complete : partial });
    });
    const copy = [...names];
    const pending = api.checkReads({ ...base(), names: copy });
    copy.reverse();
    expect(await pending).toEqual(complete);
    expect(await api.checkReads({ ...base(), names })).toEqual(partial);
    expect(calls).toBe(2);
  });

  it("rejects a malformed request before any I/O", async () => {
    let calls = 0;
    const api = client(async () => { calls++; return response(1); });
    for (const values of [[], ["x"], ["admetos_read"], ["notes_get.note", "notes_get.note"], ["D_notes_x"],
      ["notes_get item"], ["amk_example"], ["notes_amk_value"], new Array<string>(1), Array.from({ length: 7 }, (_, i) => "notes_get" + i)]) {
      await expect(api.checkReads({ ...base(), names: values })).rejects.toThrow(TypeError);
    }
    await expect(api.checkReads({ ...base(), names, signal: AbortSignal.abort() })).rejects.toThrow();
    expect(calls).toBe(0);
  });

  it("rejects reordered, weakened, inconsistent or unsafe data and never falls back to execution", async () => {
    const changed = (first: object) => ({ ...complete, reads: [{ ...rows[0], ...first }, ...rows.slice(1)] });
    const bad = [
      { apps: [] }, { ...complete, readCheck: 2 }, { ...complete, complete: false }, { ...partial, complete: true },
      { ...complete, reads: [...rows].reverse() }, { ...complete, reads: rows.slice(1) }, { ...partial, other: true },
      changed({ name: names[1] }), changed({ effect: "external" }), changed({ name: "notes_different" }),
      changed({ state: "unavailable" }), changed({ state: "granted" }), changed({ details: undefined }),
      ...[
        { returnsCredential: true }, { areas: ["secrets"] }, { requiresIdempotencyKey: true },
        { principals: [] }, { requiredScopes: [], principals: [] }, { requiredScopes: ["openid"] },
        { outputSchema: { $ref: "https://schema.example/" } }, { inputSchema: { type: "object", "x-mcp-header": "tenant" } },
        { inputSchema: { type: "object", description: "z".repeat(8200) } },
      ].map(patch => changed({ details: { ...details, ...patch } })),
    ];
    let calls = 0;
    for (const structuredContent of bad) {
      const api = client(async () => { calls++; return response(1, { structuredContent }); });
      await expect(api.checkReads({ ...base(), names })).rejects.toThrow("Unconfirmed read check");
    }
    for (const response of [new Response(null, { status: 401 }), new Response(null, { status: 429 }),
      Response.json({ jsonrpc: "2.0", id: 1, result: { resultType: "complete", structuredContent: complete, isError: true } })]) {
      const api = client(async () => { calls++; return response; });
      await expect(api.checkReads({ ...base(), names })).rejects.toThrow("Unconfirmed read check");
    }
    expect(calls).toBe(bad.length + 3);
  });
});
