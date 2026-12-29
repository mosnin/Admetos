// Offline recovery drill. Only run against the temporary loopback state
// created by run.mjs. Neither the source nor the snapshot is a live target.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, readdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { reconcile } from "../../apps/drive/scripts/files-health.mjs";
import { as, upload } from "./local-client.mjs";

const checksum = (bytes) => createHash("sha256").update(Buffer.from(bytes)).digest("hex");
async function inventory(folder, relative = "") {
  const entries = await readdir(join(folder, relative), { withFileTypes: true });
  const all = {};
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const item = join(relative, e.name);
    if (e.isDirectory()) {
      Object.assign(all, await inventory(folder, item));
      continue;
    }
    assert.ok(e.isFile(), "Unexpected non-file in isolated state");
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(join(folder, item))) hash.update(chunk);
    all[item] = hash.digest("hex");
  }
  return all;
}
const match = async (root, expected) => {
  const all = await inventory(root);
  assert.ok(
    Object.keys(all).length === Object.keys(expected).length && Object.keys(expected).every((key) => all[key] === expected[key]),
    "Snapshot verification failed",
  );
};
const clone = (from, to) => cp(from, to, { recursive: true, force: false, errorOnExist: true });
async function checkMetadata(snapshot, proof) {
  let checked = 0;
  for (const file of Object.keys(proof).filter((n) => n.startsWith("d1/") && n.endsWith(".sqlite"))) {
    const db = new DatabaseSync(join(snapshot, file), { readOnly: true });
    try {
      if (!db.prepare("SELECT name FROM sqlite_schema WHERE name='org_usage'").get()) continue;
      const health = await reconcile(async (sql) => db.prepare(sql).all());
      assert.deepEqual(health.issues, []);
      assert.ok(health.counts.unique_objects >= 3);
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
      assert.equal(db.prepare("PRAGMA quick_check").get().quick_check, "ok");
      checked++;
    } finally {
      db.close();
    }
  }
  assert.equal(checked, 1, "Expected one Files database in the recovered snapshot");
}
const originalName = "Brief.md";
const content = (file, version = file.versionId) => "/files/" + file.id + "/content?v=" + version;
const get = async (file, version) =>
  (await as("owner").request(content(file, version), undefined, 200, { "x-fixture-session": "second" })).arrayBuffer();
const purge = async (id) => {
  const api = as("owner");
  await api.post("/items/" + id + "/trash");
  await api.post("/items/" + id + "/purge");
};
export async function restoreDrill(state, stop, serve) {
  const api = as("owner"),
    member = as("member");
  const baseline = await api.get("/usage");
  const root = await api.post("/folders", { name: "Snapshot test", space: "private" });
  const folder = root.id;
  const first = Buffer.from("# Earlier version"),
    latest = Buffer.from("# Current version");
  const a = await upload(originalName, first, { folder });
  const b = await upload(originalName, latest, { replace: a.id, baseVersionId: a.versionId });
  const large = Buffer.alloc(8 * 1024 ** 2 + 498, 0x53);
  randomBytes(40).copy(large, large.length - 40);
  const f = await upload("Sample.bin", large, { folder });
  const twin = await upload("Same content.bin", large, { folder });
  const grant = await api.post("/items/" + root.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  await member.request(content(a), undefined, 200).then((r) => r.body?.cancel());
  await api.post("/shares/" + grant.share.id + "/revoke");
  await member.request(content(f), undefined, 404);
  const pending = await api.post("/uploads", { name: "Pending.bin", bytes: large.length, folder });
  const parts = "/uploads/" + pending.handle;
  await api.part(pending.handle, 1, large.subarray(0, pending.partBytes));
  const saved = await api.get("/usage");
  assert.equal(saved.reservedBytes, baseline.reservedBytes + large.length);
  assert.equal(saved.bytes, baseline.bytes + large.length + latest.length + first.length);

  // Flush all Writers, take an independent point-in-time copy and verify
  // its bytes before allowing later changes to the synthetic account.
  await stop();
  const current = join(state, "v3"),
    backup = join(state, "checkpoint"),
    restored = join(state, "restore");
  const proof = await inventory(current);
  assert.ok(Object.keys(proof).some((k) => k.startsWith("d1/")));
  assert.ok(Object.keys(proof).some((k) => k.startsWith("r2/")));
  await clone(current, backup);
  await match(backup, proof);
  await serve(state);
  await api.post(parts + "/abort");
  for (const file of [a, f, twin]) await purge(file.id);
  assert.equal((await api.get("/usage")).bytes, baseline.bytes);
  await api.request(content(f), undefined, 404);
  const later = await upload("Later.md", Buffer.from("After checkpoint"), { folder });
  await stop();

  // Restore into separate new state. Verify that an incomplete or
  // inconsistent directory is rejected before starting its Worker.
  await match(backup, proof);
  const dir = join(restored, "v3");
  await clone(backup, dir);
  const sample = Object.keys(proof).find((k) => k.startsWith("r2/"));
  await writeFile(join(dir, sample), Buffer.from("Damaged test snapshot"));
  await assert.rejects(match(dir, proof), /Snapshot verification failed/);
  await rm(join(dir, sample));
  await clone(join(backup, sample), join(dir, sample));
  await match(dir, proof);
  await checkMetadata(dir, proof);
  await serve(restored);

  // Reopen from another browser session and compare both known revisions.
  assert.equal(checksum(await get(a)), checksum(first));
  assert.equal(checksum(await get(b)), checksum(latest));
  assert.equal(checksum(await get(f)), checksum(large));
  await api.request(content(later), undefined, 404);
  await member.request(content(f), undefined, 404);
  await as("other").request(content(f), undefined, 404);
  const summary = await api.get("/usage");
  for (const k of ["bytes", "reservedBytes", "quota", "peakToday"]) assert.equal(summary[k], saved[k], k);
  assert.deepEqual((await api.get(parts)).received, [1]);
  await api.part(pending.handle, 2, large.subarray(pending.partBytes));
  const completed = await api.post(parts + "/complete");
  assert.equal(checksum(await get(completed)), checksum(large));
  assert.equal((await api.get("/usage")).reservedBytes, baseline.reservedBytes);
  await purge(a.id);
  await purge(f.id);
  assert.equal(checksum(await get(twin)), checksum(large));
  await purge(twin.id);
  assert.equal(checksum(await get(completed)), checksum(large));
  await purge(completed.id);
  await api.post("/items/" + root.id + "/trash");
  const removed = (await api.get("?trash=1&space=private")).items.find((item) => item.id === root.id);
  await api.post("/trash/delete", { items: [{ id: removed.id, trashedAt: removed.trashedAt }] });
  assert.equal((await api.get("/usage")).bytes, baseline.bytes);
  await match(backup, proof);
  console.log(
    "Recovered independent local D1 and R2 snapshot, detected a damaged copy, checked revoked access, two versions, resumed multipart and last-copy storage",
  );
  return restored;
}
