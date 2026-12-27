import { describe, expect, it } from "vitest";
import { CatalogObservation, CatalogSelection, argumentsHash, catalogPageDigest } from "../src/index.js";

const appId = "books";
const first = { name: "read", inputSchema: { type: "object" }, _meta: { "com.admetos/scopes": ["context:read"] } };
const last = { name: "save", inputSchema: { type: "object" }, description: "Save • 東京" };
const base = { catalogVersion: 1, appId, names: ["read", "save"] };

describe("one catalog page", () => {
  it("accepts sorted local names and rejects ambiguous or out-of-range selections", () => {
    expect(CatalogSelection.parse(base)).toEqual(base);
    const names = Array.from({ length: 26 }, (_, i) => "read" + i).sort();
    expect(CatalogSelection.safeParse({ ...base, names: names.slice(0, 25) }).success).toBe(true);
    for (const change of [{ names }, { names: [] }, { names: ["save", "read"] }, { names: ["read", "read"] },
      { names: ["!"] }, { appId: "admetos" }, { catalogVersion: 2 }, { url: "absent" }]) {
      expect(CatalogSelection.safeParse({ ...base, ...change }).success).toBe(false);
    }
  });

  it("binds the entire descriptors, application and domain in ASCII name order", async () => {
    const source = Object.freeze([last, first]);
    const expected = await argumentsHash({ protocol: "admetos.mcp.catalog.v1", appId, tools: [first, last] });
    expect(await catalogPageDigest(appId, source)).toBe(expected);
    expect(source[0]).toBe(last);
    expect(CatalogObservation.parse({ ...base, digest: expected }).digest).toBe(expected);
    expect(await catalogPageDigest("other", source)).not.toBe(expected);
    for (const change of [{ outputSchema: {} }, { extension: true }, { annotations: {} }, { _meta: {} },
      { description: last.description.normalize("NFD") + " " }]) {
      expect(await catalogPageDigest(appId, [first, { ...last, ...change }])).not.toBe(expected);
    }
  });

  it("bounds canonicalization and fails on invalid JSON, name collisions or unusable tool definitions", async () => {
    let nested: unknown = {};
    for (let i = 0; i < 48; i++) nested = [nested];
    for (const bad of [null, 1, "string", [], new Array(3), [undefined], { value: NaN }, { nested },
      { wide: new Array(100_000).fill(1) }, { text: "é".repeat(512 * 1024) }]) {
      await expect(catalogPageDigest(appId, [{ name: "read", inputSchema: bad }])).rejects.toThrow();
    }
    await expect(catalogPageDigest(appId, [first, first])).rejects.toThrow();
    await expect(catalogPageDigest(appId, [])).rejects.toThrow();
    await expect(catalogPageDigest(appId, [{ name: "read" }])).rejects.toThrow();
  });
});
