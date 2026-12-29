import { it, expect, describe } from "vitest";
import { FileLibraryRole, libraryCapabilities, type LibraryRoleCommand, type LibraryRoleReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { directory, library } from "../src/library.js";
import { world, ADA, BOB, CAROL, ORG, person, text } from "./harness.js";
import {
  applyAccountsEvent,
  createFolder,
  writeFile,
  moveFile,
  renameFolder,
  moveFolder,
  trash,
  restore,
  purge,
  share,
  unshare,
  accessReport,
  sharingControls,
  planBulk,
  applyBulkPlan,
  getFile,
  roomAccess,
  startUpload,
  putPart,
  completeUpload,
  versionAction,
} from "../src/drive.js";

const team = "tem_0123456789abcdefghijklmnop",
  space = { kind: "team" as const, teamId: team };
const admin = person(ADA, "admin"),
  bob = person(BOB),
  carol = person(CAROL);
let seq = 0;
const setup = async () => {
  const w = world(),
    d = w.drive;
  const footing = async (teams: string[], membershipVersion: number) =>
    applyAccountsEvent(d, {
      id: "evt_library" + String(++seq).padStart(6, "0"),
      source: "adm://accounts",
      type: "com.admetos.accounts.member.teams_changed",
      orgid: ORG,
      data: { org: ORG, by: ADA, userId: BOB, role: "member", teams, membershipVersion },
    });
  expect(await footing([team], 1)).toBe(true);
  const file = await writeFile(d, bob, { space, name: "Library.txt", bytes: text("data") });
  const folder = await createFolder(d, bob, { space, parentId: null, name: "Reports" });
  const run = async <T extends LibraryRoleCommand>(p: typeof admin, a: T) =>
    (await command(d, p, a, { memberRole: "member" })) as LibraryRoleReplies[T["op"]];
  const list = (p = admin) => run(p, { op: "libraryRoles", team });
  const set = async (role: FileLibraryRole, p = admin) => run(p, { op: "setLibraryRole", team, ...(await list()).items[0]!, role });
  const give = () => share(d, bob, file.id, { grantee: { kind: "person", userId: CAROL }, role: "editor" });
  return { ...w, d, footing, file, folder, run, list, set, give };
};
describe("team library duties", () => {
  it.each(FileLibraryRole.options)("applies %s equally to normal and planned actions", async (role) => {
    const { d, file, folder, list, set, give } = await setup();
    expect((await list(bob)).items).toEqual([]);
    await set(role);
    const caps = libraryCapabilities(role);
    expect((await list(bob)).mine).toBe(role);
    expect((await accessReport(d, bob, file.id)).libraryRole).toBe(role);
    expect((await accessReport(d, bob, file.id)).manager).toBe(caps.manage);
    expect((await roomAccess(d, bob, file.id)).role).toBe(caps.manage ? "manager" : caps.add ? "editor" : caps.comment ? "commenter" : "viewer");
    const listing = await library(d, bob, { view: "search", query: "Library" });
    expect(listing.libraryRoles?.[file.id]).toBe(role);
    const opened = await directory(d,bob,{ space,folderId:folder.id,browse:{ sort:"name",ascending:true } });
    expect(opened.libraryRoles?.[folder.id]).toBe(role);
    expect(opened.writable).toBe(caps.add);
    expect(listing.readOnly?.includes(file.id)).toBe(!caps.add);
    const added = writeFile(d, bob, { space, name: "Minutes", bytes: text("hello") });
    if (caps.add) await added;
    else await expect(added).rejects.toThrow();
    const renamed = renameFolder(d, bob, folder.id, "Revised");
    const plan = async () => planBulk(d, bob, { op: "move", files: [file.id], folderId: folder.id });
    if (caps.arrange) {
      await renamed;
      expect((await plan()).count).toBe(1);
      await moveFile(d, bob, file.id, folder.id);
    } else {
      await expect(renamed).rejects.toThrow();
      await expect(plan()).rejects.toThrow();
      await expect(moveFolder(d, bob, folder.id, null)).rejects.toThrow();
      await expect(moveFile(d, bob, file.id, folder.id)).rejects.toThrow();
    }
    expect((await sharingControls(d, bob, file.id)).canShare).toBe(caps.share);
    if (caps.share) {
      const { shareId } = await give();
      await getFile(d, carol, file.id);
      await unshare(d, bob, shareId);
    } else await expect(give()).rejects.toThrow();
    await expect(
      share(d, bob, file.id, { grantee: { kind: "link" }, role: "viewer", expiresAt: new Date(d.now() + 3600000).toISOString() }),
    ).rejects.toThrow();
    if (caps.manage) await sharingControls(d, bob, file.id, false);
    else await expect(sharingControls(d, bob, file.id, false)).rejects.toThrow();
    const planned = await planBulk(d, bob, { op: "trash", files: [file.id] });
    expect(planned.count).toBe(caps.remove ? 1 : 0);
    if (caps.remove) {
      await trash(d, bob, file.id);
      await restore(d, bob, file.id);
    } else {
      await expect(trash(d, bob, file.id)).rejects.toThrow();
      await trash(d, admin, file.id);
      await expect(restore(d, bob, file.id)).rejects.toThrow();
      await expect(purge(d, bob, file.id)).rejects.toThrow();
    }
  });
  it("does not let existing grants, ongoing uploads or prepared plans bypass a new role", async () => {
    const { d, file, set } = await setup();
    const {shareId} = await share(d, admin, file.id, { grantee: { kind: "person", userId: BOB }, role: "editor" });
    const upload = await startUpload(d, bob, { space, folderId: null, name: "Budget", bytes: 3 });
    await putPart(d, upload.uploadId, upload.token, 1, text("123"));
    const plan = await planBulk(d, bob, { op: "trash", files: [file.id] });
    await set("viewer");
    const report = await accessReport(d, bob, file.id);
    expect(report).toMatchObject({
      role: "viewer",
      ceiling: "viewer",
      sources: [{ via: "team", role: "viewer" }, { via: "direct", grant: shareId, role: "editor" }],
      without: { [shareId]: "viewer" },
    });
    await expect(completeUpload(d, upload.uploadId, upload.token)).rejects.toThrow();
    expect((await applyBulkPlan(d, bob, plan)).skipped).toHaveLength(1);
    expect((await getFile(d, bob, file.id)).file.trashedAt).toBeNull();
    await set("contributor");
    await writeFile(d, bob, { name: file.name, replaceFileId: file.id, bytes: text("update") });
    await expect(versionAction(d, bob, file.id, file.versionId, "delete")).rejects.toThrow();
  });
  it("limits administration, guards concurrent changes and expires delegation on actual removal", async () => {
    const { list, run, set, footing, d } = await setup();
    const first = (await list()).items[0]!;
    const update = { op: "setLibraryRole" as const, team, ...first, role: "librarian" as const };
    await expect(run(bob, update)).rejects.toThrow();
    await expect(run(carol, update)).rejects.toThrow();
    await expect(command(d, admin, update)).rejects.toThrow();
    await expect(command(d, admin, update, { memberRole: "owner" })).rejects.toThrow();
    await set("librarian");
    await expect(run(admin, update)).rejects.toThrow();
    await footing([team], 2);
    expect((await list(bob)).mine).toBe("librarian");
    await footing([], 3);
    await footing([team], 2);
    await expect(list(bob)).rejects.toThrow();
    expect((await list()).items).toEqual([]);
    await footing([team], 4);
    expect((await list(bob)).mine).toBe("editor");
    await expect(run(admin, update)).rejects.toThrow();
  });
});
