import { describe, expect, it } from "vitest";
import type { FilesCommand, FilesReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { writeFile, createFolder, share, unshare, renameFile, trash, restore, purge, deleteTrash, getFile, type Principal } from "../src/drive.js";
import { world, person, ADA, BOB, CAROL, OTHER_ORG, text } from "./harness.js";

const owner = person(ADA, "owner"),
  member = person(BOB),
  outsider = person(CAROL);
const space = { kind: "private" as const, userId: ADA };
async function setup() {
  const w = world(),
    d = w.drive;
  const folder = await createFolder(d, owner, { name: "Planning", space, parentId: null });
  const file = await writeFile(d, owner, { name: "Budget.txt", bytes: text("Summary"), space });
  const use =
    (p: Principal) =>
    <T extends FilesCommand>(a: T) =>
      command(d, p, a) as Promise<FilesReplies[T["op"]]>;
  const A = use(owner),
    B = use(member),
    C = use(outsider),
    location = folder.id;
  const create = { op: "publishShortcut", location, target: file.id, confirm: true } as const;
  const list = { op: "shortcuts", location } as const;
  const invite = (id: string, role: "editor" | "viewer" = "viewer") =>
    share(d, owner, id, { grantee: { kind: "person", userId: BOB }, role });
  return { ...w, d, A, B, C, folder, file, use, create, list, location, invite };
}
describe("Folder shortcuts are live references, never grants", () => {
  it("needs both ends, masks names, aliases and ids after revocation and leaves original grants alone", async () => {
    const { d, A, B, C, folder, file, create, list, location, invite, raw } = await setup();
    const place = await invite(folder.id);
    await expect(B(create)).rejects.toMatchObject({ code: "forbidden" });
    const { id } = await A(create);
    expect(id).toBeDefined();
    expect(await A(create)).toEqual({ changed: 0 });
    expect(await B(list)).toEqual([]);
    await expect(C(list)).rejects.toMatchObject({ code: "not_found" });
    const open = { op: "openShortcut", id: id!, location } as const;
    await expect(B(open)).rejects.toMatchObject({ code: "not_found" });
    const original = await invite(file.id);
    expect(await B(list)).toEqual([{ id, shared: true, manage: false, target: { id: file.id, name: file.name, folder: false } }]);
    const edit = { op: "changeShortcut", change: "rename", id: id!, label: "Annual review", revision: 0, location } as const;
    await expect(B(edit)).rejects.toMatchObject({ code: "forbidden" });
    await A(edit);
    await expect(A(edit)).rejects.toMatchObject({ code: "conflict" });
    await renameFile(d, owner, file.id, "Forecast.md");
    expect(await B(open)).toEqual({ id: file.id, name: "Forecast.md", folder: false });
    expect((await B(list))[0]).toMatchObject({ label: "Annual review", revision: 1 });
    await unshare(d, owner, original.shareId);
    expect(await B(list)).toEqual([]);
    await expect(B(open)).rejects.toMatchObject({ code: "not_found" });
    await invite(file.id);
    await unshare(d, owner, place.shareId);
    await expect(B(open)).rejects.toMatchObject({ code: "not_found" });
    await A({ ...edit, revision: 1, change: "remove", label: null });
    expect(await A(list)).toEqual([]);
    expect((await getFile(d, member, file.id)).file.name).toBe("Forecast.md");
    const events = raw.prepare("SELECT * FROM audit_log WHERE action LIKE 'shortcut.%'").all();
    expect(events).toHaveLength(3);
    expect(JSON.stringify(events)).not.toContain("Annual review");
  });
  it("keeps personal labels private, cleans them when originals are deleted and never follows a shortcut on deletion", async () => {
    const { A, B, d, file, folder, location, create, list, raw, invite } = await setup();
    await invite(file.id);
    await invite(folder.id);
    await A({ op: "bookmark", ids: [file.id], location });
    const personal = (await A(list))[0]!;
    const edit = { op: "changeShortcut", change: "rename", id: personal.id, location, revision: 0, label: "My label" } as const;
    await A(edit);
    await expect(B(edit)).rejects.toMatchObject({ code: "not_found" });
    const shared = await A(create);
    await A({ ...edit, id: shared.id!, label: "Team label" });
    expect((await B(list)).map((i) => i.label)).toEqual(["Team label"]);
    await trash(d, owner, file.id);
    expect((await A(list)).every((i) => !i.target && !i.label)).toBe(true);
    expect(await B(list)).toEqual([]);
    await restore(d, owner, file.id);
    expect((await A(list)).map((i) => i.label)).toEqual(["My label", "Team label"]);
    await trash(d, owner, file.id);
    await purge(d, owner, file.id);
    expect(await A(list)).toHaveLength(2);
    for (const table of ["file_reference", "files_folder_shortcut"])
      expect(raw.prepare("SELECT label FROM " + table).get()).toEqual({ label: null });
    await trash(d, owner, folder.id);
    await deleteTrash(d, owner, [{id:folder.id,trashedAt:new Date(d.now()).toISOString()}]);
    expect(raw.prepare("SELECT COUNT(*) n FROM files_folder_shortcut").get()).toEqual({ n: 0 });
  });
  it("refuses stale sessions, personal roots, self-links, cross-org lookups and unconfirmed actions", async () => {
    const { A, d, use, file, folder, create, list } = await setup();
    await expect(A({ ...create, location: "private" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(A({ ...create, target: folder.id })).rejects.toMatchObject({ code: "invalid" });
    await expect(A({ ...create, confirm: false } as never)).rejects.toMatchObject({ code: "invalid" });
    await expect(use(person(ADA, "owner", OTHER_ORG))(list)).rejects.toMatchObject({ code: "not_found" });
    const { id } = await A({ ...create, location: "workspace" });
    expect((await A({ op: "openShortcut", location: "workspace", id: id! })).id).toBe(file.id);
    d.filePrincipal = async () => null;
    await expect(A(create)).rejects.toMatchObject({ code: "not_found" });
    await expect(A(list)).rejects.toMatchObject({ code: "not_found" });
  });
});
