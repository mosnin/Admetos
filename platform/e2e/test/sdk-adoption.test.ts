import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { captureAppContract, formatAppContract, reviewCatalog, type CatalogSource } from "@admetos/conformance/review";
import { listTools as drive } from "../../apps/drive/src/mcp.js";
import { listTools as cards } from "../../apps/cards/src/mcp.js";
import { messagingManifest } from "../../apps/messaging/src/manifest.js";
import { listTools as messaging } from "../../apps/messaging/src/mcp.js";
import { handleMcp as research } from "../../apps/research/src/mcp.js";
import { jobs } from "../../packages/conformance/templates/read/src/contract.js";
import { notes } from "../../packages/conformance/templates/notes/src/contract.js";

function manifest(path: string) {
  return JSON.parse(readFileSync(new URL("../../apps/" + path, import.meta.url), "utf8"));
}

async function check(name: string, source: CatalogSource, candidate?: ReturnType<typeof captureAppContract>) {
  const report = await reviewCatalog(source, candidate);
  // Only local authored fixtures reach the optional export. Never use operational data.
  const dir = process.env.ADMETOS_LOCAL_CATALOGS;
  if (dir) {
    const save = (key: string, content: string) => writeFileSync(join(dir, name + "." + key + ".json"), content, { flag: "wx" });
    save("manifest", JSON.stringify(source.manifest));
    save("listing", JSON.stringify(source.listing));
    if (candidate) save("candidate", formatAppContract(candidate));
    save("review", JSON.stringify(report));
  }
  return report;
}

it("reviews the two authored inventories in live-v6 without invoking product handlers", async () => {
  // This checkout has Drive and Cards. The primary comparison also includes Candor.
  for (const [id, file, listing, expected] of [
    ["drive", "drive/admetos.app.json", drive(), 21],
    ["cards", "cards/admetos.app.json", cards(), 4],
  ] as const) {
    expect(listing.tools).toHaveLength(expected);
    const result = await check(id, { manifest: manifest(file), listing, coverage: "inventory" });
    expect(result.appId).toBe(id);
    expect(result.tools).toHaveLength(listing.tools.length);
    expect(result.tools.every(t => t.declared && t.observation === "listed")).toBe(true);
  }
});

it("keeps absent tools unobserved in caller-specific Messaging and Research lists", async () => {
  const orgId = "org_example1";
  const agent = "agt_demo_0001";
  const m = messagingManifest("https://messaging.admetos.org");
  const scopes = ["messaging:read", "messaging:send"];
  for (const [label, args, expected] of [
    ["person", { agent: null, scopes }, 0],
    ["read", { agent, scopes: scopes.slice(0,1) }, 1],
    ["both", { agent, scopes }, 2],
  ] as const) {
    const listing = { tools: messaging({ orgId, ...args }) };
    const r = await check("messaging-" + label, { manifest: m, listing });
    expect(r.tools.filter(t => t.observation === "listed")).toHaveLength(expected);
    expect(r.tools.filter(t => t.observation === "unobserved")).toHaveLength(2 - expected);
  }
  const product = manifest("research/admetos-app.json");
  for (const [label, held] of [
    ["none", []], ["read", ["research:read"]], ["all", product.auth.scopes as string[]],
  ] as const) {
    // This branch takes no service methods. A service dependency here should fail the test.
    const caller = { org: orgId, app: null, agentId: null, namesAgents: false, scopes: held, traceId: null, traceparent: null };
    const reply = await research({} as Parameters<typeof research>[0], caller, { method: "tools/list", id: 1 });
    const r = await check("research-" + label, { manifest: product, listing: reply!.result });
    const present = (reply!.result as { tools: unknown[] }).tools.length;
    expect(r.tools.filter(t => t.observation === "listed")).toHaveLength(present);
    expect(r.tools.filter(t => t.observation === "unobserved")).toHaveLength(product.mcp.tools.length - present);
  }
});

it("compares the two generated catalogs and private releases", async () => {
  for (const definition of [jobs, notes]) {
    const report = await check(definition.manifest.id, {
      manifest: definition.manifest, listing: { tools: definition.catalog }, coverage: "inventory",
    }, captureAppContract(definition));
    expect(report.candidate?.declarationChanges).toEqual([]);
    for (const t of report.tools) expect(t.needs).toEqual([]);
  }
});
