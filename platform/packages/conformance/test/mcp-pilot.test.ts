import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { bindMcpReadCatalog, createMcpProduct, defineMcpRead, type McpReadBindings } from "@admetos/sdk/mcp";
import { buildMcpPilotListing, planMcpAdoption, prepareMcpPilot, verifyMcpDiscovery } from "../src/index.js";
import fixture from "./fixtures/mcp-app.json";

const original = {
  ...fixture, extension: { version: 2 },
  mcp: { url: fixture.mcp.url, tools: [
    { name: "get.note", effect: "read", target: { argument: "note" }, extension: "local" },
    { name: "find", effect: "read" }, { name: "send", effect: "external" },
  ] },
};
const execute = vi.fn(async () => { throw Error("No handler calls during discovery"); });
const note = defineMcpRead({
  description: "Fetch one note.", execute,
  input: z.strictObject({ note: z.string() }), output: z.strictObject({ title: z.string() }),
});
const find = defineMcpRead({
  description: "Find notes.", execute,
  input: z.strictObject({}), output: z.strictObject({ count: z.number() }),
});
const handlers = { find, "get.note": note } satisfies McpReadBindings;
async function worksheet() {
  const base = await planMcpAdoption(original);
  if (!base.ok) throw Error("Bad fixture");
  base.plan.tools[0]!.access = { principals: ["person", "agent"], scopes: ["context:read"] };
  base.plan.tools[1]!.access = { principals: ["person"], scopes: ["context:read"] };
  return base.plan;
}

describe("the product-owned read pilot", () => {
  it("builds a listing without a candidate, then rebinds the selected manifest for signed discovery", async () => {
    const draft = await worksheet();
    const before = JSON.stringify({ original, draft });
    const preview = await buildMcpPilotListing(original, draft, handlers);
    if (!preview.ok) throw Error(preview.problems.join());
    expect(preview).not.toHaveProperty("candidate");
    expect(preview.report).toMatchObject({
      selected: ["get.note", "find"], deferred: ["send"], source: draft.source, approved: false, runtimeChecked: false,
    });
    expect(preview.listing.tools.map(t => t.name)).toEqual(["find", "get.note"]);
    expect(await prepareMcpPilot(original, draft, preview.listing, ["get.note"])).toMatchObject({ ok: false });
    const result = await prepareMcpPilot(original, draft, preview.listing, ["get.note", "find"]);
    if (!result.ok) throw Error(result.problems.join());
    expect(result.candidate).toMatchObject({
      auth: original.auth, extension: original.extension,
      mcp: { tools: [{ ...original.mcp.tools[0], access: draft.tools[0]?.access }, { name: "find" }] },
    });
    const catalog = bindMcpReadCatalog(result.candidate, handlers);
    const discovery = await verifyMcpDiscovery({
      listing: preview.listing, manifest: result.candidate,
      create: keys => createMcpProduct({ ...keys, catalog, version: "1",
        authorize: async (_, a) => a.purpose === "list" }),
    });
    expect(discovery).toMatchObject({
      ok: true, pairs: 3, tools: 2, listingDigest: preview.report.listingDigest,
      observations: [{ principal: "person", tools: 2 }, { principal: "agent", tools: 1 }],
      approved: false, callsChecked: false,
    });
    expect(JSON.stringify({ original, draft })).toBe(before);
    expect(execute).not.toHaveBeenCalled();
  });

  it("rejects policy drift, absent schema arguments and attempted expansions before exporting", async () => {
    const draft = await worksheet();
    const invalid: McpReadBindings[] = [
      {}, { "get.note": find }, { unknown: find }, { find, send: find }, { ...handlers, send: find },
      Object.defineProperty({ find }, "hidden", { value: find }), { "get.note": { ...note } },
    ];
    for (const bindings of invalid) expect(await buildMcpPilotListing(original, draft, bindings)).toMatchObject({ ok: false });
    expect(await buildMcpPilotListing({ ...original, extension: { version: 3 } }, draft, handlers)).toMatchObject({ ok: false });
    draft.tools[0]!.access = null;
    expect(await buildMcpPilotListing(original, draft, handlers)).toMatchObject({ ok: false });
    const broken = defineMcpRead({ description: "No", execute, input: z.object({}), output: z.strictObject({}) });
    const result = await buildMcpPilotListing(original, draft, { find: broken });
    expect(result).toMatchObject({ ok: false });
    expect(result).not.toHaveProperty("listing");
    expect(execute).not.toHaveBeenCalled();
  });
});

it.each(["single-use", "fixed-single-use"] as const)("stages and checks the signed namespace for %s reads", async ticket => {
  const draft = await worksheet();
  const names = ["get.note", "find"];
  const preview = await buildMcpPilotListing(original, draft, handlers, ticket);
  if (!preview.ok) throw Error(preview.problems.join());
  expect(preview.report.readTicket).toBe(ticket);
  const result = await prepareMcpPilot(original, draft, preview.listing, names, ticket);
  const plain = await prepareMcpPilot(original, draft, preview.listing, names);
  if (!result.ok || !plain.ok) throw Error("Missing candidates");
  expect(result.report).toMatchObject({ readTicket: ticket, approved: false });
  expect(result.report.definitionDigest).not.toBe(plain.report.definitionDigest);
  expect(result.report.registeredBinding).not.toBe(plain.report.registeredBinding);
  const catalog = bindMcpReadCatalog(result.candidate, handlers);
  expect(catalog.mcp.tools.map(t => t.readTicket)).toEqual([ticket, ticket]);
  const config = { version: "1", catalog, authorize: () => true };
  expect(() => createMcpProduct(config)).toThrow(/redemptions/);
  expect(() => createMcpProduct({ ...config, redemptions: {} as never })).toThrow(/redemptions/);
  const discovery = await verifyMcpDiscovery({
    listing: preview.listing, manifest: result.candidate,
    create: keys => createMcpProduct({ ...keys, ...config, redemptions: { async redeem() { throw Error(); } } }),
  });
  expect(discovery).toMatchObject({ ok: true, pairs: 3, tools: 2, approved: false });
  for (const wrong of [null, "", true, "other"]) {
    expect(await buildMcpPilotListing(original, draft, handlers, wrong as never)).toMatchObject({ ok: false });
    expect(await prepareMcpPilot(original, draft, preview.listing, names, wrong as never)).toMatchObject({ ok: false });
  }
});
