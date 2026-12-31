// Run with an installed, built Field Notes directory. All imports and the CLI
// come from those installed tarballs. No test input is loaded as application code.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

assert(process.argv[2] && (process.argv.length === 3 || (process.argv.length === 5 && process.argv[3] === "--check")),
  "Supply the installed and built Field Notes directory and optionally --check FILE");
const root = resolve(process.argv[2]);
const require = createRequire(join(root, "package.json"));
async function installed(name) {
  const file = require.resolve(name);
  assert(file.startsWith(root + sep), "Expected local consumer package");
  return import(pathToFileURL(file).href);
}
const { SDK_VERSION } = await installed("@admetos/sdk/app");
const { formatAppContract, readAppContract, compareAppContracts } = await installed("@admetos/conformance/review");
const cli = join(root, "node_modules/@admetos/conformance/dist/cli.js");
const baseline = join(root, ".admetos/contract.v1.json");
const contract = readAppContract(readFileSync(baseline, "utf8"));
assert.deepEqual(contract.manifest, JSON.parse(readFileSync(join(root, "dist/admetos-app.json"), "utf8")));
const example = structuredClone(contract);
const save = example.tools.find((t) => t.name === "save");
assert(save.agents && save.keyArgument && save.acceptsIfMatch);
save.agents = false;
delete save.keyArgument;
save.acceptsIfMatch = false;
const change = await compareAppContracts(contract, example);
assert.equal(change.status, "changed");
assert.equal(change.candidate.toolsDigest, change.baseline.toolsDigest);
assert.notEqual(change.candidate.contractDigest, change.baseline.contractDigest);
assert.deepEqual(change.changes.map((c) => c.field), ["agents", "acceptsIfMatch", "keyArgument"]);

// The new starter registers a receiver. Preserve the pre-web checks against
// the original baselines, and account for both new contract identities.
assert.equal(contract.manifest.auth.backchannelLogoutUri,
  new URL("/backchannel-logout", contract.manifest.homepage).href);
const previous = structuredClone(contract), altered = structuredClone(example);
delete previous.manifest.auth.backchannelLogoutUri;
delete altered.manifest.auth.backchannelLogoutUri;
const beforeWeb = await compareAppContracts(previous, altered);
const upgrade = await compareAppContracts(previous, contract);
const rollback = await compareAppContracts(contract, previous);
assert.deepEqual(upgrade.changes, [{ area: "manifest", field: "auth.backchannelLogoutUri", kind: "added" }]);
assert.deepEqual(rollback.changes, [{ area: "manifest", field: "auth.backchannelLogoutUri", kind: "removed" }]);
assert.deepEqual(upgrade.baseline, beforeWeb.baseline);
assert.deepEqual(upgrade.candidate, change.baseline);
assert.deepEqual(rollback.baseline, upgrade.candidate);
assert.deepEqual(rollback.candidate, upgrade.baseline);
assert.equal(upgrade.baseline.toolsDigest, upgrade.candidate.toolsDigest);
assert.deepEqual(change.changes, beforeWeb.changes);
assert.notEqual(change.candidate.contractDigest, beforeWeb.candidate.contractDigest);
const registration = { upgrade, rollback, beforeWeb };

const temp = mkdtempSync(join(tmpdir(), "app-review-"));
const commands = [];
try {
  const next = join(temp, "candidate.json");
  writeFileSync(next, formatAppContract(example));
  for (const [input, expected] of [[baseline, 0], [next, 1], [join(root, "dist/admetos-app.json"), 2]]) {
    const result = spawnSync(process.execPath, [cli, "--compare", baseline, input, "--json"], {
      timeout: 30_000, encoding: "utf8",
    });
    if (result.error) throw result.error;
    assert.equal(result.status, expected, result.stderr);
    if (expected === 0) assert.equal(JSON.parse(result.stdout).status, "unchanged");
    if (expected === 1) assert.deepEqual(JSON.parse(result.stdout), change);
    if (expected === 2) assert.equal(result.stdout, "");
    commands.push(result.status);
  }
} finally { rmSync(temp, { recursive: true, force: true }); }

// Generate independent schema choices for two fields. Each digit is absent,
// optional over a/b/both or required over a/b/both, in that order.
const forms = Array.from({ length: 49 }, (_, i) => {
  const spec = { type: "object", properties: {}, required: [], additionalProperties: false };
  for (const [key, mode] of [["left", Math.floor(i / 7)], ["right", i % 7]]) {
    if (mode) spec.properties[key] = { type: "string", enum: [...["a", "b", "ab"][(mode - 1) % 3]] };
    if (mode > 3) spec.required.push(key);
  }
  return {
    contractVersion: 1,
    manifest: {
      ...contract.manifest, mcp: { url: contract.manifest.mcp.url, tools: [{ name: "inspect", effect: "read" }] },
    },
    tools: [{ name: "inspect", agents: false, acceptsIfMatch: false, scopes: ["context:read"],
      description: "Test fixed shapes", inputSchema: spec, outputSchema: spec }],
  };
});

const matrix = [];
const symbols = { "contained/contained": "=", "contained/outside": ">", "outside/contained": "<", "outside/outside": "!" };
for (const before of forms) {
  let row = "";
  for (const after of forms) {
    const { status, changes } = await compareAppContracts(before, after);
    if (before === after) {
      assert.equal(status, "unchanged");
      row += "=";
    } else {
      assert.equal(status, "changed");
      assert.equal(changes.length, 2);
      const [request, reply] = changes;
      assert.equal(request.field, "inputSchema");
      assert.equal(reply.field, "outputSchema");
      assert.equal(request.upgrade, reply.rollback);
      assert.equal(request.rollback, reply.upgrade);
      const symbol = symbols[request.upgrade + "/" + request.rollback];
      assert(symbol);
      row += symbol;
    }
  }
  matrix.push(row);
}
const result = { experiment: 1, sdk: SDK_VERSION, commands, change, matrix, registration };
if (process.argv[3] === "--check") {
  // The runtime may differ. Every package, contract and review field must agree.
  const { node, ...expected } = JSON.parse(readFileSync(process.argv[4], "utf8"));
  assert.match(node, /^v\d+\.\d+\.\d+$/);
  assert.deepEqual(result, expected);
  console.log("Verified the reviewed contract, registration, three exit codes and %d comparisons.", matrix.length ** 2);
} else console.log(JSON.stringify({ node: process.version, ...result }, null, 2));
