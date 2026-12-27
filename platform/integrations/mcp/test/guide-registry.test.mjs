import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import release from "../discovery.lock.json" with { type: "json" };
import { guideRegistry, registry } from "../guide-registry.mjs";
import { renderClients } from "../render.mjs";

const source = path => readFile(new URL("../" + path, import.meta.url));
const first = release.products.find(p => p.guide);
const guide = "products/admetos-app-" + first.app + "/SKILL.md";
const invalid = /Review product guides/;
const changed = "sha256:" + "c".repeat(64);

test("the reviewed guide set is an immutable snapshot, independent of installation or profile", async () => {
  const record = structuredClone(release);
  const snapshot = guideRegistry(record);
  const item = record.products.find(p => p.app === first.app);
  const bytes = await source(guide);
  const { mode, digest, size } = item.guide;
  item.guide.digest = changed;
  record.products.reverse();
  assert.deepEqual(snapshot.products, registry.products);
  assert.throws(() => snapshot.products.push("other"));
  assert.deepEqual(await snapshot.check(item.app, bytes), { mode, digest, size });
  const only = { ...first };
  delete only.guide;
  const none = guideRegistry({ ...release, products: [only] });
  assert.deepEqual(none.products, []);
  for (const id of [item.app, "../" + item.app, "other"]) await assert.rejects(none.check(id, bytes), invalid);
  await assert.rejects(registry.check("other", bytes), invalid);
});

test("the registry binds exact file bytes, tool count, listing, registration and rendering mode", async () => {
  const bytes = await source(guide);
  await assert.rejects(registry.check(first.app, bytes.subarray(1)), invalid);
  const edited = Buffer.from(bytes);
  edited[edited.length - 3] ^= 1;
  await assert.rejects(registry.check(first.app, edited), invalid);
  for (const delta of [{ registeredBinding: changed }, { listingDigest: changed }, { tools: first.tools + 1 },
    { guide: { ...first.guide, reviewId: changed } }, { guide: { ...first.guide, mode: "summary" } },
    { guide: { ...first.guide, digest: changed } }]) {
    const stale = guideRegistry({ ...release, products: [{ ...first, ...delta }] });
    await assert.rejects(stale.check(first.app, bytes), invalid);
  }
  const options = { workspace: "demo", product: [first.app] };
  await assert.rejects(renderClients(options, async path => {
    const data = path === "./" + guide ? edited : await source(path);
    return path.endsWith(".png") ? data : data.toString("utf8");
  }), invalid);
});

test("only a well-formed release list can designate optional guide sources", () => {
  const single = (delta) => ({ ...release, products: [{ ...first, ...delta }] });
  for (const bad of [null, [], { ...release, version: 2 }, { ...release, format: "other" },
    { ...release, products: [first, first] }, { ...release, products: [...release.products].reverse() },
    { ...release, products: [null] }, single({ version: 2 }), single({ approved: true }), single({ callsChecked: true }),
    single({ ok: false }), single({ tools: 0 }), single({ tools: 501 }), single({ app: "admetos" }),
    single({ app: "../notes" }), single({ app: "notes--team" }), single({ app: "Uppercase" }), single({ guide: null }),
    ...[{ mode: "html" }, { size: 16385 }, { size: "5" }, { digest: null }, { extra: "wrong" }]
      .map(delta => single({ guide: { ...first.guide, ...delta } }))]) {
    assert.throws(() => guideRegistry(bad), invalid);
  }
});
