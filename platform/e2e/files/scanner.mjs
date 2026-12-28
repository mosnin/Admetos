// Run only with processor-config.mjs --scanner and scanner-bridge.mjs.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { as, origin, upload } from "./local-client.mjs";
const require = createRequire(new URL("../../apps/drive/package.json", import.meta.url));
const { ZipWriter, Uint8ArrayWriter, TextReader } = await import(require.resolve("@zip.js/zip.js/index-native.js"));
const owner = as("owner");
const id = randomUUID().slice(0, 8);
const limit = 512 * 1024 ** 2;
const before = await owner.get("/usage");
assert.equal(before.maxFileBytes, limit);
assert.equal((await owner.post("/actions", { op: "quarantine" })).engine, "managed");
await owner.request("/uploads", { name: "Long.mp4", bytes: limit + 1 }, 413);

const folder = await owner.post("/folders", { name: "Inspection " + id, space: "workspace" });
const { linkUrl } = await owner.post("/folders/" + folder.id + "/requests", { days: 1 });
const target = linkUrl.replace("/r/", "/api/requests/");
assert.equal(new URL(target).origin, origin);
const anon = async (path, body) => {
  const binary = body instanceof Uint8Array;
  const result = await fetch(target + path, {
    method: body ? "POST" : "GET",
    headers: { origin, "x-fixture-person": "guest", "content-type": binary ? "application/octet-stream" : "application/json" },
    body: binary ? body : JSON.stringify(body),
    redirect: "manual",
  });
  assert.ok(result.ok, "request status " + result.status);
  return result.json();
};
assert.equal((await anon("")).maxFileBytes, limit);
const name = "Signed " + id + ".txt";
const bytes = Buffer.from("Synthetic receipt\n");
const ticket = await anon("/uploads", { name, bytes: bytes.length });
await anon("/uploads/" + ticket.handle + "/parts/1", bytes);
const receipt = await anon("/uploads/" + ticket.handle + "/complete", {});
if (process.env.FILES_EXPECT_UNAVAILABLE === "1") {
  assert.equal(receipt.pending, true);
  const result = (await owner.post("/actions", { op: "quarantine" })).items.find((i) => i.name === name);
  assert.equal(result.state, "waiting");
  assert.equal((await owner.get("?folder=" + folder.id)).items.length, 0);
  assert.ok(!(await as("member").post("/actions", { op: "quarantine" })).items.some((i) => i.name === name));
  await owner.post("/actions", { op: "inspectUpload", id: result.id, action: "discard" });
  assert.equal((await owner.get("/usage")).reservedBytes, before.reservedBytes);
  console.log("Unavailable engine, pending private receipt, no publication, restricted moderation and discard passed");
} else {
  assert.equal(receipt.blocked, false);
  assert.ok(!receipt.pending, "The scanner did not provide a clean verdict");
  const item = (await owner.get("?folder=" + folder.id)).items.find((it) => it.name === name);
  assert.ok(item);
  assert.equal((await owner.post("/actions", { op: "index", id: item.id })).inspection, "managed");
  assert.equal(await (await owner.request("/files/" + item.id + "/content")).text(), bytes.toString());

  // This engine refuses opaque archives even if their contents would be
  // harmless. Use a normal password-protected document as a test fixture.
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  await writer.add("sample.txt", new TextReader("Synthetic office memo"), { password: "fixture-only" });
  const archive = await writer.close();
  const revision = await owner.post("/uploads", { name, bytes: archive.length, replace: item.id, baseVersionId: item.versionId });
  await owner.part(revision.handle, 1, archive);
  await owner.request("/uploads/" + revision.handle + "/complete", {}, 451);
  assert.equal((await owner.get("/files/" + item.id)).item.versionId, item.versionId);
  assert.equal((await owner.get("/usage")).reservedBytes, before.reservedBytes);
  const blank = await upload("Empty " + id + ".txt", Buffer.alloc(0), { space: "private" });
  assert.equal(blank.sizeBytes, 0);
  console.log("Managed ClamAV, private cap, anonymous intake, encrypted archive rejection, intact original and released reservation passed");
}
