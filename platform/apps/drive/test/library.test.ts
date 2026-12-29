import { describe, expect, it } from "vitest";
import type { DriveCaller, DriveResult, FilesFilters } from "@admetos/contracts";
import {
  completeUpload,
  createFolder,
  getFile,
  listFolder,
  moveFolder,
  putPart,
  restore,
  share,
  startUpload,
  trash,
  unshare,
  writeFile,
} from "../src/drive.js";
import { ADA, BOB, CAROL, ORG, OTHER_ORG, appP, person, text, world } from "./harness.js";

const ada: DriveCaller = { orgId: ORG, role: "owner", userId: ADA, personal: false };
const bob: DriveCaller = { ...ada, role: "member", userId: BOB };
const mine = { kind: "private" as const, userId: ADA };
function value<T>(r: DriveResult<T>): T {
  if (!r.ok) throw new Error(r.code + ": " + r.message);
  return r.value;
}

describe("Files library", () => {
  it("keeps folder colors independent of stars and remembers layout per person and workspace", async () => {
    const { service, drive, audit } = world();
    const file = await writeFile(drive, person(ADA), { name: "Colors", bytes: text("hello") });
    const folder = await createFolder(drive, person(ADA), { name: "Design", parentId: null });
    const before = audit();
    const preferences = async (c: DriveCaller) => value(await service.list(c, { space: { kind: "workspace" } })).preferences?.[folder.id];
    value(await service.preference(ada, folder.id, { color: "teal" }));
    value(await service.preference(ada, folder.id, "star"));
    expect(await preferences(ada)).toEqual({ color: "teal", starred: true });
    expect(value(await service.library(ada, { view: "starred" })).preferences?.[folder.id]?.color).toBe("teal");
    value(await service.preference(ada, folder.id, "unstar"));
    expect(await preferences(ada)).toEqual({ color: "teal" });
    expect(await preferences(bob)).toBeUndefined();
    expect(await service.preference(ada, file.id, { color: "teal" })).toMatchObject({ ok: false, code: "invalid" });
    value(await service.preference(ada, folder.id, { color: null }));
    expect(await preferences(ada)).toBeUndefined();
    const display = { layout: "grid", sort: "size", ascending: false } as const;
    const defaults = { layout: "list", sort: "name", ascending: true };
    expect(value(await service.display(ada))).toEqual(defaults);
    expect(value(await service.display(ada, display))).toEqual(display);
    expect(value(await service.display(ada))).toEqual(display);
    expect(value(await service.display({ ...ada, orgId: OTHER_ORG }))).toEqual(defaults);
    expect(value(await service.display(bob))).toEqual(defaults);
    expect(audit()).toEqual(before);
  });

  it("keeps history and stars per workspace and person, with no extra activity", async () => {
    const { service, drive, clock, audit, raw } = world();
    const a = await writeFile(drive, person(ADA), { name: "Proposal", bytes: text("hello") });
    const b = await createFolder(drive, person(ADA), { name: "Reports", parentId: null });
    const before = audit();
    value(await service.preference(ada, a.id, "star"));
    value(await service.preference(ada, a.id, "open"));
    clock.t++;
    value(await service.preference(ada, b.id, "open"));
    expect(value(await service.list(ada, { space: { kind: "workspace" } })).preferences?.[a.id]?.starred).toBe(true);
    expect(value(await service.library(ada, { view: "recent" })).order).toEqual([b.id, a.id]);
    expect(value(await service.library(ada, { view: "starred" })).order).toEqual([a.id]);
    expect(value(await service.library(bob, { view: "recent" })).order).toEqual([]);
    expect(value(await service.library({ ...ada, orgId: OTHER_ORG }, { view: "starred" })).order).toEqual([]);
    value(await service.preference(ada, a.id, "forget"));
    expect(value(await service.library(ada, { view: "recent" })).order).toEqual([b.id]);
    expect(value(await service.library(ada, { view: "starred" })).order).toEqual([a.id]);
    expect(audit()).toEqual(before);
    value(await service.trash(ada, a.id));
    expect(value(await service.library(ada, { view: "starred" })).order).toEqual([]);
    value(await service.restore(ada, a.id));
    expect(value(await service.library(ada, { view: "starred" })).order).toEqual([a.id]);
    expect(await service.purge(ada, a.id)).toMatchObject({ ok: false, code: "conflict" });
    value(await service.trash(ada, a.id));
    value(await service.purge(ada, a.id));
    expect(raw.prepare("SELECT count(*) n FROM file_preference WHERE target_id = ?").get(a.id)).toEqual({ n: 0 });
  });

  it("finds saved messages as documents within the reader's library", async () => {
    const { drive, service } = world();
    const saved = await writeFile(drive, person(ADA), { name: "Enquiry.EML", space: mine, bytes: text("Subject: Enquiry\r\n\r\nHello") });
    const find = (c: typeof ada) => service.library(c, { view: "search", filters: { type: "document", extension: "eml" } });
    expect(value(await find(ada)).order).toEqual([saved.id]);
    expect(value(await find(bob)).order).toEqual([]);
  });

  it("applies advanced search to all matching files with inherited access, dates and private preferences", async () => {
    const { drive, service, clock } = world();
    const date = "2026-12-21";
    clock.t = Date.parse(date + "T23:59:59.999Z");
    const root = await createFolder(drive, person(ADA), { space: mine, parentId: null, name: "Treasury" });
    const a = await writeFile(drive, person(ADA), { folderId: root.id, name: "Forecast.CSV", bytes: text("Plan,2026") });
    const b = await writeFile(drive, person(ADA), { name: "Forecast.csv", space: mine, bytes: text("Plan,2026") });
    const grant = await share(drive, person(ADA), root.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    value(await service.preference(bob, a.id, "star"));
    const search = async (filters: FilesFilters, query = "", c = bob) =>
      value(await service.library(c, { view: "search", filters, query })).order;
    expect(
      await search(
        { type: "sheet", extension: "csv", in: "shared", by: "others", after: date, before: date, minimumBytes: 9, starred: true },
        "Plan",
      ),
    ).toEqual([a.id]);
    expect(await search({ type: "folder", in: "shared" })).toEqual([root.id]);
    expect(await search({ type: "sheet", by: "me", in: "private" }, "forecast", ada)).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(await search({ nameOnly: true }, "Plan")).toEqual([]);
    expect(await search({ nameOnly: true }, "Forecast")).toEqual([a.id]);
    expect(await search({ starred: true }, "", ada)).toEqual([]);
    for (const filter of [
      { after: "2026-12-22" },
      { before: "2026-12-20" },
      { type: "image" },
      { in: "private" },
      { by: "me" },
      { minimumBytes: 10 },
    ] as const)
      expect(await search(filter)).toEqual([]);
    await unshare(drive, person(ADA), grant.shareId);
    expect(await search({ type: "sheet", in: "shared", starred: true })).toEqual([]);
  });

  it("separates the author from the sharer, joins one active grant, and distinguishes inherited shares before paging", async () => {
    const { drive, service, clock } = world();
    const folder = await createFolder(drive, person(ADA), { space: mine, parentId: null, name: "Creative" });
    const nested = await createFolder(drive, person(ADA), { parentId: folder.id, name: "Details" });
    const file = await writeFile(drive, person(ADA), { folderId: nested.id, name: "Plan", bytes: text("review") });
    const carol = { ...bob, userId: CAROL };
    const find = async (filters: FilesFilters, user = carol) => {
      const result = value(await service.library(user, { view: "search", filters, browse: { sort: "name", ascending: true } }));
      expect(result.total).toBe(result.order?.length ?? 0);
      return result.order;
    };
    const b = await share(drive, person(ADA), folder.id, { grantee: { kind: "person", userId: BOB }, role: "editor" });
    const c = await share(drive, person(BOB), folder.id, {
      grantee: { kind: "person", userId: CAROL },
      role: "viewer",
      expiresAt: new Date(clock.t + 60000).toISOString(),
    });
    const direct = await share(drive, person(ADA), file.id, { grantee: { kind: "person", userId: CAROL }, role: "viewer" });
    expect(await find({ sharedBy: BOB, creator: ADA })).toEqual([folder.id, nested.id, file.id]);
    expect(await find({ sharedBy: BOB, creator: BOB })).toEqual([]);
    expect(await find({ sharedBy: BOB, via: "folder" })).toEqual([nested.id, file.id]);
    expect(await find({ sharedBy: ADA, via: "direct" })).toEqual([file.id]);
    expect(await find({ recipient: CAROL })).toEqual([folder.id, file.id]);
    expect(await find({ recipient: CAROL, via: "either" }, ada)).toEqual([folder.id, nested.id, file.id]);
    expect(await find({ recipient: CAROL, sharedBy: BOB, via: "folder" }, bob)).toEqual([nested.id, file.id]);
    expect(await find({ recipient: CAROL, sharedBy: ADA, via: "folder" }, ada)).toEqual([]);
    expect(await find({ via: "either" })).toEqual([folder.id, nested.id, file.id]);
    // Carol can open all three, but a viewer cannot probe other recipients.
    expect(await find({ recipient: BOB, via: "either" })).toEqual([]);
    clock.t += 60000;
    expect(await find({ sharedBy: BOB })).toEqual([]);
    expect(await find({ recipient: CAROL, via: "folder" }, ada)).toEqual([]);
    expect(await find({ recipient: CAROL, via: "either" }, ada)).toEqual([file.id]);
    await unshare(drive, person(ADA), direct.shareId);
    expect(await find({ recipient: CAROL, via: "either" }, ada)).toEqual([]);
    await unshare(drive, person(ADA), b.shareId);
    expect(await find({ sharedBy: ADA }, bob)).toEqual([]);
    expect(c.shareId).toBeTruthy();
  });

  it("does not expose a private parent's audience to an editor of only the child", async () => {
    const { drive, service } = world();
    const directory = await createFolder(drive, person(ADA), { space: mine, parentId: null, name: "Confidential" });
    const file = await writeFile(drive, person(ADA), { folderId: directory.id, name: "Plan", bytes: text("text") });
    await share(drive, person(ADA), file.id, { grantee: { kind: "person", userId: BOB }, role: "editor" });
    await share(drive, person(ADA), directory.id, { grantee: { kind: "person", userId: CAROL }, role: "viewer" });
    const query = {
      view: "search",
      filters: { recipient: CAROL, via: "folder", sharedBy: ADA },
      browse: { sort: "name", ascending: true },
    } as const;
    expect(value(await service.library(bob, query))).toMatchObject({ total: 0, order: [] });
    expect(value(await service.library(ada, query))).toMatchObject({ total: 1, order: [file.id] });
  });

  it("resolves shared folders, searches content and names, and removes revoked access from every view", async () => {
    const { drive, service } = world();
    const folder = await createFolder(drive, person(ADA), { name: "Planning", parentId: null, space: mine });
    const a = await writeFile(drive, person(ADA), { name: "Note", bytes: text("strategy update"), folderId: folder.id });
    await writeFile(drive, person(CAROL), { name: "Planning", bytes: text("strategy update"), space: { kind: "private", userId: CAROL } });
    expect(await service.preference(bob, a.id, "star")).toMatchObject({ ok: false, code: "not_found" });
    const grant = await share(drive, person(ADA), folder.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    expect(value(await service.library(bob, { view: "shared" }))).toMatchObject({ order: [folder.id], readOnly: [folder.id] });
    expect(value(await service.library(bob, { view: "search", query: "lanni" })).order).toEqual([folder.id]);
    expect(value(await service.library(bob, { view: "search", query: "strategy" })).order).toEqual([a.id]);
    expect(value(await service.get(bob, a.id)).writable).toBe(false);
    value(await service.preference(bob, a.id, "star"));
    value(await service.preference(bob, folder.id, "open"));
    await unshare(drive, person(ADA), grant.shareId);
    for (const view of ["starred", "recent", "shared", "storage", "search"] as const)
      expect(value(await service.library(bob, { view, query: "strategy" })).order).toEqual([]);
  });

  it("shows app attachments to their authorized readers only and orders files by size", async () => {
    const { drive, service } = world();
    const attached = await writeFile(drive, appP(), { name: "Export.txt", bytes: text("product") });
    const a = await writeFile(drive, person(ADA), { name: "Note", bytes: text("hi") });
    const b = await writeFile(drive, person(ADA), { name: "Report", bytes: text("large report") });
    expect(value(await service.library(ada, { view: "apps" })).order).toEqual([attached.id]);
    expect(value(await service.library(bob, { view: "apps" })).order).toEqual([]);
    expect(value(await service.library(ada, { view: "storage" })).order).toEqual([b.id, attached.id, a.id]);
    expect(value(await service.library(bob, { view: "storage" })).order).toEqual([b.id, a.id]);
    value(await service.trash(ada, attached.id));
    value(await service.trash(ada, b.id));
    expect(value(await service.library(ada, { view: "apps" })).order).toEqual([]);
    const appTrash = { view: "apps", trashed: true } as const;
    expect(value(await service.library(ada, appTrash)).order).toEqual([attached.id]);
    expect(await service.library(bob, appTrash)).toMatchObject({ ok: false, code: "forbidden" });
    expect(await service.library(ada, { view: "search", query: "Report", trashed: true })).toMatchObject({ ok: false, code: "invalid" });
    expect(value(await service.list(ada, { space: { kind: "workspace" }, trashed: true })).files.map((f) => f.id)).toEqual([b.id]);
    value(await service.restore(ada, attached.id));
    expect(value(await service.library(ada, appTrash)).order).toEqual([]);
    expect(value(await service.library(ada, { view: "apps" })).order).toEqual([attached.id]);
  });

  it("pages a large directory, including identical names, without dropping or repeating rows", async () => {
    const { drive, service } = world();
    const who = person(ADA);
    const space = { kind: "workspace" as const };
    const files = new Set<string>();
    const folders = new Set<string>();
    for (let n = 0; n < 105; n++) {
      folders.add((await createFolder(drive, who, { name: "Session " + n, parentId: null })).id);
      files.add((await writeFile(drive, who, { name: "Brief.txt", bytes: text("Page " + n) })).id);
    }
    const first = value(await service.list(ada, { space }));
    expect(first.cursor).toBe("100");
    expect(first.folders).toHaveLength(100);
    const next = value(await service.list(ada, { space, cursor: first.cursor }));
    expect(next.cursor).toBeUndefined();
    expect(next.files).toHaveLength(5);
    expect(new Set([...first.files, ...next.files].map((f) => f.id))).toEqual(files);
    expect(new Set([...first.folders, ...next.folders].map((f) => f.id))).toEqual(folders);
    const match = value(await service.library(bob, { view: "search", query: "Brief" }));
    const rest = value(await service.library(bob, { view: "search", query: "Brief", cursor: match.cursor }));
    expect(new Set([...match.order!, ...rest.order!])).toEqual(files);
    expect(await service.list(ada, { space, cursor: "-10" })).toMatchObject({ ok: false, code: "invalid" });
  });

  it("separates current objects, retained versions and trash without counting a shared object twice", async () => {
    const { drive, service } = world();
    const a = await writeFile(drive, person(ADA), { name: "Notes", bytes: text("first") });
    const copy = value(await service.copy(ada, a.id, { space: mine, folderId: null }));
    const stats = async () => value(await service.storage(ada));
    expect(await stats()).toEqual({ current: 5, history: 0, trash: 0, maxQuota: 100 * 1024 ** 3 });
    await writeFile(drive, person(ADA), { name: "Notes", bytes: text("second"), replaceFileId: a.id });
    expect(await stats()).toMatchObject({ current: 11, history: 0, trash: 0 });
    await trash(drive, person(ADA), copy.id);
    expect(await stats()).toMatchObject({ current: 6, history: 5, trash: 0 });
    await trash(drive, person(ADA), a.id);
    expect(await stats()).toMatchObject({ current: 0, history: 0, trash: 11 });
    value(await service.purge(ada, a.id));
    expect(await stats()).toMatchObject({ current: 0, history: 0, trash: 5 });
    expect(await service.storage(bob)).toMatchObject({ ok: false, code: "forbidden" });
    expect(await service.setQuota(bob, 10)).toMatchObject({ ok: false, code: "forbidden" });
    expect(await service.setQuota(ada, 4)).toMatchObject({ ok: false, code: "conflict" });
    value(await service.setQuota(ada, 10));
    expect((await service.usage(ada)).quota).toBe(10);
    expect(await service.setQuota({ ...ada, personal: true, orgId: OTHER_ORG }, 11 * 1024 ** 3)).toMatchObject({
      ok: false,
      code: "invalid",
    });
  });

  it("renames and moves a folder without loops, crossed spaces, or broken breadcrumbs", async () => {
    const { drive, service } = world();
    const folder = (name: string, parentId: string | null = null) => createFolder(drive, person(ADA), { name, parentId });
    const a = await folder("A"),
      b = await folder("B", a.id),
      c = await folder("C");
    const privateFolder = await createFolder(drive, person(ADA), { name: "Private", parentId: null, space: mine });
    await expect(moveFolder(drive, person(ADA), a.id, b.id)).rejects.toMatchObject({ code: "invalid" });
    await expect(moveFolder(drive, person(ADA), a.id, privateFolder.id)).rejects.toMatchObject({ code: "invalid" });
    value(await service.rename(ada, b.id, "Budget"));
    value(await service.move(ada, b.id, c.id));
    expect(await listFolder(drive, person(ADA), { folderId: b.id })).toMatchObject({ folder: { name: "Budget" }, path: [{ id: c.id }] });
    await trash(drive, person(ADA), b.id);
    await trash(drive, person(ADA), c.id);
    await restore(drive, person(ADA), b.id);
    expect((await listFolder(drive, person(ADA), {})).folders.map((n) => n.name)).toContain("Budget");
    let root = a;
    for (let i = 1; i < 31; i++) root = await folder(String(i), root.id);
    await expect(moveFolder(drive, person(ADA), b.id, root.id)).rejects.toMatchObject({ code: "invalid" });
  });

  it("refuses a stale edit at start or completion and releases its reservation", async () => {
    const w = world();
    const a = await writeFile(w.drive, person(ADA), { name: "Note.md", bytes: text("A") });
    const input = { name: a.name, bytes: 1, replaceFileId: a.id, baseVersionId: a.versionId };
    const edit = await startUpload(w.drive, person(ADA), input);
    await putPart(w.drive, edit.uploadId, edit.token, 1, text("B"));
    await writeFile(w.drive, person(ADA), { name: a.name, replaceFileId: a.id, bytes: text("C") });
    await expect(startUpload(w.drive, person(ADA), input)).rejects.toMatchObject({ code: "conflict" });
    await expect(completeUpload(w.drive, edit.uploadId, edit.token)).rejects.toMatchObject({ code: "conflict" });
    expect((await getFile(w.drive, person(ADA), a.id)).file).toMatchObject({ version: 2, excerpt: "C" });
    expect(w.usageRow()).toMatchObject({ used_bytes: 2, reserved_bytes: 0 });
    expect(w.blobs.objects.size).toBe(2);
  });
});

describe("whole-directory controls", () => {
  it("filters and sorts 126 files before paging, with stable continuations across earlier inserts and removals", async () => {
    const { service, drive, clock } = world();
    const user = person(ADA);
    const space = { kind: "workspace" as const };
    const root = await createFolder(drive, user, { name: "Project", parentId: null });
    const folderId = root.id;
    for (let n = 1; n <= 126; n++) {
      clock.t++;
      await writeFile(drive, n === 126 ? person(BOB) : user, {
        folderId,
        name: String(n).padStart(3, "0") + (n === 126 ? " Decisions.pdf" : ".txt"),
        bytes: text("decisions " + n),
      });
    }
    const browse = { sort: "name" as const, ascending: false };
    const at = { space, folderId, browse };
    const filtered = value(await service.list(ada, { ...at, browse: { ...browse, filters: { type: "pdf", creator: BOB } } }));
    expect(filtered.total).toBe(1);
    expect(filtered.files[0]?.name).toBe("126 Decisions.pdf");
    const first = value(await service.list(ada, at));
    expect(first.total).toBe(126);
    expect(first.files[0]?.name).toBe("126 Decisions.pdf");
    expect(first.files).toHaveLength(100);
    await writeFile(drive, user, { folderId, name: "999.txt", bytes: text("new") });
    await writeFile(drive, user, { folderId, name: "998.txt", bytes: text("new") });
    await trash(drive, user, first.files[0]!.id);
    const rest = value(await service.list(ada, { ...at, cursor: first.cursor }));
    expect(rest.files).toHaveLength(26);
    expect(rest.files[0]?.name).toBe("026.txt");
    expect(rest.cursor).toBeUndefined();
    expect(value(await service.list(ada, { ...at, browse: { sort: "type", ascending: true, filters: { type: "other" } } })).total).toBe(0);
    expect(await service.list(bob, { ...at, cursor: "[1,null,0,0]" })).toMatchObject({ ok: false, code: "invalid" });
    const last = await createFolder(drive, user, { name: "099a", parentId: folderId });
    const next = await createFolder(drive, user, { name: "099b", parentId: folderId });
    const mixed = { space, folderId, browse: { ...browse, ascending: true, mixed: true } };
    const start = value(await service.list(ada, mixed));
    const end = value(await service.list(ada, { ...mixed, cursor: start.cursor }));
    expect(start.order!.at(-1)).toBe(last.id);
    expect(end.order![0]).toBe(next.id);
    expect(new Set([...start.order!, ...end.order!]).size).toBe(start.total);
    const grouped = value(await service.list(ada, { ...mixed, browse: { ...mixed.browse, mixed: false } }));
    expect(grouped.order!.slice(0, 2)).toEqual([last.id, next.id]);
  });
  it("applies the same grant checks to folder-scoped full text, exclusions, and snippets", async () => {
    const { service, drive } = world();
    const owner = person(ADA);
    const root = await createFolder(drive, owner, { name: "Team", parentId: null, space: mine });
    const folder = await createFolder(drive, owner, { name: "Operations", parentId: root.id });
    const record = await writeFile(drive, owner, { folderId: folder.id, name: "Ledger.txt", bytes: text("Amsterdam budget") });
    await writeFile(drive, owner, { folderId: root.id, name: "Copy", bytes: text("Amsterdam old") });
    await writeFile(drive, owner, { name: "Outside", bytes: text("Amsterdam budget") });
    const query = {
      view: "search" as const,
      query: "Amsterdam",
      filters: { within: root.id, exclude: ["old"] },
      browse: { sort: "default" as const, ascending: true },
    };
    expect(await service.library(bob, query)).toMatchObject({ ok: false, code: "not_found" });
    const grant = await share(drive, owner, root.id, { role: "viewer", grantee: { kind: "person", userId: BOB } });
    expect(value(await service.library(bob, query))).toMatchObject({
      total: 1,
      order: [record.id],
      snippets: { [record.id]: "Amsterdam budget" },
    });
    await unshare(drive, owner, grant.shareId);
    expect(await service.library(bob, query)).toMatchObject({ ok: false, code: "not_found" });
  });
});

describe("retained Files versions", () => {
  it("preserves an exact attachment beyond 50 changes, rechecks access, and releases its physical bytes once", async () => {
    const { drive, service, raw } = world();
    const owner = person(ADA);
    const file = await writeFile(drive, owner, { space: mine, name: "decision.txt", bytes: text("Original record") });
    const pin = (action: "keep" | "delete" | "release") => service.versionAction(ada, file.id, file.versionId, action);
    expect(await pin("delete")).toMatchObject({ ok: false, code: "conflict" });
    const shared = await share(drive, owner, file.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    expect(await service.versionAction(bob, file.id, file.versionId, "keep")).toMatchObject({ ok: false, code: "forbidden" });
    value(await service.versionAction(ada, file.id, file.versionId, "keep", "notes"));
    for (let i = 1; i <= 51; i++) await writeFile(drive, owner, { name: file.name, replaceFileId: file.id, bytes: text("Change " + i) });
    const versions = value(await service.get(ada, file.id)).versions;
    expect(versions).toHaveLength(51);
    expect(versions.at(-1)).toMatchObject({ id: file.versionId, retained: { forApp: "notes", canRelease: true } });
    expect(value(await service.get(bob, file.id)).versions.at(-1)?.retained).not.toHaveProperty("forApp");
    expect(await pin("delete")).toMatchObject({ ok: false, code: "conflict" });
    await unshare(drive, owner, shared.shareId);
    expect(await service.get(bob, file.id)).toMatchObject({ ok: false, code: "not_found" });
    const before = (await service.usage(ada)).bytes;
    value(await pin("release"));
    expect(raw.prepare("SELECT id FROM file_version WHERE id=?").get(file.versionId)).toBeUndefined();
    expect((await service.usage(ada)).bytes).toBe(before - file.bytes);
    value(await service.versionAction(ada, file.id, versions[1]!.id, "delete"));
    expect(value(await service.get(ada, file.id)).versions).toHaveLength(49);
  });
});

describe("effective permissions", () => {
  it("explains a redundant viewer grant and the still-editable workspace before removal", async () => {
    const { drive, service } = world();
    const file = await writeFile(drive, person(ADA), { name: "Agenda.txt", bytes: text("agenda") });
    const access = () => service.command(ada, { op: "access", id: file.id, user: BOB }, { memberRole: "member" });
    expect(value(await access())).toMatchObject({ role: "editor", sources: [{ role: "editor", via: "workspace" }] });
    const grant = await share(drive, person(ADA), file.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    expect(value(await access())).toMatchObject({
      role: "editor",
      without: { [grant.shareId]: "editor" },
      sources: [{ via: "workspace" }, { role: "viewer", via: "direct" }],
    });
    await unshare(drive, person(ADA), grant.shareId);
    expect(value(await service.get(bob, file.id)).writable).toBe(true);
    expect(value(await access())).toMatchObject({ role: "editor", without: {} });
  });
  it("checks inherited permissions after direct changes and refuses unverified directory identities", async () => {
    const { drive, service, clock } = world();
    const folder = await createFolder(drive, person(ADA), { name: "My notes", space: mine, parentId: null });
    const file = await writeFile(drive, person(ADA), { name: "Agenda.txt", folderId: folder.id, bytes: text("agenda") });
    await share(drive, person(ADA), folder.id, { grantee: { kind: "person", userId: BOB }, role: "commenter" });
    const grant = await share(drive, person(ADA), file.id, { grantee: { kind: "person", userId: BOB }, role: "editor" });
    const query = { op: "access" as const, id: file.id, user: BOB };
    expect(await service.command(ada, query)).toMatchObject({ ok: false });
    expect(value(await service.command(ada, query, { memberRole: "member" }))).toMatchObject({
      role: "editor",
      without: { [grant.shareId]: "commenter" },
    });
    value(
      await service.command(ada, {
        op: "updateShare",
        id: grant.shareId,
        role: "viewer",
        expiresAt: new Date(clock.t + 100).toISOString(),
      }),
    );
    expect(value(await service.command(bob, { op: "access", id: file.id }))).toMatchObject({ role: "commenter" });
    expect(value(await service.get(bob, file.id)).writable).toBe(false);
    clock.t += 100;
    expect(value(await service.get(ada, file.id)).shares).toHaveLength(0);
    expect(await service.command(bob, { op: "access", id: file.id, user: ADA }, { memberRole: "owner" })).toMatchObject({
      ok: false,
      code: "forbidden",
    });
  });
});
