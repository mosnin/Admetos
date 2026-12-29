import { expect, it } from "vitest";
import {
  ACCEPT_CREDENTIAL_META, MCP_READ_GROUP_SUMMARY_META, MCP_RECEIPT_META, RECEIPT_ID_HEADER, RETURNS_CREDENTIAL_META, UNTRUSTED_OUTPUT_META,
  mcpReadGroupDigest, type McpReadGroupRequest, type McpPreparedReads,
} from "@admetos/contracts";
import { createGatewayClient, type GatewayReadGroup } from "../src/mcp-client.js";

const names = ["notes_get.note", "plans_show"];
const auth = () => ({ token: "private-credential", signal: AbortSignal.timeout(5000) });
const guard = (index: number) => "sha256:" + String(index + 1).repeat(64);
const inspection = (): McpPreparedReads => ({
  readCheck: 2, complete: true, reads: names.map((name, i) => ({
    name, state: "listed", effect: "read", ifReadMatches: guard(i),
    details: { areas: [], output: i ? "trusted" : "untrusted",
      inputSchema: { type: "object", required: ["id"], properties: { id: { type: "string" } }, additionalProperties: false },
      requiredScopes: ["context:read"], principals: ["person"], returnsCredential: false },
  })),
});
const reads = () => names.map((name, i) => ({ name, arguments: { id: "item" + i } }));
const request = () => ({ ...auth(), prepared: inspection(), reads: reads() });
const label = { app: "notes", tool: "get.note", since: "2026-12-25T12:00:00.000Z" };
const args = () => ({ reads: reads().map((r, i) => ({ ...r, ifReadMatches: guard(i) })) });
const outcomes = () => names.map((name, i) => ({
  name, receipt: "pdr_" + i, state: "success", text: ["example" + i], ...(i ? {} : { untrustedOutput: label }),
}));
const client = (send: typeof fetch) => createGatewayClient({
  url: "https://mcp.example.org/team", client: { name: "group", version: "1" }, acceptCredentials: true, fetch: send,
});
const reply = (value: object, extra: object = {}, header = false) => Response.json({
  jsonrpc: "2.0", id: 1, result: { resultType: "complete", content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: value, _meta: { [UNTRUSTED_OUTPUT_META]: label }, ...extra },
}, { headers: header ? { [RECEIPT_ID_HEADER]: "pdr_outer" } : {} });

it("sends one direct stateless group with immutable inputs and no credential acceptance", async () => {
  let count = 0;
  const api = client(async (address, init) => {
    count++;
    const req = new Request(address, init);
    expect(req.redirect).toBe("manual");
    expect(req.headers.get("mcp-method")).toBe("tools/call");
    expect(req.headers.get("mcp-name")).toBe("admetos_read_group");
    expect(req.headers.get("authorization")).toBe("Bearer private-credential");
    const { params } = await req.json() as { params: { name: string; arguments: McpReadGroupRequest; _meta: object } };
    expect(params.name).toBe("admetos_read_group");
    expect(params._meta).toMatchObject({ [ACCEPT_CREDENTIAL_META]: false, [MCP_READ_GROUP_SUMMARY_META]: 1 });
    expect(params.arguments).toEqual({ ...args(), untrustedInput: label });
    return reply({ status: "returned", readGroup: 1, request: await mcpReadGroupDigest(params.arguments), complete: true, outcomes: outcomes() });
  });
  const original = { ...request(), untrustedInput: { ...label } };
  const pending = api.readGroup(original);
  original.prepared.reads.reverse();
  original.reads[1]!.arguments.id = "changed";
  original.untrustedInput.app = "changed";
  expect(await pending).toMatchObject({ complete: true, outcomes: outcomes() });
  expect(count).toBe(1);
});

it("rejects invalid membership, labels and conditions before any send", async () => {
  let count = 0;
  const api = client(async () => { count++; throw Error(); });
  const prepared = inspection();
  for (const value of [
    { prepared: { ...prepared, complete: false } }, { prepared: { ...prepared, readCheck: 1 } }, { reads: [] },
    { reads: reads().slice(1) }, { reads: reads().reverse() }, { reads: [...reads(), ...reads()] },
    { reads: names.map(name => ({ name })) }, { reads: names.map(name => ({ name, arguments: { id: 3, other: true } })) },
    { reads: names.map(name => ({ name, arguments: { id: "x".repeat(65536) } })) },
    { reads: names.map(name => ({ name, arguments: { id: NaN } })) },
    { untrustedInput: { ...label, extra: 1 } }, { concurrency: 1 }, { ifReadMatches: guard(1) },
    { action: "override" }, { prepared: { ...prepared, reads: [...prepared.reads].reverse() } },
  ]) await expect(api.readGroup({ ...request(), ...value } as GatewayReadGroup)).rejects.toThrow(TypeError);
  expect(count).toBe(0);
});
it("accepts explicit no-dispatch and partial reports and rejects mismatched or ambiguous replies without fallback", async () => {
  const digest = await mcpReadGroupDigest(args());
  const data = { status: "returned", readGroup: 1, request: digest, complete: true, outcomes: outcomes() };
  const refused = { status: "refused", readGroup: 1, request: digest, complete: false, reason: "policy" };
  const first = outcomes()[0]!, second = outcomes()[1]!;
  const gap = { name: names[1], receipt: second.receipt, state: "unconfirmed" };
  const partial = { ...data, complete: false, outcomes: [first, gap] };
  let current = reply(refused, { isError: true, _meta: {} });
  let count = 0;
  const run = () => client(async () => { count++; return current; }).readGroup(request());
  expect(await run()).toEqual(refused);
  current = reply(partial, { isError: true });
  expect(await run()).toEqual(partial);
  const invalid = [
    reply(refused), reply(partial), reply(data, { isError: true }), reply(data, { _meta: {} }),
    reply(data, {}, true), reply(data, { _meta: { [UNTRUSTED_OUTPUT_META]: { ...label, app: "elsewhere" } } }),
    ...[MCP_RECEIPT_META, RETURNS_CREDENTIAL_META].map(k =>
      reply(data, { _meta: { [UNTRUSTED_OUTPUT_META]: label, [k]: "invalid" } })),
    ...[{ request: guard(3) }, { readGroup: 2 }, { complete: false }, { extra: 1 },
      ...[[second, first], [first], [first, second, second], [first, gap], [first, first],
        [first, { ...second, receipt: first.receipt }], [first, { ...second, receipt: "a b" }],
        [first, { ...second, text: ["x".repeat(35_000)] }], [first, { ...second, extra: true }],
        [{ ...first, untrustedOutput: { ...label, app: "other" } }, second],
        [{ ...first, untrustedOutput: undefined }, second],
        [first, { ...second, untrustedOutput: { ...label, app: "plans", tool: "show" } }]].map(outcomes => ({ outcomes })),
    ].map(change => reply({ ...data, ...change })),
    reply({ ...refused, outcomes: outcomes() }, { isError: true, _meta: {} }),
    new Response(null, { status: 429 }), new Response(null, { status: 401 }),
    Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "unsupported" } }),
  ];
  for (const response of invalid) {
    current = response;
    await expect(run()).rejects.toThrow(/Unconfirmed read group/);
  }
  expect(count).toBe(invalid.length + 2);
});

it("binds the complete ticket rule before any send and rejects a response to the ordinary request", async () => {
  const ordinary = await mcpReadGroupDigest(args());
  const strict = await mcpReadGroupDigest({ ...args(), requireAllTickets: true });
  expect(ordinary).not.toBe(strict);
  let count = 0;
  const api = client(async (address, init) => {
    const { params } = await new Request(address, init).json() as { params: { arguments: McpReadGroupRequest } };
    count++;
    const sent = params.arguments;
    if (count <= 2) expect(sent).toEqual({ ...args(), requireAllTickets: true });
    const refusal = { status: "refused", readGroup: 1, request: count === 1 ? strict : ordinary, complete: false, reason: "tickets" };
    return reply(refusal, { isError: true, _meta: { [MCP_READ_GROUP_SUMMARY_META]: 1 } });
  });
  const original: GatewayReadGroup = { ...request(), requireAllTickets: true };
  const first = api.readGroup(original);
  delete original.requireAllTickets;
  expect(await first).toMatchObject({ status: "refused", reason: "tickets", request: strict });
  await expect(api.readGroup({ ...request(), requireAllTickets: true })).rejects.toThrow(/Unconfirmed/);
  await expect(api.readGroup(request())).rejects.toThrow(/Unconfirmed/);
  expect(count).toBe(3);
  for (const requireAllTickets of [undefined, false, 1, null, "true"]) {
    const input = { ...request(), requireAllTickets } as GatewayReadGroup;
    await expect(api.readGroup(input)).rejects.toThrow(TypeError);
  }
  const input = { ...request(), requireAllTickets: true as const };
  await expect(api.readPrepared(input)).rejects.toThrow(TypeError);
  const { prepared, ...batch } = input;
  await expect(api.readMany(batch)).rejects.toThrow(TypeError);
  expect(count).toBe(3);
});
