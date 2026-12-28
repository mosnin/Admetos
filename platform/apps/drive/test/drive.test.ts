import { describe, expect, it } from "vitest";
import { DRIVE_DEFAULT_QUOTA, DRIVE_EVENT_DATA, DRIVE_FREE_BYTES, DRIVE_MAX_VERSIONS, DRIVE_PART_BYTES, DRIVE_TRASH_DAYS, driveFileIdOf } from "@admetos/contracts";
import {
  applyAccountsEvent,
  completeUpload,
  createFolder,
  getFile,
  listFolder,
  moveFile,
  purge,
  putPart,
  readContent,
  readLink,
  readSigned,
  renameFile,
  restore,
  restoreVersion,
  search,
  setQuota,
  share,
  signedUrl,
  startUpload,
  sweep,
  trash,
  unshare,
  uploadStatus,
  usage,
  writeFile,
  type Drive,
} from "../src/drive.js";
import { ADA, agent, AGENT, appP, BOB, CAROL, ORG, OTHER_AGENT, OTHER_ORG, PERSONAL_ORG, person, text, world } from "./harness.js";

const body = async (o: { object: { body: ReadableStream<Uint8Array> } }) => new TextDecoder().decode(await new Response(o.object.body).arrayBuffer());

describe("uploads", () => {
  it("stores a small file in one part, sniffs its type, indexes it and says so on the bus with ids only", async () => {
    const w = world();
    const f = await writeFile(w.drive, person(ADA), { name: "notes.txt", bytes: text("the quarterly plan"), mediaType: "text/plain" });
    expect(f).toMatchObject({ name: "notes.txt", mediaType: "text/plain", version: 1, scan: "clean", bytes: 18, urn: `urn:admetos:drive:file:${f.id}` });
    expect(driveFileIdOf(f.urn)).toBe(f.id);
    expect(await body(await readContent(w.drive, person(ADA), f.id))).toBe("the quarterly plan");
    expect((await search(w.drive, person(BOB), "quarterly")).map((x) => x.id)).toEqual([f.id]);
    const [ev] = w.outbox();
    expect(ev).toMatchObject({ type: "com.admetos.drive.file.created", org_id: ORG, subject: f.urn });
    expect(JSON.stringify(ev!.data)).not.toMatch(/notes|quarterly|text\/plain/);
    expect(() => DRIVE_EVENT_DATA[ev!.type as keyof typeof DRIVE_EVENT_DATA].parse({ ...ev!.data, name: "notes.txt" })).toThrow();
    expect(w.usageRow()).toMatchObject({ used_bytes: 18, reserved_bytes: 0 });
  });

  it("takes a big file in exact parts, resumes a part sent again, and digests it the R2 way", async () => {
    const w = world();
    const size = DRIVE_PART_BYTES + 10;
    const t = await startUpload(w.drive, person(ADA), { name: "big.bin", bytes: size });
    expect(t.parts).toBe(2);
    const part1 = new Uint8Array(DRIVE_PART_BYTES).fill(7);
    await expect(putPart(w.drive, t.uploadId, t.token, 1, part1.subarray(1))).rejects.toMatchObject({ code: "invalid" });
    await putPart(w.drive, t.uploadId, t.token, 1, part1);
    expect((await uploadStatus(w.drive, t.uploadId, t.token)).received).toEqual([1]);
    await expect(completeUpload(w.drive, t.uploadId, t.token)).rejects.toMatchObject({ code: "invalid" });
    await putPart(w.drive, t.uploadId, t.token, 2, new Uint8Array(10).fill(1));
    await putPart(w.drive, t.uploadId, t.token, 2, new Uint8Array(10).fill(2)); // resent: replaces
    const f = await completeUpload(w.drive, t.uploadId, t.token);
    expect(f).toMatchObject({ bytes: size, mediaType: "application/octet-stream" });
    const c = await readContent(w.drive, person(ADA), f.id, { range: { offset: DRIVE_PART_BYTES, length: 10 } });
    expect([...new Uint8Array(await new Response(c.object.body).arrayBuffer())]).toEqual(new Array(10).fill(2));
    // A repeat completion answers the same file; a wrong token answers nothing.
    expect((await completeUpload(w.drive, t.uploadId, t.token)).id).toBe(f.id);
    await expect(uploadStatus(w.drive, t.uploadId, "dut_" + "x".repeat(40))).rejects.toMatchObject({ code: "not_found" });
  });

  it("reserves against the quota with compare-and-set and releases on abort and expiry", async () => {
    const w = world();
    const p = person(ADA, "admin");
    await setQuota(w.drive, p, 100);
    const a = await startUpload(w.drive, p, { name: "a", bytes: 60 });
    await expect(startUpload(w.drive, p, { name: "b", bytes: 60 })).rejects.toMatchObject({ code: "quota_exceeded" });
    w.clock.t += 25 * 3600_000;
    expect((await sweep(w.drive)).aborted).toBe(1);
    expect(w.usageRow()).toMatchObject({ reserved_bytes: 0 });
    await expect(putPart(w.drive, a.uploadId, a.token, 1, new Uint8Array(60))).rejects.toMatchObject({ code: "upload_closed" });
    await startUpload(w.drive, p, { name: "b", bytes: 60 });
    await expect(setQuota(w.drive, p, 10)).rejects.toMatchObject({ code: "conflict" });
  });

  it("takes an upload's parts over the app's service binding, with the ticket's credential and nothing else", async () => {
    const w = world();
    const caller = { orgId: ORG, userId: ADA, role: "member" as const, personal: false };
    const t = await w.service.startUpload(caller, { space: { kind: "workspace" }, folderId: null, name: "big.bin", bytes: DRIVE_PART_BYTES + 2 });
    if (!t.ok) throw new Error(t.message);
    const { uploadId, token } = t.value;
    expect(await w.service.putPart(uploadId, "dut_" + "x".repeat(40), 1, new Uint8Array(DRIVE_PART_BYTES))).toMatchObject({ ok: false, code: "not_found" });
    expect(await w.service.putPart(uploadId, token, 1, new Uint8Array(DRIVE_PART_BYTES))).toEqual({ ok: true, value: { n: 1, bytes: DRIVE_PART_BYTES } });
    expect(await w.service.uploadStatus(uploadId, token)).toMatchObject({ ok: true, value: { parts: 2, received: [1] } });
    expect(await w.service.completeUpload(uploadId, token)).toMatchObject({ ok: false, code: "invalid" });
    await w.service.putPart(uploadId, token, 2, new Uint8Array(2));
    expect(await w.service.completeUpload(uploadId, token)).toMatchObject({ ok: true, value: { name: "big.bin", bytes: DRIVE_PART_BYTES + 2 } });
    // A completion whose answer was lost: the status says it finished, and finishing again answers the same file.
    const done = await w.service.uploadStatus(uploadId, token);
    if (!done.ok) throw new Error(done.message);
    expect(done.value).toMatchObject({ status: "completed", received: [], fileId: expect.stringMatching(/^fil_/), versionId: expect.stringMatching(/^ver_/) });
    expect(await w.service.completeUpload(uploadId, token)).toMatchObject({ ok: true, value: { id: done.value.fileId, versionId: done.value.versionId } });
    const other = await w.service.startUpload(caller, { space: { kind: "workspace" }, folderId: null, name: "x", bytes: 3 });
    if (!other.ok) throw new Error(other.message);
    expect(await w.service.abortUpload(other.value.uploadId, other.value.token)).toEqual({ ok: true, value: null });
    expect(w.usageRow()).toMatchObject({ reserved_bytes: 0 });
  });

  it("reads a folder and its grants over the service binding, for an editor only", async () => {
    const w = world();
    const ada = { orgId: ORG, userId: ADA, role: "member" as const, personal: false };
    const f = await w.service.createFolder(ada, { space: { kind: "workspace" }, parentId: null, name: "Plans" });
    if (!f.ok) throw new Error(f.message);
    const s = await w.service.share(ada, f.value.id, { grantee: { kind: "person", userId: BOB }, role: "editor" });
    if (!s.ok) throw new Error(s.message);
    expect(await w.service.getFolder(ada, f.value.id)).toMatchObject({ ok: true, value: { id: f.value.id, name: "Plans", shares: [{ id: s.value.shareId, role: "editor" }] } });
    expect(await w.service.getFolder({ ...ada, orgId: OTHER_ORG }, f.value.id)).toMatchObject({ ok: false, code: "not_found" });
  });

  it("refuses a file over 5 GiB and holds writes past the free allowance while a storage charge is refused", async () => {
    const w = world();
    await expect(startUpload(w.drive, person(ADA), { name: "huge", bytes: 6 * 1024 ** 3 })).rejects.toMatchObject({ code: "too_large" });
    await writeFile(w.drive, person(ADA), { name: "x", bytes: text("x") });
    w.raw.prepare("UPDATE org_usage SET writes_held = 1, used_bytes = ? WHERE org_id = ?").run(DRIVE_FREE_BYTES, ORG);
    await expect(startUpload(w.drive, person(ADA), { name: "y", bytes: 1 })).rejects.toMatchObject({ code: "payment_required" });
    // Reads are never held.
    expect((await listFolder(w.drive, person(ADA), {})).files).toHaveLength(1);
  });

  it("blocks what the scan blocks and never serves it, while recording that it was blocked", async () => {
    const w = world();
    const eicar = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
    const f = await writeFile(w.drive, agent(), { name: "e.txt", bytes: text(eicar) });
    expect(f.scan).toBe("blocked");
    await expect(readContent(w.drive, person(ADA, "owner"), f.id)).rejects.toMatchObject({ code: "blocked" });
    await expect(signedUrl(w.drive, person(ADA, "owner"), f.id)).rejects.toMatchObject({ code: "blocked" });
    expect(await search(w.drive, person(ADA), "EICAR")).toEqual([]);
    expect(w.outbox().map((e) => e.type)).toEqual(["com.admetos.drive.file.blocked"]);
    const exe = await writeFile(w.drive, person(ADA), { name: "tool.exe", bytes: new Uint8Array([0x4d, 0x5a, 0x90, 0]) });
    expect(exe.scan).toBe("blocked");
  });

  it("sniffs the bytes rather than trusting the declared type", async () => {
    const w = world();
    const html = await writeFile(w.drive, person(ADA), { name: "page.png", bytes: text("<!doctype html><script>alert(1)</script>"), mediaType: "image/png" });
    expect(html.mediaType).toBe("text/html");
    const png = await writeFile(w.drive, person(ADA), { name: "p", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), mediaType: "text/plain" });
    expect(png.mediaType).toBe("image/png");
  });
});

describe("versions and the trash", () => {
  it("keeps versions, restores one as a new version pointing at the same bytes, and counts storage once", async () => {
    const w = world();
    const v1 = await writeFile(w.drive, person(ADA), { name: "plan.md", bytes: text("one"), mediaType: "text/markdown" });
    const v2 = await writeFile(w.drive, person(BOB), { name: "plan.md", bytes: text("two!"), replaceFileId: v1.id });
    expect(v2).toMatchObject({ id: v1.id, version: 2 });
    const r = await restoreVersion(w.drive, person(ADA), v1.id, v1.versionId);
    expect(r).toEqual({ version: 3, previousVersion: v2.versionId });
    expect(await body(await readContent(w.drive, person(ADA), v1.id))).toBe("one");
    expect(w.usageRow()).toMatchObject({ used_bytes: 7 });
    expect((await getFile(w.drive, person(ADA), v1.id)).versions.map((v) => v.version)).toEqual([3, 2, 1]);
  });

  it("prunes past the version limit without losing bytes another version still points at", async () => {
    const w = world();
    const f = await writeFile(w.drive, person(ADA), { name: "log.txt", bytes: text("v1") });
    await restoreVersion(w.drive, person(ADA), f.id, f.versionId); // v2 shares v1's object
    for (let i = 3; i <= DRIVE_MAX_VERSIONS + 1; i++) await writeFile(w.drive, person(ADA), { name: "log.txt", bytes: text(`v${i}`), replaceFileId: f.id });
    const g = await getFile(w.drive, person(ADA), f.id);
    expect(g.versions).toHaveLength(DRIVE_MAX_VERSIONS);
    expect(g.versions.at(-1)!.version).toBe(2);
    expect(await body(await readContent(w.drive, person(ADA), f.id, { versionId: g.versions.at(-1)!.id }))).toBe("v1");
  });

  it("trashes and restores a folder with what is in it, purges only from the trash, never by an agent, and empties after 30 days", async () => {
    const w = world();
    const folder = await createFolder(w.drive, person(ADA), { parentId: null, name: "Reports" });
    const f = await writeFile(w.drive, person(ADA), { folderId: folder.id, name: "q4.txt", bytes: text("q4") });
    await trash(w.drive, person(ADA), folder.id);
    expect((await listFolder(w.drive, person(ADA), {})).folders).toEqual([]);
    expect((await listFolder(w.drive, person(ADA), { trashed: true })).folders.map((x) => x.id)).toEqual([folder.id]);
    await restore(w.drive, person(ADA), folder.id);
    expect((await listFolder(w.drive, person(ADA), { folderId: folder.id })).files.map((x) => x.id)).toEqual([f.id]);
    await expect(purge(w.drive, person(ADA), f.id)).rejects.toMatchObject({ code: "conflict" });
    await trash(w.drive, agent(), f.id);
    await expect(purge(w.drive, agent(), f.id)).rejects.toMatchObject({ code: "forbidden" });
    await restore(w.drive, agent(), f.id);
    await trash(w.drive, person(ADA), f.id);
    w.clock.t += (DRIVE_TRASH_DAYS + 1) * 86_400_000;
    expect((await sweep(w.drive)).purged).toBe(1);
    expect(w.blobs.objects.size).toBe(0);
    expect(w.usageRow()).toMatchObject({ used_bytes: 0 });
    expect(w.outbox().at(-1)).toMatchObject({ type: "com.admetos.drive.file.deleted", data: { reason: "trash_expired", by: { type: "app", id: "drive" } } });
  });

  it("names the folders above a folder, outermost first, only as far up as the reader may see", async () => {
    const w = world();
    const a = await createFolder(w.drive, person(ADA), { space: { kind: "private", userId: ADA }, parentId: null, name: "A" });
    const b = await createFolder(w.drive, person(ADA), { parentId: a.id, name: "B" });
    const c = await createFolder(w.drive, person(ADA), { parentId: b.id, name: "C" });
    expect((await listFolder(w.drive, person(ADA), { folderId: c.id })).path!.map((f) => f.name)).toEqual(["A", "B"]);
    expect((await listFolder(w.drive, person(ADA), { folderId: a.id })).path).toEqual([]);
    await share(w.drive, person(ADA), b.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    expect((await listFolder(w.drive, person(BOB), { folderId: c.id })).path!.map((f) => f.name)).toEqual(["B"]);
  });

  it("moves a file only within its own space", async () => {
    const w = world();
    const mine = await createFolder(w.drive, person(ADA), { space: { kind: "private", userId: ADA }, parentId: null, name: "Mine" });
    const shared = await createFolder(w.drive, person(ADA), { parentId: null, name: "Team" });
    const f = await writeFile(w.drive, person(ADA), { name: "a.txt", bytes: text("a") });
    await expect(moveFile(w.drive, person(ADA), f.id, mine.id)).rejects.toMatchObject({ code: "invalid" });
    await moveFile(w.drive, person(ADA), f.id, shared.id);
    expect((await getFile(w.drive, person(ADA), f.id)).file.folderId).toBe(shared.id);
  });
});

describe("the same bytes, stored once", () => {
  it("keeps one object for identical uploads in a space, counts it once, and frees it only with the last file", async () => {
    const w = world();
    const a = await writeFile(w.drive, person(ADA), { name: "a.txt", bytes: text("the same words") });
    const b = await writeFile(w.drive, person(BOB), { name: "b.txt", bytes: text("the same words") });
    expect(b.sha256).toBe(a.sha256);
    expect(w.blobs.objects.size).toBe(1);
    expect(w.usageRow()).toMatchObject({ used_bytes: 14, reserved_bytes: 0 });
    expect(await body(await readContent(w.drive, person(BOB), b.id))).toBe("the same words");
    expect(w.raw.prepare("SELECT detail FROM audit_log WHERE target = ? AND action = 'file.deduplicated'").get(b.id)).toBeTruthy();
    // Purging the file that brought the bytes hands them to the one still reading them.
    await trash(w.drive, person(ADA), a.id);
    await purge(w.drive, person(ADA), a.id);
    expect(w.blobs.objects.size).toBe(1);
    expect(w.usageRow()).toMatchObject({ used_bytes: 14 });
    expect(await body(await readContent(w.drive, person(BOB), b.id))).toBe("the same words");
    await trash(w.drive, person(BOB), b.id);
    await purge(w.drive, person(BOB), b.id);
    expect(w.blobs.objects.size).toBe(0);
    expect(w.usageRow()).toMatchObject({ used_bytes: 0 });
  });

  /** Run `step` just before the first batch holding a statement that matches `sql`. */
  function before(w: ReturnType<typeof world>, sql: RegExp, step: (commit: () => Promise<unknown>) => Promise<unknown>): void {
    const db = w.drive.db;
    let fired = false;
    w.drive.db = {
      prepare: (q: string) => db.prepare(q),
      batch: async (stmts: D1PreparedStatement[]) => {
        if (fired || !stmts.some((s) => sql.test((s as unknown as { sql: string }).sql))) return db.batch(stmts);
        fired = true;
        let out: unknown;
        await step(async () => (out = await db.batch(stmts)));
        return out ?? db.batch(stmts);
      },
    } as unknown as D1Database;
  }
  const SHARE = /UPDATE file_version SET object_key=/;
  const PURGE = /DELETE FROM file WHERE id/;
  const counted = (w: ReturnType<typeof world>, id: string) => w.raw.prepare("SELECT v.counted, v.object_key FROM file f JOIN file_version v ON v.id = f.version_id WHERE f.id = ?").get(id) as { counted: number; object_key: string };

  it("keeps the new copy when the file it matched is purged before the version moves to its bytes", async () => {
    const w = world();
    const a = await writeFile(w.drive, person(ADA), { name: "a.txt", bytes: text("the same words") });
    const aKey = counted(w, a.id).object_key;
    before(w, SHARE, async () => {
      await trash(w.drive, person(ADA), a.id);
      await purge(w.drive, person(ADA), a.id);
    });
    const b = await writeFile(w.drive, person(BOB), { name: "b.txt", bytes: text("the same words") });
    expect(await body(await readContent(w.drive, person(BOB), b.id))).toBe("the same words");
    expect(w.blobs.objects.size).toBe(1);
    expect(w.blobs.objects.has(aKey)).toBe(false);
    expect(counted(w, b.id).counted).toBe(1);
    expect(w.usageRow()).toMatchObject({ used_bytes: 14 });
    await trash(w.drive, person(BOB), b.id);
    await purge(w.drive, person(BOB), b.id);
    expect(w.blobs.objects.size).toBe(0);
    expect(w.usageRow()).toMatchObject({ used_bytes: 0 });
  });

  it("keeps the object a purge was about to delete when a new version started reading it first", async () => {
    const w = world();
    const a = await writeFile(w.drive, person(ADA), { name: "a.txt", bytes: text("the same words") });
    const aKey = counted(w, a.id).object_key;
    // Publication and deduplication now commit together. A is purged
    // before the upload receives its answer or can delete the unused copy.
    let purging: Promise<unknown> = Promise.resolve();
    before(w, SHARE, async (commit) => {
      expect(w.raw.prepare("SELECT id FROM file WHERE id<>?").get(a.id)).toBeUndefined();
      await commit();
      expect(w.usageRow()).toMatchObject({used_bytes:14,reserved_bytes:0});
      expect(w.raw.prepare("SELECT peak_bytes FROM storage_day").get()).toMatchObject({peak_bytes:14});
      await trash(w.drive, person(ADA), a.id);
      purging = purge(w.drive, person(ADA), a.id);
      await purging;
    });
    const b = await writeFile(w.drive, person(BOB), { name: "b.txt", bytes: text("the same words") });
    await purging;
    expect(w.raw.prepare("SELECT id FROM file WHERE id = ?").get(a.id)).toBeUndefined();
    expect(await body(await readContent(w.drive, person(BOB), b.id))).toBe("the same words");
    expect(w.blobs.objects.size).toBe(1);
    expect(counted(w, b.id)).toEqual({ counted: 1, object_key: aKey });
    expect([...w.blobs.objects.keys()]).toEqual([aKey]);
    expect(w.usageRow()).toMatchObject({ used_bytes: 14 });
    await trash(w.drive, person(BOB), b.id);
    await purge(w.drive, person(BOB), b.id);
    expect(w.blobs.objects.size).toBe(0);
    expect(w.usageRow()).toMatchObject({ used_bytes: 0 });
  });

  it("reconciles two overlapping purges when the responsible counter moves between the two commits", async () => {
    const w = world();
    const a = await writeFile(w.drive, person(ADA), { name: "a.txt", bytes: text("the same words") });
    const aKey = counted(w, a.id).object_key;
    // Pause B's purge while A is still responsible for the object. A is
    // then purged, B inherits the counter, and B's purge must release it.
    let atPurge!: () => void;
    const purgeWaits = new Promise<void>((r) => (atPurge = r));
    let release!: () => void;
    const go = new Promise<void>((r) => (release = r));
    let purgingB: Promise<unknown> = Promise.resolve();
    before(w, SHARE, async (commit) => {
      await commit();
      const bId = (w.raw.prepare("SELECT id FROM file WHERE id <> ?").get(a.id) as { id: string }).id;
      await trash(w.drive, person(BOB), bId);
      before(w, PURGE, async () => {
        atPurge();
        await go;
      });
      purgingB = purge(w.drive, person(BOB), bId);
      await purgeWaits;
      expect(counted(w, bId)).toEqual({object_key:aKey,counted:0});
      await trash(w.drive, person(ADA), a.id);
      await purge(w.drive, person(ADA), a.id);
      expect(counted(w,bId)).toEqual({object_key:aKey,counted:1});
    });
    await writeFile(w.drive, person(BOB), { name: "b.txt", bytes: text("the same words") });
    release();
    await purgingB;
    expect(w.raw.prepare("SELECT count(*) AS n FROM file_version").get()).toMatchObject({ n: 0 });
    expect(w.usageRow()).toMatchObject({ used_bytes: 0 });
    expect(w.blobs.objects.size).toBe(0);
  });

  it("writes nothing when the version being restored was pruned a moment before", async () => {
    const w = world();
    const v1 = await writeFile(w.drive, person(ADA), { name: "a.txt", bytes: text("one") });
    await writeFile(w.drive, person(ADA), { name: "a.txt", bytes: text("two"), replaceFileId: v1.id });
    before(w, /JOIN file_version v ON v.id = \?/, async () => {
      w.raw.prepare("DELETE FROM file_version WHERE id = ?").run(v1.versionId);
    });
    await expect(restoreVersion(w.drive, person(ADA), v1.id, v1.versionId)).rejects.toMatchObject({ code: "not_found" });
    expect((await getFile(w.drive, person(ADA), v1.id)).file.version).toBe(2);
    expect(await body(await readContent(w.drive, person(ADA), v1.id))).toBe("two");
    expect(w.raw.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'file.version_restored'").get()).toMatchObject({ n: 0 });
  });

  it("matches multi-part files by their part digest, and a new version with unchanged bytes stores nothing", async () => {
    const w = world();
    const big = new Uint8Array(DRIVE_PART_BYTES + 5).fill(3);
    const a = await writeFile(w.drive, person(ADA), { name: "a.bin", bytes: big });
    const b = await writeFile(w.drive, person(ADA), { name: "b.bin", bytes: big });
    expect(w.blobs.objects.size).toBe(1);
    expect(w.usageRow()).toMatchObject({ used_bytes: big.length });
    const again = await writeFile(w.drive, person(ADA), { name: "a.bin", bytes: big, replaceFileId: a.id });
    expect(again.version).toBe(2);
    expect(w.blobs.objects.size).toBe(1);
    expect(w.usageRow()).toMatchObject({ used_bytes: big.length });
    // Renaming reads the current version's own object, wherever it lives.
    await renameFile(w.drive, person(ADA), b.id, "renamed.bin");
    expect((await getFile(w.drive, person(ADA), b.id)).file.name).toBe("renamed.bin");
  });

  it("never shares bytes across spaces or workspaces, nor with a trashed or blocked file", async () => {
    const w = world();
    const words = text("private words");
    await writeFile(w.drive, person(ADA), { name: "shared.txt", bytes: words });
    await writeFile(w.drive, person(ADA), { space: { kind: "private", userId: ADA }, name: "mine.txt", bytes: words });
    await writeFile(w.drive, person(ADA, "member", OTHER_ORG), { name: "elsewhere.txt", bytes: words });
    expect(w.blobs.objects.size).toBe(3);
    const t = await writeFile(w.drive, person(ADA), { name: "t.txt", bytes: text("gone soon") });
    await trash(w.drive, person(ADA), t.id);
    await writeFile(w.drive, person(ADA), { name: "t2.txt", bytes: text("gone soon") });
    expect(w.blobs.objects.size).toBe(5);
  });
});

describe("who reaches what", () => {
  it("keeps a private space private, even from admins, until its owner leaves the workspace", async () => {
    const w = world();
    const f = await writeFile(w.drive, person(BOB), { space: { kind: "private", userId: BOB }, name: "draft.txt", bytes: text("mine") });
    await expect(getFile(w.drive, person(ADA, "owner"), f.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(getFile(w.drive, agent(), f.id)).rejects.toMatchObject({ code: "not_found" });
    expect(await search(w.drive, person(ADA, "owner"), "draft")).toEqual([]);
    await expect(startUpload(w.drive, person(ADA, "owner"), { space: { kind: "private", userId: BOB }, name: "x", bytes: 1 })).rejects.toMatchObject({ code: "forbidden" });
    const left = { id: "evt_left0001", source: "adm://accounts", type: "com.admetos.accounts.member.removed", orgid: ORG, data: { org: ORG, memberId: "mem_bob00001", userId: BOB, role: "member", reason: "removed", by: ADA } };
    expect(await applyAccountsEvent(w.drive, left)).toBe(true);
    expect(await applyAccountsEvent(w.drive, left)).toBe(false); // once
    expect((await getFile(w.drive, person(ADA, "owner"), f.id)).file.id).toBe(f.id);
    await expect(getFile(w.drive, person(CAROL, "member"), f.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("shares with a person, an agent and a link, each only as far as granted, and unshares", async () => {
    const w = world();
    const f = await writeFile(w.drive, person(BOB), { space: { kind: "private", userId: BOB }, name: "brief.txt", bytes: text("brief") });
    const toAda = await share(w.drive, person(BOB), f.id, { grantee: { kind: "person", userId: ADA }, role: "viewer" });
    expect((await getFile(w.drive, person(ADA), f.id)).level).toBe(1);
    await expect(trash(w.drive, person(ADA), f.id)).rejects.toMatchObject({ code: "forbidden" });
    await share(w.drive, person(BOB), f.id, { grantee: { kind: "agent", agentId: AGENT.id }, role: "editor" });
    await trash(w.drive, agent(), f.id);
    await restore(w.drive, agent(), f.id);
    await expect(getFile(w.drive, agent(OTHER_AGENT.id), f.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(share(w.drive, person(BOB), f.id, { grantee: { kind: "link" }, role: "viewer" })).rejects.toMatchObject({ code: "invalid" });
    const link = await share(w.drive, person(BOB), f.id, { grantee: { kind: "link" }, role: "viewer", expiresAt: new Date(w.clock.t + 86_400_000).toISOString() });
    const token = link.linkUrl!.split("/l/")[1]!;
    expect(await body(await readLink(w.drive, token))).toBe("brief");
    w.clock.t += 2 * 86_400_000;
    await expect(readLink(w.drive, token)).rejects.toMatchObject({ code: "not_found" });
    await unshare(w.drive, person(BOB), toAda.shareId);
    await expect(getFile(w.drive, person(ADA), f.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("lets another workspace read only through a grant to it, named as consent, and only from a manager", async () => {
    const w = world();
    const f = await writeFile(w.drive, person(ADA, "admin"), { name: "spec.txt", bytes: text("spec") });
    await expect(share(w.drive, person(BOB, "member"), f.id, { grantee: { kind: "workspace", orgId: OTHER_ORG }, role: "viewer" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(share(w.drive, person(ADA, "admin"), f.id, { grantee: { kind: "workspace", orgId: OTHER_ORG }, role: "editor" })).rejects.toMatchObject({ code: "invalid" });
    const s = await share(w.drive, person(ADA, "admin"), f.id, { grantee: { kind: "workspace", orgId: OTHER_ORG }, role: "viewer" });
    await expect(getFile(w.drive, person(CAROL, "member", OTHER_ORG), f.id)).rejects.toMatchObject({ code: "not_found" });
    expect((await getFile(w.drive, person(CAROL, "member", OTHER_ORG, { consent: s.shareId }), f.id)).level).toBe(1);
    await expect(getFile(w.drive, agent(OTHER_AGENT.id, OTHER_ORG), f.id)).rejects.toMatchObject({ code: "not_found" });
    expect(await applyAccountsEvent(w.drive, { id: "evt_del00001", source: "adm://accounts", type: "com.admetos.accounts.organization.deleted", orgid: OTHER_ORG, data: { org: OTHER_ORG, by: CAROL } })).toBe(true);
    await expect(getFile(w.drive, person(CAROL, "member", OTHER_ORG, { consent: s.shareId }), f.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("keeps an app's attachments in the app's own space, which another app cannot see and owners can", async () => {
    const w = world();
    const f = await writeFile(w.drive, appP("operate"), { name: "image.png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) });
    expect(f.space).toEqual({ kind: "app", appId: "operate" });
    await expect(getFile(w.drive, appP("podium"), f.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(getFile(w.drive, person(BOB, "member"), f.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(getFile(w.drive, agent(), f.id)).rejects.toMatchObject({ code: "not_found" });
    expect((await getFile(w.drive, person(ADA, "owner"), f.id)).file.id).toBe(f.id);
    await expect(share(w.drive, appP("operate"), f.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" })).rejects.toMatchObject({ code: "forbidden" });
    const u = await signedUrl(w.drive, appP("operate"), f.id);
    const q = new URL(u.url);
    const [, , file, version] = q.pathname.split("/");
    const read = await readSigned(w.drive, file!, version!, Number(q.searchParams.get("exp")), q.searchParams.get("d")!, q.searchParams.get("sig")!);
    expect(read.bytes).toBe(8);
    await expect(readSigned(w.drive, file!, version!, Number(q.searchParams.get("exp")) + 60, "i", q.searchParams.get("sig")!)).rejects.toMatchObject({ code: "not_found" });
    w.clock.t += 6 * 60_000;
    await expect(readSigned(w.drive, file!, version!, Number(q.searchParams.get("exp")), "i", q.searchParams.get("sig")!)).rejects.toMatchObject({ code: "not_found" });
  });

  it("answers a token without drive:write with nothing it may change", async () => {
    const w = world();
    const f = await writeFile(w.drive, person(ADA), { name: "a.txt", bytes: text("a") });
    const reader = agent(AGENT.id, ORG, ["drive:read"]);
    expect((await getFile(w.drive, reader, f.id)).file.id).toBe(f.id);
    await expect(trash(w.drive, reader, f.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(startUpload(w.drive, reader, { name: "b", bytes: 1 })).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("a personal Drive", () => {
  it("exists on first touch with the personal quota and no setup", async () => {
    const w = world();
    const me = person(ADA, "owner", PERSONAL_ORG, { personal: true });
    expect(await listFolder(w.drive, me, {})).toEqual({ folder: null, writable: true, folders: [], files: [] });
    expect(await usage(w.drive, me)).toEqual({ bytes: 0, quota: DRIVE_DEFAULT_QUOTA.personal, freeBytes: DRIVE_FREE_BYTES, maxFileBytes: 5 * 1024 ** 3, writesHeld: false, reservedBytes: 0, microsPerGiBMonth: 20000, editLinks: false, editLinkCount: 0 });
    await writeFile(w.drive, me, { name: "hello.txt", bytes: text("hi") });
    expect(w.usageRow(PERSONAL_ORG)).toMatchObject({ personal: 1, used_bytes: 2 });
  });
});

describe("a deleted workspace", () => {
  it("refuses new bytes at once and its files are purged by the cron", async () => {
    const w = world();
    await writeFile(w.drive, person(ADA), { name: "a.txt", bytes: text("a") });
    await applyAccountsEvent(w.drive, { id: "evt_del00002", source: "adm://accounts", type: "com.admetos.accounts.organization.deleted", orgid: ORG, data: { org: ORG, by: ADA } });
    await expect(startUpload(w.drive, person(ADA), { name: "b", bytes: 1 })).rejects.toMatchObject({ code: "not_found" });
    expect((await sweep(w.drive)).purged).toBe(1);
    expect(w.blobs.objects.size).toBe(0);
    expect(w.outbox().at(-1)).toMatchObject({ type: "com.admetos.drive.file.deleted", data: { reason: "organization_deleted" } });
  });

  it("ignores an envelope whose data names another workspace", async () => {
    const w = world();
    expect(await applyAccountsEvent(w.drive, { id: "evt_bad00001", source: "adm://accounts", type: "com.admetos.accounts.organization.deleted", orgid: ORG, data: { org: OTHER_ORG, by: ADA } })).toBe(false);
  });
});

describe("the cron", () => {
  it("finishes an upload left completing by a crash, once", async () => {
    const w = world();
    const t = await startUpload(w.drive, person(ADA), { name: "c.txt", bytes: 3 });
    await putPart(w.drive, t.uploadId, t.token, 1, text("abc"));
    w.raw.prepare("UPDATE upload SET status = 'completing', completing_at = ? WHERE id = ?").run(w.clock.t, t.uploadId);
    expect((await sweep(w.drive)).finished).toBe(0);
    w.clock.t += 6 * 60_000;
    expect((await sweep(w.drive)).finished).toBe(1);
    expect((await sweep(w.drive)).finished).toBe(0);
    expect((await listFolder(w.drive, person(ADA), {})).files.map((f) => f.name)).toEqual(["c.txt"]);
  });
});

export type { Drive };
