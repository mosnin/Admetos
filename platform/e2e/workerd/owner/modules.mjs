// In-process adapter for trusted tests only. No path, command, route,
// environment variable, submitted descriptor or CLI can select a module.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const digest = /^sha256:[a-f0-9]{64}$/;
const slug = /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/;

export function fixtureModules(fixtures, platformApps) {
  const reserved = new Set([...platformApps, "web", "edge", "policy", "admetos", "agents", "console",
    "constructor", "prototype", "node-modules"]);
  assert(Array.isArray(fixtures) && fixtures.length >= 1 && fixtures.length <= 12);
  const modules = new Map();
  for (const row of fixtures) {
    assert.deepEqual(Object.keys(row).sort(), ["app", "artifact", "bundle", "expected"]);
    const { app, artifact, expected, bundle } = row;
    assert(typeof app === "string" && slug.test(app) && !reserved.has(app) && !modules.has(app));
    assert(typeof artifact === "string" && digest.test(artifact) && typeof expected === "string" && digest.test(expected));
    assert(bundle instanceof Uint8Array && bundle.byteLength > 0 && bundle.byteLength <= 16 * 1024 * 1024);
    // Pin the same private copy supplied to workerd. A caller cannot
    // replace the file or mutate the source array after verification.
    const contents = Uint8Array.from(bundle);
    assert(artifact === "sha256:" + createHash("sha256").update(contents).digest("hex"));
    modules.set(app, {
      modules: [{ type: "ESModule", path: "index.mjs", contents }],
      bindings: { ARTIFACT: artifact, EXPECTED: expected },
    });
  }
  return modules;
}
