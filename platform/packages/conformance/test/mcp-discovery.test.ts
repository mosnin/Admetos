import { describe, it, expect } from "vitest";
import { z } from "zod";
import { decodeJwt } from "jose";
import { type McpDiscoveryFixture, verifyMcpDiscovery } from "../src/mcp-discovery.js";
import { createMcpProduct, defineMcpCatalog, defineMcpTool } from "@admetos/sdk/mcp";
import { mcpDigest } from "@admetos/contracts";
import manifest from "./fixtures/mcp-app.json";

function local(count = 3, restricted = false) {
  const tools = Array.from({ length: count }, (_, index) => defineMcpTool({
    policy: {
      name: "tool" + index, effect: "read", output: "untrusted",
      access: { scopes: [index === 1 ? "org:read" : "context:read"], principals: index === 1 ? ["person"] : ["agent", "person"],
        ...(restricted ? { personRoles: ["owner" as const] } : {}) },
    },
    description: "Read one visible record.",
    input: z.strictObject({}), output: z.strictObject({}),
    execute: async () => { throw Error("No calls"); },
  }));
  const catalog = defineMcpCatalog(manifest.id, manifest.mcp.url, tools);
  const seen: string[] = [];
  const fixture: McpDiscoveryFixture = {
    manifest: { ...manifest, auth: { ...manifest.auth, ...catalog.auth }, mcp: catalog.mcp },
    listing: { tools: tools.map(t => t.wire) },
    create(keys) {
      const app = createMcpProduct({ ...keys, catalog, version: "1", authorize: async principal => principal.org.role !== "member" });
      return {
        async fetch(req) {
          const token = decodeJwt(req.headers.get("authorization")!.slice(7));
          expect(token.admetos_mcp).toMatchObject({ purpose: "list" });
          expect(req.url).toBe(manifest.mcp.url);
          expect(req.redirect).toBe("manual");
          seen.push((await req.clone().json() as { method: string }).method);
          return app.fetch(req);
        },
      };
    },
  };
  return { fixture, seen, tools };
}

describe("in-process product discovery", () => {
  it("exercises all minimal grants and per-principal unions, including pagination", async () => {
    const { fixture, seen, tools } = local(103);
    const result = await verifyMcpDiscovery(fixture);
    expect(result).toMatchObject({
      ok: true, tools: 103, pairs: 205, approved: false, callsChecked: false,
      observations: [
        { principal: "person", scopes: ["context:read", "org:read"], pages: 2, tools: 103 },
        { principal: "person", scopes: ["context:read"], pages: 2, tools: 102 },
        { principal: "person", scopes: ["org:read"], pages: 1, tools: 1 },
        { principal: "agent", scopes: ["context:read"], pages: 2, tools: 102 },
      ],
    });
    // Seven pages for the original scopes, six for complementary
    // subsets and eight missing or mismatched selection refusals.
    expect(seen).toEqual(Array(21).fill("tools/list"));
    const ordered = [...tools].sort((a, b) => a.declaration.name < b.declaration.name ? -1 : 1);
    expect(result).toMatchObject({ listingDigest: await mcpDigest(ordered.map(t => t.wire)) });
    const reordered = await verifyMcpDiscovery({ ...fixture, listing: [...tools].reverse().map(t => t.wire) });
    expect(reordered).toEqual(result);
    expect(JSON.stringify(result)).not.toMatch(/https:|Bearer|visible record|tool0/);
  });

  it("accepts narrower product ACLs with separate positive coverage for every pair", async () => {
    const { fixture, seen } = local();
    fixture.cases = [
      { principal: "person", role: "member", scopes: ["context:read"], expected: [] },
      { principal: "person", role: "owner", scopes: ["context:read", "org:read"] },
      { principal: "agent", scopes: ["context:read"] },
    ];
    expect(await verifyMcpDiscovery(fixture)).toMatchObject({
      ok: true, observations: [{ tools: 0 }, { tools: 3 }, { tools: 2 }],
    });
    seen.length = 0;
    const cases = fixture.cases.slice(0, 2);
    expect(await verifyMcpDiscovery({ ...fixture, cases })).toEqual({ ok: false, reason: "coverage" });
    for (const other of [
      { principal: "agent" as const, scopes: ["context:read" as const], expected: ["tool1"] },
      { principal: "agent" as const, scopes: ["context:read" as const, "drive:write" as const] },
    ]) expect(await verifyMcpDiscovery({ ...fixture, cases: [...cases, other] })).toEqual({ ok: false, reason: "cases", index: 2 });
    expect(seen).toHaveLength(0);
  });

  it("never treats a partial, inconsistent or timed-out traversal as review evidence", async () => {
    const { fixture, tools } = local();
    const wire = tools.map(t => t.wire);
    const listed = (result: Record<string, unknown>) => verifyMcpDiscovery({ ...fixture,
      create: () => ({ async fetch(req) {
        const { id } = await req.json() as { id: number };
        return Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...result } });
      } }),
    });
    expect(await listed({ tools: wire.slice(0, -1) })).toEqual({ ok: false, reason: "missing", index: 0, tool: "tool2" });
    expect(await listed({ tools: [{ ...wire[0], description: "fixture-private" }] }))
      .toEqual({ ok: false, reason: "metadata", index: 0, tool: "tool0" });
    expect(await listed({ tools: [{ name: "private" }] })).toEqual({ ok: false, reason: "unexpected", index: 0 });
    expect(await listed({ tools: [], nextCursor: "loop" })).toEqual({ ok: false, reason: "fixture", index: 0 });
    expect(await listed({ tools: [...wire, ...wire] })).toEqual({ ok: false, reason: "fixture", index: 0 });
    expect(await verifyMcpDiscovery({ ...fixture, listing: undefined })).toMatchObject({ ok: false, reason: "review" });
    let aborted = false;
    const result = await verifyMcpDiscovery({
      ...fixture, timeoutMs: 10, create: (_keys, _i, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => { aborted = true; reject(Error("fixture-private")); });
      }),
    });
    expect(result).toEqual({ ok: false, reason: "deadline", index: 0 });
    expect(aborted).toBe(true);
  });
});

it("requires complete signed role coverage including negative grants with the right scopes", async () => {
  const { fixture } = local(1, true);
  expect(await verifyMcpDiscovery(fixture)).toMatchObject({ ok: true, pairs: 2, observations: [
    { principal: "person", role: "member", tools: 0 },
    { principal: "person", role: "admin", tools: 0 },
    { principal: "person", role: "owner", tools: 1 },
    { principal: "agent", tools: 1 },
  ] });
  const cases = [
    { principal: "person" as const, role: "owner" as const, scopes: ["context:read" as const] },
    { principal: "agent" as const, scopes: ["context:read" as const] },
  ];
  expect(await verifyMcpDiscovery({ ...fixture, cases })).toEqual({ ok: false, reason: "coverage" });
  expect(await verifyMcpDiscovery({ ...fixture, cases: [...cases,
    { principal: "person", role: "admin", scopes: ["context:read"], expected: ["tool0"] },
  ] })).toEqual({ ok: false, reason: "cases", index: 2 });
});
it("detects a product that carries over a wider view, skips the signed extension or fails for an unrelated reason", async () => {
  const { fixture, tools } = local();
  for (const mode of ["stale", "omit", "unrelated", "mixed", "refusal-data"] as const) {
    const actual = await verifyMcpDiscovery({ ...fixture, async create(...args) {
      const product = await fixture.create(...args);
      return { async fetch(req) {
        const selection = decodeJwt(req.headers.get("authorization")!.slice(7)).admetos_mcp_selection as { bits: string } | undefined;
        const unrelated = mode === "unrelated" || mode === "mixed" || mode === "refusal-data";
        if (mode === "stale" ? selection?.bits !== "Bw" : !selection) {
          const result = { tools: tools.map(t => t.wire), resultType: "complete" };
          const error = { code: mode === "unrelated" ? -32602 : -32001, message: "Denied" };
          if (mode === "refusal-data") return Response.json({ jsonrpc: "2.0", id: 1, result }, { status: 401 });
          return Response.json({ jsonrpc: "2.0", id: 1, ...(unrelated ? { error } : {}),
            ...(!unrelated || mode === "mixed" ? { result } : {}) }, { status: unrelated ? 400 : 200 });
        }
        return product.fetch(req);
      } };
    } });
    expect(actual, mode).toMatchObject({ ok: false, index: 0, reason: mode === "stale" ? "unexpected" : "selection" });
  }
});
