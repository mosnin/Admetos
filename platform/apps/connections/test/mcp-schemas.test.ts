import { describe, expect, it, vi } from "vitest";
import { CONNECTIONS_CATALOG, type ToolSchema } from "@admetos/contracts";
import { providerShapes } from "../src/mcp-schemas.js";
import { listedToolkit, listTools } from "../src/mcp.js";
import { ALICE, BOB, gatewayPersonToken, harness, manageToken, ORG_A } from "./harness.js";

const linear = CONNECTIONS_CATALOG.find(k => k.slug === "linear")!;
const slug = "LINEAR_CREATE_LINEAR_ISSUE";
const stub = (inputSchema: Record<string, unknown>): ToolSchema => ({ slug, inputSchema, name: "Ignored", description: "Ignored" });
const valid = stub({ type: "object", properties: { title: { type: "string" } }, required: ["title"] });

describe("MCP provider metadata", () => {
  it("skips all unrelated providers before fetching schemas and still requires the current grant", async () => {
    const h = harness();
    const names = ["gmail", "googlecalendar", "googledrive", "googledocs", "googlesheets", "notion", "linear"];
    for (const name of names) await h.connected(name, "person");
    const load = vi.spyOn(h.provider, "listTools");
    const selected = new Set(["linear_list_linear_issues"]);
    const run = (id: string, selection?: Set<string>) => listTools(h.core,
      { orgId: ORG_A, principal: { kind: "person", id }, scopes: ["connections:use"] }, selection);
    expect(await run(BOB, selected)).toEqual([]);
    expect(await run(ALICE, new Set())).toEqual([]);
    expect(await run(ALICE, new Set(["absent"]))).toEqual([]);
    expect(load).not.toHaveBeenCalled();
    const first = await run(ALICE, selected);
    expect(first.map(t => t.name)).toEqual([...selected]);
    expect(load.mock.calls.map(([toolkit]) => toolkit)).toEqual(["linear"]);
    const all = await run(ALICE);
    expect(all.filter(t => selected.has(String(t.name)))).toEqual(first);
    expect(all.some(t => t.name === "linear_create_linear_issue")).toBe(true);
    expect(load.mock.calls.map(([toolkit]) => toolkit).sort()).toEqual([...names].sort());
    expect(h.provider.calls).toEqual([]);
  });

  it("shares one cold fetch per configured provider, then observes new argument names after expiry", async () => {
    const a = harness();
    const b = harness();
    const source = vi.fn(async () => [valid]);
    a.provider.listTools = source;
    b.provider.listTools = async () => [stub({ type: "object", properties: { summary: {} } })];
    const replies = await Promise.all(Array.from({ length: 16 }, () => providerShapes(a.core, linear)));
    expect(source).toHaveBeenCalledTimes(1);
    for (const r of replies) expect(r.get(slug)).toMatchObject({ properties: { title: {} }, additionalProperties: false });
    expect((await providerShapes(b.core, linear)).get(slug)?.properties).toEqual({ summary: {} });
    a.state.clock += 121_000;
    a.provider.listTools = b.provider.listTools;
    expect((await providerShapes(a.core, linear)).get(slug)?.properties).toEqual({ summary: {} });
  });

  it("refuses unreviewable or ambiguous shapes and does not learn tool names from the provider", async () => {
    const h = harness();
    const core = { ...h.core, secrets: ["fixture-marker-for-a-service-credential"] };
    for (const invalid of [
      [valid, valid], [{ ...valid, slug: "UNDECLARED_ACTION" }], [stub({ type: "object" })],
      [stub({ type: "object", properties: {}, required: ["missing"] })],
      [stub({ type: "object", properties: { id: { "x-mcp-header": "x-field" } } })],
      [stub({ type: "object", properties: { id: { $ref: "https://schema.example.org/remote" } } })],
      [stub({ type: "object", properties: { admetosOperationKey: {} } })],
      [stub({ type: "object", properties: {}, description: "fixture-marker-for-a-service-credential" })],
      [stub({ type: "object", properties: {}, description: "v".repeat(49 * 1024) })],
    ]) {
      h.provider.listTools = async () => invalid;
      expect((await providerShapes(core, linear)).size).toBe(0);
    }
    h.provider.listTools = async () => [valid];
    const tools = listedToolkit(linear, false, await providerShapes(core, linear));
    expect(tools.map(t => t.name)).toEqual(["linear_create_linear_issue"]);
    expect(JSON.stringify(tools)).not.toContain("Ignored");
  });

  it("releases concurrent readers on a deadline and can re-discover after recovery", async () => {
    const h = harness();
    const controller = new AbortController();
    h.provider.listTools = () => new Promise(() => {});
    const calls = [providerShapes(h.core, linear, controller.signal), providerShapes(h.core, linear)];
    controller.abort();
    expect((await Promise.all(calls)).map(r => r.size)).toEqual([0, 0]);
    h.provider.listTools = async () => [valid];
    expect((await providerShapes(h.core, linear)).has(slug)).toBe(true);
  });

  it("loads at most four schema sets at once and keeps the declared order", async () => {
    const h = harness();
    const names = ["gmail", "googlecalendar", "googledrive", "googledocs", "googlesheets", "notion"];
    for (const name of names) await h.connected(name, "person");
    const previous = h.provider.listTools;
    let active = 0;
    let peak = 0;
    h.provider.listTools = async k => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      const schemas = await previous(k);
      active--;
      return schemas;
    };
    const listed = await h.rpc(gatewayPersonToken(), "tools/list");
    expect(peak).toBe(4);
    expect(listed.json.result.tools.map((t: { name: string }) => t.name))
      .toEqual(CONNECTIONS_CATALOG.filter(k => names.includes(k.slug)).flatMap(k => k.tools.map(t => t.name)));
    expect((await h.rpc(gatewayPersonToken({ user: BOB }), "tools/list")).json.result.tools).toEqual([]);
  });

  it("rejects an invalid membership identity before loading any schema", async () => {
    const h = harness();
    await h.connected("linear", "person");
    const load = vi.spyOn(h.provider, "listTools");
    const malformed = await h.rpc(gatewayPersonToken({ user: "usr_other" }), "tools/list");
    expect(malformed.status).toBe(401);
    expect(malformed.json).toEqual({ error: "unauthorized" });
    expect(load).not.toHaveBeenCalled();
  });

  it("checks current required and extra fields before execution, including paid calls", async () => {
    const h = harness();
    await h.connected("linear", "person");
    h.provider.listTools = async () => [valid];
    for (const args of [{}, { title: "First", other: 1 }]) {
      const response = await h.rpc(gatewayPersonToken(), "tools/call", { name: "linear_create_linear_issue", arguments: args });
      expect(response.json.result.structuredContent.error.code).toBe("invalid_arguments");
    }
    expect((await h.call("PUT", "/v1/manage/instant", manageToken({ role: "admin" }), { enabled: true })).status).toBe(200);
    const before = h.wallet.balanceMicros(ORG_A);
    const hold = vi.spyOn(h.wallet, "hold");
    const refused = await h.rpc(gatewayPersonToken(), "tools/call", { name: "exa_search", arguments: { query: "help" } });
    expect(refused.json.result.structuredContent.error.code).toBe("provider_unavailable");
    expect(hold).not.toHaveBeenCalled();
    expect(h.wallet.balanceMicros(ORG_A)).toBe(before);
    expect(h.provider.calls).toEqual([]);
  });
});
