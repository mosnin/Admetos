import { expect, it } from "vitest";
import { McpDefinitionPolicy, mcpAdditionDigests, mcpDigest } from "../src/index.js";

function registry() {
  return McpDefinitionPolicy.parse({
    format: "admetos.mcp-definitions/v2",
    products: ["zulu", "constructor", "acme-dev", "monday", "alpha", "friday"].map((app,i) => ({
      app, url: "https://" + app + ".example.org/mcp/" + (i % 2 ? "%C3%84" : "🚲"),
      transport: ["public", "disabled", "service"][i % 3],
      tools: [
        { name: "data.get_record-" + i, digest: "sha256:" + String(i).repeat(64),
          ...(i % 2 ? { readTicket: "fixed-single-use" } : { providerInput: true }) },
        { name: "__proto__", digest: "sha256:" + "f".repeat(64) },
      ],
    })),
  });
}

it("reuses the exact validated row encodings under every projection of a non-sorted registry", async () => {
  const source = registry();
  const full = await mcpDigest(source);
  for (let mask = 1; mask < (1 << source.products.length); mask++) {
    const selected = (_: unknown, i: number) => !!(mask & (1 << i));
    const additions = source.products.filter(selected).map(p => p.app).reverse();
    const candidate = structuredClone(source);
    const result = mcpAdditionDigests(candidate, additions);
    candidate.products[0]!.tools[0]!.name = "other";
    candidate.products.reverse();
    const names = additions.splice(0);
    const { baseDigest, candidateDigest, proposals } = await result;
    expect(baseDigest).toBe(await mcpDigest({ ...source, products: source.products.filter((p,i) => !selected(p,i)) }));
    expect(candidateDigest).toBe(full);
    expect([...proposals.keys()]).toEqual(names);
    for (const app of names) {
      const products = source.products.filter((p,i) => !selected(p,i) || p.app === app);
      expect(proposals.get(app)).toBe(await mcpDigest({ ...source, products }));
    }
  }
});

it("requires bounded unambiguous app membership", async () => {
  const source = registry();
  for (const added of [[], ["missing"], ["zulu", "zulu"], Array.from({ length: 13 }, (_, i) => "x" + i)]) {
    await expect(mcpAdditionDigests(source, added)).rejects.toThrow();
  }
  source.products.push(source.products[0]!);
  await expect(mcpAdditionDigests(source, ["zulu"])).rejects.toThrow();
});
