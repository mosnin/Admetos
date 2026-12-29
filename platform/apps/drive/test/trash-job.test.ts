import { describe, it, expect, vi } from "vitest";
import type { TrashCommand, TrashReplies, TrashReview } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { createFolder, getFile, listFolder, restore, share, sweep, trash, writeFile, type Principal } from "../src/drive.js";
import type { Person } from "../src/guest.js";
import { ADA, BOB, CAROL, ORG, OTHER_ORG, person, text, world } from "./harness.js";
const owner = { ...person(ADA, "owner"), filesSession: "ada-session" } as Person;
const other = { ...person(BOB), filesSession: "bob-session" } as Person;
const forbidden = { code: "forbidden" },
  conflict = { code: "conflict" };
const privateArea = { kind: "private" as const, userId: ADA };
function setup() {
  const w = world(),
    d = w.drive;
  const call = <T extends TrashCommand>(a: T, p: Principal = owner) => command(d, p, a) as Promise<TrashReplies[T["op"]]>;
  const review = (space = "workspace", p: Principal = owner) => call({ op: "trashReview", space }, p);
  const confirm = (r: TrashReview, p: Principal = owner, items = r.files + r.folders) =>
    call({ op: "trashConfirm", space: r.space, id: r.id, permanent: true, items }, p);
  const status = (space = "workspace", p: Principal = owner) => call({ op: "trashProgress", space }, p);
  const next = (r: TrashReview, p: Principal = owner) => call({ op: "trashContinue", space: r.space, id: r.id }, p);
  const file = async (name: string, parent: string | null = null) => writeFile(d, owner, { folderId: parent, name, bytes: text(name) });
  const hold = (id: string) => {
    w.raw
      .prepare("INSERT INTO files_hold(id,org_id,reference,owner,created,until_ts,files) VALUES(?,?,?,?,?,?,1)")
      .run("hold" + id, ORG, id, ADA, w.clock.t, w.clock.t + 300000);
    w.raw
      .prepare(
        "INSERT INTO files_hold_item(hold_id,org_id,file_id,name,initial_version,added) SELECT ?,org_id,id,name,version_id,? FROM file WHERE id=?",
      )
      .run("hold" + id, w.clock.t, id);
  };
  return { ...w, d, call, review, confirm, status, next, file, hold };
}
describe("Empty Trash in one space", () => {
  it("counts folder contents and versions, excludes hidden scopes and preserves newer trash and shared bytes", async () => {
    const { d, file, review, confirm, status, usageRow, raw } = setup();
    const dir = await createFolder(d, owner, { name: "Photos", parentId: null });
    const a = await file("one", dir.id);
    await writeFile(d, owner, { name: a.name, replaceFileId: a.id, bytes: text("four") });
    const duplicate = await file("four");
    const privateDoc = await writeFile(d, owner, { name: "Private", space: privateArea, bytes: text("kept") });
    const fresh = await file("fresh");
    await trash(d, owner, dir.id);
    await trash(d, owner, privateDoc.id);
    const r = await review();
    expect(r).toMatchObject({ roots: 1, files: 1, folders: 1, versions: 2, bytes: 7, space: "workspace", skipped: 0 });
    expect(await review("private")).toMatchObject({ roots: 1, files: 1, versions: 1 });
    expect(await review("private", other)).toMatchObject({ roots: 0, files: 0 });
    await trash(d, owner, fresh.id);
    const receipt = await confirm(r);
    expect(receipt.remaining).toBe(0);
    await expect(confirm(r)).rejects.toMatchObject(conflict);
    expect(await status()).toEqual([receipt]);
    expect(await status("workspace", other)).toEqual([]);
    expect((await listFolder(d, owner, { trashed: true })).files.map((f) => f.id)).toEqual([fresh.id]);
    expect((await listFolder(d, owner, { trashed: true, space: privateArea })).files.map((f) => f.id)).toEqual([privateDoc.id]);
    expect((await getFile(d, owner, duplicate.id)).file.name).toBe("four");
    expect(usageRow()?.used_bytes).toBe(13);
    expect(raw.prepare("SELECT count(*) n FROM files_trash_pick WHERE job=?").get(r.id)?.n).toBe(0);
    expect(raw.prepare("SELECT session_key FROM files_trash_job WHERE id=?").get(r.id)?.session_key).toBeNull();
  });
  it("rejects wrong counts, missing sessions, other users, stale spaces, expired and superseded receipts", async () => {
    const { d, file, review, confirm, clock, raw } = setup();
    const f = await file("Keep");
    await trash(d, owner, f.id);
    const old = await review();
    const r = await review();
    await expect(confirm(old)).rejects.toMatchObject(conflict);
    await expect(confirm(r, person(ADA))).rejects.toMatchObject(forbidden);
    await expect(confirm(r, { ...owner, filesSession: "another" })).rejects.toMatchObject(conflict);
    await expect(confirm(r, other)).rejects.toMatchObject(conflict);
    await expect(confirm(r, { ...owner, orgId: OTHER_ORG })).rejects.toMatchObject(conflict);
    await expect(confirm(r, owner, 2)).rejects.toMatchObject(conflict);
    await expect(confirm({ ...r, space: "private" })).rejects.toMatchObject(conflict);
    await expect(review("apps", other)).rejects.toMatchObject(forbidden);
    await expect(review("workspace", { ...owner, scopes: [] })).rejects.toMatchObject(forbidden);
    clock.t = Date.parse(r.expiresAt);
    await expect(confirm(r)).rejects.toMatchObject(conflict);
    await sweep(d);
    expect(raw.prepare("SELECT * FROM files_trash_job").all()).toEqual([]);
    expect(raw.prepare("SELECT * FROM files_trash_pick").all()).toEqual([]);
    await restore(d, owner, f.id);
  });
  it("restoring and re-trashing in one tick invalidates the exact set, leaving every other entry untouched", async () => {
    const { d, file, review, confirm, raw } = setup();
    const a = await file("Alpha"),
      b = await file("Beta");
    for (const f of [a, b]) await trash(d, owner, f.id);
    const r = await review();
    await restore(d, owner, a.id);
    await trash(d, owner, a.id);
    await expect(confirm(r)).rejects.toMatchObject(conflict);
    expect(raw.prepare("SELECT * FROM file_deletion").all()).toEqual([]);
    expect((await listFolder(d, owner, { trashed: true })).files.length).toBe(2);
  });
  it("excludes entire held trees and atomically aborts if a hold arrives during review", async () => {
    const { d, file, review, confirm, hold, raw } = setup();
    const dir = await createFolder(d, owner, { name: "Bids", parentId: null });
    const a = await file("Protected", dir.id);
    await file("Other", dir.id);
    const b = await file("Later");
    await trash(d, owner, dir.id);
    await trash(d, owner, b.id);
    hold(a.id);
    const r = await review();
    expect(r).toMatchObject({ roots: 1, files: 1, folders: 0, skipped: 1 });
    hold(b.id);
    await expect(confirm(r)).rejects.toMatchObject({ code: "preserved" });
    expect(raw.prepare("SELECT * FROM file_deletion").all()).toEqual([]);
    expect(await review()).toMatchObject({ roots: 0, files: 0, skipped: 2 });
  });
  it("uses the current team role during the atomic confirmation, even with a direct grant", async () => {
    const { d, raw, review, confirm } = setup();
    const teamId = "tem_0123456789abcdefghijklmnop";
    const space = "team:" + teamId;
    raw.prepare("INSERT INTO team(org_id,team_id) VALUES(?,?)").run(ORG, teamId);
    raw.prepare("INSERT INTO team_member(org_id,team_id,user_id,library_role) VALUES(?,?,?,'curator')").run(ORG, teamId, BOB);
    const doc = await writeFile(d, owner, { name: "Memo", space: { kind: "team", teamId }, bytes: text("m") });
    await share(d, owner, doc.id, { grantee: { kind: "person", userId: BOB }, role: "editor" });
    await trash(d, owner, doc.id);
    const r = await review(space, other);
    expect(r.roots).toBe(1);
    raw.prepare("UPDATE team_member SET library_role='organizer' WHERE user_id=?").run(BOB);
    await expect(confirm(r, other)).rejects.toMatchObject(conflict);
    expect((await review(space)).roots).toBe(1);
    await expect(review(space, { ...other, userId: CAROL })).rejects.toMatchObject(conflict);
  });
  it("takes all pages, reopens a queue after interruption, and honors the confirmed work across expiry", async () => {
    const { d, raw, review, status, clock, confirm, next, audit } = setup();
    const insert = raw.prepare(
      "INSERT INTO folder(id,org_id,space_kind,space_ref,name,created_by_type,created_by,created_at,trashed_at) VALUES(?,?,'workspace','','Old','user',?,?,?)",
    );
    for (let i = 0; i < 275; i++) insert.run("fld_" + String(i).padStart(24, "0"), ORG, ADA, clock.t, clock.t);
    const r = await review();
    expect(r.roots).toBe(275);
    const queued = await confirm(r);
    expect(queued.remaining).toBe(83);
    expect(await next(r)).toEqual(queued);
    await expect(next(r, other)).rejects.toMatchObject(conflict);
    expect((await listFolder(d, owner, { trashed: true })).folders).toEqual([]);
    clock.t += 25 * 3600000;
    expect(await status()).toEqual([queued]);
    await sweep(d);
    expect((await status()).length).toBe(0);
    expect(audit().filter((a) => a.action === "folder.deleted" && a.actor_id === ADA)).toHaveLength(275);
    expect(audit().filter((a) => a.action === "trash.confirmed")).toHaveLength(1);
    await sweep(d);
    expect(raw.prepare("SELECT count(*) n FROM files_trash_job").get()?.n).toBe(0);
  });
  it("uses the Worker's background lifetime to progress after the tab closes", async () => {
    const { d, raw, file, review, confirm, status, usageRow } = setup();
    const dir = await createFolder(d, owner, { name: "Review", parentId: null });
    for (let i = 0; i < 16; i++) await file("Record " + i, dir.id);
    await trash(d, owner, dir.id);
    const deferred: Promise<unknown>[] = [];
    d.defer = (work) => {
      deferred.push(work);
    };
    const receipt = await confirm(await review());
    expect(receipt.remaining).toBe(5);
    expect(deferred).toHaveLength(1);
    await Promise.all(deferred);
    expect(await status()).toEqual([{ ...receipt, remaining: 0 }]);
    expect(usageRow()?.used_bytes).toBe(0);
    expect(raw.prepare("SELECT * FROM file_deletion").all()).toEqual([]);
  });
  it("keeps physical cleanup retryable after a lost object-storage response", async () => {
    const { d, file, review, confirm, blobs, raw, usageRow } = setup();
    const a = await file("old");
    await trash(d, owner, a.id);
    vi.spyOn(blobs, "delete").mockRejectedValueOnce(new Error("Temporary"));
    const done = await confirm(await review());
    expect(done.remaining).toBe(0);
    expect(raw.prepare("SELECT * FROM file_cleanup WHERE kind='object'").all()).toHaveLength(1);
    expect(usageRow()?.used_bytes).toBe(0);
    await sweep(d);
    expect(blobs.objects.size).toBe(0);
  });
});
