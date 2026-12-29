import { expect, it } from "vitest";
import { ACCEPT_CREDENTIAL_META, RECEIPT_ID_HEADER, type McpPreparedReads } from "@admetos/contracts";
import { createGatewayClient, type GatewayPreparedBatch } from "../src/mcp-client.js";

const names = ["notes_get.note", "plans_show", "notes_search"];
const mark = (i: number) => "sha256:" + String(i + 1).repeat(64);
const verified = (): McpPreparedReads => ({
  readCheck: 2, complete: true,
  reads: names.map((name, i) => ({ name, state: "listed", effect: "read", ifReadMatches: mark(i),
    details: { areas: [], output: "untrusted", inputSchema: { type: "object", additionalProperties: false },
      requiredScopes: ["context:read"], principals: ["person"], returnsCredential: false },
  })),
});
const base = () => ({ token: "subject", signal: AbortSignal.timeout(5000) });
const group = (): GatewayPreparedBatch => ({ ...base(), reads: names.map(name => ({ name })), prepared: verified(), concurrency: 1 });
const client = (fetch: typeof globalThis.fetch) => createGatewayClient({
  url: "https://mcp.example.org/team", client: { name: "host", version: "1" }, acceptCredentials: true, fetch,
});
const response = (id: number, result = {}, receipt = true) => Response.json({
  jsonrpc: "2.0", id, result: { content: [], resultType: "complete", ...result },
}, { headers: receipt ? { [RECEIPT_ID_HEADER]: "pdr_result_" + id } : {} });

it("accepts only a version 2 guard on each listed name and no guards on gaps", async () => {
  const data = verified();
  let value: unknown = data;
  let calls = 0;
  const api = client(async (_, init) => {
    calls++;
    const { id, params } = JSON.parse(String(init?.body));
    expect(params.name).toBe("admetos_search");
    expect(params.arguments).toEqual({ reads: names, includeReadGuards: true });
    expect(params._meta[ACCEPT_CREDENTIAL_META]).toBe(false);
    return response(id, { structuredContent: value });
  });
  const run = () => api.prepareReads({ ...base(), names });
  expect(await run()).toEqual(data);
  const partial = { ...data, complete: false, reads: [
    data.reads[0], { name: names[1], state: "unavailable" }, { name: names[2], state: "schema_omitted", effect: "read" },
  ] };
  value = partial;
  expect(await run()).toEqual(partial);
  const first = (patch: object) => ({ ...data, reads: [{ ...data.reads[0], ...patch }, ...data.reads.slice(1)] });
  const invalid = [
    { ...data, readCheck: 1 }, { ...data, complete: false }, { ...partial, complete: true },
    { ...data, reads: [...data.reads].reverse() }, first({ feature: true }),
    { ...partial, reads: [partial.reads[0], { ...partial.reads[1], ifReadMatches: mark(1) }, partial.reads[2]] },
    { ...partial, reads: [partial.reads[0], partial.reads[1], { ...partial.reads[2], ifReadMatches: mark(2) }] },
    ...[undefined, null, false, mark(0).slice(1), mark(0) + "\n", mark(1), "sha256:" + "G".repeat(64)]
      .map(ifReadMatches => first({ ifReadMatches })),
  ];
  for (value of invalid) await expect(run()).rejects.toThrow("Unconfirmed");
  for (const bad of [[], [names[1]!, names[1]!], new Array<string>(100)]) {
    await expect(api.prepareReads({ ...base(), names: bad })).rejects.toThrow(TypeError);
  }
  expect(calls).toBe(2 + invalid.length);
});

it("does not downgrade, reorder or split an incomplete or invalid prepared group", async () => {
  let sent = 0;
  const api = client(async () => { sent++; return response(1); });
  await expect(api.readMany(group())).rejects.toThrow(TypeError);
  const data = verified();
  const missing = { ...data, complete: false, reads: [{ name: names[0], state: "unavailable" }, ...data.reads.slice(1)] };
  for (const prepared of [undefined, null, { ...data, readCheck: 1 }, { ...data, reads: [...data.reads].reverse() },
    { ...data, reads: data.reads.slice(0, 2) }, missing]) {
    await expect(api.readPrepared({ ...group(), prepared: prepared as McpPreparedReads })).rejects.toThrow(TypeError);
  }
  const reads = group().reads;
  for (const items of [reads.slice(1), [...reads].reverse(), [...reads, ...reads, reads[0]!],
    [reads[0]!, reads[1]!, { name: names[2]!, arguments: { idempotencyKey: "unexpected" } }],
    [reads[0]!, reads[1]!, { name: names[2]!, arguments: { ifReadMatches: mark(2) } }],
    [reads[0]!, { name: names[1]!, ifReadMatches: mark(1) }, reads[2]!]]) {
    await expect(api.readPrepared({ ...group(), reads: items })).rejects.toThrow(TypeError);
  }
  expect(sent).toBe(0);
});

it("snapshots all guards and arguments before sending only their respective fields", async () => {
  const sent: unknown[] = [];
  const api = client(async (_, init) => {
    const { id, params } = JSON.parse(String(init?.body));
    sent.push(params.arguments);
    expect(params.name).toBe("admetos_read");
    expect(params._meta[ACCEPT_CREDENTIAL_META]).toBe(false);
    return response(id);
  });
  const input = group();
  const label = { app: "notes", tool: "list", since: "2026-10-01T10:12:14.123Z" };
  const reads = names.map((name, i) => ({ name, arguments: { i } }));
  const pending = api.readPrepared({ ...input, reads, untrustedInput: label });
  reads[2]!.arguments.i = 999;
  input.prepared.reads.reverse();
  expect((await pending).complete).toBe(true);
  expect(sent).toEqual(names.map((name, i) => ({ name, arguments: { i }, ifReadMatches: mark(i), untrustedInput: label })));
});

it("stops admission after a conditional failure without retrying or cancelling a submitted peer", async () => {
  for (const width of [1, 2]) for (const kind of ["isError", "noReceipt", "http", "lost"]) {
    const inFlight = new Map<number, () => void>();
    const sent: number[] = [];
    const api = client(async (_, init) => {
      const { id } = JSON.parse(String(init?.body));
      sent.push(id);
      if (id === 1) {
        if (kind === "http") return new Response(null, { status: 500 });
        if (kind === "lost") throw Error("private transport details");
        return response(id, kind === "isError" ? { isError: true } : {}, kind !== "noReceipt");
      }
      await new Promise<void>(resolve => inFlight.set(id, resolve));
      return response(id);
    });
    const pending = api.readPrepared({ ...group(), concurrency: width });
    // Give the failed request the first completion. The second request,
    // if submitted, is explicitly released only after that completion.
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    inFlight.get(2)?.();
    const result = await pending;
    expect(sent).toEqual(width === 1 ? [1] : [1, 2]);
    expect(result.outcomes.map(t => t.state)).toEqual([
      kind === "isError" ? "tool_error" : kind === "http" ? "http_error" : "unconfirmed",
      width === 2 ? "success" : "not_sent", "not_sent",
    ]);
    expect(JSON.stringify(result)).not.toContain("private transport details");
  }
});

it("checks ticket capacity strictly and only prepares a complete fitting set, without sending record inputs", async () => {
  const full = { ...verified(), readCheck: 3, fits: true, budget: { mode: "per_tool", spent: [] } };
  let value: unknown = full;
  let calls = 0;
  const api = client(async (_, init) => {
    calls++;
    const { id, params } = JSON.parse(String(init?.body));
    expect(params.name).toBe("admetos_search");
    expect(params.arguments).toEqual({ reads: names, includeReadBudget: true });
    expect(params._meta[ACCEPT_CREDENTIAL_META]).toBe(false);
    return response(id, { structuredContent: value });
  });
  const run = () => api.checkReadBudget({ ...base(), names });
  const result = await run();
  expect(result.prepared).toEqual(verified());
  result.reads.pop();
  expect(result.prepared).toEqual(verified());
  const low = { ...full, fits: false, budget: { mode: "shared", available: 2 } };
  value = low;
  expect(await run()).toEqual(low);
  const depleted = { ...full, fits: false, budget: { mode: "per_tool", spent: [names[0], names[2]] } };
  value = depleted;
  expect(await run()).toEqual(depleted);
  const missing = { ...full, fits: false, complete: false,
    reads: [full.reads[0], { name: names[1], state: "unavailable" }, full.reads[2]] };
  value = missing;
  expect(await run()).toEqual(missing);
  const invalid: unknown[] = [
    verified(), { ...full, readCheck: 4 }, { ...low, fits: true }, { ...full, fits: false }, { ...full, budget: undefined },
    { ...depleted, fits: true }, { ...missing, fits: true }, { ...missing, complete: true },
    { ...missing, budget: { mode: "per_tool", spent: [names[1]] } },
    { ...missing, budget: { mode: "shared", available: 3 } },
    { ...full, reads: [...full.reads].reverse() }, { ...full, reads: full.reads.slice(1) },
    { ...full, reads: full.reads.map(r => ({ ...r, ifReadMatches: mark(1) })) },
    { ...full, budget: { mode: "no_ticket_limit", extra: true } },
    { ...full, budget: { mode: "unlimited" } }, { ...full, prepared: verified() },
    ...[[names[0], names[0]], [names[1], names[0]], ["drive_not_requested"]]
      .map(spent => ({ ...depleted, budget: { mode: "per_tool", spent } })),
    ...[-1, "2", 1.5, 4, null].map(available => ({ ...low, budget: { mode: "shared", available } })),
  ];
  for (value of invalid) await expect(run()).rejects.toThrow("Unconfirmed");
  expect(calls).toBe(invalid.length + 4);
});
