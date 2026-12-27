import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { CONNECTIONS_CATALOG, McpDefinitionPolicy, SLACK_HISTORY_TOOL, isDirectToolkit, providerRunnable, providerToolSlug } from "@admetos/contracts";
import { describe, expect, it } from "vitest";
import { recordMcpRelease, reviewMcpProduct } from "@admetos/conformance";
import { listingFixtures } from "./mcp-fixtures.js";

describe("release admission for every built-in product", () => {
  it("aligns all rendered schemas with the reviewed tool inventories and routes", async () => {
    const listings = await listingFixtures();
    const config = readFileSync(new URL("../../apps/mcp/wrangler.toml", import.meta.url), "utf8");
    const dir = new URL("../../apps/mcp/", import.meta.url);
    const existing = McpDefinitionPolicy.parse(JSON.parse(readFileSync(new URL("definitions.json", dir), "utf8")));
    // Keep independently reviewed public and disabled records. Regenerate
    // only the private services that have concrete listing fixtures.
    const bindings = [...config.matchAll(/^binding = "(MCP_PRODUCT_[A-Z0-9_]+)"$/gm)].map(m => m[1]!);
    expect(bindings).toHaveLength(listings.size);
    const products = existing.products.filter(p => p.transport !== "service");
    // Only inputs actually sourced from a provider may vary. Direct-only
    // tools and the product's own Slack history schema remain exact.
    const supplied = CONNECTIONS_CATALOG.flatMap(k => k.tools.filter(t =>
      providerToolSlug(t.name) !== SLACK_HISTORY_TOOL &&
      (!isDirectToolkit(k.slug) || providerRunnable(k.slug, t.name))).map(t => t.name));
    for (const [app, [manifest, listing]] of listings) {
      const result = await reviewMcpProduct(manifest, {
        listing, ...(app === "connections" ? { providerInputs: supplied } : {}),
      });
      expect(result.ok, app + (result.ok ? "" : " · " + result.problems.join(", "))).toBe(true);
      if (result.ok) {
        expect(result.listingChecked).toBe(true);
        expect(bindings).toContain(result.route.binding);
        if (!result.definitions) throw Error("Missing metadata review");
        products.push({ ...result.definitions, transport: "service" });
      }
    }
    const policy = McpDefinitionPolicy.parse({ format: "admetos.mcp-definitions/v2", products });
    policy.products.sort((a, b) => a.app < b.app ? -1 : a.app > b.app ? 1 : 0);
    if (process.env.MCP_DEFINITIONS_CANDIDATE === "1" && !process.env.CI) {
      await writeFile(new URL("definitions.candidate.json", dir), JSON.stringify(policy, null, 2) + "\n", { flag: "wx" });
      return;
    }
    expect(policy).toStrictEqual(JSON.parse(readFileSync(new URL("definitions.json", dir), "utf8")));
    const lock = JSON.parse(readFileSync(new URL("../../integrations/mcp/discovery.lock.json", import.meta.url), "utf8"));
    const ids = new Set<string>();
    for (const [app, [manifest, listing]] of listings) {
      const release = await recordMcpRelease(manifest, { listing, registry: existing });
      if (!release.ok) throw Error("Unmatched release for " + app);
      const { registeredBinding, listingDigest, releaseId } = release.report;
      expect(lock.products).toContainEqual(expect.objectContaining({ app, registeredBinding, listingDigest }));
      ids.add(releaseId);
      if (process.env.MCP_EVIDENCE === "1") console.log("MCP_RELEASE " + JSON.stringify(release.report));
    }
    expect(ids.size).toBe(listings.size);
  });
});
