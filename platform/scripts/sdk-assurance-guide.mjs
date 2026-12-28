// Exercise the actual guide against installed entry points and a generated app's declaration.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runBlocks } from "./sdk-guide-blocks.mjs";

await runBlocks("assurance", 2, async (output, library) => {
  const { compareViews } = await output(0);
  const { checkProduct } = await output(1);
  const { mockIssuer, CLIENT_PROFILE_RULES, REACTION_RULES } = await library("@admetos/conformance");
  const { manifest, tools } = JSON.parse(readFileSync(resolve(process.argv[2], ".admetos/contract.v1.json"), "utf8"));
  const { reviewManifestRoutes } = await library("@admetos/conformance/review");
  const baseline = JSON.stringify(manifest);
  const candidate = JSON.stringify({ ...manifest, mcp: { ...manifest.mcp, url: manifest.mcp.url + "?private-check" } });
  const route = await reviewManifestRoutes(baseline, candidate);
  assert.equal(route.status, "changed");
  assert.deepEqual(route.changes, [{ field: "mcp.url", added: 1, removed: 1, reorderedOnly: false, authoritiesChanged: false }]);
  assert(!JSON.stringify(route).includes("private-check"));
  const person = { tools: tools.map(({ name, description, inputSchema, outputSchema }) =>
    ({ name, description, inputSchema, outputSchema })) };
  assert(person.tools.length > 1);
  assert.deepEqual(await compareViews(manifest, person, person), []);
  const only = person.tools[0];
  const differences = await compareViews(manifest, person, { tools: person.tools.slice(1) });
  assert.deepEqual(differences, [{ tool: only.name, declared: true, visibleIn: ["person"], differences: [] }]);
  await assert.rejects(compareViews(manifest, person, { tools: [only, only] }));
  await assert.rejects(compareViews(manifest, person, { ...person, nextCursor: "local" }));
  const issuer = await mockIssuer();
  await assert.rejects(checkProduct({ manifest }, issuer, true), error => {
    const report = JSON.parse(error.message);
    assert.equal(report.readyForReview, false);
    assert(report.passed.includes("manifest.valid"));
    for (const id of [...CLIENT_PROFILE_RULES, ...REACTION_RULES]) {
      assert(report.required.includes(id) && !report.passed.includes(id));
    }
    return true;
  });
  console.log("Verified registration routes, caller views and incomplete stateful-app evidence.");
});
