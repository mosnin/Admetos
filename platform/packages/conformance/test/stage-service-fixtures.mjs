// The expanded synthetic target test runs the actual CLI stage for every
// member. Load TypeScript once, without importing a submitted Worker.
import assert from "node:assert/strict";
import { join } from "node:path";
import { realpath } from "node:fs/promises";

process.env.TSX_DISABLE_CACHE = "1";
const { tsImport } = await import("tsx/esm/api");
const { runCli } = await tsImport("../src/run.ts", { parentURL: import.meta.url, tsconfig: false });
const [source, output, ...names] = process.argv.slice(2);
assert.equal(source, await realpath(source));
assert.equal(output, await realpath(output));
assert.equal(new Set(names).size, names.length);
assert(names.length >= 13 && names.length <= 64);
const stages = [];
for (const app of names) {
  assert(/^archive[0-9]{2}$/.test(app));
  const folder = join(source, "reviews", app);
  const messages = [];
  const status = await runCli([
    "--stage-mcp", join(folder, "admetos.app.json"), "--listing", join(folder, "tools-list.json"),
    "--registry", join(source, "current.json"), "--transport", "service", "--out", join(output, app + ".json"),
  ], {
    out: text => messages.push(text),
    err: () => { throw Error("Fixture refused"); },
    fetch: async () => { throw Error("Unexpected network"); },
  });
  assert.equal(status, 0);
  assert.equal(messages.length, 1);
  const { app: id, baseDigest, proposalId, approved } = JSON.parse(messages[0]);
  assert.equal(id, app);
  assert.equal(approved, false);
  stages.push({ app, baseDigest, proposalId, approved });
}
process.stdout.write(JSON.stringify(stages));
