// In-process adapter for trusted tests only. No path, command, route,
// environment variable, submitted descriptor or CLI can select a module.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const digest = /^sha256:[a-f0-9]{64}$/;
const slug = /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/;

export function fixtureModules(fixtures, platformApps) {
  const reserved = new Set([...platformApps, "web", "edge", "policy", "admetos", "agents", "console",
    "constructor", "prototype", "node-modules"]);
  assert(Array.isArray(fixtures) && fixtures.length >= 1 && fixtures.length <= 64);
  // Keep the old worst-case total (twelve 16 MiB modules) even for a
  // larger service set. Reject an oversized set before copying any bytes.
  const max = 16 * 1024 * 1024;
  const selected = fixtures.map(row => {
    assert.deepEqual(Object.keys(row).sort(), ["app", "artifact", "bundle", "expected"]);
    const { app, artifact, expected, bundle } = row;
    assert(bundle instanceof Uint8Array && bundle.byteLength > 0 && bundle.byteLength <= max);
    return { app, artifact, expected, bundle };
  });
  assert(selected.reduce((sum, { bundle }) => sum + bundle.byteLength, 0) <= 12 * max, "Fixture byte budget");
  const modules = new Map();
  for (const { app, artifact, expected, bundle } of selected) {
    assert(typeof app === "string" && slug.test(app) && !reserved.has(app) && !modules.has(app));
    assert(typeof artifact === "string" && digest.test(artifact) && typeof expected === "string" && digest.test(expected));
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
