import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { AppContract, argumentsHash, canonicalJson, toolsDigest } from "@admetos/contracts";
import { defineApp, z } from "@admetos/sdk/app";
import { app, manifest } from "./sdk-fixture.js";
import { runCli } from "../src/run.js";
import { captureAppContract, compareAppContracts, formatAppContract, readAppContract } from "../src/review.js";
import { readerDirections } from "../src/shape-inclusion.js";
import { notes } from "../templates/notes/src/contract.js";

type Tool = AppContract["tools"][number];
type Shape = Tool["inputSchema"];
function entry(contract: AppContract, name: string) {
  return contract.tools.find((t) => t.name === name)!;
}

function shape(properties: Shape["properties"], required: string[] = []): Shape {
  return { type: "object", properties, required, additionalProperties: false };
}

it("captures the normalized private description with no runtime closures and stable review bytes", async () => {
  for (const definition of [app, notes]) {
    const doc = captureAppContract(definition);
    expect(doc.manifest).toEqual(definition.manifest);
    expect(doc.tools.map((t) => t.name)).toEqual(Object.keys(definition.tools).sort());
    const file = formatAppContract(doc);
    expect(file).toBe(formatAppContract(readAppContract(file.replaceAll("\n", "\r\n"))));
    expect(readAppContract(canonicalJson(doc))).toEqual(doc);
    const reordered = { tools: doc.tools, manifest: doc.manifest, contractVersion: 1 as const };
    expect(formatAppContract(reordered)).toBe(file);
    const report = await compareAppContracts(doc, reordered);
    expect(report).toMatchObject({ reviewVersion: 1, status: "unchanged", changes: [] });
    expect(report.candidate).toEqual(report.baseline);
    expect(report.candidate.toolsDigest).toBe(await toolsDigest(doc.manifest.mcp.tools));
    expect(report.candidate.contractDigest).toBe(await argumentsHash(doc));
    expect(Object.keys(doc).sort()).toEqual(["contractVersion", "manifest", "tools"]);
  }
});

it("surfaces an agent, key, scope or precondition change under an identical installation pin", async () => {
  const before = captureAppContract(app), after = structuredClone(before);
  entry(after, "private").agents = true;
  entry(after, "write").acceptsIfMatch = false;
  entry(after, "read").scopes = ["context:read", "context:write"];
  delete entry(after, "change").keyArgument;
  const report = await compareAppContracts(before, after);
  expect(report.changes).toEqual([
    { area: "tool", tool: "change", field: "keyArgument", kind: "removed" },
    { area: "tool", tool: "private", field: "agents", kind: "enabled" },
    { area: "tool", tool: "read", field: "scopes", kind: "changed" },
    { area: "tool", tool: "write", field: "acceptsIfMatch", kind: "disabled" },
  ]);
  expect(report.baseline.toolsDigest).toBe(report.candidate.toolsDigest);
  expect(report.baseline.contractDigest).not.toBe(report.candidate.contractDigest);
  expect(report.status).toBe("changed");
});

it("uses the platform pin rules for removals, additions, loosening and tightening", async () => {
  const before = captureAppContract(app), after = structuredClone(before);
  const policy = after.manifest.mcp.tools;
  policy.find((x) => x.name === "write")!.effect = "destructive";
  policy.find((x) => x.name === "remove")!.effect = "write";
  // Rename a tool in place. Preserve matching sorted declarations and catalog.
  entry(after, "private").name = "private2";
  policy.find((x) => x.name === "private")!.name = "private2";
  const report = await compareAppContracts(before, after);
  expect(report.changes).toEqual([
    { area: "policy", tool: "private", kind: "removed", fields: ["effect", "target"], pendingIfPinned: false },
    { area: "policy", tool: "private2", kind: "added", fields: ["effect", "target"], pendingIfPinned: true },
    { area: "policy", tool: "remove", kind: "loosened", fields: ["effect"], pendingIfPinned: true },
    { area: "policy", tool: "write", kind: "tightened", fields: ["effect"], pendingIfPinned: true },
  ]);
  expect(report.baseline.toolsDigest).not.toBe(report.candidate.toolsDigest);
  expect(JSON.stringify(report)).not.toContain("argument");
});

it("keeps a declared inverse tied to the observed arguments and its conditional write", async () => {
  const before = captureAppContract(app), candidate = structuredClone(before);
  const declared = candidate.manifest.mcp.tools.find((t) => t.name === "change")!;
  declared.observe = { tool: "read", arguments: { urn: "/arguments/urn" }, precondition: "etag" };
  declared.compensation = { tool: "write", arguments: {
    urn: "/arguments/urn", version: "/result/version", title: "/result/previous",
  } };
  expect((await compareAppContracts(before, candidate)).changes).toMatchObject([
    { area: "policy", tool: "change", fields: ["compensation", "observe"], pendingIfPinned: true },
  ]);
  entry(candidate, "write").acceptsIfMatch = false;
  await expect(compareAppContracts(before, candidate)).rejects.toThrow();
  entry(candidate, "write").acceptsIfMatch = true;
  declared.observe.arguments.unknown = "/arguments/urn";
  await expect(compareAppContracts(before, candidate)).rejects.toThrow();
});

it("records manifest, lifecycle and endpoint changes without disclosing proposed values", async () => {
  const before = captureAppContract(app), after = structuredClone(before);
  after.manifest.auth.redirectUris.push("https://keep-private.example/callback");
  after.manifest.mcp.url += "/keep-private";
  after.manifest.links.push({ pattern: "keep-private.example" });
  after.manifest.events.subscribes[0]!.endpoint += "/keep-private";
  after.manifest.onboarding = { intentUrl: "https://keep-private.example/setup" };
  after.tools[0]!.description = "keep-private";
  const result = await compareAppContracts(before, after);
  expect(result.changes.filter((c) => c.area === "manifest").map((c) => c.field)).toEqual([
    "auth.redirectUris", "events.subscribes", "links", "mcp.url", "onboarding",
  ]);
  expect(result.changes).toHaveLength(6);
  expect(JSON.stringify(result)).not.toContain("keep-private");
});

it("distinguishes the four directions, including a newly optional field on a closed response", async () => {
  const base = captureAppContract(app);
  const t = entry(base, "private");
  t.inputSchema = shape({ urn: { type: "string" } }, ["urn"]);
  t.outputSchema = shape({ value: { type: "integer" } }, ["value"]);
  const next = structuredClone(base);
  for (const field of ["inputSchema", "outputSchema"] as const) {
    entry(next, "private")[field].properties.optional = { type: "boolean" };
  }
  const report = await compareAppContracts(base, next);
  expect(report.changes).toEqual([
    { area: "schema", tool: "private", field: "inputSchema", upgrade: "contained", rollback: "outside" },
    { area: "schema", tool: "private", field: "outputSchema", upgrade: "outside", rollback: "contained" },
  ]);
  entry(next, "private").inputSchema.properties.urn = { type: "string", pattern: "^new-" };
  entry(next, "private").outputSchema.properties.value = { $ref: "https://example.invalid/never" };
  const unknown = await compareAppContracts(base, next);
  expect(unknown.changes.every((c) => c.area === "schema" && c.upgrade === "unresolved" && c.rollback === "unresolved")).toBe(true);
});

it("does not mistake wire equality for equivalent handlers or refinements", async () => {
  const make = (deny: boolean) => defineApp({ manifest, tools: {
    small: {
      description: "Read", scopes: ["context:read"], policy: { effect: "read" },
      input: z.strictObject({ n: z.string().refine((value) => !deny || value !== "x") }),
      output: z.strictObject({ seen: z.boolean() }),
    },
  } });
  const first = make(false), second = make(true);
  expect(first.tools.small.input.safeParse({ n: "x" }).success).toBe(true);
  expect(second.tools.small.input.safeParse({ n: "x" }).success).toBe(false);
  expect((await compareAppContracts(captureAppContract(first), captureAppContract(second))).status).toBe("unchanged");
});

it("returns schema failures for malformed web, loopback and object URLs", () => {
  const base = captureAppContract(notes);
  for (const edit of [
    (m: AppContract["manifest"]) => { m.homepage = "invalid"; },
    (m: AppContract["manifest"]) => { m.mcp.url = "invalid"; },
    (m: AppContract["manifest"]) => { m.auth.native = { redirectUris: ["http://["] }; },
    (m: AppContract["manifest"]) => { m.objects[0]!.url = "https://[/{id}"; },
  ]) {
    const changed = structuredClone(base);
    edit(changed.manifest);
    expect(AppContract.safeParse(changed).success).toBe(false);
  }
});

it("rejects incomplete coverage, malformed declarations, lossy parsing and incomparable apps", async () => {
  const base = captureAppContract(app);
  const edits: ((x: AppContract) => void)[] = [
    (x) => { x.tools.pop(); }, (x) => { x.tools[0] = x.tools[1]!; },
    (x) => { x.tools.reverse(); x.manifest.mcp.tools.reverse(); },
    (x) => { x.manifest.mcp.tools[0]!.name = "different"; },
    (x) => { x.manifest.mcp.tools[0]!.target = { argument: "missing" }; },
    (x) => { x.manifest.mcp.url += "?query"; },
    (x) => { x.manifest.publisher.firstParty = undefined as never; },
    (x) => { Object.assign(x.manifest.auth, { mystery: "future" }); },
    (x) => { delete x.manifest.auth.agents; },
    (x) => { x.tools[0]!.scopes = ["openid"]; },
    (x) => { x.tools[0]!.scopes.push(x.tools[0]!.scopes[0]!); },
    (x) => { x.tools[0]!.description = "  "; },
    (x) => { x.tools[0]!.keyArgument = "version"; },
    (x) => { entry(x, "read").keyArgument = "urn"; },
    (x) => { x.tools[0]!.inputSchema.anyOf = []; },
    (x) => { x.tools[0]!.inputSchema.properties.urn = null as never; },
    (x) => { x.tools[0]!.outputSchema.required = ["outside"]; },
    (x) => { x.tools[0]!.inputSchema.required = ["urn", "urn"]; },
    (x) => { x.tools[0]!.inputSchema.deep = Array.from({ length: 66 }).reduce((a) => [a], "x" as unknown); },
    (x) => { x.tools[0]!.outputSchema.literal = Infinity; },
    (x) => { Object.assign(x, { unknown: "not recognized" }); },
  ];
  for (const edit of edits) {
    const changed = structuredClone(base);
    edit(changed);
    await expect(compareAppContracts(base, changed)).rejects.toThrow();
  }
  await expect(compareAppContracts(base, captureAppContract(notes))).rejects.toThrow("same application");
  const wire = canonicalJson(base);
  for (const value of [wire.replace('{"contractVersion":1', '{"contractVersion":2,"contractVersion":1'),
    wire.replace('"contractVersion":1', '"contractVersion":2'), wire + " {}", "{}", "null", "a" + wire]) {
    expect(() => readAppContract(value)).toThrow();
  }
});

it("round-trips large contracts in compact form without widening the size limit", () => {
  const document = captureAppContract(app);
  document.tools[0]!.inputSchema.description = "a".repeat(525_000);
  const rendered = formatAppContract(document);
  expect(rendered).toBe(canonicalJson(document));
  expect(readAppContract(rendered)).toEqual(document);
  expect(() => readAppContract("a".repeat(16 * 1024 * 1024 + 1))).toThrow(/16 MiB/);
});

it("checks integer ranges without expanding their values, finite sets, null and unsupported keywords", () => {
  const direction = (left: Record<string, unknown>, right: Record<string, unknown>) => readerDirections(shape({ v: left }), shape({ v: right }), false);
  const integer = { type: "integer" };
  const finite = { ...integer, enum: [-1, 0, 1] };
  const range = { ...integer, minimum: -1, maximum: 1 };
  expect(direction(finite, range)).toEqual({ upgrade: "contained", rollback: "contained" });
  expect(direction({ ...integer, const: 4 }, finite)).toEqual({ upgrade: "outside", rollback: "outside" });
  expect(direction(integer, { type: "number" })).toEqual({ upgrade: "contained", rollback: "outside" });
  expect(direction({ type: "number", enum: [1.5] }, integer).upgrade).toBe("outside");
  expect(direction({ ...integer, minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }, finite).upgrade).toBe("outside");
  expect(direction({ type: "null" }, { type: "null", const: null }).upgrade).toBe("contained");
  expect(direction({ type: "boolean" }, { type: "boolean", const: true }).upgrade).toBe("outside");
  expect(direction({ type: "string" }, { type: "string", const: "abc" }).upgrade).toBe("outside");
  expect(direction({ type: "string", const: "abc" }, { type: "string" }).upgrade).toBe("contained");
  for (const invalid of [
    {}, { type: ["number"] }, { ...integer, enum: [] }, { ...integer, enum: [1, 1] },
    { ...integer, const: 0, enum: [0] }, { ...integer, minimum: 3, maximum: 0 }, { ...integer, minimum: 0.1 },
    { ...integer, maximum: Number.MAX_SAFE_INTEGER+1 }, { ...integer, maximum: 1, enum: [1] },
    { ...integer, exclusiveMinimum: 1 }, { type: "object" }, { type: "array" }, { ...integer, const: "a" },
  ]) expect(direction(invalid, integer).upgrade).toBe("unresolved");
  const known = shape({ n: integer });
  for (const key of ["dependentRequired", "minProperties", "$id", "$schema"]) {
    expect(readerDirections(known, { ...known, [key]: "unfamiliar" }, false).upgrade).toBe("unresolved");
  }
});

it("checks every pair of closed two-field finite languages against value enumeration", () => {
  // 7 choices per field. Absent, optional or required over a, b or both.
  const fields = ["left", "right"];
  const choices = [0, 1, 2, 3, 4, 5, 6];
  const forms = choices.flatMap((x) => choices.map((y) => {
    const spec = shape({});
    const permitted: (string | undefined)[][] = [];
    for (const [i, mode] of [x, y].entries()) {
      const field = fields[i]!;
      if (!mode) { permitted.push([undefined]); continue; }
      const options = [["a"], ["b"], ["a", "b"]][(mode-1) % 3]!;
      spec.properties[field] = { type: "string", enum: options };
      if (mode > 3) spec.required!.push(field);
      permitted.push(mode > 3 ? options : [...options, undefined]);
    }
    const values = new Set(permitted[0]!.flatMap((left) => permitted[1]!.map((right) => JSON.stringify({ left, right }))));
    return { spec, values };
  }));
  const counts = [0, 0, 0, 0];
  const actual = (a: Set<string>, b: Set<string>) => [...a].every((v) => b.has(v)) ? "contained" : "outside";
  for (const a of forms) for (const b of forms) {
    const forward = actual(a.values, b.values), back = actual(b.values, a.values);
    expect(readerDirections(a.spec, b.spec, false)).toEqual({ upgrade: forward, rollback: back });
    expect(readerDirections(a.spec, b.spec, true)).toEqual({ upgrade: back, rollback: forward });
    const i = Number(forward === "contained") + 2*Number(back === "contained");
    counts[i] = counts[i]! + 1;
  }
  expect(counts).toEqual([1728, 312, 312, 49]);
});

it("compares only local files and signals drift without printing descriptions or values", async () => {
  const dir = await mkdtemp(join(tmpdir(), "app-review-"));
  const first = join(dir, "one.json"), second = join(dir, "two.json");
  const output: string[] = [], errors: string[] = [];
  const run = (args: string[]) => runCli(["--compare", ...args], {
    out: (s) => output.push(s), err: (s) => errors.push(s), fetch: async () => { throw new Error("Unexpected fetch"); },
  });
  try {
    const before = captureAppContract(app);
    await writeFile(first, formatAppContract(before));
    expect(await run([first, first])).toBe(0);
    before.tools[0]!.description = "private-test-value";
    before.tools[0]!.agents = false;
    before.manifest.mcp.tools[0]!.effect = "destructive";
    before.tools[0]!.outputSchema.properties.new = { type: "boolean" };
    before.manifest.description = "private-test-value";
    await writeFile(second, formatAppContract(before));
    expect(await run([first, second])).toBe(1);
    expect(output.join(" ")).toContain("pending if the baseline is pinned");
    expect(output.join(" ")).toContain("agents disabled");
    expect(output.join(" ")).toContain("upgrade outside");
    expect(await run([first, second, "--json"])).toBe(1);
    expect(JSON.parse(output.at(-1)!)).toMatchObject({ reviewVersion: 1, status: "changed" });
    expect(errors).toEqual([]);
    for (const args of [[], [first], [first, "--help"], [first, second, "--skip"], [dir, first], ["https://example.invalid", first]]) {
      expect(await run(args)).toBe(2);
    }
    await writeFile(second, Buffer.from([255, 254]));
    expect(await run([first, second])).toBe(2);
    expect([...errors, ...output].join(" ")).not.toContain("private-test-value");
  } finally { await rm(dir, { recursive: true, force: true }); }
});
