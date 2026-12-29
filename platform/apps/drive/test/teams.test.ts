import { describe, expect, it } from "vitest";
import { directory, library } from "../src/library.js";
import { DRIVE_EVENT_DATA, DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE, DRIVE_AUDIENCE, type DriveSpace } from "@admetos/contracts";
import { orgClaim } from "@admetos/conformance";
import { CollabServer, driveFileRooms, fileRoomId, memoryStore, type Principal as CollabPrincipal } from "@admetos/collab";
import {
  applyAccountsEvent,
  accessReport,
  applyBulkPlan,
  createFolder,
  fileRequest,
  getFile,
  listFolder,
  moveFile,
  planBulk,
  readContent,
  requestFiles,
  roomAccess,
  roomAccessPage,
  search,
  setQuota,
  share,
  startRequestUpload,
  startUpload,
  _test,
  purge,
  putPart,
  readLink,
  readThumbnail,
  renameFile,
  restore,
  restoreVersion,
  sharedWith,
  signedUrl,
  completeUpload,
  sweep,
  trash,
  unshare,
  writeFile,
} from "../src/drive.js";
import { ADA, agent, AGENT, BOB, CAROL, http, ORG, OTHER_ORG, person, text, world, type World } from "./harness.js";

/** Team spaces (ADR 0053 decision 19): one Accounts team's shared drive. */
const TEAM = "tem_0123456789abcdefghijklmnop";
const OTHER_TEAM = "tem_zyxwvutsrqponmlkjihgfedcba";
const NEVER = "tem_aaaaaaaaaaaaaaaaaaaaaaaaaa";
const space = (teamId = TEAM): DriveSpace => ({ kind: "team", teamId });

let seq = 0;
const envelope = (type: string, data: Record<string, unknown>, org = ORG) => ({ id: `evt_team${String(++seq).padStart(6, "0")}`, source: "adm://accounts", type: `com.admetos.accounts.${type}`, orgid: org, data: { org, by: ADA, ...data } });
const teamMade = (teamId = TEAM, org = ORG) => envelope("team.updated", { teamId, name: "Design" }, org);
const footing = (userId: string, teams: string[], membershipVersion: number, role = "member") => envelope("member.teams_changed", { userId, role, teams: [...teams].sort(), membershipVersion });
const teamGone = (teamId = TEAM) => envelope("team.deleted", { teamId });

/** A workspace with a team that Bob is in and Carol is not; Ada is an admin. */
async function withTeam(w: World = world()) {
  expect(await applyAccountsEvent(w.drive, teamMade())).toBe(true);
  expect(await applyAccountsEvent(w.drive, footing(BOB, [TEAM], 1))).toBe(true);
  return w;
}

describe("named team grants",()=>{
  it("tracks the live roster for files, nested folders, effective access and search",async()=>{
    const {drive}=await withTeam();
    const ada=person(ADA), bob=person(BOB), carol=person(CAROL);
    const folder=await createFolder(drive,ada,{space:{kind:"private",userId:ADA},parentId:null,name:"Budgets"});
    const f=await writeFile(drive,ada,{folderId:folder.id,name:"private-notes.md",bytes:text("budget")});
    const grant={kind:"team" as const,teamId:TEAM};
    await expect(share(drive,ada,f.id,{grantee:{kind:"team",teamId:NEVER},role:"editor"})).rejects.toThrow(/active team/);
    await expect(share(drive,agent(),f.id,{grantee:grant,role:"viewer"})).rejects.toThrow();
    const {shareId}=await share(drive,ada,folder.id,{grantee:grant,role:"commenter"});
    const received = async () => (await library(drive, bob, {view:"search", filters:{sharedBy:ADA,via:"folder"}})).order;
    expect(await received()).toEqual([f.id]);
    expect((await library(drive,bob,{view:"shared"})).folders.map(x=>x.id)).toEqual([folder.id]);
    expect((await library(drive,bob,{view:"search",query:"private-notes"})).files.map(x=>x.id)).toEqual([f.id]);
    expect((await accessReport(drive,bob,f.id)).sources).toEqual([{via:"teamFolder",role:"commenter"}]);
    expect((await accessReport(drive,bob,folder.id)).sources).toEqual([{via:"teamGrant",grant:shareId,role:"commenter"}]);
    await expect(renameFile(drive,bob,f.id,"x")).rejects.toThrow();
    await expect(getFile(drive,carol,f.id)).rejects.toThrow();
    const direct=await share(drive,ada,f.id,{grantee:grant,role:"editor"});
    expect((await accessReport(drive,bob,f.id)).without[direct.shareId]).toBe("commenter");
    expect((await sharedWith(drive,bob)).map(x=>x.id)).toEqual([f.id]);
    await applyAccountsEvent(drive,footing(BOB,[],2));
    await applyAccountsEvent(drive,footing(BOB,[TEAM],1));
    expect(await received()).toEqual([]);
    await expect(getFile(drive,bob,f.id)).rejects.toThrow();
    expect((await library(drive,bob,{view:"shared"})).folders).toEqual([]);
    expect((await library(drive,bob,{view:"search",query:"private"})).files).toEqual([]);
    expect(await sharedWith(drive,bob)).toEqual([]);
    await applyAccountsEvent(drive,footing(CAROL,[TEAM],3));
    await renameFile(drive,carol,f.id,"New budget.md");
    expect((await getFile(drive,ada,f.id)).shares[0]?.grantee).toEqual(grant);
    await applyAccountsEvent(drive,teamGone());
    expect((await getFile(drive,ada,f.id)).shares).toEqual([]);
    await expect(getFile(drive,carol,f.id)).rejects.toThrow();
  });
});

describe("team spaces", () => {
  it("loses the library Trash even when a separate grant survives leaving a team", async () => {
    const { drive } = await withTeam();
    const bob = { ...person(BOB), filesSession: "files:session" };
    const ada = person(ADA,"admin");
    const file = await writeFile(drive,ada,{name:"Report.txt",space:space(),bytes:text("Report")});
    await share(drive,ada,file.id,{grantee:{kind:"person",userId:BOB},role:"editor"});
    await trash(drive,ada,file.id);
    const query = { view:"search",filters:{in:"trash"},browse:{sort:"name",ascending:true} } as const;
    const set = await library(drive,bob,{...query,selection:{op:"start"}});
    expect(set.selection).toMatchObject({total:1,trash:true});
    const read = () => directory(drive,bob,{space:space(),selection:{op:"page",id:set.selection!.id,page:0}});
    expect((await read()).files[0]?.id).toBe(file.id);
    await applyAccountsEvent(drive,footing(BOB,[],2));
    expect(await library(drive,bob,query)).toMatchObject({total:0,order:[]});
    await expect(read()).rejects.toMatchObject({code:"conflict"});
    await restore(drive,ada,file.id);
    expect((await getFile(drive,bob,file.id)).file.id).toBe(file.id);
  });
  it("keeps room list access in sync with membership changes and archived libraries", async () => {
    const { drive } = await withTeam();
    const bob = person(BOB), manager = person(CAROL,"admin");
    const f = await writeFile(drive,bob,{name:"Room.txt",space:space(),bytes:text("Hello")});
    async function compare() {
      for (const p of [bob, manager, person(CAROL),person(ADA,"owner",OTHER_ORG)]) {
        const grant = await roomAccess(drive,p,f.id).catch(()=>null);
        expect(await roomAccessPage(drive,p,[f.id])).toEqual(grant ? [{id:f.id,role:grant.role,trashed:grant.trashed}] : []);
      }
    }
    await compare();
    await applyAccountsEvent(drive,footing(BOB,[],2));
    await compare();
    await applyAccountsEvent(drive,teamGone());
    await compare();
    expect(await roomAccessPage(drive,manager,[f.id])).toEqual([{id:f.id,role:"viewer",trashed:true}]);
  });
  it("let a member of the team edit, attributed to them, with events naming the space kind", async () => {
    const w = await withTeam();
    const folder = await createFolder(w.drive, person(BOB), { space: space(), parentId: null, name: "Briefs" });
    expect(folder.space).toEqual(space());
    const f = await writeFile(w.drive, person(BOB), { folderId: folder.id, name: "brief.txt", bytes: text("v1") });
    expect(f).toMatchObject({ space: space(), folderId: folder.id, createdBy: { type: "user", id: BOB } });
    const v2 = await writeFile(w.drive, person(BOB), { name: "brief.txt", bytes: text("v2"), replaceFileId: f.id });
    expect(v2.version).toBe(2);
    expect((await listFolder(w.drive, person(BOB), { space: space() })).folders.map((x) => x.name)).toEqual(["Briefs"]);
    expect((await search(w.drive, person(BOB), "brief")).map((x) => x.id)).toEqual([f.id]);
    expect(await roomAccess(w.drive, person(BOB), f.id)).toMatchObject({ role: "editor" });
    const created = w.outbox().find((e) => e.type === "com.admetos.drive.file.created")!;
    expect(created.data).toMatchObject({ space: "team", by: { type: "user", id: BOB } });
    expect(() => DRIVE_EVENT_DATA["com.admetos.drive.file.created"].parse(created.data)).not.toThrow();
    expect(w.audit().filter((a) => a.action === "file.created").map((a) => a.actor_id)).toEqual([BOB]);
    // A member edits but shares nothing outside the workspace: a link and a file request are a manager's.
    await expect(share(w.drive, person(BOB), f.id, { grantee: { kind: "link" }, role: "viewer", expiresAt: new Date(w.clock.t + 86_400_000).toISOString() })).rejects.toMatchObject({ code: "forbidden" });
    await expect(requestFiles(w.drive, person(BOB), folder.id, {})).rejects.toMatchObject({ code: "forbidden" });
  });

  it("answer a non-member the same not found for the space, a file, search and a room as for a team that does not exist", async () => {
    const w = await withTeam();
    const folder = await createFolder(w.drive, person(BOB), { space: space(), parentId: null, name: "Plans" });
    const f = await writeFile(w.drive, person(BOB), { folderId: folder.id, name: "roadmap.txt", bytes: text("the roadmap") });
    for (const teamId of [TEAM, NEVER]) {
      await expect(listFolder(w.drive, person(CAROL), { space: space(teamId) })).rejects.toMatchObject({ code: "not_found" });
      await expect(listFolder(w.drive, person(CAROL), { space: space(teamId), trashed: true })).rejects.toMatchObject({ code: "not_found" });
      await expect(createFolder(w.drive, person(CAROL), { space: space(teamId), parentId: null, name: "x" })).rejects.toMatchObject({ code: "not_found" });
      await expect(writeFile(w.drive, person(CAROL), { space: space(teamId), name: "x.txt", bytes: text("x") })).rejects.toMatchObject({ code: "not_found" });
    }
    await expect(listFolder(w.drive, person(CAROL), { folderId: folder.id })).rejects.toMatchObject({ code: "not_found" });
    await expect(getFile(w.drive, person(CAROL), f.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(readContent(w.drive, person(CAROL), f.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(roomAccess(w.drive, person(CAROL), f.id)).rejects.toMatchObject({ code: "not_found" });
    expect(await search(w.drive, person(CAROL), "roadmap")).toEqual([]);
    // Nor does the workspace's own space list it, and another workspace's admin reaches nothing.
    const top = await listFolder(w.drive, person(CAROL), {});
    expect([...top.folders, ...top.files].map((x) => x.id)).not.toContain(folder.id);
    await expect(getFile(w.drive, person(CAROL, "owner", OTHER_ORG), f.id)).rejects.toMatchObject({ code: "not_found" });
    // A team Accounts never named is no space at all, even to an admin.
    await expect(listFolder(w.drive, person(ADA, "admin"), { space: space(NEVER) })).rejects.toMatchObject({ code: "not_found" });
    await expect(createFolder(w.drive, person(ADA, "admin"), { space: space(NEVER), parentId: null, name: "x" })).rejects.toMatchObject({ code: "not_found" });
    // What is shared with them they reach, as with any other space.
    await share(w.drive, person(BOB), f.id, { grantee: { kind: "person", userId: CAROL }, role: "viewer" });
    expect((await getFile(w.drive, person(CAROL), f.id)).file.id).toBe(f.id);
    expect((await search(w.drive, person(CAROL), "roadmap")).map((x) => x.id)).toEqual([f.id]);
  });

  it("let the workspace's owners and admins manage every team space", async () => {
    const w = await withTeam();
    const folder = await createFolder(w.drive, person(BOB), { space: space(), parentId: null, name: "Inbox" });
    const f = await writeFile(w.drive, person(BOB), { folderId: folder.id, name: "a.txt", bytes: text("a") });
    for (const role of ["owner", "admin"] as const) {
      expect((await listFolder(w.drive, person(CAROL, role), { space: space() })).folders.map((x) => x.id)).toEqual([folder.id]);
      expect(await roomAccess(w.drive, person(CAROL, role), f.id)).toMatchObject({ role: "manager" });
    }
    const link = await share(w.drive, person(ADA, "admin"), f.id, { grantee: { kind: "link" }, role: "viewer", expiresAt: new Date(w.clock.t + 86_400_000).toISOString() });
    expect(link.linkUrl).toBeTruthy();
    const r = await requestFiles(w.drive, person(ADA, "admin"), folder.id, {});
    expect((await fileRequest(w.drive, r.token)).folderName).toBe("Inbox");
  });

  it("close to someone taken out of the team on their next call, newest change first, whatever an older token says", async () => {
    const w = await withTeam();
    const f = await writeFile(w.drive, person(BOB), { space: space(), name: "notes.txt", bytes: text("notes") });
    const plan = await planBulk(w.drive, person(BOB), { op: "trash", files: [f.id] });
    // In two teams at 2, then out of this one at 3; the footing replaces the teams whole.
    expect(await applyAccountsEvent(w.drive, teamMade(OTHER_TEAM))).toBe(true);
    expect(await applyAccountsEvent(w.drive, footing(BOB, [TEAM, OTHER_TEAM], 2))).toBe(true);
    expect(await applyAccountsEvent(w.drive, footing(BOB, [OTHER_TEAM], 3))).toBe(true);
    await expect(getFile(w.drive, person(BOB), f.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(listFolder(w.drive, person(BOB), { space: space() })).rejects.toMatchObject({ code: "not_found" });
    expect(await search(w.drive, person(BOB), "notes")).toEqual([]);
    expect((await listFolder(w.drive, person(BOB), { space: space(OTHER_TEAM) })).files).toEqual([]);
    // A plan made while they were in it changes nothing now.
    const applied = await applyBulkPlan(w.drive, person(BOB), { plan: plan.plan, digest: plan.digest, count: plan.count });
    expect(applied.applied).toEqual([]);
    expect(applied.skipped.map((s) => s.file)).toEqual([f.id]);
    // A footing from before, delivered late, puts nothing back.
    expect(await applyAccountsEvent(w.drive, footing(BOB, [TEAM, OTHER_TEAM], 2))).toBe(false);
    await expect(getFile(w.drive, person(BOB), f.id)).rejects.toMatchObject({ code: "not_found" });
    // Nor does a token minted before the change that still lists the team.
    const h = await http(w);
    const old = await h.iss.accessToken({ audience: DRIVE_AUDIENCE, sub: BOB, org: { ...orgClaim(ORG, "member"), membershipVersion: 2, teams: [TEAM, OTHER_TEAM].sort() }, scope: `${DRIVE_READ_SCOPE} ${DRIVE_WRITE_SCOPE}` });
    expect((await h.req(`/v1/files/${f.id}`, { headers: { authorization: `Bearer ${old}` } })).status).toBe(404);
    expect((await h.req(`/v1/files/${f.id}/content`, { headers: { authorization: `Bearer ${old}` } })).status).toBe(404);
    // Leaving the workspace ends every team; a footing from before the removal cannot bring one back.
    expect(await applyAccountsEvent(w.drive, envelope("member.removed", { memberId: "mem_bob00001", userId: BOB, role: "member", reason: "removed", membershipVersion: 4 }))).toBe(true);
    expect(w.raw.prepare("SELECT team_id FROM team_member WHERE user_id = ?").all(BOB)).toEqual([]);
    expect(await applyAccountsEvent(w.drive, footing(BOB, [OTHER_TEAM], 3))).toBe(false);
    await expect(listFolder(w.drive, person(BOB), { space: space(OTHER_TEAM) })).rejects.toMatchObject({ code: "not_found" });
  });

  it("apply only the newer of two footings handled at once, whichever read the mark first", async () => {
    const w = await withTeam();
    const f = await writeFile(w.drive, person(BOB), { space: space(), name: "x.txt", bytes: text("x") });
    // Both read the mark (1) before either writes; only the newer's writes may land.
    const out = await Promise.all([applyAccountsEvent(w.drive, footing(BOB, [], 3)), applyAccountsEvent(w.drive, footing(BOB, [TEAM], 2))]);
    expect(out).toEqual([true, true]);
    expect(w.raw.prepare("SELECT version FROM member_mark WHERE user_id = ?").get(BOB)).toEqual({ version: 3 });
    expect(w.raw.prepare("SELECT team_id FROM team_member WHERE user_id = ?").all(BOB)).toEqual([]);
    await expect(getFile(w.drive, person(BOB), f.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("keep a deleted team's files for the owners and admins alone, ending its shares and file requests in the same batch", async () => {
    const w = await withTeam();
    const folder = await createFolder(w.drive, person(BOB), { space: space(), parentId: null, name: "Deliveries" });
    const f = await writeFile(w.drive, person(BOB), { folderId: folder.id, name: "final.txt", bytes: text("final") });
    const shared = await share(w.drive, person(BOB), f.id, { grantee: { kind: "person", userId: CAROL }, role: "viewer" });
    const req = await requestFiles(w.drive, person(ADA, "admin"), folder.id, {});
    const open = await startRequestUpload(w.drive, req.token, { name: "late.txt", bytes: 4 });
    const room = fileRoomId(f.id)!;
    const collab = new CollabServer({ store: memoryStore(), files: driveFileRooms(w.service), events: { publish: async () => undefined }, now: () => w.clock.t, fileGrantTtlMs: 10_000 });
    const who = (id: string, role: "owner" | "admin" | "member" = "member"): CollabPrincipal => ({ orgId: ORG, id, kind: "person", name: id, role });
    const thread = await collab.createThread(who(BOB), room, { body: "Ready" });

    // Accounts publishes the members' footings without the team first; even unpublished, deletion ends access.
    expect(await applyAccountsEvent(w.drive, teamGone())).toBe(true);
    expect(w.raw.prepare("SELECT count(*) AS n FROM file WHERE space_kind = 'team'").get()).toEqual({ n: 1 });
    await expect(getFile(w.drive, person(BOB), f.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(getFile(w.drive, person(CAROL), f.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(collab.addComment(who(BOB), thread.id, "Still here?")).rejects.toMatchObject({ code: "not_found" });
    expect(await new Response((await readContent(w.drive, person(ADA, "admin"), f.id)).object.body).text()).toBe("final");
    expect((await listFolder(w.drive, person(ADA, "owner"), { space: space() })).folders.map((x) => x.id)).toEqual([folder.id]);
    // A read-only archive: its room takes no comments either.
    expect(await roomAccess(w.drive, person(ADA, "admin"), f.id)).toMatchObject({ role: "viewer", trashed: true });
    await expect(collab.addComment(who(ADA, "admin"), thread.id, "Archived")).rejects.toMatchObject({ code: "forbidden" });
    // Every share ended, each recorded with the change; the request's open upload ended and gave its space back.
    expect(w.raw.prepare("SELECT id FROM share").all()).toEqual([]);
    const unshared = w.audit().filter((a) => a.action.endsWith(".unshared"));
    expect(unshared.map((a) => [a.action, a.target, a.actor_id]).sort()).toEqual([["file.unshared", f.id, "accounts"], ["folder.unshared", folder.id, "accounts"]].sort());
    expect(w.raw.prepare("SELECT detail FROM audit_log WHERE action = 'file.unshared'").get()).toEqual({ detail: JSON.stringify({ share: shared.shareId, reason: "team_deleted" }) });
    await expect(fileRequest(w.drive, req.token)).rejects.toMatchObject({ code: "not_found" });
    expect(w.raw.prepare("SELECT status FROM upload WHERE id = ?").get(open.uploadId)).toEqual({ status: "aborted" });
    expect(w.usageRow()).toMatchObject({ reserved_bytes: 0 });
    // It takes nothing new, and a late event cannot bring the team or its members back.
    await expect(createFolder(w.drive, person(ADA, "admin"), { space: space(), parentId: null, name: "More" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(writeFile(w.drive, person(ADA, "admin"), { folderId: folder.id, name: "more.txt", bytes: text("m") })).rejects.toMatchObject({ code: "forbidden" });
    await expect(requestFiles(w.drive, person(ADA, "admin"), folder.id, {})).rejects.toMatchObject({ code: "forbidden" });
    expect(await applyAccountsEvent(w.drive, teamMade())).toBe(true);
    expect(await applyAccountsEvent(w.drive, footing(BOB, [TEAM], 5))).toBe(true);
    await expect(getFile(w.drive, person(BOB), f.id)).rejects.toMatchObject({ code: "not_found" });
    // A file moves only within its space, and nothing moves in an archive: the admins download what they keep.
    const elsewhere = await createFolder(w.drive, person(ADA, "admin"), { parentId: null, name: "Archive" });
    await expect(moveFile(w.drive, person(ADA, "admin"), f.id, elsewhere.id)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("make a deleted team's space a read-only archive: every change refused at the access check, reading and clearing out allowed", async () => {
    const w = await withTeam();
    const admin = person(ADA, "admin");
    const folder = await createFolder(w.drive, person(BOB), { space: space(), parentId: null, name: "Old" });
    const inner = await createFolder(w.drive, person(BOB), { space: space(), parentId: folder.id, name: "Inner" });
    const f = await writeFile(w.drive, person(BOB), { folderId: folder.id, name: "old.txt", bytes: text("v1") });
    await writeFile(w.drive, person(BOB), { name: "old.txt", bytes: text("v2"), replaceFileId: f.id });
    const binned = await writeFile(w.drive, person(BOB), { space: space(), name: "binned.txt", bytes: text("b") });
    await trash(w.drive, person(BOB), binned.id);
    const g = await writeFile(w.drive, person(BOB), { space: space(), name: "keep.txt", bytes: text("k") });
    const v1 = (await getFile(w.drive, person(BOB), f.id)).versions.at(-1)!.id;
    const link = await share(w.drive, admin, f.id, { grantee: { kind: "link" }, role: "viewer", expiresAt: new Date(w.clock.t + 86_400_000).toISOString() });
    const toCarol = await share(w.drive, admin, f.id, { grantee: { kind: "person", userId: CAROL }, role: "editor" });
    const toAgent = await share(w.drive, admin, folder.id, { grantee: { kind: "agent", agentId: AGENT.id }, role: "editor" });
    const plannedMove = await planBulk(w.drive, admin, { op: "move", files: [g.id], folderId: folder.id });
    // An upload begun before the deletion, and one finishing as the deletion lands, before its eager abort.
    const inflight = await startUpload(w.drive, person(BOB), { space: space(), folderId: null, name: "late.txt", bytes: 2 });
    await putPart(w.drive, inflight.uploadId, inflight.token, 1, text("hi"));
    const lagging = await startUpload(w.drive, person(BOB), { space: space(), folderId: null, name: "later.txt", bytes: 2 });
    await putPart(w.drive, lagging.uploadId, lagging.token, 1, text("yo"));

    w.raw.prepare("UPDATE team SET deleted_at = ? WHERE team_id = ?").run(w.clock.t, TEAM);
    await expect(completeUpload(w.drive, lagging.uploadId, lagging.token)).rejects.toMatchObject({ code: "forbidden" });
    expect(w.raw.prepare("SELECT status FROM upload WHERE id = ?").get(lagging.uploadId)).toEqual({ status: "aborted" });
    w.raw.prepare("UPDATE team SET deleted_at = NULL WHERE team_id = ?").run(TEAM);
    expect(await applyAccountsEvent(w.drive, teamGone())).toBe(true);
    expect(w.raw.prepare("SELECT status FROM upload WHERE id = ?").get(inflight.uploadId)).toEqual({ status: "aborted" });
    expect(w.raw.prepare("SELECT count(*) AS n FROM file WHERE name LIKE 'late%'").get()).toEqual({ n: 0 });
    expect(w.usageRow()).toMatchObject({ reserved_bytes: 0 });

    // Shares and links grant nothing, even rows left behind: put the ended ones back to prove it.
    const ended = w.raw.prepare("SELECT count(*) AS n FROM share").get() as { n: number };
    expect(ended.n).toBe(0);
    const restoreShare = (id: string, kind: string, target: string, grantee: string, gid: string, role: string, hash: string | null) =>
      w.raw
        .prepare("INSERT INTO share (id, org_id, target_kind, target_id, grantee_kind, grantee_id, role, link_hash, expires_at, created_by_type, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'user', ?, ?)")
        .run(id, ORG, kind, target, grantee, gid, role, hash, w.clock.t + 86_400_000, ADA, w.clock.t);
    const token = link.linkUrl!.split("/l/")[1]!;
    const { sha256Hex } = await import("../src/util.js");
    restoreShare(link.shareId, "file", f.id, "link", "", "viewer", await sha256Hex(token));
    restoreShare(toCarol.shareId, "file", f.id, "person", CAROL, "editor", null);
    restoreShare(toAgent.shareId, "folder", folder.id, "agent", AGENT.id, "editor", null);
    await expect(readLink(w.drive, token)).rejects.toMatchObject({ code: "not_found" });
    expect((await (await http(w)).req(`/l/${token}`)).status).toBe(404);
    await expect(getFile(w.drive, person(CAROL), f.id)).rejects.toMatchObject({ code: "not_found" });
    expect(await sharedWith(w.drive, person(CAROL))).toEqual([]);
    expect(await search(w.drive, person(CAROL), "old")).toEqual([]);
    await expect(getFile(w.drive, agent(), f.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(writeFile(w.drive, agent(), { folderId: folder.id, name: "x.txt", bytes: text("x") })).rejects.toMatchObject({ code: "not_found" });
    await expect(signedUrl(w.drive, person(CAROL), f.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(readThumbnail(w.drive, person(CAROL), f.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(roomAccess(w.drive, person(CAROL), f.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(unshare(w.drive, admin, toCarol.shareId)).rejects.toMatchObject({ code: "forbidden" });

    // Every change, by an admin, is refused by the access check.
    const refused = { code: "forbidden" };
    await expect(startUpload(w.drive, admin, { name: "old.txt", bytes: 1, replaceFileId: f.id })).rejects.toMatchObject(refused);
    await expect(writeFile(w.drive, admin, { name: "old.txt", bytes: text("v3"), replaceFileId: f.id })).rejects.toMatchObject(refused);
    await expect(restoreVersion(w.drive, admin, f.id, v1)).rejects.toMatchObject(refused);
    await expect(renameFile(w.drive, admin, f.id, "new.txt")).rejects.toMatchObject(refused);
    await expect(moveFile(w.drive, admin, f.id, inner.id)).rejects.toMatchObject(refused);
    await expect(moveFile(w.drive, admin, f.id, null)).rejects.toMatchObject(refused);
    await expect(createFolder(w.drive, admin, { space: space(), parentId: null, name: "New" })).rejects.toMatchObject(refused);
    await expect(createFolder(w.drive, admin, { parentId: folder.id, name: "New" })).rejects.toMatchObject(refused);
    await expect(writeFile(w.drive, admin, { space: space(), name: "new.txt", bytes: text("n") })).rejects.toMatchObject(refused);
    await expect(restore(w.drive, admin, binned.id)).rejects.toMatchObject(refused);
    await expect(share(w.drive, admin, f.id, { grantee: { kind: "link" }, role: "viewer", expiresAt: new Date(w.clock.t + 86_400_000).toISOString() })).rejects.toMatchObject(refused);
    await expect(share(w.drive, admin, folder.id, { grantee: { kind: "person", userId: CAROL }, role: "viewer" })).rejects.toMatchObject(refused);
    await expect(share(w.drive, admin, f.id, { grantee: { kind: "workspace", orgId: OTHER_ORG }, role: "viewer" })).rejects.toMatchObject(refused);
    await expect(requestFiles(w.drive, admin, folder.id, {})).rejects.toMatchObject(refused);
    // Bulk: a move or restore planned there is refused, a plan made before is skipped, and nothing lands there from outside.
    expect((await planBulk(w.drive, admin, { op: "move", files: [f.id], folderId: null })).refused).toEqual([{ file: f.id, reason: "forbidden" }]);
    expect((await planBulk(w.drive, admin, { op: "restore", files: [binned.id] })).refused).toEqual([{ file: binned.id, reason: "forbidden" }]);
    const outside = await writeFile(w.drive, admin, { name: "outside.txt", bytes: text("o") });
    await expect(planBulk(w.drive, admin, { op: "move", files: [outside.id], folderId: folder.id })).rejects.toMatchObject(refused);
    const late = await applyBulkPlan(w.drive, admin, { plan: plannedMove.plan, digest: plannedMove.digest, count: plannedMove.count });
    expect(late.applied).toEqual([]);
    expect((await getFile(w.drive, admin, g.id)).file.folderId).toBeNull();
    // The same over MCP.
    const h = await http(w);
    const t = await h.personToken(ADA, "admin");
    expect((await h.tool(t, "update_file", { file: `urn:admetos:drive:file:${f.id}`, text: "v3", idempotencyKey: "key-archive-1" })).structuredContent).toMatchObject({ error: "forbidden" });
    expect((await h.tool(t, "create_folder", { name: "x", team: TEAM })).structuredContent).toMatchObject({ error: "forbidden" });
    expect((await h.tool(t, "share_file", { file: `urn:admetos:drive:file:${f.id}`, granteeKind: "link", role: "viewer", expiresInDays: 7 })).structuredContent).toMatchObject({ error: "forbidden" });
    expect((await getFile(w.drive, admin, f.id)).file).toMatchObject({ name: "old.txt", version: 2, folderId: folder.id });

    // Owners and admins still read it, find it, download it, and clear it out.
    expect(await new Response((await readContent(w.drive, admin, f.id)).object.body).text()).toBe("v2");
    expect((await search(w.drive, admin, "old")).map((x) => x.id)).toEqual([f.id]);
    expect((await signedUrl(w.drive, admin, f.id, { download: true })).url).toContain(f.id);
    expect((await listFolder(w.drive, person(ADA, "owner"), { space: space(), trashed: true })).files.map((x) => x.id)).toEqual([binned.id]);
    await purge(w.drive, admin, binned.id);
    const bin = await planBulk(w.drive, admin, { op: "trash", files: [g.id] });
    expect((await applyBulkPlan(w.drive, admin, { plan: bin.plan, digest: bin.digest, count: bin.count })).applied).toEqual([g.id]);
    await trash(w.drive, admin, folder.id);
    await purge(w.drive, admin, f.id);
    expect(w.raw.prepare("SELECT count(*) AS n FROM file WHERE space_kind = 'team' AND trashed_at IS NULL").get()).toEqual({ n: 0 });
    // A member is no keeper.
    await expect(trash(w.drive, person(BOB), g.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("ask the uploader's access again when an upload is completed, and end it if they lost it", async () => {
    const w = await withTeam();
    const begin = async (p: Parameters<typeof startUpload>[1], input: Parameters<typeof startUpload>[2], body: string) => {
      const t = await startUpload(w.drive, p, input);
      await putPart(w.drive, t.uploadId, t.token, 1, text(body));
      return { ...t, key: (w.raw.prepare("SELECT object_key FROM upload WHERE id = ?").get(t.uploadId) as { object_key: string }).object_key };
    };
    const expectEnded = (t: { uploadId: string; key: string }) => {
      expect(w.raw.prepare("SELECT status FROM upload WHERE id = ?").get(t.uploadId)).toEqual({ status: "aborted" });
      expect(w.blobs.objects.has(t.key)).toBe(false);
    };
    const doc = await writeFile(w.drive, person(BOB), { space: space(), name: "doc.txt", bytes: text("v1") });
    const used = w.usageRow()!.used_bytes;

    // Taken out of the team while a replacement and a new file are under way: neither lands.
    const replacing = await begin(person(BOB), { name: "doc.txt", bytes: 2, replaceFileId: doc.id }, "v2");
    const adding = await begin(person(BOB), { space: space(), folderId: null, name: "new.txt", bytes: 3 }, "new");
    expect(await applyAccountsEvent(w.drive, footing(BOB, [], 2))).toBe(true);
    await expect(completeUpload(w.drive, replacing.uploadId, replacing.token)).rejects.toMatchObject({ code: "forbidden" });
    await expect(completeUpload(w.drive, adding.uploadId, adding.token)).rejects.toMatchObject({ code: "forbidden" });
    expectEnded(replacing);
    expectEnded(adding);
    expect(w.usageRow()).toMatchObject({ used_bytes: used, reserved_bytes: 0 });
    expect((await getFile(w.drive, person(ADA, "admin"), doc.id)).file.version).toBe(1);

    // A share revoked under a ticket, and a share lowered to view.
    const viaShare = await share(w.drive, person(ADA, "admin"), doc.id, { grantee: { kind: "person", userId: CAROL }, role: "editor" });
    const carol = await begin(person(CAROL), { name: "doc.txt", bytes: 2, replaceFileId: doc.id }, "c2");
    await unshare(w.drive, person(ADA, "admin"), viaShare.shareId);
    await expect(completeUpload(w.drive, carol.uploadId, carol.token)).rejects.toMatchObject({ code: "forbidden" });
    expectEnded(carol);
    const editing = await share(w.drive, person(ADA, "admin"), doc.id, { grantee: { kind: "person", userId: CAROL }, role: "editor" });
    const lowered = await begin(person(CAROL), { name: "doc.txt", bytes: 2, replaceFileId: doc.id }, "c3");
    await unshare(w.drive, person(ADA, "admin"), editing.shareId);
    await share(w.drive, person(ADA, "admin"), doc.id, { grantee: { kind: "person", userId: CAROL }, role: "viewer" });
    await expect(completeUpload(w.drive, lowered.uploadId, lowered.token)).rejects.toMatchObject({ code: "forbidden" });
    expectEnded(lowered);

    // The cron asks the same of a completion a crash left behind.
    expect(await applyAccountsEvent(w.drive, footing(BOB, [TEAM], 3))).toBe(true);
    const stranded = await begin(person(BOB), { name: "doc.txt", bytes: 2, replaceFileId: doc.id }, "v9");
    w.raw.prepare("UPDATE upload SET status = 'completing', completing_at = ? WHERE id = ?").run(w.clock.t, stranded.uploadId);
    expect(await applyAccountsEvent(w.drive, footing(BOB, [], 4))).toBe(true);
    w.clock.t += 6 * 60_000;
    await sweep(w.drive);
    expectEnded(stranded);
    expect((await getFile(w.drive, person(ADA, "admin"), doc.id)).file.version).toBe(1);
    expect(w.usageRow()).toMatchObject({ used_bytes: used, reserved_bytes: 0 });

    // An admin made a member while uploading into a team they are not in: their role as it is now decides.
    const admin = await begin(person(ADA, "admin"), { space: space(), folderId: null, name: "admin.txt", bytes: 2 }, "ad");
    expect(await applyAccountsEvent(w.drive, envelope("member.role_changed", { memberId: "mem_ada00001", userId: ADA, role: "member", previousRole: "admin", membershipVersion: 7 }))).toBe(true);
    await expect(completeUpload(w.drive, admin.uploadId, admin.token)).rejects.toMatchObject({ code: "forbidden" });
    expectEnded(admin);

    // Still in reach, it lands.
    expect(await applyAccountsEvent(w.drive, footing(BOB, [TEAM], 5))).toBe(true);
    const fine = await begin(person(BOB), { name: "doc.txt", bytes: 2, replaceFileId: doc.id }, "ok");
    expect((await completeUpload(w.drive, fine.uploadId, fine.token)).version).toBe(2);
  });

  it("charge a team space's bytes to the workspace's quota", async () => {
    const w = await withTeam();
    await writeFile(w.drive, person(BOB), { space: space(), name: "a.txt", bytes: text("12345") });
    await writeFile(w.drive, person(BOB), { space: { kind: "workspace" }, name: "b.txt", bytes: text("123") });
    expect(w.usageRow()).toMatchObject({ used_bytes: 8 });
    await setQuota(w.drive, person(ADA, "admin"), 10);
    await expect(startUpload(w.drive, person(BOB), { space: space(), folderId: null, name: "c.txt", bytes: 3 })).rejects.toMatchObject({ code: "quota_exceeded" });
  });

  it("refuse an agent that nothing was shared with, and give it only what is", async () => {
    const w = await withTeam();
    const f = await writeFile(w.drive, person(BOB), { space: space(), name: "spec.txt", bytes: text("spec") });
    await expect(listFolder(w.drive, agent(), { space: space() })).rejects.toMatchObject({ code: "not_found" });
    await expect(writeFile(w.drive, agent(), { space: space(), name: "x.txt", bytes: text("x") })).rejects.toMatchObject({ code: "not_found" });
    await expect(getFile(w.drive, agent(), f.id)).rejects.toMatchObject({ code: "not_found" });
    expect(await search(w.drive, agent(), "spec")).toEqual([]);
    // A footing never names an agent; a share does.
    await share(w.drive, person(BOB), f.id, { grantee: { kind: "agent", agentId: AGENT.id }, role: "editor" });
    expect((await getFile(w.drive, agent(), f.id)).level).toBe(_test.EDITOR);
    await expect(listFolder(w.drive, agent(), { space: space() })).rejects.toMatchObject({ code: "not_found" });
    // Over MCP too: the tool names the team, and Drive answers the same.
    const h = await http(w);
    const token = await h.agentToken();
    expect((await h.tool(token, "list_files", { team: TEAM })).structuredContent).toMatchObject({ error: "not_found" });
    expect((await h.tool(token, "create_folder", { name: "x", team: TEAM })).structuredContent).toMatchObject({ error: "not_found" });
  });

  it("let a member's own assistant use the team over MCP", async () => {
    const w = await withTeam();
    const h = await http(w);
    const token = await h.personToken(BOB, "member");
    const made = await h.tool(token, "create_file", { name: "notes.md", team: TEAM, text: "# Notes", idempotencyKey: "key-notes-1" });
    expect(made.isError).toBeFalsy();
    const listed = await h.tool(token, "list_files", { team: TEAM });
    expect((listed.structuredContent.files as { name: string }[]).map((x) => x.name)).toEqual(["notes.md"]);
    expect((await h.tool(await h.personToken(CAROL, "member"), "list_files", { team: TEAM })).structuredContent).toMatchObject({ error: "not_found" });
  });

  it("ignore team events naming another workspace, and learn a team from a footing that names it", async () => {
    const w = world();
    expect(await applyAccountsEvent(w.drive, { ...teamMade(), orgid: OTHER_ORG })).toBe(false);
    expect(w.raw.prepare("SELECT count(*) AS n FROM team").get()).toEqual({ n: 0 });
    // A team made before Drive consumed team events is known once a member's footing names it.
    expect(await applyAccountsEvent(w.drive, footing(BOB, [TEAM], 1))).toBe(true);
    expect((await createFolder(w.drive, person(BOB), { space: space(), parentId: null, name: "F" })).space).toEqual(space());
  });
});
