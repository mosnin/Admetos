import { describe, it, expect } from "vitest";
import {
  createFolder,
  limitedFolder,
  share,
  sharingControls,
  updateGrant,
  unshare,
  getFile,
  readContent,
  readThumbnail,
  writeFile,
  streamSelection,
  zipUrl,
  signedUrl,
  listFolder,
  moveFile,
  moveFolder,
  requestFiles,
  trash,
  restore,
  planBulk,
  search,
  roomAccess,
  roomAccessPage,
} from "../src/drive.js";
import { directory, library } from "../src/library.js";
import { command } from "../src/commands.js";
import { browseLink, linkedContent } from "../src/folder-links.js";
import { ADA, BOB, CAROL, ORG, agent, person, text, world } from "./harness.js";

const ada = person(ADA, "owner"),
  bob = person(BOB),
  carol = person(CAROL, "admin");
const addBob = { grantee: { kind: "person" as const, userId: BOB }, role: "editor" as const };
const publicView = { grantee: { kind: "link" as const }, role: "viewer" as const };
async function create() {
  const w = world(),
    d = w.drive;
  const parent = await createFolder(d, ada, { name: "All staff", parentId: null });
  const visible = await writeFile(d, ada, { name: "Agenda.md", bytes: text("Agenda"), folderId: parent.id });
  const root = await limitedFolder(d, ada, parent.id, "Payroll");
  const sub = await createFolder(d, ada, { name: "Receipts", parentId: root.id });
  const file = await writeFile(d, ada, { name: "Payslips.md", folderId: sub.id, bytes: text("Salary") });
  const view = (p: typeof ada) =>
    directory(d, p, { space: { kind: "workspace" }, folderId: parent.id, browse: { sort: "name", ascending: true } });
  const expiresAt = new Date(d.now() + 60000).toISOString();
  return { ...w, d, file, root, sub, parent, visible, view, expiresAt };
}
describe("limited folder boundaries", () => {
  it("lists only rooms the same person can open and never returns versions in the list", async () => {
    const {d, file, visible, root} = await create();
    const ids = [visible.id, file.id, file.id, "fil_unknown1234567890"];
    async function compare(){
      for (const p of [ada,bob,carol]){
        const single = [];
        for(const id of new Set(ids)){
          const grant=await roomAccess(d,p,id).catch(()=>null);
          if (grant) single.push({id,role:grant.role,trashed:grant.trashed});
        }
        expect(await roomAccessPage(d,p,ids)).toEqual(single);
      }
    }
    await compare();
    const {shareId}=await share(d,ada,root.id,{...addBob,role:"commenter"});
    await compare();
    expect(await roomAccessPage(d,bob,[file.id])).toEqual([{id:file.id,role:"commenter",trashed:false}]);
    await unshare(d,ada,shareId);
    await compare();
    await trash(d,ada,root.id);
    await compare();
    expect(await roomAccessPage(d,ada,[file.id])).toEqual([{id:file.id,role:"manager",trashed:true}]);
    await expect(roomAccessPage(d,ada,Array(201).fill(file.id))).rejects.toMatchObject({code:"invalid"});
    await expect(roomAccessPage(d,ada,[root.id])).rejects.toMatchObject({code:"invalid"});
    await expect(roomAccessPage(d,agent(),ids)).rejects.toMatchObject({code:"forbidden"});
  });
  it("includes the entry for authorized people but never in a parent's link, agents, archive or implicit search", async () => {
    const { d, file, view, visible, parent, root, sub, expiresAt } = await create();
    expect((await view(ada)).folders[0]).toMatchObject({ id: root.id, limited: "root" });
    expect(sub.limited).toBe("child");
    for (const p of [bob, carol]) {
      expect((await view(p)).folders).toEqual([]);
      expect((await view(p)).total).toBe(1);
      expect((await library(d, p, { view: "search", query: "Payslips" })).files).toEqual([]);
    }
    for (const p of [bob, carol, agent()]) {
      await expect(listFolder(d, p, { folderId: root.id })).rejects.toThrow();
      await expect(getFile(d, p, file.id)).rejects.toThrow();
      await expect(readContent(d, p, file.id)).rejects.toThrow();
      await expect(readThumbnail(d, p, file.id)).rejects.toThrow();
      expect(await search(d, p, "Payslips")).toHaveLength(0);
      await expect(streamSelection(d, p, [root.id])).rejects.toThrow();
    }
    const grant = await share(d, ada, parent.id, { ...publicView, expiresAt });
    const token = grant.linkUrl!.slice(3);
    expect(JSON.stringify(await browseLink(d, token))).not.toContain("Payroll");
    await expect(browseLink(d, token, sub.id)).rejects.toThrow();
    await expect(linkedContent(d, token, file.id, {})).rejects.toThrow();
    const bytes = await (await streamSelection(d, bob, [parent.id])).text();
    expect(bytes).toContain(visible.name);
    expect(bytes).not.toContain(file.name);
    expect((await zipUrl(d, bob, parent.id)).files).toBe(1);
    await expect(zipUrl(d, ada, root.id)).rejects.toThrow();
    await expect(signedUrl(d, ada, file.id)).rejects.toThrow();
    await trash(d, bob, parent.id);
    expect((await getFile(d, ada, file.id)).file.trashedAt).toBeNull();
  });
  it("allows explicit internal membership, bars wider grants and removes inherited visibility immediately", async () => {
    const { d, root, sub, file, view, expiresAt } = await create();
    const { shareId } = await share(d, ada, root.id, addBob);
    expect((await view(bob)).folders[0]?.id).toBe(root.id);
    expect((await getFile(d, bob, file.id)).file.id).toBe(file.id);
    expect(await roomAccess(d, bob, file.id)).toMatchObject({ role: "editor" });
    expect(await sharingControls(d, bob, file.id)).toMatchObject({ limited: true, locked: true, canShare: false });
    const upload = await writeFile(d, bob, { name: "Receipts.md", folderId: sub.id, bytes: text("Receipts") });
    await expect(share(d, bob, upload.id, { ...addBob, grantee: { kind: "person", userId: CAROL } })).rejects.toThrow(/managers/);
    await expect(share(d, ada, root.id, { ...publicView, expiresAt })).rejects.toThrow(/workspace member/);
    await expect(share(d, ada, sub.id, { role: "viewer", grantee: { kind: "workspace", orgId: ORG } })).rejects.toThrow(/workspace member/);
    await expect(
      share(d, ada, file.id, { role: "viewer", grantee: { kind: "agent", agentId: "agt_00000000000000000000000000" } }),
    ).rejects.toThrow(/workspace member/);
    await expect(requestFiles(d, ada, sub.id, {})).rejects.toThrow(/workspace member/);
    await expect(
      command(
        d,
        ada,
        { op: "invite", id: sub.id, email: "carol@example.test", note: "", role: "viewer", expiresAt },
        { verifiedEmail: "ada@example.test" },
      ),
    ).rejects.toThrow(/workspace member/);
    await expect(unshare(d, bob, shareId)).rejects.toThrow(/managers/);
    await unshare(d, ada, shareId);
    expect((await view(bob)).folders).toEqual([]);
    await expect(readContent(d, bob, upload.id)).rejects.toThrow();
    await expect(readContent(d, bob, file.id)).rejects.toThrow();
  });
  it("requires explicit copies across boundaries and keeps recovery inside the same one", async () => {
    const { d, root, sub, file } = await create();
    const privateFolder = await createFolder(d, ada, { name: "Private", space: { kind: "private", userId: ADA }, parentId: null });
    await expect(moveFile(d, ada, file.id, privateFolder.id)).rejects.toThrow(/limited/);
    await expect(moveFolder(d, ada, root.id, privateFolder.id)).rejects.toThrow(/limited/);
    await expect(moveFolder(d, ada, sub.id, null)).rejects.toThrow(/limited/);
    await expect(moveFolder(d, ada, privateFolder.id, root.id)).rejects.toThrow(/limited/);
    expect((await planBulk(d, ada, { op: "move", files: [file.id], folderId: null })).refused).toHaveLength(1);
    await moveFile(d, ada, file.id, root.id);
    await trash(d, ada, root.id);
    await expect(restore(d, ada, file.id)).rejects.toThrow(/parent/);
    await restore(d, ada, root.id);
    expect((await getFile(d, ada, file.id)).file.folderId).toBe(root.id);
  });
  it("enforces the inherited manager-only rule on grant, promotion, revocation and public intake", async () => {
    const { d, parent, visible, expiresAt } = await create();
    const grant = await share(d, bob, visible.id, { ...publicView, expiresAt });
    await sharingControls(d, ada, parent.id, false);
    expect(await sharingControls(d, bob, visible.id)).toMatchObject({ locked: true, inherited: true, canShare: false });
    await expect(sharingControls(d, bob, parent.id, true)).rejects.toThrow();
    await expect(unshare(d, bob, grant.shareId)).rejects.toThrow(/managers/);
    await expect(share(d, bob, visible.id, addBob)).rejects.toThrow(/managers/);
    await expect(requestFiles(d, bob, parent.id, {})).rejects.toThrow(/managers/);
    const { shareId } = await share(d, ada, visible.id, addBob);
    await expect(updateGrant(d, bob, shareId, "viewer", null)).rejects.toThrow(/managers/);
    await sharingControls(d, ada, parent.id, true);
    await unshare(d, bob, grant.shareId);
    expect((await sharingControls(d, bob, visible.id)).canShare).toBe(true);
  });
});
