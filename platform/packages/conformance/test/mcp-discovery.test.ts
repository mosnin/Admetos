import { createHash } from "node:crypto";
import { prepareMcpClientGuide } from "../src/mcp-client-guide.js";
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

const workflow = (extra = "") => [
  "---", "name: admetos-app-notes", "description: Review a single shared note.", "---", "",
  "# Check access", "", "Confirm the workspace, ask before opening a note and cite only visible fields. " + extra, "",
].join("\n");

it("exports one reproducible guide after signed, isolated discovery, without sending a product call", async () => {
  const { fixture, seen } = local();
  const backup = { ...fixture, listing: structuredClone(fixture.listing) };
  const options = { instructions: workflow("Résumé.") };
  const pending = prepareMcpClientGuide(fixture, options);
  fixture.create = () => { throw Error("changed"); };
  fixture.listing = {};
  options.instructions = "changed";
  const result = await pending;
  expect(result.ok).toBe(true);
  if (!result.ok) throw Error(result.phase);
  expect(result.approved).toBe(false);
  expect(result.record).toMatchObject({ app: "notes", tools: 3, pairs: 5, probes: 4, approved: false, callsChecked: false });
  expect(result.fileDigest).toBe("sha256:" + createHash("sha256").update(result.bytes).digest("hex"));
  expect(result.fileDigest).not.toBe(result.record.guide.reviewId);
  const text = new TextDecoder().decode(result.bytes);
  expect(text).toContain("Résumé.");
  expect(text).not.toMatch(/issuer|https:|Bearer|Read one visible|inputSchema|source path/);
  const decoded = JSON.parse(text);
  expect(decoded.record).toEqual(result.record);
  expect(decoded.text).toContain("notes_tool2");
  expect(decoded.format).toBe("admetos.client-guide/v1");
  expect(seen.length).toBeGreaterThan(4);
  expect(new Set(seen)).toEqual(new Set(["tools/list"]));
  const repeated = await prepareMcpClientGuide(backup, { instructions: workflow("Résumé.") });
  expect(repeated).toEqual(result);
  const changed = await prepareMcpClientGuide(backup, { instructions: workflow("Different.") });
  if (!changed.ok) throw Error(changed.phase);
  expect(changed.record.discoveryDigest).toBe(result.record.discoveryDigest);
  expect(changed.record.guide.reviewId).not.toBe(result.record.guide.reviewId);
  expect(changed.fileDigest).not.toBe(result.fileDigest);
});

it("does not export a private guide on partial listings, invalid instructions or a failed discovery", async () => {
  const { fixture, seen } = local();
  const page = { ...fixture.listing as object, nextCursor: "unknown" };
  const invalid = { ok: false, approved: false, phase: "guide" };
  for (const text of ["invalid", workflow("Visit https://other.example/"), workflow("Try `unlisted_sibling`.")]) {
    expect(await prepareMcpClientGuide(fixture, { instructions: text })).toEqual(invalid);
  }
  const options = { instructions: workflow("Check freshness.") };
  expect(await prepareMcpClientGuide({ ...fixture, listing: page }, options)).toEqual(invalid);
  expect(seen).toEqual([]);
  expect(await prepareMcpClientGuide({ ...fixture, create: () => { throw Error("sensitive"); } }, options))
    .toEqual({ ...invalid, phase: "discovery" });
  expect(await prepareMcpClientGuide({ ...fixture, cases: [] }, options)).toEqual({ ...invalid, phase: "discovery" });
});

it("signs only bounded test memberships on closed person connections and binds them into private guide evidence", async () => {
  const { fixture, seen } = local(1);
  const { create } = fixture;
  const actor = { principal: "person", role: "owner", scopes: ["context:read"], membershipVersion: 17 } as const;
  const oauth = { ...actor, scopes: [...actor.scopes], connection: "oauth" as const };
  const cases = [
    oauth,
    { ...actor, scopes: [...actor.scopes], connection: "access-key", membershipVersion: 33 },
    { principal: "agent", scopes: ["context:read"] },
  ] satisfies NonNullable<McpDiscoveryFixture["cases"]>;
  const checked = new Set<number>();
  fixture.create = async (keys, index, signal) => {
    expect(keys.publicJwks.keys.length).toBeGreaterThan(0);
    for (const key of keys.publicJwks.keys) expect(key).not.toHaveProperty("d");
    keys.publicJwks.keys.length = 0;
    const product = await create(keys, index, signal);
    return { async fetch(request) {
      const token = decodeJwt(request.headers.get("authorization")!.slice(7));
      expect(token.client_id).toBe(["local-conformance", "admetos-access-key", "govern"][index]);
      const expected = cases[index]!;
      expect((token.org as Record<string, unknown>).membershipVersion)
        .toBe(expected.principal === "person" ? expected.membershipVersion : undefined);
      checked.add(index);
      return product.fetch(request);
    } };
  };
  expect(await verifyMcpDiscovery({ ...fixture, cases })).toMatchObject({
    ok: true, observations: cases.map(c => ({ ...c, tools: 1 })),
  });
  expect([...checked]).toEqual([0, 1, 2]);
  const generate = (version: number) => prepareMcpClientGuide({
    ...fixture, create, cases: [{ ...oauth, membershipVersion: version }, ...cases.slice(1)],
  }, { instructions: workflow("Check each current assignment.") });
  const a = await generate(17), b = await generate(18);
  if (!a.ok || !b.ok) throw Error("Signed discovery failed");
  expect(a.record.guide).toEqual(b.record.guide);
  expect(a.record.discoveryDigest).not.toBe(b.record.discoveryDigest);
  expect(a.fileDigest).not.toBe(b.fileDigest);
  const optional = async (explicit: boolean) => prepareMcpClientGuide({
    ...fixture, create, cases: [
      { principal: "person", role: "owner", scopes: ["context:read"],
        ...(explicit ? { connection: undefined, membershipVersion: undefined } : {}) },
      ...cases.slice(1),
    ],
  }, { instructions: workflow("Check each current assignment.") });
  const omitted = await optional(false);
  expect(omitted.ok).toBe(true);
  expect(await optional(true)).toStrictEqual(omitted);
  seen.length = 0;
  for (const bad of [
    ...[0, -1, 0.5, null, 2 ** 53, "17"].map(membershipVersion => ({ ...cases[0], membershipVersion })),
    { ...cases[0], connection: "customer-client" }, { ...cases[0], clientId: "external" },
    { ...cases[2], membershipVersion: 1 }, { ...cases[2], connection: "access-key" },
  ]) expect(await verifyMcpDiscovery({ ...fixture, cases: [...cases, bad] as typeof cases })).toMatchObject({
    ok: false, reason: "cases",
  });
  expect(seen).toEqual([]);
});
