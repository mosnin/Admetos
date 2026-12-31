// Exercise the real web Worker, DriveStore RPC, D1 migrations and R2 adapter.
// Only the local e2e fixture on loopback implements the test-person selector.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { as, upload } from "./local-client.mjs";
const MiB = 1024 ** 2;
const run = randomUUID().slice(0, 8);
const owner = as("owner"),
  other = as("other"),
  member = as("member"),
  personal = as("personal");
const ids = (page) => page.items.map((f) => f.id);
const contains = (page, d) => ids(page).includes(d.id);
const text = (str) => new TextEncoder().encode(str);
const bytes = async (r) => new Uint8Array(await r.arrayBuffer());

await as("guest").request("", undefined, 401);
await owner.request("/folders", { name: "blocked" }, 403, { origin: "https://other.invalid" });
const staleActor = { workspace: "org_two", person: "usr_robin" };
await owner.request("/folders", { name: "Stale", actor: staleActor }, 403);
await owner.request("/uploads", { name: "Stale", bytes: 1, actor: staleActor }, 403);
const start = await owner.get("/usage");
const stats = await owner.get("/storage");
assert.equal(stats.current + stats.history + stats.trash, start.bytes);
assert.equal(stats.maxQuota, 100 * 1024 ** 3);
assert.equal((await personal.get("/storage")).maxQuota, 10 * 1024 ** 3);
await member.request("/quota", { bytes: 1 }, 403);
await member.request("/storage", undefined, 403);
await owner.request("/quota", { bytes: -1 }, 400);
await owner.request("/quota", { bytes: stats.maxQuota + 1 }, 400);
await owner.post("/quota", { bytes: start.bytes });
try {
  await owner.request("/uploads", { name: "over.txt", bytes: 1 }, 413);
} finally {
  await owner.post("/quota", { bytes: start.quota });
}
assert.equal(start.maxFileBytes, 5 * 1024 ** 3);
assert.equal((await personal.get("/usage")).quota, 10 * 1024 ** 3);
await owner.request("/uploads", { name: "size.bin", bytes: start.maxFileBytes + 1 }, 413);
const d = await owner.post("/folders", { name: "Local check " + run, space: "private" });
const sub = await owner.post("/folders", { name: "Drafts", parent: d.id });
await owner.post("/items/" + sub.id + "/rename", { name: "Reviewed" });
assert.equal((await owner.get("?folder=" + sub.id)).folder.name, "Reviewed");
await owner.request("/items/" + d.id + "/move", { folder: sub.id }, 400);
await owner.post("/items/" + sub.id + "/move", { folder: null });
await owner.post("/items/" + sub.id + "/move", { folder: d.id });
const data = new Uint8Array(8 * MiB + 93);
for (let i = 0; i < data.length; i++) data[i] = (i * 13 + 7) % 251;
const { handle, parts, partBytes } = await owner.post("/uploads", { folder: d.id, name: "Multipart.bin", bytes: data.length });
assert.equal(parts, 2);
assert.equal(partBytes, 8 * MiB);
const session = "/uploads/" + handle;
await member.request(session, undefined, 404);
await personal.request(session, undefined, 404);
assert.equal((await owner.get("/usage")).reservedBytes, start.reservedBytes + data.length);
await owner.part(handle, 2, data.subarray(partBytes));
assert.deepEqual((await owner.get(session)).received, [2]);
await owner.part(handle, 1, data.subarray(0, partBytes));
const a = await owner.post(session + "/complete");
assert.equal((await owner.post(session + "/complete")).id, a.id);
assert.equal((await owner.get("/usage")).reservedBytes, start.reservedBytes);
assert.equal((await owner.get("/usage")).bytes, start.bytes + data.length);
const media = "/files/" + a.id + "/content?v=" + a.versionId;
const range = await owner.request(media, undefined, 206, { range: "bytes=8388600-8388621" });
assert.equal(range.headers.get("content-range"), "bytes 8388600-8388621/" + data.length);
assert.deepEqual(await bytes(range), data.slice(8388600, 8388622));
assert.deepEqual(await bytes(await owner.request(media)), data);
await owner.request(media, undefined, 416, { range: "bytes=" + data.length + "-" });
await other.request(media, undefined, 404);
await member.request(media, undefined, 404);
console.log("Multipart resume, quota accounting, full read, range read and isolation passed");
const b = await upload("Review.md", text("# Review\nFind " + run), { folder: sub.id });
const pref = "/items/" + b.id + "/preference";
await owner.post(pref, { action: "star" });
assert(contains(await owner.get("?view=starred"), b));
assert(!contains(await member.get("?view=starred"), b));
assert(contains(await owner.get("?view=search&q=" + run), b));
assert(!contains(await other.get("?view=search&q=" + run), b));
const grant = await owner.post("/items/" + d.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
assert(contains(await member.get("?view=shared"), d));
assert.equal((await member.get("?folder=" + sub.id)).writable, false);
assert.equal((await member.get("/files/" + b.id)).item.readOnly, true);
await member.post(pref, { action: "open" });
assert(contains(await member.get("?view=recent"), b));
await member.request("/items/" + b.id + "/rename", { name: "Forbidden" }, 403);
await owner.post("/shares/" + grant.share.id + "/revoke");
assert(!contains(await member.get("?view=recent"), b));
await member.request("/files/" + b.id + "/content", undefined, 404);
const beforeReject = await owner.get("/usage");
for (const options of [{ folder: sub.id }, { replace: b.id, baseVersionId: b.versionId }]) {
  const { handle } = await owner.post("/uploads", { name: b.name, bytes: 4, ...options });
  await owner.part(handle, 1, new Uint8Array([77, 90, 144, 0]));
  await owner.request("/uploads/" + handle + "/complete", {}, 451);
}
assert.equal((await owner.get("/files/" + b.id)).item.versionId, b.versionId);
assert.equal((await owner.get("/usage")).bytes, beforeReject.bytes);
assert.equal((await owner.get("/usage")).reservedBytes, beforeReject.reservedBytes);
const revision = text("Revision 2");
const edit = await owner.post("/uploads", { name: b.name, bytes: revision.length, replace: b.id, baseVersionId: b.versionId });
const editPath = "/uploads/" + edit.handle;
await owner.part(edit.handle, 1, revision);
const second = await owner.post(editPath + "/complete");
assert.equal(second.id, b.id);
assert.notEqual(second.versionId, b.versionId);
await owner.request("/uploads", { name: b.name, bytes: 12, replace: b.id, baseVersionId: b.versionId }, 409);
const content = "/files/" + b.id + "/content";
assert.equal(await (await owner.request(content + "?v=" + b.versionId)).text(), "# Review\nFind " + run);
await owner.post("/files/" + b.id + "/versions/" + b.versionId + "/restore");
assert.equal(await (await owner.request(content)).text(), "# Review\nFind " + run);
// A retry after a restore reports the submitted ID without returning a
// different revision as the result of this upload.
assert.equal((await owner.get(editPath)).versionId, second.versionId);
await owner.request(editPath + "/complete", {}, 409);
assert.equal((await owner.get("/files/" + b.id)).version, 3);
console.log("Inherited sharing, revocation, discovery, history and version guards passed");
const zipped = await owner.request("/archive?file=" + a.id + "&file=" + b.id);
assert.equal(zipped.headers.get("content-type"), "application/zip");
const archive = await bytes(zipped);
assert.deepEqual([...archive.slice(0, 4)], [80, 75, 3, 4]);
assert(archive.length > data.length);
const plan = await owner.post("/plans/bulk", { files: [a.id, b.id], op: "trash" });
const applied = await owner.post("/plans/apply", { plan: plan.plan, digest: plan.digest, count: plan.count });
assert.equal(applied.applied, 2);
assert(!contains(await owner.get("?view=starred"), b));
assert.equal((await owner.post("/plans/apply", applied.undo)).applied, 2);
assert(contains(await owner.get("?view=starred"), b));
for (const file of [a, b]) {
  await owner.post("/items/" + file.id + "/trash");
  await owner.post("/items/" + file.id + "/purge");
}
assert.equal((await owner.get("/usage")).bytes, start.bytes);
await owner.post("/items/" + d.id + "/trash");
const trash = (await owner.get("?trash=1&space=private")).items.find((x) => x.id === d.id);
assert.ok(trash);
const selection = { items: [{ id: trash.id, trashedAt: trash.trashedAt }] };
await member.request("/trash/delete", selection, 404);
await owner.request("/trash/delete", { items: [{ ...selection.items[0], trashedAt: "old" }] }, 409);
assert.deepEqual(await owner.post("/trash/delete", selection), { items: 2, pending: false });
await owner.request("/trash/delete", selection, 404);
console.log("Selected ZIP, batch undo, trash and storage reclamation passed");
