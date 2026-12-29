import { expect, it } from "vitest";
import { MCP_ACCESS_VERSION, MCP_CATALOG_PAGE_BYTES, MCP_STATELESS_VERSION, mcpDigest } from "@admetos/contracts";
import { openDirectory } from "../src/mcp-directory-wire.js";
import { encodeMcpDirectory, MCP_DIRECTORY_TYPE, parseJson, readMcpDirectory } from "../src/mcp-wire.js";

declare const process: { env: Record<string, string | undefined> };

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const length = (wire: string) => new TextEncoder().encode(wire).length;
const bytes = (value: unknown) => length(JSON.stringify(value));
const shape = (name: string, trusted = false) => ({
  name, effect: "read", output: trusted ? "trusted" : "untrusted",
  access: { principals: ["person"], scopes: ["drive:read"] },
});
const grant = (id: string, n: number) => ({
  id, name: "Répertoire", mcp: "https://" + id + ".example.org/mcp", protocolVersion: MCP_STATELESS_VERSION,
  scopes: ["drive:read"], restricted: true,
  tools: Array.from({ length: n }, (_, i) => shape("read_" + i, i % 3 === 1)),
});
const base = { accessVersion: MCP_ACCESS_VERSION, org: { id: "org_a", slug: "acme", name: "開発" } };
const make = (n = 12) => ({ ...base, apps: [grant("one", n), grant("two", n)] });
const open = (wire: string) => openDirectory(wire, length(wire), parseJson);
const read = (wire: string) => readMcpDirectory(new Response(wire));
type Frame = [number, { apps: { tools: unknown[][] }[] }];

it("recovers the complete ordered declaration for every two-policy assignment with ten names", async () => {
  const samples = [];
  for (let mask = 0; mask < 1024; mask++) {
    const product = grant("one", 10);
    product.tools = product.tools.map(({ name }, i) => shape(name, !!(mask & (1 << i))));
    const source = { ...base, apps: [product] };
    const { contentType, bytes: wire, expanded } = encodeMcpDirectory(source);
    if (contentType !== MCP_DIRECTORY_TYPE || expanded !== bytes(source)) throw Error("Packing " + mask);
    const packed = text(wire);
    const recovered = open(packed);
    if (recovered.expanded !== expanded || JSON.stringify(recovered.body) !== JSON.stringify(source)) throw Error("Opening " + mask);
    samples.push([expanded, wire.length, (JSON.parse(packed) as Frame)[1].apps[0]!.tools.map(([, item]) => typeof item === "number" ? item : -1)]);
  }
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_DIRECTORY_SHAPES " + JSON.stringify({
    count: samples.length, digest: await mcpDigest(samples),
  }));
}, 15_000);

it("preserves sparse page positions, private input limits and page metadata", async () => {
  const current = { ...grant("drive", 500), inputLimits: { folder: ["一", "two", "three"] } };
  const body = { ...base, projection: 1, view: "read", entries: [{ id: "app" }, current, { id: "last" }], page: 1, next: "last" };
  const packed = encodeMcpDirectory(body);
  expect(packed.contentType).toBe(MCP_DIRECTORY_TYPE);
  expect(packed.bytes.length).toBeLessThan(bytes(body) / 4);
  const wire = text(packed.bytes);
  const stream = new ReadableStream({ start(ctrl) {
    for (let i = 0; i < packed.bytes.length; i += 19) ctrl.enqueue(packed.bytes.slice(i, i + 19));
    ctrl.close();
  } });
  expect(await readMcpDirectory(new Response(stream))).toEqual({ body, expanded: bytes(body), bytes: packed.bytes.length });
  expect(wire).toContain('["read_3",0]');
  expect(wire).toContain('"folder":["一","two","three"]');
  const dense = { ...base, apps: Array.from({ length: 24 }, (_, i) => grant("product" + i, 500)) };
  const result = open(text(encodeMcpDirectory(dense).bytes));
  expect(result.expanded).toBe(bytes(dense));
  expect(JSON.stringify(result.body)).toBe(JSON.stringify(dense));
}, 15_000);

it("falls back on small, old, browse, unsupported and unprofitable projections", () => {
  const unique = grant("many", 18);
  unique.tools.forEach((t, i) => Object.assign(t, { target: { argument: "field_" + i } }));
  for (const value of [
    make(1), make(2), { ...base, apps: [unique] }, make(501), { ...make(), accessVersion: 2 },
    { ...base, apps: [{ ...grant("old", 15), tools: grant("old", 15).tools.map(t => ({ ...t, access: undefined })) }] },
    { ...make(), view: "browse" }, { ...make(), entries: [] },
    { ...base, apps: [{ ...grant("old", 16), protocolVersion: undefined }] },
    { ...base, apps: Array.from({ length: 25 }, (_, i) => grant("app" + i, 20)) },
  ]) {
    const reply = encodeMcpDirectory(value);
    expect(reply.contentType).toBe("application/json");
    expect(text(reply.bytes)).toBe(JSON.stringify(value));
  }
});

it("checks the combined expanded byte limit before the gateway validates repeated policy values", async () => {
  const body = { ...make(500), padding: "" };
  for (const app of body.apps) for (const tool of app.tools) Object.assign(tool, { detail: "" });
  const spare = MCP_CATALOG_PAGE_BYTES - bytes(body);
  const detail = "界".repeat(Math.floor(spare / 3000));
  for (const app of body.apps) for (const tool of app.tools) Object.assign(tool, { detail });
  body.padding = "x".repeat(MCP_CATALOG_PAGE_BYTES - bytes(body));
  const packed = encodeMcpDirectory(body);
  expect(packed.expanded).toBe(MCP_CATALOG_PAGE_BYTES);
  expect(packed.bytes.length).toBeLessThan(64 * 1024);
  const wire = text(packed.bytes);
  expect((await read(wire)).expanded).toBe(MCP_CATALOG_PAGE_BYTES);
  await expect(read(wire.replace('"padding":"', '"padding":"x'))).rejects.toThrow();
  body.padding += "x";
  expect(encodeMcpDirectory(body).contentType).toBe("application/json");
  await expect(read(" ".repeat(MCP_CATALOG_PAGE_BYTES + 1))).rejects.toThrow();
  const cancelled = AbortSignal.abort();
  await expect(readMcpDirectory(new Response(wire), cancelled)).rejects.toThrow();
});

it("rejects malformed, chained, cross-product and noncanonical frames", async () => {
  const wire = text(encodeMcpDirectory(make()).bytes);
  const change = (mutate: (list: unknown[][]) => void) => {
    const frame = JSON.parse(wire) as Frame;
    mutate(frame[1].apps[1]!.tools);
    return JSON.stringify(frame);
  };
  const refused = [
    wire + " ", "\ufeff" + wire, wire.replace("[1,", "[2,"), wire.replace("[1,", "[1.0,"),
    wire.replace('"accessVersion":1', '"accessVersion":1,"accessVersion":1'), wire.slice(0, -1),
    change(list => { list[0]![1] = 0; }), change(list => { list[0]![1] = 2; }),
    change(list => { list[3]![1] = 2; }), change(list => { list[2]![0] = null; }),
    change(list => { list[2]!.push(false); }), change(list => { list.length = 0; }),
    change(list => { list.push(...Array(501).fill(["tail", 0])); }),
    ...[-1, 0.2, 2, 3, 99, false, null, "0", [], {}, { name: "renamed", effect: "write" }].map(ref =>
      change(list => { list[2]![1] = ref; })),
  ];
  for (const item of refused) await expect(read(item)).rejects.toThrow();
});
