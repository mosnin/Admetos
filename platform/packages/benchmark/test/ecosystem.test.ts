import { LINK_RELATIONS as CONTRACT_RELATIONS } from "@admetos/contracts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { connectanceDenominator, ecosystemMeasures, identityScore, keystones, LINK_RELATIONS, secondWriters, wilsonLower, type ProductMap } from "../src/ecosystem.ts";
import { loadRegistry } from "../src/jobs.ts";
import { readProduct } from "../src/product.ts";
import { readFileSync } from "node:fs";

const map = JSON.parse(readFileSync(new URL("../data/product-map.json", import.meta.url), "utf8")) as ProductMap;
const drive = readProduct(new URL("../data/products/drive.json", import.meta.url).pathname);
const cards = loadRegistry(JSON.parse(readFileSync(new URL("../data/jobs.json", import.meta.url), "utf8"))).cards;

describe("link types", () => {
  it("are exactly the contracts' link relations", () => {
    expect([...LINK_RELATIONS]).toEqual([...CONTRACT_RELATIONS]);
  });
});

describe("keystones", () => {
  it("reads which shared services Drive's manifest uses, against the product map", () => {
    const k = keystones("drive", drive.manifests, map);
    expect(k.applies).toEqual(expect.arrayContaining(["account", "workspace"]));
    expect(k.used).toEqual(expect.arrayContaining(["account", "workspace", "wallet", "agent_connection"]));
    expect([...k.used, ...k.missing].sort()).toEqual([...k.applies].sort());
  });
});

describe("niche separation", () => {
  it("finds a record kind with two writers", () => {
    const a = { id: "a", objects: [{ kind: "file", is: "document", url: "x" }] };
    const b = { id: "b", objects: [{ kind: "file", is: "document", url: "y" }] };
    expect(secondWriters([a, b])).toEqual([{ kind: "file", apps: ["a", "b"] }]);
    expect(secondWriters([a])).toEqual([]);
  });

  it("Drive alone is clean, and a second writer of its kinds is a defect", () => {
    const clean = ecosystemMeasures({ cards, manifests: drive.manifests, map, products: ["drive"] });
    expect(clean.measures.find((m) => m.id === "eco.niche")!.raw).toMatchObject({ kind: "defect" });
    const n = clean.measures.find((m) => m.id === "eco.niche")!.raw as { clean: number; units: number };
    expect(n.clean).toBe(n.units);
    const rival = { id: "rival", objects: [{ kind: "file", is: "document", url: "z" }] };
    const dirty = ecosystemMeasures({ cards, manifests: [...drive.manifests, rival], map, products: ["drive"] });
    const d = dirty.measures.find((m) => m.id === "eco.niche")!.raw as { clean: number; units: number };
    expect(d.units - d.clean).toBe(1);
  });

  it("reports what needs a live cross-product run as unmeasured, never as zero", () => {
    const e = ecosystemMeasures({ cards, manifests: drive.manifests, map, products: ["drive"] });
    for (const id of ["eco.cycling", "eco.seamlessness", "eco.resilience", "eco.identity"]) {
      const m = e.measures.find((x) => x.id === id)!;
      expect(m.raw).toBeNull();
      expect(m.reason).toBeTruthy();
    }
  });
});

describe("connectance denominators", () => {
  it("count cross-product link types from event samples and foreign universal kinds", () => {
    const d = connectanceDenominator(
      "drive",
      [{ id: "drive", objects: [{ kind: "note", is: "message", url: "x" }] }],
      [{ type: "t", data: { links: [{ rel: "part_of", urn: "urn:admetos:operate:task:1" }, { rel: "part_of", urn: "urn:admetos:drive:folder:2" }, { rel: "mentions", urn: "urn:admetos:podium:call:3" }] } }],
      { owners: { message: ["podium"] }, keystones: {} },
    );
    expect(d.linkTypes).toEqual(["part_of:operate"]);
    expect(d.foreignKinds).toHaveLength(1);
  });
});

describe("identity", () => {
  it("uses the Wilson lower bound, normalised so 30 of 30 is 1", () => {
    expect(identityScore(30)).toBeCloseTo(1);
    expect(identityScore(27)).toBeLessThan(0.9);
    fc.assert(fc.property(fc.integer({ min: 1, max: 200 }), fc.integer({ min: 0, max: 200 }), (n, k0) => {
      const k = Math.min(k0, n);
      const w = wilsonLower(k, n);
      return w >= 0 && w <= k / n + 1e-12 && (k === n || wilsonLower(k + 1, n) > w);
    }));
  });
});
