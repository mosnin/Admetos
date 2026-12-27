import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { readCoverage } from "../console/coverage.mjs";

const json = async path => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const { tools } = await json("../inventory.json");

test("caller and scope projections reproduce every signed discovery observation", async () => {
  const { products } = await json("../discovery.lock.json");
  assert.deepEqual([...new Set(tools.map(t => t.id))].sort(), products.map(p => p.app).sort());
  for (const product of products) {
    const catalog = tools.filter(t => t.id === product.app);
    for (const outcome of product.observations) {
      const { others } = readCoverage(catalog, outcome.role ?? outcome.principal, [{ scopes: outcome.scopes }]);
      const names = others.map(t => t.name.slice(t.id.length + 1)).sort();
      // For a sorted array of ASCII tool names native JSON matches the
      // canonical representation captured from the signed local handler.
      assert.equal(names.length, outcome.tools, product.app);
      assert.equal("sha256:" + createHash("sha256").update(JSON.stringify(names)).digest("hex"),
        outcome.namesDigest, product.app);
    }
  }
});

test("show every other match for the caller and exact scope union, with actions first", () => {
  const evidence = [];
  for (const audience of ["member", "admin", "owner", "agent"]) {
    const reads = tools.filter(t => t.readList && t.audiences.includes(audience));
    const scopes = [...new Set(reads.flatMap(t => t.scopes))].sort();
    // One representative selection per reachable scope union. A second
    // pass adds every other covered read without changing the union.
    const examples = new Map([["", []]]);
    for (const t of reads) for (const choice of [...examples.values()]) {
      const key = [...new Set([...choice.flatMap(x => x.scopes), ...t.scopes])].sort().join(" ");
      if (!examples.has(key)) examples.set(key, [...choice, t]);
      assert.ok(examples.size <= 4096, "Review scope growth before expanding this fixture");
    }
    for (const [key, selected] of examples) {
      const accessible = t => t.audiences.includes(audience) && t.scopes.every(s => key.split(" ").includes(s));
      const expected = tools.filter(accessible);
      for (const choice of [selected, reads.filter(accessible)]) {
        const { others, actions } = readCoverage(tools, audience, choice);
        assert.deepEqual([...others, ...choice].map(t => t.name).sort(), expected.map(t => t.name).sort());
        assert.ok(others.every((t, i) => (i < actions) === (t.effect !== "read")));
        if (process.env.MCP_EVIDENCE === "1") evidence.push({
          audience, scopes, key, selected: choice.map(t => t.name), remaining: others.map(t => t.name), actions,
        });
      }
    }
  }
  if (evidence.length) console.log("MCP_SCOPE_COVERAGE " + JSON.stringify(evidence));
});
