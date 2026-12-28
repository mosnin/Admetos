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
  console.log("Verified caller views and incomplete stateful-app evidence.");
});
