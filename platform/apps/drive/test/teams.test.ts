import { describe, expect, it } from "vitest";
import { DRIVE_EVENT_DATA, DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE, DRIVE_AUDIENCE, type DriveSpace } from "@admetos/contracts";
import { orgClaim } from "@admetos/conformance";
import { CollabServer, driveFileRooms, fileRoomId, memoryStore, type Principal as CollabPrincipal } from "@admetos/collab";
import {
  applyAccountsEvent,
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
  search,
  setQuota,
  share,
  startRequestUpload,
  startUpload,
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

describe("team spaces", () => {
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
    expect(await roomAccess(w.drive, person(ADA, "admin"), f.id)).toMatchObject({ role: "manager" });
    // Every share ended, each recorded with the change; the request's open upload ended and gave its space back.
    expect(w.raw.prepare("SELECT id FROM share").all()).toEqual([]);
    const unshared = w.audit().filter((a) => a.action.endsWith(".unshared"));
    expect(unshared.map((a) => [a.action, a.target, a.actor_id]).sort()).toEqual([["file.unshared", f.id, "accounts"], ["folder.unshared", folder.id, "accounts"]].sort());
    expect(w.raw.prepare("SELECT detail FROM audit_log WHERE action = 'file.unshared'").get()).toEqual({ detail: JSON.stringify({ share: shared.shareId, reason: "team_deleted" }) });
    await expect(fileRequest(w.drive, req.token)).rejects.toMatchObject({ code: "not_found" });
    expect(w.raw.prepare("SELECT status FROM upload WHERE id = ?").get(open.uploadId)).toEqual({ status: "aborted" });
    expect(w.usageRow()).toMatchObject({ reserved_bytes: 0 });
    // It takes nothing new, and a late event cannot bring the team or its members back.
    await expect(createFolder(w.drive, person(ADA, "admin"), { space: space(), parentId: null, name: "More" })).rejects.toMatchObject({ code: "conflict" });
    await expect(writeFile(w.drive, person(ADA, "admin"), { folderId: folder.id, name: "more.txt", bytes: text("m") })).rejects.toMatchObject({ code: "conflict" });
    await expect(requestFiles(w.drive, person(ADA, "admin"), folder.id, {})).rejects.toMatchObject({ code: "conflict" });
    expect(await applyAccountsEvent(w.drive, teamMade())).toBe(true);
    expect(await applyAccountsEvent(w.drive, footing(BOB, [TEAM], 5))).toBe(true);
    await expect(getFile(w.drive, person(BOB), f.id)).rejects.toMatchObject({ code: "not_found" });
    // A file moves only within its space, so the admins keep it there, or take a copy.
    const elsewhere = await createFolder(w.drive, person(ADA, "admin"), { parentId: null, name: "Archive" });
    await expect(moveFile(w.drive, person(ADA, "admin"), f.id, elsewhere.id)).rejects.toMatchObject({ code: "invalid" });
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
    expect((await getFile(w.drive, agent(), f.id)).level).toBe(2);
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
