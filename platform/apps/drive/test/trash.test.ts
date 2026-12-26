import { describe, expect, it, vi } from "vitest";
import { ADA, BOB, ORG, world, text, person } from "./harness.js";
import { createFolder, deleteTrash, getFile, listFolder, restore, sweep, trash, writeFile } from "../src/drive.js";

describe("Files trash", () => {
  it("permanently removes a folder with its descendants, preserves separate trash, and counts shared bytes once", async () => {
    const { drive, clock, usageRow, audit, raw } = world();
    const who = person(ADA);
    const root = await createFolder(drive, who, { name: "Root", parentId: null });
    const sub = await createFolder(drive, who, { name: "Child", parentId: root.id });
    const file = await writeFile(drive, who, { name: "One", bytes: text("content"), folderId: sub.id });
    const own = await writeFile(drive, who, { name: "Kept", bytes: text("content"), folderId: sub.id });
    const ownFolder = await createFolder(drive, who, { name: "Old", parentId: root.id });
    await trash(drive, who, own.id);
    await trash(drive, who, ownFolder.id);
    clock.t += 1000;
    await trash(drive, who, root.id);
    const stamp = new Date(clock.t).toISOString();
    await expect(deleteTrash(drive, who, [{ id: root.id, trashedAt: new Date(clock.t - 1000).toISOString() }])).rejects.toMatchObject({
      code: "conflict",
    });
    expect(await deleteTrash(drive, who, [{ id: root.id, trashedAt: stamp }])).toEqual({ items: 3, pending: false });
    expect(usageRow()?.used_bytes).toBe(7);
    expect(audit().filter((e) => e.action === "folder.deleted")).toHaveLength(2);
    expect(audit().find((e) => e.action === "file.deleted")).toMatchObject({ actor_id: ADA, target: file.id });
    const left = await listFolder(drive, who, { trashed: true });
    expect(left.folders.map((d) => d.id)).toEqual([ownFolder.id]);
    expect(left.files.map((d) => d.id)).toEqual([own.id]);
    await restore(drive, who, own.id);
    await restore(drive, who, ownFolder.id);
    expect((await getFile(drive, who, own.id)).file.folderId).toBeNull();
    expect(raw.prepare("SELECT * FROM file_cleanup").all()).toEqual([]);
    expect(raw.prepare("SELECT * FROM file_deletion").all()).toEqual([]);
  });

  it("rejects stale, unauthorized, live or repeated targets before touching any item", async () => {
    const { drive, clock } = world();
    const who = person(ADA);
    const a = await writeFile(drive, who, { name: "Private", space: { kind: "private", userId: ADA }, bytes: text("a") });
    const b = await writeFile(drive, who, { name: "Live", bytes: text("b") });
    await trash(drive, who, a.id);
    const target = { id: a.id, trashedAt: new Date(clock.t).toISOString() };
    await expect(deleteTrash(drive, person(BOB), [target])).rejects.toMatchObject({ code: "not_found" });
    await expect(deleteTrash(drive, who, [target, target])).rejects.toMatchObject({ code: "invalid" });
    await expect(deleteTrash(drive, who, [target, { ...target, id: b.id }])).rejects.toMatchObject({ code: "conflict" });
    await restore(drive, who, a.id);
    expect((await getFile(drive, who, a.id)).file.name).toBe("Private");
  });

  it("hides committed deletions immediately and finishes a large tree on the next sweep", async () => {
    const { drive, clock, usageRow, raw, service } = world();
    const who = person(ADA);
    const dir = await createFolder(drive, who, { name: "Group", parentId: null });
    for (let n = 0; n < 16; n++) await writeFile(drive, who, { name: "Report", folderId: dir.id, bytes: text(String(n)) });
    await trash(drive, who, dir.id);
    const selected = [{ id: dir.id, trashedAt: new Date(clock.t).toISOString() }];
    expect(await deleteTrash(drive, who, selected)).toEqual({ items: 17, pending: true });
    expect((await listFolder(drive, who, { trashed: true })).folders).toEqual([]);
    await expect(restore(drive, who, dir.id)).rejects.toMatchObject({ code: "not_found" });
    expect(() => raw.prepare("UPDATE file SET trashed_at=NULL WHERE folder_id=?").run(dir.id)).toThrow("deletion_final");
    expect(await service.deleteTrash({ userId: ADA, orgId: ORG, role: "owner", personal: false }, selected)).toMatchObject({
      ok: false,
      code: "not_found",
    });
    await sweep(drive);
    expect(usageRow()?.used_bytes).toBe(0);
    expect(raw.prepare("SELECT * FROM file_deletion").all()).toEqual([]);
  });

  it("records orphaned object cleanup when a duplicate upload is committed even if R2 deletion fails", async () => {
    const { drive, blobs, usageRow, raw } = world();
    const who = person(ADA);
    const first = await writeFile(drive, who, { name: "Original", bytes: text("abc") });
    vi.spyOn(blobs, "delete").mockRejectedValueOnce(new Error("temporary failure"));
    const second = await writeFile(drive, who, { name: "Duplicate", bytes: text("abc") });
    expect(usageRow()?.used_bytes).toBe(3);
    expect(raw.prepare("SELECT * FROM file_cleanup WHERE kind = 'object'").all()).toHaveLength(1);
    expect(blobs.objects.size).toBe(2);
    await sweep(drive);
    expect(blobs.objects.size).toBe(1);
    expect(raw.prepare("SELECT * FROM file_cleanup").all()).toHaveLength(0);
    for (const f of [first, second]) expect((await getFile(drive, who, f.id)).file.name).toBe(f.name);
  });

  it("retries storage and search cleanup after the database has committed", async () => {
    const { drive, clock, blobs, raw } = world();
    const who = person(ADA);
    const f = await writeFile(drive, who, { name: "Temporary", bytes: text("abc") });
    await trash(drive, who, f.id);
    vi.spyOn(blobs, "delete").mockRejectedValueOnce(new Error("temporary failure"));
    expect(await deleteTrash(drive, who, [{ id: f.id, trashedAt: new Date(clock.t).toISOString() }])).toEqual({ items: 1, pending: true });
    await expect(restore(drive, who, f.id)).rejects.toMatchObject({ code: "not_found" });
    expect(raw.prepare("SELECT * FROM file_cleanup").all()).toHaveLength(2);
    await sweep(drive);
    expect(blobs.objects.size).toBe(0);
    expect(raw.prepare("SELECT * FROM file_cleanup").all()).toEqual([]);
  });
});
