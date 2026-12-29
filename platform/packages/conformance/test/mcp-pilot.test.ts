import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { bindMcpReadCatalog, createMcpProduct, defineMcpRead, type McpReadBindings } from "@admetos/sdk/mcp";
import { mcpDigest } from "@admetos/contracts";
import {
  buildMcpPilotListing, composeMcpServices, planMcpAdoption, prepareMcpPilot, stageMcpProduct,
  verifyMcpDiscovery, verifyMcpServices,
} from "../src/index.js";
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
  expect(result.report).toMatchObject({
    readTicket: ticket, approved: false, explicitUntrusted: ticket === "fixed-single-use" ? names : [],
  });
  expect(plain.report).not.toHaveProperty("explicitUntrusted");
  for (const tool of plain.candidate.mcp.tools) expect(tool).not.toHaveProperty("output");
  if (ticket === "single-use") for (const tool of result.candidate.mcp.tools) expect(tool).not.toHaveProperty("output");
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

it("makes only omitted untrusted defaults explicit and preserves the strict service review", async () => {
  const registry = {
    format: "admetos.mcp-definitions/v2",
    products: [{ app: "books", url: "https://books.example.org/mcp", transport: "service",
      tools: [{ name: "lookup", digest: "sha256:" + "1".repeat(64) }] }],
  };
  const names = ["get.note", "find"];
  const ticket = "fixed-single-use";
  const proposals = new Set<string>();
  for (let mask = 0; mask < 4; mask++) {
    const input = { ...original, mcp: { ...original.mcp, tools: original.mcp.tools.map((d, i) =>
      mask & (1 << i) ? { ...d, output: "untrusted" } : d) } };
    const planned = await planMcpAdoption(input);
    if (!planned.ok) throw Error("Bad legacy fixture");
    const { plan } = planned;
    for (const entry of plan.tools.slice(0, 2)) entry.access = { principals: ["person"], scopes: ["context:read"] };
    const before = structuredClone({ input, plan });
    const preview = await buildMcpPilotListing(input, plan, handlers, ticket);
    if (!preview.ok) throw Error(preview.problems.join());
    const { listing } = preview;
    const prepared = await prepareMcpPilot(input, plan, listing, [...names].reverse(), ticket);
    if (!prepared.ok) throw Error(prepared.problems.join());
    const changes = names.filter((_, i) => !(mask & (1 << i)));
    for (const report of [preview.report, prepared.report]) expect(report).toMatchObject({
      readTicket: ticket, explicitUntrusted: changes, approved: false, runtimeChecked: false,
    });
    expect(prepared.candidate.mcp.tools).toEqual(names.map((_, i) => ({
      ...original.mcp.tools[i], output: "untrusted", access: plan.tools[i]!.access, readTicket: ticket,
    })));
    for (const strip of [false, true]) {
      const manifest = structuredClone(prepared.candidate);
      if (strip) delete manifest.mcp.tools[0]!.output;
      const staged = await stageMcpProduct(manifest, { registry, listing, transport: "service" });
      if (!staged.ok) throw Error(staged.problems.join());
      const pins = {
        format: "admetos.mcp-service-pins/v1", baseDigest: await mcpDigest(registry),
        services: [{ app: input.id, firstParty: false, proposalId: staged.report.proposalId }],
      };
      const options = { registry, reviews: [{ manifest, listing }] };
      const group = await composeMcpServices(pins, options);
      if (strip) {
        expect(group.ok).toBe(false);
        continue;
      }
      if (!group.ok) throw Error(group.problems.join());
      proposals.add(group.report.proposalId);
      expect(await verifyMcpServices(pins, {
        ...options, candidate: group.candidate, expect: group.report.proposalId,
      })).toMatchObject({ ok: true, report: { reproduced: true, approved: false } });
    }
    expect({ input, plan }).toEqual(before);
  }
  expect(proposals.size).toBe(1);
  expect(execute).not.toHaveBeenCalled();
});

it.each([0, 1])("never changes an explicit trust decision on selected read %i", async index => {
  const input = { ...original, mcp: { ...original.mcp, tools: original.mcp.tools.map((d, i) =>
    index === i ? { ...d, output: "trusted" } : d) } };
  const draft = await planMcpAdoption(input);
  if (!draft.ok) throw Error("Bad fixture");
  for (const entry of draft.plan.tools.slice(0, 2)) entry.access = { principals: ["person"], scopes: ["context:read"] };
  const ticket = "fixed-single-use";
  const preview = await buildMcpPilotListing(original, await worksheet(), handlers, ticket);
  if (!preview.ok) throw Error("Bad fixture");
  expect(await buildMcpPilotListing(input, draft.plan, handlers, ticket)).toMatchObject({ ok: false });
  expect(await prepareMcpPilot(input, draft.plan, preview.listing, ["find", "get.note"], ticket)).toMatchObject({ ok: false });
});
