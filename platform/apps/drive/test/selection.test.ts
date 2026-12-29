import { describe, it, expect } from "vitest";
import { FilesSelectionInput, type FilesDirectory, type FilesQuery, type DriveListing } from "@admetos/contracts";
import { createFolder, writeFile, share, unshare, sweep, trash, restore, moveFile, renameFile } from "../src/drive.js";
import { groupStars } from "../src/selection.js";
import { directory, library } from "../src/library.js";
import { ADA, BOB, OTHER_ORG, person, text, world, type World } from "./harness.js";

const ada = { ...person(ADA), filesSession: "session:one" };
const bob = { ...person(BOB), filesSession: "session:other" };
const browse = { sort: "name" as const, ascending: true };
const space = { kind: "workspace" as const };
const mine = { kind: "private" as const, userId: ADA };
const start = { op: "start" as const };
const review = (w: World, where: Partial<FilesDirectory> = {}) => directory(w.drive, ada, { space, browse, ...where, selection: start });
const select = (w: World, selection: FilesSelectionInput, p: typeof ada = ada) => directory(w.drive, p, { space, selection });
const page = (w: World, id: string, n = 0, p: typeof ada = ada) => select(w, { op: "page", id, page: n }, p);
const one = (w: World, name = "Agenda.txt") => writeFile(w.drive, ada, { name, bytes: text("agenda") });
const ids = (page: DriveListing) => page.order ?? [];

describe("all matching results", () => {
  it("freezes order, exact counts, revision pointers and exclusions without retaining names", async () => {
    const w = world(),
      d = w.drive;
    const folder = await createFolder(d, ada, { name: "Campaign photos", parentId: null });
    const f = await one(w, "Winter revenue.txt");
    await writeFile(d, ada, { name: "Other document.txt", bytes: text("body"), space: mine });
    for (let n = 0; n < 100; n++) await createFolder(d, ada, { name: "Alpha" + String(n).padStart(3, "0"), parentId: null });
    const result = await review(w);
    expect(result.selection).toMatchObject({ total: 102, files: 1, bytes: 6, folders: 101, pages: 2, confirmed: false, excluded: 0 });
    const id = result.selection!.id;
    expect(result.files).toEqual([]);
    expect(JSON.stringify(w.raw.prepare("SELECT * FROM files_selection_page").all())).not.toMatch(
      /Campaign photos|Winter revenue|agenda|session:one/,
    );
    const incoming = await one(w, "Arrival.txt");
    expect((await page(w, id)).folders).toHaveLength(100);
    expect(ids(await page(w, id, 1))).toEqual([folder.id, f.id]);
    await expect(select(w, { op: "star", id, page: 1 })).rejects.toMatchObject({ code: "conflict" });
    await expect(select(w, { op: "confirm", id, exclude: [incoming.id], count: 101 })).rejects.toMatchObject({ code: "conflict" });
    await expect(select(w, { op: "confirm", id, exclude: [folder.id], count: 102 })).rejects.toMatchObject({ code: "conflict" });
    await expect(select(w, { op: "confirm", id, exclude: [folder.id, folder.id], count: 100 })).rejects.toMatchObject({ code: "conflict" });
    const confirm = { op: "confirm" as const, id, exclude: [folder.id], count: 101 };
    expect((await select(w, confirm)).selection).toMatchObject({ total: 102, excluded: 1, confirmed: true });
    expect((await select(w, confirm)).selection?.confirmed).toBe(true);
    await expect(select(w, { ...confirm, exclude: [f.id] })).rejects.toMatchObject({ code: "conflict" });
    expect(ids(await page(w, id, 1))).toEqual([f.id]);
    for (const n of [0, 1, 1]) await select(w, { op: "star", id, page: n });
    expect((await library(d, ada, { view: "starred", browse })).total).toBe(101);
    expect((await library(d, bob, { view: "starred", browse })).total).toBe(0);
    expect((await page(w, id, 1)).files[0]?.id).toEqual(f.id);
    await select(w, { op: "unstar", id, page: 1 });
    expect((await library(d, ada, { view: "starred", browse })).total).toBe(100);
    await select(w, { op: "discard", id });
    expect(w.raw.prepare("SELECT count(*) AS n FROM files_selection_page").get()).toEqual({ n: 0 });
    await expect(page(w, id)).rejects.toMatchObject({ code: "not_found" });
  });
  it("uses the same advanced search, content ranking, private spaces and browse filters as the current page", async () => {
    const w = world();
    await one(w, "Amber.txt");
    const row = await writeFile(w.drive, ada, { name: "Copper.md", bytes: text("amber notes"), mediaType: "text/markdown", space: mine });
    await writeFile(w.drive, ada, { name: "No.md", bytes: text("zero"), mediaType: "text/markdown" });
    const search: FilesQuery = { view: "search", query: "amber", browse: { sort: "default", ascending: true }, filters: { extension: "md" } };
    const listed = await library(w.drive, ada, search);
    expect(ids(listed)).toEqual([row.id]);
    const outcome = await library(w.drive, ada, { ...search, selection: start });
    expect(ids(await page(w, outcome.selection!.id))).toEqual(ids(listed));
    const zero = await library(w.drive, bob, { ...search, selection: start });
    expect(zero.selection?.total).toBe(0);
  });
  it("binds ownership to workspace, person and verified session and cleans up expired selections", async () => {
    const w = world();
    await one(w);
    const id = (await review(w)).selection!.id;
    for (const p of [bob, { ...ada, filesSession: "new" }, { ...ada, orgId: OTHER_ORG }]) {
      await expect(page(w, id, 0, p)).rejects.toMatchObject({ code: "not_found" });
      await expect(select(w, { id, op: "discard" }, p)).rejects.toMatchObject({ code: "not_found" });
    }
    await expect(directory(w.drive, person(ADA), { space, browse, selection: start })).rejects.toThrow();
    expect((await page(w, id)).files).toHaveLength(1);
    w.clock.t += 30 * 60_000;
    await expect(page(w, id)).rejects.toMatchObject({ code: "not_found" });
    await sweep(w.drive);
    expect(w.raw.prepare("SELECT count(*) AS n FROM files_selection").get()).toEqual({ n: 0 });
  });
  it("rechecks inherited grants before returning names or applying a private preference", async () => {
    const w = world(),
      d = w.drive;
    const folder = await createFolder(d, ada, { space: mine, name: "Archive", parentId: null });
    await writeFile(d, ada, { name: "Private.txt", folderId: folder.id, bytes: text("hello") });
    const grant = await share(d, ada, folder.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    const result = await directory(d, bob, { folderId: folder.id, space, browse, selection: start });
    const id = result.selection!.id;
    expect((await page(w, id, 0, bob)).files).toHaveLength(1);
    await select(w, { op: "confirm", id, count: 1, exclude: [] }, bob);
    await unshare(d, ada, grant.shareId);
    await expect(page(w, id, 0, bob)).rejects.toMatchObject({ code: "conflict" });
    await expect(select(w, { op: "star", id, page: 0 }, bob)).rejects.toMatchObject({ code: "conflict" });
    expect(w.raw.prepare("SELECT count(*) n FROM file_preference").get()).toEqual({ n: 0 });
  });
  it.each(["move", "rename", "trash", "version"] as const)("does not silently act after a %s change", async (op) => {
    const w = world(),
      d = w.drive,
      f = await one(w);
    const id = (await review(w)).selection!.id;
    w.clock.t += 1000;
    if (op === "move") await moveFile(d, ada, f.id, (await createFolder(d, ada, { parentId: null, name: "Elsewhere" })).id);
    if (op === "rename") await renameFile(d, ada, f.id, "Renamed.txt");
    if (op === "trash") await trash(d, ada, f.id);
    if (op === "version") await writeFile(d, ada, { name: f.name, bytes: text("next"), replaceFileId: f.id });
    await expect(page(w, id)).rejects.toMatchObject({ code: "conflict" });
  });
  it("locks the actual trash timestamp and does not expand the scope after a restore or retrash", async () => {
    const w = world(),
      d = w.drive;
    const f = await one(w);
    await trash(d, ada, f.id);
    const id = (await review(w, { trashed: true })).selection!.id;
    await select(w, { op: "confirm", id, count: 1, exclude: [] });
    expect((await page(w, id)).files[0]?.trashedAt).toBeTruthy();
    await expect(select(w, { op: "star", id, page: 0 })).rejects.toMatchObject({ code: "conflict" });
    await restore(d, ada, f.id);
    w.clock.t += 3000;
    await trash(d, ada, f.id);
    await expect(page(w, id)).rejects.toMatchObject({ code: "conflict" });
  });
  it("requires leaving out ancestors when excluding a child from multi-location results", async () => {
    const w = world();
    const root = await createFolder(w.drive, ada, { name: "Scope test", parentId: null });
    const nested = await createFolder(w.drive, ada, { name: "Nested", parentId: root.id });
    const child = await writeFile(w.drive, ada, { name: "Scope test.txt", folderId: nested.id, bytes: text("nested") });
    await one(w, "Scope test.md");
    const r = await library(w.drive, ada, { view: "search", query: "Scope test", browse, selection: start });
    const id = r.selection!.id;
    expect(r.selection?.total).toBe(3);
    await expect(select(w, { op: "confirm", id, exclude: [child.id], count: 2 })).rejects.toMatchObject({ code: "invalid" });
    expect((await select(w, { op: "confirm", id, exclude: [child.id, root.id], count: 1 })).selection?.excluded).toBe(2);
  });
  it("sets many private stars with live authorization and no cross-account changes", async () => {
    const w = world();
    const shared = await one(w);
    const secret = await writeFile(w.drive, ada, { space: mine, name: "Private.txt", bytes: text("hello") });
    if (bob.kind !== "person") throw new Error("Expected a member");
    const p = bob;
    expect(await groupStars(w.drive, p, [shared.id, secret.id, shared.id], true)).toEqual({ updated: 1, skipped: 1 });
    expect(ids(await library(w.drive, bob, { view: "starred", browse }))).toEqual([shared.id]);
    expect(ids(await library(w.drive, ada, { view: "starred", browse }))).toEqual([]);
    expect(await groupStars(w.drive, p, [shared.id], false)).toEqual({ updated: 1, skipped: 0 });
    expect(ids(await library(w.drive, bob, { view: "starred", browse }))).toEqual([]);
  });
  it("rejects cursors, malformed pages, appended ids and injected filters", async () => {
    const w = world();
    await expect(review(w, { cursor: "100" })).rejects.toThrow();
    expect(FilesSelectionInput.safeParse({ op: "start", taskCandidates: [] }).success).toBe(false);
    expect(FilesSelectionInput.safeParse({ op: "page", id: "sel_" + "0".repeat(32), page: 1000 }).success).toBe(false);
  });
});

describe("Files clipboard review", () => {
  const ref = (r: { id: string; versionId?: string; createdAt: string; updatedAt?: string }) => ({
    id: r.id,
    version: r.versionId ?? null,
    modified: Date.parse(r.updatedAt ?? r.createdAt),
  });
  it("rechecks the exact mixed order without granting access, storing a row or disclosing hidden parents", async () => {
    const w = world();
    const d = w.drive;
    const folder = await createFolder(d, ada, { space: mine, name: "Hidden", parentId: null });
    const f = await writeFile(d, ada, { name: "Shared.txt", folderId: folder.id, bytes: text("work") });
    const other = await createFolder(d, ada, { name: "Reference", parentId: null });
    const grant = await share(d, ada, f.id, { grantee: { kind: "person", userId: BOB }, role: "commenter" });
    const clip = { op: "clipboard" as const, cut: false, items: [ref(f), ref(other)] };
    const got = await select(w, clip, bob);
    expect(got.order).toEqual([f.id, other.id]);
    expect(got.locations?.[f.id]).toBeNull();
    expect(got.commentOnly).toEqual([f.id]);
    expect(got.selection).toBeUndefined();
    expect((await select(w, clip)).locations?.[f.id]).toEqual({ id: folder.id, name: "Hidden" });
    expect(w.raw.prepare("SELECT count(*) AS n FROM files_selection").get()).toEqual({ n: 0 });
    await expect(directory(d, person(ADA), { space, selection: clip })).rejects.toMatchObject({ code: "not_found" });
    await expect(select(w, clip, { ...ada, orgId: OTHER_ORG })).rejects.toMatchObject({ code: "conflict" });
    await unshare(d, ada, grant.shareId);
    await expect(select(w, clip, bob)).rejects.toMatchObject({ code: "conflict" });
  });
  it("limits the clipboard to one page, with no duplicate or extra metadata", async () => {
    const w = world();
    const entry = ref(await one(w));
    const base = { op: "clipboard" as const, cut: true, items: [entry] };
    expect(FilesSelectionInput.parse(base)).toEqual(base);
    for (const items of [[{ ...entry, name: "notes" }], [], Array(101).fill(entry)]) {
      expect(FilesSelectionInput.safeParse({ ...base, items }).success).toBe(false);
    }
    for (const items of [[entry, entry], [{ ...entry, version: null }], [{ ...entry, modified: entry.modified - 1 }]]) {
      await expect(select(w, { ...base, items })).rejects.toMatchObject({ code: "conflict" });
    }
  });
  it("stops if a file was renamed, trashed or replaced before another tab tried to paste", async () => {
    const w = world();
    const rows = await Promise.all(["rename", "trash", "version"].map((name) => one(w, name + ".md")));
    const reviewed = rows.map((f) => ({ op: "clipboard" as const, cut: false, items: [ref(f)] }));
    w.clock.t += 1000;
    await renameFile(w.drive, ada, rows[0]!.id, "later.md");
    await trash(w.drive, ada, rows[1]!.id);
    await writeFile(w.drive, ada, { replaceFileId: rows[2]!.id, name: rows[2]!.name, bytes: text("second") });
    for (const selection of reviewed) await expect(select(w, selection)).rejects.toMatchObject({ code: "conflict" });
  });
});
