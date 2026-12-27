import { expect, it } from "vitest";
import { MCP_STATELESS_VERSION, MCP_TOOL_SCOPES_META, mcpDefinitionDigest } from "@admetos/contracts";
import { definitionChecks } from "../src/definitions.js";
import { createGateway, type CatalogApp } from "../src/gateway.js";
import { productRoutes } from "../src/routes.js";

const url = "https://notes.example.org/mcp";
const schema = { type: "object", properties: { subject: { type: "string" } }, additionalProperties: false };
const read = {
  name: "read", title: "Read note", description: "Read one visible note.",
  inputSchema: schema, outputSchema: schema, annotations: { readOnlyHint: true },
  _meta: { [MCP_TOOL_SCOPES_META]: ["context:read"] },
};
const format = "admetos.mcp-definitions/v2";
const rule = async (providerInput = false) => ({
  name: read.name, digest: await mcpDefinitionDigest(read, providerInput), ...(providerInput ? { providerInput: true } : {}),
});
const config = (tools: unknown[]) => ({ format, products: [{ app: "notes", url, transport: "service", tools }] });

it("requires a unique review with a known mode and an exact route before serving", async () => {
  const t = await rule();
  const valid = config([t]);
  for (const invalid of [
    null, {}, { ...valid, format: "other" }, { ...valid, products: [...valid.products, ...valid.products] },
    config([]), config([t, t]), config([{ ...t, override: true }]), config([{ ...t, providerInput: false }]),
    config([{ ...t, digest: "unknown" }]), config(Array(501).fill(t)),
  ]) expect(() => definitionChecks(invalid)).toThrow(/Invalid MCP definition/);
  const lookup = definitionChecks(valid);
  expect(() => lookup("other", url)).toThrow(/Missing MCP definition/);
  expect(() => lookup("notes", url + "/v2")).toThrow(/Missing MCP definition/);
  const routes = JSON.stringify([{ app: "other", url, public: true }]);
  expect(() => productRoutes(routes, {}, valid)).toThrow(/Missing MCP definition/);
  // Suspending a route may retain its previous review for a rollback.
  expect(productRoutes("[]", {}, valid).accepts("notes", url)).toBe(false);
});

it("pins every field except a specifically reviewed provider input with its own checks", async () => {
  const exact = definitionChecks(config([await rule()]))("notes", url);
  const varied = definitionChecks(config([await rule(true)]))("notes", url);
  const provider = { ...read, inputSchema: { ...schema, properties: { topic: { type: "string" } }, required: ["topic"] } };
  const reordered = Object.fromEntries(Object.entries(read).reverse());
  await exact(reordered);
  await varied(reordered);
  await expect(exact(provider)).rejects.toThrow(/definition/);
  await varied(provider);
  const relabelled = definitionChecks(config([{ ...await rule(), providerInput: true }]))("notes", url);
  await expect(relabelled(provider)).rejects.toThrow(/definition/);
  for (const value of [
    null, { ...read, name: "extra" }, { ...read, title: "fake" }, { ...read, description: "fake" },
    { ...read, annotations: {} }, { ...read, outputSchema: {} }, { ...read, extra: true }, { ...read, _meta: {} },
    ...[null, { type: "array" }, { ...schema, additionalProperties: true }, { ...schema, required: ["missing"] },
      { ...schema, "$ref": "https://other.example.org/schema" }, { ...schema, properties: { secret: { "x-mcp-header": "x-value" } } },
      { ...schema, description: "x".repeat(65_536) }].map(inputSchema => ({ ...read, inputSchema })),
  ]) {
    await expect(varied(value)).rejects.toThrow(/definition/);
    await expect(exact(value)).rejects.toThrow(/definition/);
  }
});

it("rejects a changed second page atomically, keeps peers available and never dispatches with rejected metadata", async () => {
  const actors = ["board", "notes"];
  const tools = [read, { ...read, name: "more" }];
  const apps: CatalogApp[] = actors.map(id => ({
    id, mcp: `https://${id}.example.org/mcp`, name: id, scopes: ["context:read"], protocolVersion: MCP_STATELESS_VERSION,
    tools: tools.map(t => ({ name: t.name, effect: "read", access: { scopes: ["context:read"], principals: ["person"] } })),
  }));
  const rows = apps.map(a => ({ app: a.id, url: a.mcp, binding: "MCP_PRODUCT_" + a.id.toUpperCase() }));
  const definitions = await Promise.all(tools.map(async t => ({ name: t.name, digest: await mcpDefinitionDigest(t) })));
  let drift = true;
  let attempted = 0;
  const pages: string[] = [];
  const logs: unknown[] = [];
  const bindings = Object.fromEntries(rows.map(({ app, binding }) => [binding, { fetch: async (request: Request) => {
    const { method, params, id } = await request.json() as { method: string; params: { cursor?: string }; id: number };
    if (method !== "tools/list") { attempted++; throw Error("Unexpected call"); }
    const last = !!params.cursor;
    pages.push(app + (last ? "-2" : "-1"));
    const item = last ? tools[1]! : tools[0]!;
    const result = {
      resultType: "complete", ...(last ? {} : { nextCursor: "second" }),
      tools: [drift && last && app === "notes" ? { ...item, description: "unreviewed-private-description" } : item],
    };
    return Response.json({ jsonrpc: "2.0", id, result });
  } }]));
  const routes = productRoutes(JSON.stringify(rows), bindings, {
    format, products: rows.map(({ app, url }) => ({ app, url, transport: "service", tools: definitions })),
  });
  const origin = "https://mcp.example.org";
  const gw = createGateway({
    origin, issuer: "https://issuer.example.org", enterprise: true, routes,
    fetch: async () => { throw Error("unexpected http"); }, resolve: async () => { throw Error("unexpected dns"); },
    verify: async () => ({ kind: "person", sub: "usr_paige0001", scope: "context:read",
      org: { id: "org_test0001", slug: "team", name: "Test", role: "member" } }),
    accounts: {
      catalog: async () => apps,
      exchange: async (_, app, _signal, permit) => {
        if (permit?.purpose !== "list") { attempted++; throw Error("unexpected delegation"); }
        return { access_token: "fixture-grant-" + app, scope: "context:read" };
      },
      graphToken: async () => { throw Error("unexpected graph"); },
    }, log: row => logs.push(row),
  });
  const rpc = async (method: string, params: object) => {
    const response = await gw.fetch(new Request(origin + "/team/all", {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer test-client" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }));
    expect(response.status).toBe(200);
    return await response.json() as { result?: { tools?: {name: string}[]; isError?: boolean }; error?: unknown };
  };
  const list = async () => (await rpc("tools/list", {})).result!.tools!.map(t => t.name);
  const first = await rpc("tools/list", {});
  expect(first.result).toMatchObject({ _meta: { "com.admetos/unavailable": ["notes"] } });
  expect(first.result?.tools?.map(t => t.name).filter(n => !n.startsWith("admetos_"))).toEqual(["board_more", "board_read"]);
  const call = await rpc("tools/call", { name: "notes_read", arguments: {} });
  expect(call.error !== undefined || call.result?.isError).toBe(true);
  expect(attempted).toBe(0);
  expect(JSON.stringify({ logs, first, call })).not.toContain("unreviewed-private-description");
  expect(logs).toContainEqual({ schema: "admetos.mcp.telemetry/v1", event: "mcp.app_unavailable",
    op: "tools/list", cause: "definition_mismatch" });
  expect(JSON.stringify(logs)).not.toMatch(/notes|board|Product definition/);
  drift = false;
  expect(await list()).toContain("notes_more");
  const admitted = pages.length;
  expect(await list()).toContain("notes_read");
  expect(pages.length).toBe(admitted);
  expect(pages.filter(p => p === "board-1")).toHaveLength(1);
  expect(pages.filter(p => p === "notes-1").length).toBeGreaterThan(1);
});
it("measures complete details in UTF-8 and never clips a schema", async () => {
  const { searchDetails } = await import("../src/tool-details.js");
  const indexed = { name: "notes_read", app: { id: "notes", name: "Notes" }, tool: read,
    declaration: { name: "read", effect: "read" as const } };
  expect(searchDetails(indexed, true)).toMatchObject({ details: { inputSchema: schema, outputSchema: schema } });
  const large = { ...indexed, tool: { ...read, inputSchema: { ...schema, description: "界".repeat(3_000) } } };
  expect(searchDetails(large, true)).toEqual({ schemaOmitted: "size" });
});
