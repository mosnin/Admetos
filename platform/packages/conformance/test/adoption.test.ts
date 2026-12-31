import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MCP_TOOL_SCOPES_META, argumentsHash } from "@admetos/contracts";
import { captureAppContract, compareAppContracts, formatAppContract, reviewCatalog, reviewCatalogViews } from "../src/review.js";
import { runCli } from "../src/run.js";
import { app, manifest } from "./sdk-fixture.js";
import { notes } from "../templates/notes/src/contract.js";
import { jobs } from "../templates/read/src/contract.js";

const sampled = { manifest: app.manifest, listing: { tools: app.catalog } };
const next = captureAppContract(app);
const known = { schema: "same", upgrade: "contained", rollback: "contained" };
const unresolved = { schema: "unresolved", upgrade: "unresolved", rollback: "unresolved" };

it("compares caller views without merging permission sets or inferring access", async () => {
  const read = app.catalog.find(t => t.name === "read")!;
  const agentOnly = app.catalog.find(t => t.name === "write")!;
  const hidden = "private description detail";
  const alternative = {
    ...read, description: hidden, _meta: { ...read._meta, [MCP_TOOL_SCOPES_META]: ["context:write"] },
    inputSchema: { ...read.inputSchema, title: hidden },
  };
  const agent = { name: "agent", listing: { tools: [read, agentOnly] } };
  const person = { name: "person", listing: { tools: [alternative] } };
  const inspect = (...views: { name: string; listing: unknown }[]) => reviewCatalogViews({ manifest: app.manifest, views });
  const report = await inspect(person, agent);
  expect(report).toEqual(await inspect(agent, person));
  expect(report.views.map(v => [v.name, v.report.coverage])).toEqual([["agent", "view"], ["person", "view"]]);
  expect(report.tools.find(t => t.tool === "read")).toEqual({
    tool: "read", declared: true, visibleIn: ["agent", "person"], differences: ["description", "inputSchema", "scopes"],
  });
  expect(report.tools.find(t => t.tool === "write")?.visibleIn).toEqual(["agent"]);
  expect(report.tools.find(t => t.tool === "private")?.visibleIn).toEqual([]);
  expect(JSON.stringify(report)).not.toContain(hidden);
  expect((await inspect(agent, { name: "person", listing: { tools: [read] } })).sourceDigest).not.toBe(report.sourceDigest);
  await expect(inspect()).rejects.toThrow();
  await expect(inspect(agent, agent)).rejects.toThrow();
  await expect(inspect({ ...agent, name: "not a label" })).rejects.toThrow();
  await expect(inspect({ ...agent, listing: { tools: [read, read] } })).rejects.toThrow();
  await expect(inspect({ ...agent, listing: { tools: [read], nextCursor: "more" } })).rejects.toThrow();
});

it("leaves integration facts open even when the inventory matches every declaration", async () => {
  for (const product of [jobs, notes, app]) {
    const doc = captureAppContract(product);
    const report = await reviewCatalog({
      manifest: product.manifest, listing: { tools: product.catalog }, coverage: "inventory",
    }, doc);
    expect(report).toMatchObject({
      catalogReviewVersion: 1, appId: product.manifest.id, coverage: "inventory",
      candidate: { contractDigest: await argumentsHash(doc), declarationChanges: [] },
      manual: ["agents", "acceptsIfMatch", "keyArgument", "handlers"],
    });
    expect(report.tools).toEqual(doc.tools.map(t => ({
      tool: t.name, declared: true, observation: "listed", needs: [],
      candidate: { present: true, description: "same", annotations: "same", scopes: "same", input: known, output: known },
    })));
  }
});

it("distinguishes a filtered view, a complete list and a removed declaration", async () => {
  const read = app.catalog.find(t => t.name === "read")!;
  const source = { ...sampled, listing: { tools: [read] } };
  const view = await reviewCatalog(source, next);
  const all = await reviewCatalog({ ...source, coverage: "inventory" }, next);
  expect(all.sourceDigest).not.toBe(view.sourceDigest);
  expect(all.tools.filter(t => t.observation === "unlisted")).toHaveLength(4);
  expect(view.tools.filter(t => t.observation === "unobserved")).toHaveLength(4);
  expect(view.tools.find(t => t.tool === "write")).toMatchObject({
    declared: true, candidate: { input: unresolved, output: unresolved, description: "unresolved", scopes: "unresolved" },
  });
  const changed = structuredClone(next);
  changed.manifest.mcp.tools = changed.manifest.mcp.tools.filter(t => t.name !== "private");
  changed.tools = changed.tools.filter(t => t.name !== "private");
  changed.manifest.description = "A test description";
  changed.manifest.mcp.tools.find(t => t.name === "read")!.effect = "write";
  const compared = await reviewCatalog(source, changed);
  const full = await compareAppContracts(next, changed);
  expect(compared.candidate?.declarationChanges).toEqual(full.changes);
  expect(compared.tools.find(t => t.tool === "private")?.candidate).toEqual({ present: false });
});

it("reports work for an open input and an unadvertised output without copying free text or inferring scopes", async () => {
  const hidden = "PRIVATE BUILD DETAIL";
  const tools = [
    { name: "read", description: hidden, inputSchema: { type: "object", properties: {} }, extensions: { data: hidden } },
    { name: "custom.query", inputSchema: { type: "object", additionalProperties: false, properties: {} },
      _meta: { [MCP_TOOL_SCOPES_META]: ["openid"] } },
  ];
  const report = await reviewCatalog({ ...sampled, listing: { tools } }, next);
  expect(report.tools.find(t => t.tool === "read")).toMatchObject({
    needs: ["scopes","inputShape","outputShape","policyArguments","errorProfile","annotations","extensions"],
    candidate: { input: { ...unresolved, schema: "changed" }, output: unresolved, scopes: "unresolved", description: "changed" },
  });
  expect(report.tools.find(t => t.tool === "custom.query")).toMatchObject({
    declared: false, needs: ["policy","name","description","installationScopes","outputShape","errorProfile"],
    candidate: { present: false },
  });
  expect(JSON.stringify(report)).not.toContain(hidden);
});

it("separates 324 directional results and leaves old replies open when the listing omits them", async () => {
  const domains = [[0], [1], [0, 1]];
  const shape = (values: number[]) => ({
    type: "object", properties: { v: { type: "integer", enum: values } },
    required: ["v"], additionalProperties: false,
  } as const);
  const declaration = { name: "read", effect: "read" as const };
  const prior = { ...manifest, mcp: { ...manifest.mcp, tools: [declaration] } };
  const holds = (producer: number[], reader: number[]) =>
    producer.every(value => reader.includes(value)) ? "contained" : "outside";
  let checked = 0;
  for (const a of domains) for (const b of domains) for (const c of domains) for (const d of domains) {
    const old = { name: "read", inputSchema: shape(a), outputSchema: shape(b) };
    const raw = { ...next, manifest: { ...next.manifest, mcp: prior.mcp }, tools: [{
      ...next.tools.find(t => t.name === "read")!, inputSchema: shape(c), outputSchema: shape(d),
    }] };
    const source = { manifest: prior, listing: { tools: [old] } };
    const review = await reviewCatalog(source, raw);
    const entry = review.tools[0]!;
    expect(entry.candidate).toMatchObject({
      input: { upgrade: holds(a,c), rollback: holds(c,a) },
      output: { upgrade: holds(d,b), rollback: holds(b,d) },
    });
    const partial = await reviewCatalog({ manifest: prior, listing: { tools: [{ name: "read", inputSchema: shape(a) }] } }, raw);
    expect(partial.tools[0]!.candidate).toMatchObject({ input: { upgrade: holds(a,c), rollback: holds(c,a) }, output: unresolved });
    checked += 4;
  }
  expect(checked).toBe(324);
}, 15_000);

it("refuses a partial page, ambiguous inputs or the wrong product", async () => {
  const first = app.catalog[0]!;
  await expect(reviewCatalog(sampled, captureAppContract(notes))).rejects.toThrow("same application");
  for (const listing of [
    { ...sampled.listing, nextCursor: "more" }, { ...sampled.listing, unknown: true },
    { tools: [first, first] }, { tools: [{ ...first, name: "other name" }] },
    { tools: [{ ...first, inputSchema: null }] }, { tools: Array(501).fill(first) },
  ]) await expect(reviewCatalog({ ...sampled, listing })).rejects.toThrow();
  for (const raw of [
    { ...app.manifest, hidden: true }, { ...app.manifest, auth: { ...app.manifest.auth, invalid: 1 } },
    { ...app.manifest, mcp: { ...app.manifest.mcp, tools: [...app.manifest.mcp.tools, app.manifest.mcp.tools[0]] } },
  ]) await expect(reviewCatalog({ ...sampled, manifest: raw })).rejects.toThrow();
});

it("formats a private report from local files and detects a duplicate member before normalization", async () => {
  const root = await mkdtemp(join(tmpdir(), "adoption-"));
  const out: string[] = [], err: string[] = [];
  let fetched = 0;
  const run = (...args: string[]) => runCli(["--review-catalog",...args], {
    out: x => out.push(x), err: x => err.push(x),
    fetch: async () => { fetched++; throw Error("Unexpected fetch"); },
  });
  try {
    const a = join(root,"prior.json"), b = join(root,"list.json"), c = join(root,"next.json");
    await writeFile(a, JSON.stringify(app.manifest,null,4));
    await writeFile(b, JSON.stringify({ tools: app.catalog.map(t => ({ ...t, description: 'item: "title: " from a file' })) }));
    await writeFile(c, formatAppContract(next));
    expect(await run(a,b)).toBe(0);
    expect(out.shift()).toBe("demo catalog • view");
    expect(await run(a,b,c,"--inventory","--json")).toBe(0);
    expect(JSON.parse(out.at(-1)!)).toMatchObject({ coverage: "inventory", candidate: { declarationChanges: [] } });
    expect(await run(a,b,c,"--inventory","--inventory")).toBe(2);
    expect(await run(a,b,c,"--unknown")).toBe(2);
    expect(await run(a,"https://demo.example/list")).toBe(2);
    for (const body of [
      '{"tools":[],"tools":[]}', '{"tools":[],"too\\u006cs":[]}',
      '{"tools":[{"name":"read","inputSchema":{"type":"integer","type":"object"}}]}',
    ]) {
      await writeFile(b,body);
      expect(await run(a,b)).toBe(2);
    }
    expect(fetched).toBe(0);
    expect(JSON.stringify([out,err])).not.toContain("title:");
  } finally {
    await rm(root, { recursive: true });
  }
});
