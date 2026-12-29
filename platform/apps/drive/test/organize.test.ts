import { describe, expect, it } from "vitest";
import { FilesSettings, type FilesCommand, type FilesReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { createFolder, share, unshare, writeFile, renameFile, trash, listFolder, type Drive, type Principal } from "../src/drive.js";
import { library, preference } from "../src/library.js";
import { world, person, ADA, BOB, OTHER_ORG, text } from "./harness.js";

const a = person(ADA, "owner"),
  b = person(BOB),
  other = person(BOB, "owner", OTHER_ORG);
const scope = { kind: "private" as const, userId: ADA };
const use =
  (d: Drive, p: Principal) =>
  <T extends FilesCommand>(input: T) =>
    command(d, p, input) as Promise<FilesReplies[T["op"]]>;
async function setup() {
  const { drive: d, clock } = world();
  const folder = await createFolder(d, a, { name: "Private parent", parentId: null, space: scope });
  const file = await writeFile(d, a, { name: "Shared child", bytes: text("ok"), folderId: folder.id });
  const grant = await share(d, a, file.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
  return { d, clock, folder, file, grant, A: use(d, a), B: use(d, b) };
}
describe("organization across spaces", () => {
  it("keeps collections personal and resolvable, with hidden ancestors and no delegated read rights", async () => {
    const { d, file, grant, A, B } = await setup();
    const { id } = await B({ op: "collection", name: "Project" });
    await expect(A({ op: "bookmark", location: id, ids: [file.id] })).rejects.toMatchObject({ code: "not_found" });
    await expect(use(d, other)({ op: "bookmark", location: id, ids: [file.id] })).rejects.toMatchObject({ code: "not_found" });
    expect(await B({ op: "bookmark", location: id, ids: [file.id, file.id] })).toEqual({ changed: 1 });
    expect(await B({ op: "bookmark", location: id, ids: [file.id] })).toEqual({ changed: 0 });
    expect((await A({ op: "profile" })).collections).toEqual([]);
    expect((await B({ op: "profile" })).collections[0]).toEqual({ id, name: "Project", count: 1 });
    await B({ op: "collection", id, name: "Trip" });
    const page = () => library(d, b, { view: "collection", collection: id });
    await renameFile(d, a, file.id, "Updated");
    expect((await page()).files[0]?.name).toBe("Updated");
    expect((await page()).locations?.[file.id]).toBeNull();
    await expect(library(d, a, { view: "collection", collection: id })).rejects.toMatchObject({ code: "not_found" });
    await unshare(d, a, grant.shareId);
    expect((await page()).files).toEqual([]);
    await B({ op: "collection", id, name: null });
    expect((await B({ op: "profile" })).collections).toEqual([]);
    expect((await library(d, a, { view: "search", query: "Updated" })).files).toHaveLength(1);
  });
  it("preserves a removable nameless shortcut after loss of access and never deletes its target", async () => {
    const { d, file, folder, grant, A, B } = await setup();
    await expect(B({ op: "bookmark", location: folder.id, ids: [file.id] })).rejects.toMatchObject({ code: "not_found" });
    await B({ op: "bookmark", location: "private", ids: [file.id] });
    const shortcuts = () => B({ op: "shortcuts", location: "private" });
    const link = (await shortcuts())[0]!;
    expect(link.target).toEqual({ id: file.id, name: file.name, folder: false });
    await A({ op: "unlink", id: link.id });
    expect(await shortcuts()).toHaveLength(1);
    await unshare(d, a, grant.shareId);
    expect(await shortcuts()).toEqual([{ id: link.id }]);
    await B({ op: "unlink", id: link.id });
    expect(await shortcuts()).toEqual([]);
    expect((await listFolder(d, a, { folderId: folder.id })).files).toHaveLength(1);
  });
  it("scopes custom columns, order and content preview preferences to the viewer and workspace", async () => {
    const { d, A, B } = await setup();
    const before = (await A({ op: "profile" })).settings;
    const appearance = { columns: ["opened", "type", "rights"], iconsOnly: true, mixed: true };
    const settings = FilesSettings.parse({ ...before, appearance });
    await A({ op: "profile", settings });
    expect((await A({ op: "profile" })).settings).toEqual(settings);
    expect((await B({ op: "profile" })).settings).toEqual(before);
    expect((await use(d, { ...a, orgId: OTHER_ORG })({ op: "profile" })).settings).toEqual(before);
    for (const columns of [["type", "type"], ["space", "size", "opened", "date"], ["hidden"], [""]]) {
      expect(FilesSettings.safeParse({ ...before, appearance: { ...appearance, columns } }).success).toBe(false);
    }
    await A({ op: "profile", settings: { ...settings, appearance: { ...settings.appearance!, columns: [] } } });
    expect((await A({ op: "profile" })).settings.appearance?.columns).toEqual([]);
    await A({ op: "profile", settings: before });
    expect((await A({ op: "profile" })).settings).toEqual(before);
  });
  it("keeps Home, dismissal and open history independent and respects changed access on every read", async () => {
    const { d, file, clock, grant, A, B } = await setup();
    const settings = { start: "private" as const, density: "compact" as const, rail: false, suggestions: true };
    await B({ op: "profile", settings });
    expect((await B({ op: "profile" })).settings).toEqual(settings);
    expect((await A({ op: "profile" })).settings.start).toBe("overview");
    expect((await use(d, other)({ op: "profile" })).settings.rail).toBe(true);
    const feed = () => library(d, b, { view: "recent", highlights: "files" });
    expect((await feed()).files[0]?.id).toBe(file.id);
    expect((await library(d, b, { view: "recent" })).files).toEqual([]);
    clock.t++;
    await B({ op: "dismiss", id: file.id });
    await preference(d, b, file.id, "star");
    await preference(d, b, file.id, "unstar");
    expect((await feed()).files).toEqual([]);
    clock.t++;
    await preference(d, b, file.id, "open");
    expect((await feed()).files[0]?.id).toBe(file.id);
    await unshare(d, a, grant.shareId);
    expect((await feed()).files).toEqual([]);
  });
  it("checks roles and label options, searches descriptions privately, masks restricted locations and clears labels", async () => {
    const { d, file, folder, grant, A, B } = await setup();
    const name = "Status",
      choices = ["Approved", "Draft"];
    const label = await A({ op: "defineLabel", name, choices });
    await expect(B({ op: "defineLabel", name: "Other", choices })).rejects.toMatchObject({ code: "forbidden" });
    const fields = { op: "metadata" as const, id: file.id, description: "Lake retreat" };
    await expect(B(fields)).rejects.toMatchObject({ code: "forbidden" });
    await A(fields);
    await A({ ...fields, id: folder.id });
    const byDescription = () => library(d, b, { view: "search", query: "retreat" });
    expect((await byDescription()).snippets).toEqual({ [file.id]: "Lake retreat" });
    const assign = { op: "label" as const, id: label.id, ids: [file.id, folder.id], value: "Approved" };
    await expect(A({ ...assign, value: "Invalid" })).rejects.toMatchObject({ code: "invalid" });
    expect((await B(assign)).skipped).toEqual([file.id, folder.id]);
    expect(await A(assign)).toEqual({ changed: 2, skipped: [] });
    const find = () => library(d, b, { view: "search", filters: { label: label.id, value: "Approved" } });
    expect((await find()).files[0]?.id).toBe(file.id);
    expect((await find()).folders).toHaveLength(0);
    expect((await library(d, a, { view: "search", query: "retreat" })).locations?.[file.id]).toEqual({ id: folder.id, name: folder.name });
    await unshare(d, a, grant.shareId);
    expect((await byDescription()).files).toEqual([]);
    expect((await find()).files).toEqual([]);
    await A({ op: "deleteLabel", id: label.id });
    expect((await A({ op: "metadata", id: file.id })).labels).toEqual({});
    await trash(d, a, file.id);
    expect((await library(d, a, { view: "recent", highlights: "files" })).files).toHaveLength(0);
  });
});
