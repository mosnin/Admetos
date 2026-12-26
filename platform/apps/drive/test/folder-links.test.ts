import { describe, expect, it } from "vitest";
import { applyAccountsEvent, createFolder, moveFile, moveFolder, requestFiles, restore, share, trash, unshare, writeFile } from "../src/drive.js";
import { ADA, BOB, ORG, person, text, world } from "./harness.js";
import type { DriveResult } from "@admetos/contracts";

function value<T>(r: DriveResult<T>): T {
  if (!r.ok) throw new Error(r.code + ": " + r.message);
  return r.value;
}
async function fixture() {
  const w = world(),
    { drive } = w;
  const owner = person(ADA);
  const make = (name: string, parentId: string | null = null) => createFolder(drive, owner, { name, parentId });
  const outside = await make("Internal");
  const folder = await make("Photos", outside.id);
  const sub = await make("January", folder.id);
  const create = (target = folder.id, by = owner) =>
    share(drive, by, target, { grantee: { kind: "link" }, role: "viewer", expiresAt: new Date(drive.now() + 86400000).toISOString() });
  const grant = await create();
  const at = { token: grant.linkUrl!.slice(3), address: "192.0.2.18" };
  const file = await writeFile(drive, owner, { name: "story.md", folderId: sub.id, bytes: text("January story") });
  return { ...w, at, owner, outside, folder, sub, create, grant, make, file };
}
const absent = { ok: false, code: "not_found" };

describe("folder view links", () => {
  it("returns a minimal subtree, current bytes and ranges, with no visibility above its root", async () => {
    const { service, at, raw, folder, sub, file, outside } = await fixture();
    expect(at.token).toMatch(/^dfv_[A-Za-z0-9]{40}$/);
    expect(JSON.stringify(raw.prepare("SELECT * FROM share").all())).not.toContain(at.token);
    const root = value(await service.folderLink(at));
    expect(root.path).toEqual([{ id: folder.id, name: "Photos" }]);
    expect(root.items).toEqual([{ kind: "folder", id: sub.id, name: "January" }]);
    const leaf = value(await service.folderLink(at, sub.id));
    expect(leaf.path).toEqual([...root.path, { id: sub.id, name: "January" }]);
    expect(leaf.items).toEqual([
      { id: file.id, kind: "file", name: file.name, versionId: file.versionId, bytes: file.bytes, mediaType: file.mediaType },
    ]);
    expect(await service.folderLink(at, outside.id)).toMatchObject(absent);
    expect(await service.folderLink(at, folder.id, "invalid")).toMatchObject(absent);
    const part = value(await service.folderLinkContent(at, file.id, { versionId: file.versionId, range: "bytes=0-6" }));
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 0-6/13");
    expect(await part.text()).toBe("January");
    expect(value(await service.folderLinkContent(at, file.id, { versionId: file.versionId, range: "bytes=999-" })).status).toBe(416);
    expect(await service.folderLinkContent(at, file.id, {})).toMatchObject(absent);
  });
  it("rechecks nested moves, replacements, detached files, hidden files and revocations", async () => {
    const { drive, service, owner, at, file, sub, folder, outside, grant, raw } = await fixture();
    const get = (versionId = file.versionId) => service.folderLinkContent(at, file.id, { versionId });
    await moveFolder(drive, owner, sub.id, outside.id);
    expect(await get()).toMatchObject(absent);
    expect(await service.folderLink(at, sub.id)).toMatchObject(absent);
    await moveFolder(drive, owner, sub.id, folder.id);
    await moveFile(drive, owner, file.id, null);
    expect(await get()).toMatchObject(absent);
    await moveFile(drive, owner, file.id, folder.id);
    const updated = await writeFile(drive, owner, { name: file.name, replaceFileId: file.id, bytes: text("updated story") });
    expect(await get()).toMatchObject(absent);
    expect(await value(await get(updated.versionId)).text()).toBe("updated story");
    raw.prepare("UPDATE file SET scan='blocked' WHERE id=?").run(file.id);
    expect(value(await service.folderLink(at)).items).toHaveLength(1);
    expect(await get(updated.versionId)).toMatchObject(absent);
    raw.prepare("UPDATE file SET scan='clean' WHERE id=?").run(file.id);
    await trash(drive, owner, file.id);
    expect(await get(updated.versionId)).toMatchObject(absent);
    await restore(drive, owner, file.id);
    await unshare(drive, owner, grant.shareId);
    expect(await get(updated.versionId)).toMatchObject(absent);
    expect(await service.folderLink(at)).toMatchObject(absent);
  });
  it("separates view and upload privileges and ends a view permanently on ancestor trash", async () => {
    const { drive, owner, at, service, folder, outside, raw, grant } = await fixture();
    const req = await requestFiles(drive, owner, folder.id, {});
    expect(await service.fileRequest(at)).toMatchObject(absent);
    expect(await service.startRequestUpload(at, { name: "x", bytes: 1 })).toMatchObject(absent);
    expect(await service.folderLink({ ...at, token: req.token })).toMatchObject(absent);
    await trash(drive, owner, outside.id);
    await restore(drive, owner, outside.id);
    expect(await service.folderLink(at)).toMatchObject(absent);
    expect(raw.prepare("SELECT detail FROM audit_log WHERE action='folder.unshared' AND target=?").get(folder.id)?.detail).toBe(
      JSON.stringify({ share: grant.shareId, reason: "trashed" }),
    );
  });
  it("expires and ends access on membership removal", async () => {
    const { drive, at, service, folder, clock, create } = await fixture();
    const bob = await create(folder.id, person(BOB));
    const other = { ...at, token: bob.linkUrl!.slice(3) };
    expect((await service.folderLink(other)).ok).toBe(true);
    await applyAccountsEvent(drive, {
      id: "evt_left0002",
      source: "adm://accounts",
      type: "com.admetos.accounts.member.removed",
      orgid: ORG,
      data: { org: ORG, memberId: "mem_bob00001", userId: BOB, role: "member", reason: "removed", by: ADA },
    });
    expect(await service.folderLink(other)).toMatchObject(absent);
    expect((await service.folderLink(at)).ok).toBe(true);
    clock.t += 86400000;
    expect(await service.folderLink(at)).toMatchObject(absent);
  });
  it("paginates large collections without mixing in other folders", async () => {
    const { service, at, folder, make } = await fixture();
    for (let i = 0; i < 104; i++) await make("Collection " + String(i).padStart(3, "0"), folder.id);
    const first = value(await service.folderLink(at));
    expect(first.items).toHaveLength(100);
    const second = value(await service.folderLink(at, undefined, first.cursor));
    expect(second.cursor).toBeUndefined();
    expect(new Set([...first.items, ...second.items].map((r) => r.id)).size).toBe(105);
  });
});
