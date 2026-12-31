import { describe, expect, it, vi } from "vitest";
import { DRIVE_PART_BYTES, DRIVE_TRASH_DAYS } from "@admetos/contracts";
import {
  abortUpload,
  completeUpload,
  createFolder,
  putPart,
  readContent,
  restore,
  startUpload,
  sweep,
  trash,
  uploadStatus,
  writeFile,
} from "../src/drive.js";
import { ADA, person, text, world, type World } from "./harness.js";

const owner = person(ADA, "owner");
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function beforeCommit(w: World, match: RegExp, step: () => Promise<void>) {
  const db = w.drive.db;
  let fired = false;
  w.drive.db = {
    prepare: (q: string) => db.prepare(q),
    batch: async (stmts: D1PreparedStatement[]) => {
      if (!fired && stmts.some((s) => match.test((s as unknown as { sql: string }).sql))) {
        fired = true;
        await step();
      }
      return db.batch(stmts);
    },
  } as unknown as D1Database;
}

describe("Files transfer consistency", () => {
  it("records the committed version in the outbox when another replacement wins just before publication", async () => {
    const w = world(),
      d = w.drive;
    const base = await writeFile(d, owner, { name: "plan.txt", bytes: text("first") });
    const replace = (value: string) => writeFile(d, owner, { name: base.name, bytes: text(value), replaceFileId: base.id });
    beforeCommit(w, /INSERT INTO file_upload_guard/, async () => {
      await replace("second");
    });
    const last = await replace("third");
    expect(last.version).toBe(3);
    const saved = w.raw.prepare("SELECT id AS versionId,version FROM file_version ORDER BY version").all();
    expect(w.outbox().map(({ data: { version, versionId } }) => ({ versionId, version }))).toEqual(saved);
  });

  it("returns the committed upload even when the next replacement lands before indexing finishes", async () => {
    const w = world(),
      d = w.drive;
    const base = await writeFile(d, owner, { name: "plan.txt", bytes: text("first") });
    const replace = (value: string) => writeFile(d, owner, { name: base.name, bytes: text(value), replaceFileId: base.id });
    const put = d.text.put.bind(d.text);
    vi.spyOn(d.text, "put").mockImplementationOnce(async (...args) => {
      await replace("third");
      await put(...args);
    });
    const second = await replace("second");
    expect(second.version).toBe(2);
    expect(second.versionId).toBe(w.outbox()[1]!.data.versionId);
    expect(second.excerpt).toBe("second");
    expect(await new Response((await readContent(d, owner, base.id)).object.body).text()).toBe("third");
  });

  it("does not acknowledge or complete a part while a replacement write is in flight", async () => {
    const { drive, blobs } = world();
    const t = await startUpload(drive, owner, { name: "copy.txt", bytes: 3 });
    await putPart(drive, t.uploadId, t.token, 1, text("old"));
    const pending = deferred(),
      writes = deferred();
    const put = blobs.put.bind(blobs);
    vi.spyOn(blobs, "put").mockImplementationOnce(async (...args) => {
      pending.resolve();
      await writes.promise;
      return put(...args);
    });
    const updating = putPart(drive, t.uploadId, t.token, 1, text("new"));
    await pending.promise;
    try {
      expect((await uploadStatus(drive, t.uploadId, t.token)).received).toEqual([]);
      await expect(completeUpload(drive, t.uploadId, t.token)).rejects.toMatchObject({ code: "invalid" });
      await expect(putPart(drive, t.uploadId, t.token, 1, text("dup"))).rejects.toMatchObject({ code: "conflict" });
    } finally {
      writes.resolve();
      await updating;
    }
    const file = await completeUpload(drive, t.uploadId, t.token);
    expect(await new Response((await readContent(drive, owner, file.id)).object.body).text()).toBe("new");
  });

  it("releases a reservation once, including when R2 finishes a write after cancellation", async () => {
    const { drive, blobs, usageRow, raw } = world();
    const t = await startUpload(drive, owner, { name: "out.txt", bytes: 3 });
    const other = await startUpload(drive, owner, { name: "kept.txt", bytes: 6 });
    const put = blobs.put.bind(blobs);
    vi.spyOn(blobs, "put").mockImplementationOnce(async (...args) => {
      await Promise.all([abortUpload(drive, t.uploadId, t.token), abortUpload(drive, t.uploadId, t.token)]);
      return put(...args);
    });
    await expect(putPart(drive, t.uploadId, t.token, 1, text("abc"))).rejects.toMatchObject({ code: "upload_closed" });
    expect(usageRow()?.reserved_bytes).toBe(6);
    expect(blobs.objects.size).toBe(0);
    expect(raw.prepare("SELECT * FROM upload_part").all()).toEqual([]);
    await abortUpload(drive, other.uploadId, other.token);
    expect(usageRow()?.reserved_bytes).toBe(0);
  });

  it("keeps a durable cleanup request if R2 cannot delete an abandoned upload", async () => {
    const { drive, blobs, usageRow, raw } = world();
    const t = await startUpload(drive, owner, { name: "test.txt", bytes: 3 });
    await putPart(drive, t.uploadId, t.token, 1, text("abc"));
    vi.spyOn(blobs, "delete").mockRejectedValueOnce(new Error("R2 interrupted"));
    await abortUpload(drive, t.uploadId, t.token);
    expect(usageRow()?.reserved_bytes).toBe(0);
    expect(raw.prepare("SELECT kind FROM file_cleanup").all()).toEqual([{ kind: "object" }]);
    await sweep(drive);
    expect(blobs.objects.size).toBe(0);
    expect(raw.prepare("SELECT kind FROM file_cleanup").all()).toEqual([]);
    const multi = await startUpload(drive, owner, { name: "movie", bytes: DRIVE_PART_BYTES + 1 });
    const abort = vi.spyOn(blobs, "abortMultipart").mockRejectedValueOnce(new Error("R2 interrupted"));
    await abortUpload(drive, multi.uploadId, multi.token);
    expect(usageRow()?.reserved_bytes).toBe(0);
    await sweep(drive);
    await sweep(drive);
    expect(abort).toHaveBeenCalledTimes(2);
  });

  it.each(["folder", "file"] as const)("refuses to finish if the destination %s goes to trash during the scan", async (kind) => {
    const w = world();
    const target =
      kind === "folder"
        ? await createFolder(w.drive, owner, { name: "Destination", parentId: null })
        : await writeFile(w.drive, owner, { name: "Prior.txt", bytes: text("base") });
    const t = await startUpload(w.drive, owner, {
      name: "Added.txt",
      bytes: 3,
      ...(kind === "folder" ? { folderId: target.id } : { replaceFileId: target.id }),
    });
    await putPart(w.drive, t.uploadId, t.token, 1, text("abc"));
    beforeCommit(w, /INSERT INTO file_version/, () => trash(w.drive, owner, target.id));
    await expect(completeUpload(w.drive, t.uploadId, t.token)).rejects.toMatchObject({ code: "conflict" });
    expect(w.usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: kind === "file" ? 4 : 0 });
    expect(w.blobs.objects.size).toBe(kind === "file" ? 1 : 0);
    await restore(w.drive, owner, target.id);
    if (kind === "file") expect(await new Response((await readContent(w.drive, owner, target.id)).object.body).text()).toBe("base");
  });

  it("gives a restored and subsequently trashed file a fresh retention period even during expiry", async () => {
    const w = world();
    const f = await writeFile(w.drive, owner, { name: "Keep", bytes: text("wait") });
    await trash(w.drive, owner, f.id);
    const window = DRIVE_TRASH_DAYS * 86_400_000;
    w.clock.t += window + 10;
    beforeCommit(w, /DELETE FROM file WHERE id/, async () => {
      await restore(w.drive, owner, f.id);
      await trash(w.drive, owner, f.id);
    });
    expect((await sweep(w.drive)).purged).toBe(0);
    expect(w.usageRow()?.used_bytes).toBe(4);
    expect(w.audit().filter((a) => a.action === "file.deleted")).toHaveLength(0);
    w.clock.t += window + 10;
    expect((await sweep(w.drive)).purged).toBe(1);
    expect(w.usageRow()?.used_bytes).toBe(0);
    expect(w.audit().filter((a) => a.action === "file.deleted")).toHaveLength(1);
  });
});
