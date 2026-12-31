import { expect, it } from "vitest";
import { McpDefinitionPolicy, mcpAdditionDigests, mcpDeploymentDigests, mcpDigest } from "../src/index.js";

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

it("pins every single service against the same base across private deployment boundaries", { timeout: 30_000 }, async () => {
  const source = registry();
  const extras = Array.from({ length: 65 }, (_, i) => ({
    ...source.products[i % source.products.length]!, app: "private-" + i, url: "https://p" + i + ".example.org/mcp",
  }));
  for (const n of [1, 12, 13, 24, 25, 48, 63, 64, 65]) {
    const rows = extras.slice(0, n);
    const ids = rows.map(row => row.app).reverse();
    const include = (selected: typeof rows) => ({ ...source, products: [
      ...source.products.slice(0, 2), ...selected, ...source.products.slice(2),
    ] });
    const candidate = include(rows);
    if (n > 12) await expect(mcpAdditionDigests(candidate, ids)).rejects.toThrow();
    if (n > 64) {
      await expect(mcpDeploymentDigests(candidate, ids)).rejects.toThrow();
      continue;
    }
    const promise = mcpDeploymentDigests(structuredClone(candidate), ids);
    ids.length = 0;
    const result = await promise;
    expect(result.candidateDigest).toBe(await mcpDigest(candidate));
    expect(result.baseDigest).toBe(await mcpDigest(source));
    expect(result.proposals.size).toBe(n);
    for (const p of rows) expect(result.proposals.get(p.app)).toBe(await mcpDigest(include([p])));
  }
});
