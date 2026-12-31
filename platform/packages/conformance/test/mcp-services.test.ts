import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { mcpDigest, parseMcpReadList, type McpDefinitionPolicy } from "@admetos/contracts";
import { distinctJson } from "../src/mcp-files.js";
import {
  composeMcpServices, McpServicePins, verifyMcpServices,
  composeMcpServiceDeployment, McpServiceDeploymentPins, verifyMcpServiceDeployment,
} from "../src/mcp-services.js";
import { stageMcpProduct } from "../src/mcp-stage.js";
import { runCli } from "../src/run.js";
import app from "./fixtures/mcp-app.json";
import wire from "./fixtures/mcp-listing.json";

const original = ["bravo", "atlas", "foxtrot", "delta", "india", "mango", "lima", "papa"];
const names = ["apple", "book", "cider", "dots", "eden", "flora", "goose", "helix", "ink", "jade", "key", "lotus"];
const registry: McpDefinitionPolicy = {
  format: "admetos.mcp-definitions/v2",
  products: original.map((id, i) => ({
    app: id, url: "https://" + id + ".example.org/mcp", transport: i === 1 ? "public" : i ? "service" : "disabled",
    tools: [{ name: "get_note", digest: "sha256:" + "1".repeat(64), providerInput: true }],
  })),
};
const baseDigest = await mcpDigest(registry);

function product(id: string, count = 1, hostname = id + ".example.org") {
  const tools = Array.from({ length: count }, (_, i) => ({
    ...app.mcp.tools[0]!, name: "get_note" + (i || ""), readTicket: "fixed-single-use",
    access: { scopes: ["context:read"], principals: ["person"] },
  }));
  const manifest = {
    ...app, id, publisher: { ...app.publisher, firstParty: id === "book" },
    mcp: { ...app.mcp, url: "https://" + hostname + "/private", tools },
  };
  return {
    manifest,
    listing: { tools: tools.map(t => ({ ...wire.tools[0]!, name: t.name })) },
  };
}

async function inputs(reviews: ReturnType<typeof product>[], transport = "service") {
  const services = [];
  for (const { manifest, listing } of reviews) {
    const result = await stageMcpProduct(manifest, { registry, listing, transport });
    if (!result.ok) throw Error(result.problems.join(", "));
    services.push({ app: manifest.id, firstParty: manifest.publisher.firstParty, proposalId: result.report.proposalId });
  }
  return { pins: { format: "admetos.mcp-service-pins/v1", baseDigest, services }, reviews, registry };
}

it("combines only the named services, retains the base order and independently reproduces the decision", async () => {
  const args = await inputs([product("lotus"), product("book", 2), product("apple")]);
  const before = structuredClone(args);
  const first = await composeMcpServices(args.pins, args);
  if (!first.ok) throw Error(first.problems[0]);
  const { candidate, report } = first;
  expect(args).toEqual(before);
  expect(candidate.products.map(p => p.app)).toEqual([
    "apple", "book", "bravo", "atlas", "foxtrot", "delta", "india", "lotus", "mango", "lima", "papa",
  ]);
  expect(candidate.products.filter(p => original.includes(p.app))).toEqual(registry.products);
  expect(report).toMatchObject({ baseDigest, candidateDigest: await mcpDigest(candidate),
    runtimeChecked: false, approved: false, applied: false });
  expect(report.services.map(p => p.app)).toEqual(["apple", "book", "lotus"]);
  expect(parseMcpReadList(report.readList)).toEqual({
    principal: "person", rows: ["apple_get_note", "book_get_note", "book_get_note1", "lotus_get_note"]
      .map(name => ({ name, scopes: ["context:read"] })),
  });
  const check = { ...args, candidate, expect: report.proposalId };
  expect(await verifyMcpServices(args.pins, check)).not.toHaveProperty("guideTargets");
  expect(await verifyMcpServices(args.pins, check)).toMatchObject({ ok: true, report: {
    reproduced: true, approved: false, applied: false, runtimeChecked: false,
  } });
  args.reviews.reverse();
  args.reviews[1]!.listing.tools.reverse();
  expect(await composeMcpServices(args.pins, args)).toEqual(first);
  args.pins.services.reverse();
  expect(await composeMcpServices(args.pins, args)).toEqual(first);
  for (const change of [
    { expect: "" }, { expect: args.pins.services[0]!.proposalId }, { candidate: registry },
    { candidate: { ...candidate, products: [...candidate.products].reverse() } },
    { candidate: { ...candidate, products: candidate.products.map(p => ({ ...p, transport: "public" })) } },
  ]) expect(await verifyMcpServices(args.pins, { ...check, ...change })).toMatchObject({ ok: false });
  const fewer = await inputs(args.reviews.slice(1));
  const subset = await composeMcpServices(fewer.pins, fewer);
  if (!subset.ok) throw Error();
  expect((await verifyMcpServices(fewer.pins, { ...fewer, candidate: subset.candidate, expect: report.proposalId })).ok).toBe(false);
});

it.skipIf(process.env.MCP_SERVICE_MATRIX !== "1")("checks every nonempty subset of twelve additions", async () => {
  const { pins, reviews } = await inputs(names.map(name => product(name)));
  const full = await composeMcpServices(pins, { registry, reviews });
  if (!full.ok) throw Error(full.problems[0]);
  const proposals = new Set<string>();
  const hash = createHash("sha256");
  let count = 0, added = 0;
  for (let mask = 1; mask < (1 << names.length); mask++) {
    const selected = (_: unknown, i: number) => !!(mask & (1 << i));
    const services = pins.services.filter(selected).reverse();
    const result = await composeMcpServices({ ...pins, services }, { registry, reviews: reviews.filter(selected) });
    if (!result.ok) throw Error(result.problems[0]);
    proposals.add(result.report.proposalId);
    const ids = result.candidate.products.map(p => p.app);
    const members = result.report.services.map(s => s.app);
    const reads = parseMcpReadList(result.report.readList);
    if (!reads || reads.principal !== "person" || reads.rows.length !== members.length ||
        reads.rows.some((r, i) => r.name !== members[i] + "_get_note" || r.scopes.join() !== "context:read") ||
        ids.filter(id => original.includes(id)).join() !== original.join() ||
        ids.filter(id => !original.includes(id)).join() !== members.join() ||
        members.join() !== names.filter(selected).join()) throw Error("Lost product, order or read");
    hash.update(mask + ":" + ids.join(",") + "\n");
    count++;
    added += members.length;
  }
  expect(count).toBe(4095);
  expect(added).toBe(24576);
  expect(proposals.size).toBe(count);
  expect(proposals.has(full.report.proposalId)).toBe(true);
  // Every owner may have a second valid proposal with byte-identical
  // routing and tool definitions. Only the complete review id distinguishes it.
  const refused = [];
  for (let i = 0; i < names.length; i++) {
    const alternative = structuredClone(reviews);
    alternative[i]!.manifest.description += " Updated.";
    const changed = await inputs(alternative);
    const other = await composeMcpServices(changed.pins, changed);
    if (!other.ok || other.report.candidateDigest !== full.report.candidateDigest ||
        other.report.proposalId === full.report.proposalId) throw Error("Lost evidence-only change");
    const verified = await verifyMcpServices(changed.pins, {
      ...changed, candidate: other.candidate, expect: full.report.proposalId,
    });
    if (!verified.ok) refused.push(i);
  }
  expect(refused.length).toBe(12);
  console.log("MCP_SERVICE_MATRIX " + JSON.stringify({
    original, names, count, added, distinct: proposals.size, refused, digest: hash.digest("hex"),
  }));
}, 300_000);

it("will not silently rebase, reorder the base, mix evidence or accept extra authority", async () => {
  const args = await inputs([product("apple"), product("book")]);
  const { pins, reviews } = args;
  const [a, b] = pins.services;
  for (const edit of [
    { format: "admetos.mcp-service-pins/v2" }, { baseDigest: a!.proposalId }, { approved: true },
    { services: [] }, { services: [a, a] }, { services: [a, { ...b, proposalId: a!.proposalId }] },
    { services: [b, { ...a, app: "mcp" }] }, { services: [b, { ...a, app: "../drive" }] },
    { services: [b, { ...a, firstParty: true }] }, { services: [b, { ...a, firstParty: undefined }] },
    { services: [b, { ...a, proposalId: baseDigest }] }, { services: [b, { ...a, path: "elsewhere" }] },
    { services: [b, { ...a, transport: "public" }] },
  ]) expect(await composeMcpServices({ ...pins, ...edit }, args)).toEqual({ ok: false, problems: [expect.any(String)] });
  const original = reviews[0]!;
  const listing = structuredClone(original.listing);
  listing.tools[0]!.description = "private control text";
  for (const edit of [
    { reviews: reviews.slice(1) }, { reviews: [...reviews, product("flora")] },
    { reviews: [original, original] }, { reviews: [product("flora"), reviews[1]!] },
    { reviews: [{ ...original, manifest: { ...original.manifest, description: "private control text" } }, reviews[1]!] },
    { reviews: [{ ...original, listing }, reviews[1]!] },
    { reviews: [{ ...original, listing: { ...original.listing, nextCursor: "pending" } }, reviews[1]!] },
    { registry: { ...registry, products: [...registry.products].reverse() } },
    { registry: { ...registry, products: registry.products.slice(1) } },
  ]) {
    const result = await composeMcpServices(pins, { ...args, ...edit });
    expect(result).toEqual({ ok: false, problems: [expect.any(String)] });
    expect(JSON.stringify(result)).not.toContain("private control text");
  }
  const stale = { ...registry, products: registry.products.slice(1) };
  expect((await composeMcpServices({ ...pins, baseDigest: await mcpDigest(stale) }, { registry: stale, reviews })).ok).toBe(false);
  for (const t of ["public", "disabled"]) {
    const other = await inputs(reviews, t);
    expect((await composeMcpServices(other.pins, other)).ok).toBe(false);
  }
  const tooMany = await inputs([...names, "nectar"].map(id => product(id)));
  expect(McpServicePins.safeParse(tooMany.pins).success).toBe(false);
});

it("requires fresh separate hosts, exact person tickets and bounded read authority even with valid individual pins", async () => {
  const weak = product("apple");
  weak.manifest.mcp.tools[0]!.readTicket = "single-use";
  const agents = product("apple");
  agents.manifest.mcp.tools[0]!.access.principals.push("agent");
  for (const reviews of [
    [weak], [agents], [product("apple", 1, "bravo.example.org")],
    [product("apple"), product("book", 1, "apple.example.org")],
    [product("apple", 33), product("book", 32)],
  ]) {
    const args = await inputs(reviews);
    expect((await composeMcpServices(args.pins, args)).ok).toBe(false);
  }
  const full = await inputs([product("apple", 32), product("book", 32)]);
  expect((await composeMcpServices(full.pins, full)).ok).toBe(true);
});

it("distinguishes structural colons from strings, escaped names and duplicate members", () => {
  const parse = (input: string) => distinctJson(new TextEncoder().encode(input));
  const value = { "a:b": ["https://example.org", { text: '":\\":', other: ["\\", '"', {}, null, -2] }] };
  expect(parse(JSON.stringify(value, null, 2))).toEqual(value);
  for (const text of [
    '{"a":false,"a":true}', '{"a":1,"\\u0061":2}', '[{"__proto__":{},"__proto__":false}]',
    '{"a":{"x":{},"x":true}}', '{"b":1e309}', '{"a":"x"} {}',
  ]) expect(() => parse(text)).toThrow();
});

it("only consumes isolated fixed export files and verifies without writing or trusting owner reports", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-compose-"));
  const messages: string[] = [];
  const io = {
    out: (text: string) => messages.push(text), err: (text: string) => messages.push(text),
    fetch: async () => { throw Error("Unexpected network"); },
  };
  const [root, base, plan, candidate] = ["reviews", "current.json", "pins.json", "combined.json"].map(n => join(dir, n)) as [string, string, string, string];
  const command = ["--compose-mcp", plan, "--registry", base, "--reviews", root];
  const create = [...command, "--out", candidate];
  const args = await inputs([product("book", 2), product("apple")]);
  const malformed = join(root, "apple", "tools-list.json");
  try {
    await mkdir(root);
    for (const { manifest, listing } of args.reviews) {
      const at = join(root, manifest.id);
      await mkdir(at);
      await writeFile(join(at, "admetos.app.json"), JSON.stringify(manifest));
      await writeFile(join(at, "tools-list.json"), JSON.stringify(listing));
      await writeFile(join(at, "review.json"), '{"approved":true,"contents":"untrusted owner report"}');
    }
    const expectAbsent = async (cmd = create) => {
      expect(await runCli(cmd, io)).not.toBe(0);
      expect(await readdir(dir)).not.toContain("combined.json");
    };
    await writeFile(base, JSON.stringify(registry));
    await writeFile(plan, JSON.stringify(args.pins));
    await expectAbsent(command);
    await expectAbsent([...command, "--check", base]);
    await expectAbsent([...create, "--transport", "public"]);
    await expectAbsent([...command, "--out", join(root, "new.json")]);
    await mkdir(join(root, "extra"));
    await expectAbsent();
    await rm(join(root, "extra"), { recursive: true });
    await writeFile(join(root, "book", "new.mjs"), "untrusted source");
    await expectAbsent();
    await rm(join(root, "book", "new.mjs"));
    const list = await readFile(malformed, "utf8");
    await rm(malformed);
    await expectAbsent();
    const elsewhere = join(dir, "elsewhere.json");
    await writeFile(elsewhere, list);
    await symlink(elsewhere, malformed);
    await expectAbsent();
    await rm(malformed);
    await link(elsewhere, malformed);
    await expectAbsent();
    await rm(malformed);
    await writeFile(malformed, '{"tools":[],' + list.slice(1));
    await expectAbsent();
    await writeFile(malformed, list + " ".repeat(4 * 1024 * 1024));
    await expectAbsent();
    await writeFile(malformed, list);
    await writeFile(plan, JSON.stringify(args.pins).replace('"firstParty":true', '"firstParty":false,"firstParty":true'));
    await expectAbsent();
    await writeFile(plan, JSON.stringify(args.pins));
    await writeFile(malformed, JSON.stringify({ tools: [{ ...wire.tools[0], description: "untrusted replacement" }] }));
    expect(await runCli(create, io)).toBe(1);
    expect(await readdir(dir)).not.toContain("combined.json");
    await writeFile(malformed, list);
    expect(await runCli(create, io)).toBe(0);
    const report = JSON.parse(messages.at(-1)!);
    expect(report.approved).toBe(false);
    expect(report).not.toHaveProperty("guideTargetsDigest");
    expect((await stat(candidate)).mode & 0o777).toBe(0o600);
    const data = await readFile(candidate, "utf8");
    expect(await runCli(create, io)).toBe(2);
    const check = [...command, "--check", candidate, "--expect", report.proposalId];
    expect(await runCli(check, io)).toBe(0);
    expect(JSON.parse(messages.at(-1)!)).toMatchObject({ reproduced: true, approved: false, applied: false });
    expect(await readFile(candidate, "utf8")).toBe(data);
    const verified = JSON.parse(messages.at(-1)!);
    expect(verified).not.toHaveProperty("guideTargetsDigest");
    const targetPath = join(dir, "targets.json");
    const exportGuides = ["--guide-targets", targetPath];
    const viaLink = join(dir, "via-link");
    await symlink(dir, viaLink);
    for (const blocked of [
      [...create.slice(0, -1), targetPath, ...exportGuides], [...check, "--guide-targets"],
      [...check, ...exportGuides, ...exportGuides], [...check, "--guide-targets", join(root, "apple", "targets.json")],
      [...check, "--guide-targets", join(viaLink, "targets.json")], [...check.slice(0, -1), baseDigest, ...exportGuides],
    ]) {
      expect(await runCli(blocked, io)).not.toBe(0);
      expect(await readdir(dir)).not.toContain("targets.json");
      expect(await readdir(join(root, "apple"))).not.toContain("targets.json");
    }
    const exportCheck = [...check, ...exportGuides];
    expect(await runCli(exportCheck, io)).toBe(0);
    const text = await readFile(targetPath, "utf8");
    expect((await stat(targetPath)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(messages.at(-1)!)).toEqual({
      ...verified, guideTargetsDigest: "sha256:" + createHash("sha256").update(text).digest("hex"),
    });
    const products = [];
    for (const { app, releaseId, registeredBinding, toolCount } of report.services) {
      const { listing } = args.reviews.find(row => row.manifest.id === app)!;
      products.push({ app, releaseId, registeredBinding, listingDigest: await mcpDigest(listing.tools), tools: toolCount });
    }
    expect(text).toBe(JSON.stringify({
      format: "admetos.mcp-guide-targets/v1", proposalId: report.proposalId, candidateDigest: report.candidateDigest,
      products, runtimeChecked: false, approved: false, applied: false,
    }) + "\n");
    expect(await runCli(exportCheck, io)).toBe(2);
    expect(await readFile(targetPath, "utf8")).toBe(text);
    await rm(targetPath);
    await writeFile(candidate, JSON.stringify(registry));
    expect(await runCli(check, io)).toBe(1);
    expect(await runCli(exportCheck, io)).toBe(1);
    expect(await readdir(dir)).not.toContain("targets.json");
    expect(messages.join(" ")).not.toContain("untrusted replacement");
    expect(messages.join(" ")).not.toContain("untrusted owner report");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function synthetic(rows: number, tools: number): McpDefinitionPolicy {
  return {
    format: "admetos.mcp-definitions/v2",
    products: Array.from({ length: rows }, (_, i) => {
      const app = String.fromCharCode(97 + i % 26) + "-example" + i;
      return {
        app, url: "https://" + app + ".example.org/mcp", transport: "service",
        tools: Array.from({ length: tools }, (_, j) => ({ name: "record_" + j, digest: "sha256:" + "1".repeat(64) })),
      };
    }),
  };
}

it("refuses a combined registry over the row limit even when both singletons fit", async () => {
  const base = synthetic(2047, 1);
  const reviews = names.slice(0, 2).map(n => product(n));
  const services = [];
  for (const { manifest, listing } of reviews) {
    const single = await stageMcpProduct(manifest, { listing, registry: base, transport: "service" });
    if (!single.ok) throw Error(single.problems[0]);
    services.push({ app: manifest.id, firstParty: manifest.publisher.firstParty, proposalId: single.report.proposalId });
  }
  const pins = { format: "admetos.mcp-service-pins/v1", baseDigest: await mcpDigest(base), services };
  expect(await composeMcpServices(pins, { registry: base, reviews })).toEqual({
    ok: false, problems: [expect.stringContaining("combined candidate")],
  });
}, 30_000);

it.skipIf(process.env.MCP_COMPOSITION_LOAD !== "1")("times independent proposal checks and combined service reviews", async () => {
  const installed = JSON.parse(await readFile(new URL("../../../apps/mcp/definitions.json", import.meta.url), "utf8"));
  const reviews = names.map(n => product(n));
  for (const base of [installed, synthetic(256, 20), synthetic(1024, 64), synthetic(2036, 54)] as McpDefinitionPolicy[]) {
    const bytes = Buffer.byteLength(JSON.stringify(base, null, 2) + "\n");
    const singletons = async () => {
      const services = [];
      for (const { manifest, listing } of reviews) {
        const proposal = await stageMcpProduct(manifest, { listing, registry: base, transport: "service" });
        if (!proposal.ok) throw Error(proposal.problems[0]);
        services.push({ app: manifest.id, firstParty: manifest.publisher.firstParty, proposalId: proposal.report.proposalId });
      }
      return services;
    };
    const pins = { format: "admetos.mcp-service-pins/v1", baseDigest: await mcpDigest(base), services: await singletons() };
    const combined = async () => {
      const result = await composeMcpServices(pins, { registry: base, reviews });
      if (!result.ok) throw Error(result.problems[0]);
      return result.report.proposalId;
    };
    const expected = await combined();
    const samples = [];
    for (const first of ["singletons", "combined", "combined", "singletons"]) {
      const cost: Record<string, number> = {};
      const order = ["singletons", "combined"];
      if (first === "combined") order.reverse();
      for (const mode of order) {
        const start = performance.now();
        if (mode === "combined") expect(await combined()).toBe(expected);
        else expect(await singletons()).toEqual(pins.services);
        cost[mode] = Math.round((performance.now() - start) * 1000);
      }
      samples.push({ first, ...cost });
    }
    console.log("MCP_COMPOSITION_LOAD " + JSON.stringify({
      rows: base.products.length, tools: base.products.reduce((n,p) => n + p.tools.length, 0), bytes,
      added: reviews.length, samples, unit: "us", node: process.version,
    }));
  }
}, 600_000);

const extended = "admetos.mcp-service-pins/v2";
const privateApps = Array.from({ length: 65 }, (_, i) => "service" + String(i).padStart(2, "0"));
const countMatrix = process.env.MCP_SERVICE_MATRIX === "1";

it("keeps each service whole and every review bounded across deployment sizes", { timeout: 120_000 }, async () => {
  const all = await inputs(privateApps.map(name => product(name)));
  const observed: Array<{ apps: number; lists: number[]; positions: string[] }> = [];
  const sizes = countMatrix ? Array.from({ length: 64 }, (_, i) => i + 1) : [1, 12, 13, 14, 24, 25, 60, 61, 64];
  for (const n of sizes) {
    const format = n <= 12 ? all.pins.format : extended;
    const pins = { format, services: all.pins.services.slice(0, n).reverse(), baseDigest };
    const reviews = all.reviews.slice(0, n);
    const result = await composeMcpServiceDeployment(pins, { registry, reviews });
    if (!result.ok) throw Error(result.problems[0]);
    const { candidate, report } = result;
    expect(report).toMatchObject({ approved: false, applied: false, runtimeChecked: false, baseDigest });
    expect(candidate.products.filter(p => original.includes(p.app))).toEqual(registry.products);
    expect(candidate.products.filter(p => !original.includes(p.app)).map(p => p.app)).toEqual(privateApps.slice(0, n));
    expect(report.services.map(r => r.proposalId)).toEqual(all.pins.services.slice(0, n).map(p => p.proposalId));
    const single = "readList" in report;
    expect(single).toBe(n <= 12);
    expect(McpServicePins.safeParse(pins).success).toBe(single);
    const parsed = (single ? [report.readList] : report.readLists).map(s => parseMcpReadList(s)!);
    expect(parsed.length).toBe(Math.ceil(n / 12));
    const positions = [];
    for (const [i, list] of parsed.entries()) {
      expect(list.principal).toBe("person");
      expect(list.rows).toEqual(privateApps.slice(i * 12, Math.min(n, (i + 1) * 12))
        .map(id => ({ name: id + "_get_note", scopes: ["context:read"] })));
      positions.push(...list.rows.map(row => row.name));
    }
    expect(McpServiceDeploymentPins.safeParse({ ...pins, format: single ? extended : all.pins.format }).success).toBe(false);
    const verified = await verifyMcpServiceDeployment({ ...pins, services: [...pins.services].reverse() },
      { registry, reviews: [...reviews].reverse(), candidate, expect: report.proposalId });
    expect(verified).toMatchObject({ ok: true, report: {
      proposalId: report.proposalId, format: "admetos.mcp-service-check/v" + (single ? 1 : 2),
      reproduced: true, approved: false, applied: false, runtimeChecked: false,
    } });
    if (!verified.ok) throw Error(verified.problems[0]);
    const listingDigest = await mcpDigest(reviews[0]!.listing.tools);
    expect(verified.guideTargets).toStrictEqual({
      format: "admetos.mcp-guide-targets/v1", proposalId: report.proposalId, candidateDigest: report.candidateDigest,
      products: report.services.map(({ app, registeredBinding, releaseId }) =>
        ({ app, releaseId, registeredBinding, listingDigest, tools: 1 })),
      runtimeChecked: false, approved: false, applied: false,
    });
    observed.push({ apps: n, lists: parsed.map(p => p.rows.length), positions });
  }
  expect(McpServiceDeploymentPins.safeParse({ ...all.pins, format: extended }).success).toBe(false);
  if (countMatrix && process.env.MCP_EVIDENCE === "1") console.log("MCP_SERVICE_DEPLOYMENTS", JSON.stringify(observed));
});

it("pins every owner and refuses drift across lists even for a byte-identical registry", { timeout: 30_000 }, async () => {
  const batch = privateApps.slice(0, 13).map((id, i) => product(id, i === 0 ? 52 : 1));
  const args = await inputs(batch);
  const pins = { ...args.pins, format: extended };
  const result = await composeMcpServiceDeployment(pins, args);
  if (!result.ok || !("readLists" in result.report)) throw Error("Expected a deployment review");
  expect(result.report.readLists.map(s => parseMcpReadList(s)?.rows.length)).toEqual([63, 1]);
  expect(parseMcpReadList(result.report.readLists.join(""))).toBeUndefined();
  const { candidate, report } = result;
  const check = { ...args, candidate, expect: report.proposalId };
  expect((await composeMcpServices(pins, args)).ok).toBe(false);
  expect((await verifyMcpServices(pins, check)).ok).toBe(false);
  const different = structuredClone(candidate);
  different.products.find(p => p.app === privateApps[12])!.transport = "disabled";
  expect((await verifyMcpServiceDeployment(pins, { ...check, candidate: different })).ok).toBe(false);
  for (const i of [0, 11, 12]) {
    const edits = structuredClone(batch);
    edits[i]!.manifest.publisher.firstParty = true;
    const other = await inputs(edits);
    const pins2 = { ...other.pins, format: extended };
    const replacement = await composeMcpServiceDeployment(pins2, other);
    if (!replacement.ok) throw Error(replacement.problems[0]);
    expect(replacement.candidate).toEqual(candidate);
    expect(replacement.report.proposalId).not.toBe(report.proposalId);
    expect((await verifyMcpServiceDeployment(pins2, { ...check, reviews: edits })).ok).toBe(false);
    expect((await composeMcpServiceDeployment(pins, { ...args, reviews: edits })).ok).toBe(false);
  }
  const weak = product(privateApps[12]!);
  weak.manifest.mcp.tools[0]!.readTicket = "single-use";
  for (const changed of [product(privateApps[12]!, 2), weak, product(privateApps[12]!, 1, privateApps[0] + ".example.org")]) {
    const updated = await inputs([...batch.slice(0, -1), changed]);
    expect((await composeMcpServiceDeployment({ ...updated.pins, format: extended }, updated)).ok).toBe(false);
  }
  const subset = await inputs(batch.slice(0, -1));
  const reduced = await composeMcpServices(subset.pins, subset);
  if (!reduced.ok) throw Error(reduced.problems[0]);
  expect((await verifyMcpServiceDeployment(subset.pins, {
    ...subset, candidate: reduced.candidate, expect: report.proposalId,
  })).ok).toBe(false);
});
