import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fixtureModules } from "../../../e2e/workerd/owner/modules.mjs";

const platform = ["accounts", "billing", "mcp"];
const pin = value => "sha256:" + createHash("sha256").update(value).digest("hex");
const make = app => {
  const bundle = Buffer.from("export default " + JSON.stringify({ name: app }));
  return { app, artifact: pin(bundle), expected: pin("review " + app), bundle };
};

test("isolated fixture modules retain only verified code and fixed bindings", () => {
  const items = Array.from({ length: 64 }, (_, i) => make("product-" + i));
  for (let i = 1; i <= items.length; i++) {
    const selected = items.slice(0, i);
    const loaded = fixtureModules(selected, platform);
    assert.deepEqual([...loaded.keys()], selected.map(r => r.app));
    for (const { app, artifact, expected, bundle } of selected) {
      assert.deepEqual(loaded.get(app), {
        modules: [{ type: "ESModule", path: "index.mjs", contents: Uint8Array.from(bundle) }],
        bindings: { ARTIFACT: artifact, EXPECTED: expected },
      });
    }
  }
  const loaded = fixtureModules(items, platform);
  const [first] = items;
  first.bundle.fill(0);
  const code = loaded.get(first.app).modules[0].contents;
  assert.equal(pin(code), first.artifact);
  assert.throws(() => fixtureModules(items, platform));
});

test("the trial cannot take a filesystem path, routing or secrets from a fixture descriptor", () => {
  const row = make("reviewed");
  for (const app of [...platform, "accounts", "web", "edge", "policy", "admetos", "constructor", "agents",
    "node-modules", "__proto__", "", ".hidden", "a", "../notes", "x".repeat(41), {}, "BOOKS"]) {
    assert.throws(() => fixtureModules([{ ...row, app }], platform));
  }
  for (const malformed of [[], [null], [row, row], Array.from({ length: 65 }, (_, i) => make("item-" + i))]) {
    assert.throws(() => fixtureModules(malformed, platform));
  }
  for (const change of [
    { path: "/tmp/trusted" }, { routes: [] }, { bindings: {} }, { outboundService: "public" },
    { scriptPath: "incoming" }, { bundle: "file.mjs" }, { bundle: new Uint8Array() },
    { bundle: new Uint8Array(16 * 1024 * 1024 + 1) }, { artifact: row.expected }, { expected: null },
    { artifact: row.artifact.slice(7) }, { expected: row.expected.toUpperCase() }, { bundle: make("swap").bundle },
  ]) assert.throws(() => fixtureModules([{ ...row, ...change }], platform));
  const page = new Uint8Array(16 * 1024 * 1024);
  const oversized = Array.from({ length: 13 }, (_, i) => ({ ...make("item-" + i), bundle: page }));
  assert.throws(() => fixtureModules(oversized, platform), /Fixture byte budget/);
});
