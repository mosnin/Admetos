import { describe, expect, it } from "vitest";
import { command } from "../src/commands.js";
import type { ReceiptReplies } from "@admetos/contracts";
import { DRIVE_EVENT_DATA, DRIVE_PART_BYTES, DRIVE_REQUEST } from "@admetos/contracts";
import { memoryLimiter } from "@admetos/sdk/ratelimit";
import {
  abortRequestUpload,
  _test,
  applyAccountsEvent,
  completeRequestUpload,
  completeUpload,
  createFolder,
  fileRequest,
  getFile,
  listFolder,
  moveFile,
  purge,
  putPart,
  readContent,
  readLink,
  requestFiles,
  requestPutPart,
  requestUploadStatus,
  setQuota,
  share,
  startRequestUpload,
  startUpload,
  sweep,
  trash,
  unshare,
  uploadStatus,
  writeFile,
  type Drive,
} from "../src/drive.js";
import { createApp } from "../src/app.js";
import { driveService } from "../src/service.js";
import { ADA, agent, appP, BOB, CAROL, ORG, person, text, world, type World } from "./harness.js";

const DAY = 86_400_000;

/** A workspace folder with a file request on it, made by Ada. */
async function requested(w: World, input: Parameters<typeof requestFiles>[3] = {}) {
  const folder = await createFolder(w.drive, person(ADA), { parentId: null, name: "Receipts" });
  const r = await requestFiles(w.drive, person(ADA), folder.id, input);
  return { folder, ...r };
}

/** Send one small file through a request, the way the upload page does. */
async function send(d: Drive, token: string, name: string, s: string) {
  const bytes = text(s);
  const t = await startRequestUpload(d, token, { name, bytes: bytes.length });
  await requestPutPart(d, token, t.uploadId, t.token, 1, bytes);
  return { ticket: t, receipt: await completeRequestUpload(d, token, t.uploadId, t.token) };
}

const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

describe("file requests", () => {
  it("lands what a holder sends in the folder, attributed to the request, with the usual events and audit", async () => {
    const w = world();
    const { folder, shareId, token, expiresAt } = await requested(w, { note: "Q4 receipts" });
    expect(token).toMatch(/^dfr_/);
    expect(Date.parse(expiresAt) - w.clock.t).toBe(DRIVE_REQUEST.defaultDays * DAY);
    // Only the digest is kept.
    const row = w.raw.prepare("SELECT * FROM share WHERE id = ?").get(shareId) as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row).toMatchObject({ role: "upload", grantee_kind: "link", target_kind: "folder", note: "Q4 receipts", max_files: DRIVE_REQUEST.files.default, max_bytes: DRIVE_REQUEST.bytes.default });

    expect(await fileRequest(w.drive, token)).toEqual({ folderName: "Receipts", note: "Q4 receipts", expiresAt });
    w.outbox().splice(0);
    const before = w.outbox().length;
    const { receipt } = await send(w.drive, token, "taxi.txt", "taxi 12.40");
    expect(receipt).toEqual({ name: "taxi.txt", bytes: 10, blocked: false });

    const listed = await listFolder(w.drive, person(ADA), { folderId: folder.id });
    expect(listed.files).toHaveLength(1);
    const f = listed.files[0]!;
    expect(f).toMatchObject({ name: "taxi.txt", folderId: folder.id, space: { kind: "workspace" }, createdBy: { type: "link", id: shareId }, scan: "clean" });
    expect(await new Response((await readContent(w.drive, person(ADA), f.id)).object.body).text()).toBe("taxi 12.40");
    expect(w.usageRow()).toMatchObject({ used_bytes: 10, reserved_bytes: 0 });

    const events = w.outbox().slice(before);
    expect(events.map((e) => e.type)).toEqual(["com.admetos.drive.file.created"]);
    expect(events[0]!.data).toMatchObject({ by: { type: "link", id: shareId } });
    expect(() => DRIVE_EVENT_DATA["com.admetos.drive.file.created"].parse(events[0]!.data)).not.toThrow();
    expect(w.audit().filter((a) => a.actor_type === "link").map((a) => [a.action, a.actor_id])).toEqual([["file.created", shareId]]);
    expect(w.audit().find((a) => a.action === "folder.shared")).toMatchObject({ actor_type: "user", actor_id: ADA, target: folder.id });
    expect((await getFile(w.drive, person(ADA), f.id)).shares).toEqual([]);
    expect((w.raw.prepare("SELECT used_files, used_bytes FROM share WHERE id = ?").get(shareId) as Record<string, number>)).toEqual({ used_files: 1, used_bytes: 10 });
  });

  it("expires a completed ticket while the file request still accepts new submissions", async () => {
    const w = world();
    const { token } = await requested(w, { expiresAt: new Date(w.clock.t + 7 * DAY).toISOString() });
    const { ticket } = await send(w.drive, token, "First.txt", "first");
    w.clock.t = Date.parse(ticket.expiresAt);
    await expect(requestUploadStatus(w.drive, token, ticket.uploadId, ticket.token)).rejects.toMatchObject({ code: "not_found" });
    await expect(completeRequestUpload(w.drive, token, ticket.uploadId, ticket.token)).rejects.toMatchObject({ code: "not_found" });
    expect((await send(w.drive, token, "Second.txt", "second")).receipt).toEqual({ name: "Second.txt", bytes: 6, blocked: false });
  });

  it("tells a holder nothing about the folder beyond its name, not even what they sent", async () => {
    const w = world();
    const { folder, token } = await requested(w);
    const secret = await writeFile(w.drive, person(ADA), { folderId: folder.id, name: "salaries.xlsx", bytes: text("secret numbers") });
    // A clash with an existing name is a new file, and the answer is the same as without one.
    const { ticket, receipt } = await send(w.drive, token, "salaries.xlsx", "my own");
    expect(receipt).toEqual({ name: "salaries.xlsx", bytes: 6, blocked: false });
    expect(JSON.stringify(ticket)).not.toMatch(/fil_|ver_|salaries|Receipts/);
    const status = await requestUploadStatus(w.drive, token, ticket.uploadId, ticket.token);
    expect(Object.keys(status).sort()).toEqual(["expiresAt", "parts", "received", "status"]);
    expect(JSON.stringify(status)).not.toMatch(/fil_|ver_/);
    const files = (await listFolder(w.drive, person(ADA), { folderId: folder.id })).files;
    expect(files.map((f) => f.name)).toEqual(["salaries.xlsx", "salaries.xlsx"]);
    expect(await new Response((await readContent(w.drive, person(ADA), secret.id)).object.body).text()).toBe("secret numbers");
    // Identical bytes to a file already there still answer only the receipt.
    expect((await send(w.drive, token, "copy.txt", "secret numbers")).receipt).toEqual({ name: "copy.txt", bytes: 14, blocked: false });

    // The upload's own credential opens nothing on the ordinary routes, not even its status.
    await expect(uploadStatus(w.drive, ticket.uploadId, ticket.token)).rejects.toMatchObject({ code: "not_found" });
    await expect(putPart(w.drive, ticket.uploadId, ticket.token, 1, text("x"))).rejects.toMatchObject({ code: "not_found" });
    // A request token is not a view link.
    await expect(readLink(w.drive, token)).rejects.toMatchObject({ code: "not_found" });
    expect(await fileRequest(w.drive, token)).toEqual({ folderName: "Receipts", note: null, expiresAt: expect.any(String) });
  });

  it("answers an expired, revoked, wrong or malformed token, and a token for another request's upload, with the same not found", async () => {
    const w = world();
    const a = await requested(w, { expiresAt: new Date(w.clock.t + DAY).toISOString() });
    const b = await requestFiles(w.drive, person(ADA), a.folder.id, {});
    const t = await startRequestUpload(w.drive, a.token, { name: "x.txt", bytes: 1 });
    const gone = { code: "not_found", message: "No such request" };
    await expect(fileRequest(w.drive, "dfr_" + "x".repeat(40))).rejects.toMatchObject(gone);
    await expect(fileRequest(w.drive, "nonsense")).rejects.toMatchObject(gone);
    await expect(requestPutPart(w.drive, b.token, t.uploadId, t.token, 1, text("x"))).rejects.toMatchObject({ code: "not_found" });
    await unshare(w.drive, person(ADA), b.shareId);
    await expect(fileRequest(w.drive, b.token)).rejects.toMatchObject(gone);
    await expect(startRequestUpload(w.drive, b.token, { name: "y", bytes: 1 })).rejects.toMatchObject(gone);
    w.clock.t += DAY;
    await expect(fileRequest(w.drive, a.token)).rejects.toMatchObject(gone);
    await expect(requestPutPart(w.drive, a.token, t.uploadId, t.token, 1, text("x"))).rejects.toMatchObject(gone);

    // Over HTTP every one of them is the same 404 body.
    const app = createApp({ drive: w.drive, verifyAgent: () => Promise.reject(new Error("no")), verifyAccess: () => Promise.reject(new Error("no")) });
    const bodies = new Set<string>();
    for (const tok of [a.token, b.token, "dfr_" + "y".repeat(40), "nonsense"]) {
      const res = await app.request(`https://drive.test/r/${tok}`);
      expect(res.status).toBe(404);
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);
  });

  it("holds its caps when uploads start at once, and gives back what an aborted or expired upload took", async () => {
    const w = world();
    const { token, shareId } = await requested(w, { maxFiles: 3, maxBytes: 100 });
    const tries = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => startRequestUpload(w.drive, token, { name: `f${i}`, bytes: 10 })));
    const ok = tries.filter((r) => r.status === "fulfilled");
    expect(ok).toHaveLength(3);
    for (const r of tries) if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "quota_exceeded" });
    const used = () => w.raw.prepare("SELECT used_files, used_bytes FROM share WHERE id = ?").get(shareId) as { used_files: number; used_bytes: number };
    expect(used()).toEqual({ used_files: 3, used_bytes: 30 });
    const [first, second] = ok.map((r) => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof startRequestUpload>>>).value);
    await abortRequestUpload(w.drive, token, first!.uploadId, first!.token);
    expect(used()).toEqual({ used_files: 2, used_bytes: 20 });
    // Bytes are capped as well as files.
    await expect(startRequestUpload(w.drive, token, { name: "big", bytes: 81 })).rejects.toMatchObject({ code: "quota_exceeded" });
    await startRequestUpload(w.drive, token, { name: "fits", bytes: 80 });
    expect(used()).toEqual({ used_files: 3, used_bytes: 100 });
    // An upload left open past its day is swept and gives its share back.
    w.clock.t += 25 * 3600_000;
    await sweep(w.drive);
    expect(used()).toEqual({ used_files: 0, used_bytes: 0 });
    await expect(requestPutPart(w.drive, token, second!.uploadId, second!.token, 1, new Uint8Array(10))).rejects.toMatchObject({ code: "upload_closed" });
    expect(w.usageRow()).toMatchObject({ reserved_bytes: 0 });
  });

  it("stops when its folder is trashed, even mid-upload, and when its maker leaves the workspace", async () => {
    const w = world();
    const { folder, token } = await requested(w);
    const t = await startRequestUpload(w.drive, token, { name: "late.txt", bytes: 4 });
    await requestPutPart(w.drive, token, t.uploadId, t.token, 1, text("late"));
    await trash(w.drive, person(ADA), folder.id);
    await expect(fileRequest(w.drive, token)).rejects.toMatchObject({ code: "not_found" });
    await expect(completeRequestUpload(w.drive, token, t.uploadId, t.token)).rejects.toMatchObject({ code: "not_found" });

    const other = await createFolder(w.drive, person(BOB), { parentId: null, name: "Bob's" });
    const r = await requestFiles(w.drive, person(BOB), other.id, {});
    expect((await fileRequest(w.drive, r.token)).folderName).toBe("Bob's");
    const left = { id: "evt_left0002", source: "adm://accounts", type: "com.admetos.accounts.member.removed", orgid: ORG, data: { org: ORG, memberId: "mem_bob00001", userId: BOB, role: "member", reason: "removed", by: ADA } };
    expect(await applyAccountsEvent(w.drive, left)).toBe(true);
    await expect(fileRequest(w.drive, r.token)).rejects.toMatchObject({ code: "not_found" });
  });

  it("is ended for good by its maker leaving, and stays ended when they come back; an older removal ends nothing", async () => {
    const w = world();
    const ev = (id: string, type: string, data: Record<string, unknown>) => ({ id, source: "adm://accounts", type: `com.admetos.accounts.${type}`, orgid: ORG, data: { org: ORG, userId: BOB, by: ADA, ...data } });
    const removed = (id: string, version: number) => ev(id, "member.removed", { memberId: "mem_bob00001", role: "member", reason: "removed", membershipVersion: version });
    const role = (id: string, version: number) => ev(id, "member.role_changed", { memberId: "mem_bob00001", role: "member", previousRole: "member", membershipVersion: version });
    const folder = await createFolder(w.drive, person(BOB), { parentId: null, name: "Inbox" });
    const r = await requestFiles(w.drive, person(BOB), folder.id, {});
    const open = await startRequestUpload(w.drive, r.token, { name: "a.txt", bytes: 4 });
    const mine = await startUpload(w.drive, person(BOB), { folderId: folder.id, name: "mine.txt", bytes: 2 });
    await putPart(w.drive, mine.uploadId, mine.token, 1, text("hi"));

    // A removal older than the mark (they came back at 3 already) revokes nothing.
    expect(await applyAccountsEvent(w.drive, role("evt_rj000001", 3))).toBe(true);
    expect(await applyAccountsEvent(w.drive, removed("evt_rj000002", 2))).toBe(false);
    expect((await fileRequest(w.drive, r.token)).folderName).toBe("Inbox");
    expect(w.raw.prepare("SELECT status FROM upload WHERE id = ?").get(open.uploadId)).toEqual({ status: "open" });
    expect(w.audit().filter((a) => a.action === "folder.unshared")).toEqual([]);

    // Leaving at 4 revokes it in the same batch, recorded, and ends its open upload and their own.
    expect(await applyAccountsEvent(w.drive, removed("evt_rj000003", 4))).toBe(true);
    expect(w.raw.prepare("SELECT 1 FROM share WHERE id = ?").get(r.shareId)).toBeUndefined();
    expect(w.raw.prepare("SELECT target, actor_id, detail FROM audit_log WHERE action = 'folder.unshared'").all()).toEqual([{ target: folder.id, actor_id: "accounts", detail: JSON.stringify({ share: r.shareId, reason: "member_removed" }) }]);
    expect(w.raw.prepare("SELECT status FROM upload WHERE id IN (?, ?) ORDER BY id").all(open.uploadId, mine.uploadId)).toEqual([{ status: "aborted" }, { status: "aborted" }]);
    expect(w.usageRow()).toMatchObject({ reserved_bytes: 0 });
    await expect(fileRequest(w.drive, r.token)).rejects.toMatchObject({ code: "not_found" });

    // Back, and a newer role change on top: the old token stays refused; a new request works.
    expect(await applyAccountsEvent(w.drive, role("evt_rj000004", 5))).toBe(true);
    expect(await applyAccountsEvent(w.drive, role("evt_rj000005", 6))).toBe(true);
    await expect(fileRequest(w.drive, r.token)).rejects.toMatchObject({ code: "not_found" });
    await expect(startRequestUpload(w.drive, r.token, { name: "b.txt", bytes: 4 })).rejects.toMatchObject({ code: "not_found" });
    await expect(completeUpload(w.drive, mine.uploadId, mine.token)).rejects.toMatchObject({ code: "upload_closed" });
    const again = await requestFiles(w.drive, person(BOB), folder.id, {});
    expect((await fileRequest(w.drive, again.token)).folderName).toBe("Inbox");
  });

  it("revokes on a role change by the same rule a request is made by, for every kind of space and role", async () => {
    const w = world();
    const ev = (id: string, type: string, data: Record<string, unknown>) => ({ id, source: "adm://accounts", type: `com.admetos.accounts.${type}`, orgid: ORG, data: { org: ORG, by: ADA, ...data } });
    const TEAM = "tem_0123456789abcdefghijklmnop";
    const GONE = "tem_zyxwvutsrqponmlkjihgfedcba";
    expect(await applyAccountsEvent(w.drive, ev("evt_grid0001", "team.updated", { teamId: TEAM, name: "A" }))).toBe(true);
    expect(await applyAccountsEvent(w.drive, ev("evt_grid0002", "team.updated", { teamId: GONE, name: "B" }))).toBe(true);
    expect(await applyAccountsEvent(w.drive, ev("evt_grid0003", "member.teams_changed", { userId: BOB, role: "member", teams: [GONE, TEAM].sort(), membershipVersion: 1 }))).toBe(true);
    const folders = [
      await createFolder(w.drive, person(BOB), { parentId: null, name: "workspace" }),
      await createFolder(w.drive, person(BOB), { space: { kind: "private", userId: BOB }, parentId: null, name: "own" }),
      await createFolder(w.drive, person(CAROL), { space: { kind: "private", userId: CAROL }, parentId: null, name: "carol" }),
      await createFolder(w.drive, person(ADA), { space: { kind: "private", userId: ADA }, parentId: null, name: "ada, departed" }),
      await createFolder(w.drive, person(BOB), { space: { kind: "team", teamId: TEAM }, parentId: null, name: "team" }),
      await createFolder(w.drive, person(BOB), { space: { kind: "team", teamId: GONE }, parentId: null, name: "deleted team" }),
      await createFolder(w.drive, appP(), { parentId: null, name: "app" }),
    ];
    // Shared with Bob as an editor everywhere: a share never makes anyone a manager.
    for (const f of folders.slice(2)) w.raw.prepare("INSERT INTO share (id, org_id, target_kind, target_id, grantee_kind, grantee_id, role, created_by_type, created_by, created_at) VALUES (?, ?, 'folder', ?, 'person', ?, 'editor', 'user', ?, ?)").run(`shr_grid${f.id.slice(4, 20)}`, ORG, f.id, BOB, ADA, w.clock.t);
    expect(await applyAccountsEvent(w.drive, ev("evt_grid0004", "member.removed", { userId: ADA, memberId: "mem_ada00001", role: "member", reason: "left" }))).toBe(true);
    expect(await applyAccountsEvent(w.drive, ev("evt_grid0005", "team.deleted", { teamId: GONE }))).toBe(true);
    for (const role of ["member", "admin", "owner"] as const) {
      for (const f of folders) {
        const node = { kind: "folder" as const, id: f.id, org_id: ORG, space_kind: f.space.kind, space_ref: "userId" in f.space ? f.space.userId : "teamId" in f.space ? f.space.teamId : "appId" in f.space ? f.space.appId : "", parent: null };
        const may = _test.mayLink("person", await _test.levelOn(w.drive, person(BOB, role), node), f.space.kind);
        const lost = w.raw.prepare(`SELECT ${_test.requestsLostSql(role !== "member")} AS lost FROM (SELECT ? AS target_id, ? AS created_by) s`).get(f.id, BOB) as { lost: number };
        expect([role, f.name, lost.lost === 0]).toEqual([role, f.name, may]);
      }
    }
  });

  it("ends when its maker's role no longer lets them make it, newest change first", async () => {
    const w = world();
    // A departed member's private folder: only an owner or admin reaches it.
    const folder = await createFolder(w.drive, person(BOB), { space: { kind: "private", userId: BOB }, parentId: null, name: "Bob's" });
    const left = { id: "evt_left0003", source: "adm://accounts", type: "com.admetos.accounts.member.removed", orgid: ORG, data: { org: ORG, memberId: "mem_bob00001", userId: BOB, role: "member", reason: "removed", by: ADA, membershipVersion: 2 } };
    expect(await applyAccountsEvent(w.drive, left)).toBe(true);
    const { shareId, token } = await requestFiles(w.drive, person(CAROL, "admin"), folder.id, {});
    const roleChange = (id: string, role: string, previousRole: string, version: number) => ({
      id,
      source: "adm://accounts",
      type: "com.admetos.accounts.member.role_changed",
      orgid: ORG,
      data: { org: ORG, memberId: "mem_carol001", userId: CAROL, role, previousRole, by: ADA, membershipVersion: version },
    });
    // Made owner at 5: the request stands, now held to the owner's rule.
    expect(await applyAccountsEvent(w.drive, roleChange("evt_role0001", "owner", "admin", 5))).toBe(true);
    expect((await fileRequest(w.drive, token)).folderName).toBe("Bob's");
    const open = await startRequestUpload(w.drive, token, { name: "a.txt", bytes: 4 });
    // An older demotion, delivered late, changes nothing.
    expect(await applyAccountsEvent(w.drive, roleChange("evt_role0002", "member", "admin", 4))).toBe(false);
    expect((await fileRequest(w.drive, token)).folderName).toBe("Bob's");

    // Demoted at 6: the request is revoked in the same batch, its open upload ended, and the next call is the same not found.
    expect(await applyAccountsEvent(w.drive, roleChange("evt_role0003", "member", "owner", 6))).toBe(true);
    expect(w.raw.prepare("SELECT 1 FROM share WHERE id = ?").get(shareId)).toBeUndefined();
    expect(w.audit().find((a) => a.action === "folder.unshared")).toMatchObject({ actor_type: "system", actor_id: "accounts", target: folder.id });
    await expect(fileRequest(w.drive, token)).rejects.toMatchObject({ code: "not_found" });
    await expect(startRequestUpload(w.drive, token, { name: "b.txt", bytes: 4 })).rejects.toMatchObject({ code: "not_found" });
    await expect(requestPutPart(w.drive, token, open.uploadId, open.token, 1, text("late"))).rejects.toMatchObject({ code: "not_found" });
    expect(w.raw.prepare("SELECT status FROM upload WHERE id = ?").get(open.uploadId)).toEqual({ status: "aborted" });
    expect(w.usageRow()).toMatchObject({ used_bytes: 0, reserved_bytes: 0 });

    // A request a member may make, in the workspace's space, stays through the same demotion.
    const shared = await createFolder(w.drive, person(ADA), { parentId: null, name: "Shared" });
    const kept = await requestFiles(w.drive, person(ADA, "admin"), shared.id, {});
    const teams = { id: "evt_team0001", source: "adm://accounts", type: "com.admetos.accounts.member.teams_changed", orgid: ORG, data: { org: ORG, userId: ADA, role: "member", teams: [], by: CAROL, membershipVersion: 3 } };
    expect(await applyAccountsEvent(w.drive, teams)).toBe(true);
    expect((await fileRequest(w.drive, kept.token)).folderName).toBe("Shared");
    expect(w.raw.prepare("SELECT maker_role FROM share WHERE id = ?").get(kept.shareId)).toEqual({ maker_role: "member" });
  });

  describe("a completion stranded mid-way", () => {
    /** Send every part, then stop the way a Worker killed mid-completion does: the upload left completing. */
    async function stranded(w: World, token: string) {
      const t = await startRequestUpload(w.drive, token, { name: "late.txt", bytes: 4 });
      await requestPutPart(w.drive, token, t.uploadId, t.token, 1, text("late"));
      w.raw.prepare("UPDATE upload SET status = 'completing', completing_at = ? WHERE id = ?").run(w.clock.t, t.uploadId);
      const key = (w.raw.prepare("SELECT object_key FROM upload WHERE id = ?").get(t.uploadId) as { object_key: string }).object_key;
      return { uploadId: t.uploadId, key };
    }
    async function expectNothingLanded(w: World, folderId: string, uploadId: string, key: string) {
      w.clock.t += 6 * 60_000;
      await sweep(w.drive);
      expect(w.raw.prepare("SELECT status FROM upload WHERE id = ?").get(uploadId)).toEqual({ status: "aborted" });
      expect(w.raw.prepare("SELECT count(*) AS n FROM file WHERE folder_id = ?").get(folderId)).toEqual({ n: 0 });
      expect(w.usageRow()).toMatchObject({ used_bytes: 0, reserved_bytes: 0 });
      expect(await w.blobs.get(key, { offset: 0, length: 10 })).toBeNull();
      expect(w.outbox().filter((e) => e.type === "com.admetos.drive.file.created")).toEqual([]);
    }

    it("is finished by the sweep while its request stands", async () => {
      const w = world();
      const { folder, token } = await requested(w);
      const { uploadId } = await stranded(w, token);
      w.clock.t += 6 * 60_000;
      await sweep(w.drive);
      expect(w.raw.prepare("SELECT status FROM upload WHERE id = ?").get(uploadId)).toEqual({ status: "completed" });
      expect((await listFolder(w.drive, person(ADA), { folderId: folder.id })).files.map((f) => f.name)).toEqual(["late.txt"]);
    });

    it("is ended, not finished, once its request is revoked", async () => {
      const w = world();
      const { folder, shareId, token } = await requested(w);
      const { uploadId, key } = await stranded(w, token);
      await unshare(w.drive, person(ADA), shareId);
      await expectNothingLanded(w, folder.id, uploadId, key);
    });

    it("is ended by revoking once nobody has answered it for five minutes", async () => {
      const w = world();
      const { folder, shareId, token } = await requested(w);
      const { uploadId, key } = await stranded(w, token);
      w.clock.t += 6 * 60_000;
      await unshare(w.drive, person(ADA), shareId);
      expect(w.raw.prepare("SELECT status FROM upload WHERE id = ?").get(uploadId)).toEqual({ status: "aborted" });
      await expectNothingLanded(w, folder.id, uploadId, key);
    });

    it("is ended, not finished, once its request expires", async () => {
      const w = world();
      const { folder, token } = await requested(w, { expiresAt: new Date(w.clock.t + DAY).toISOString() });
      const { uploadId, key } = await stranded(w, token);
      w.clock.t += DAY;
      await expectNothingLanded(w, folder.id, uploadId, key);
    });

    it("is ended, not finished, once its folder is trashed", async () => {
      const w = world();
      const { folder, token } = await requested(w);
      const { uploadId, key } = await stranded(w, token);
      await trash(w.drive, person(ADA), folder.id);
      await expectNothingLanded(w, folder.id, uploadId, key);
    });

    it("is ended, not finished, once its maker leaves the workspace", async () => {
      const w = world();
      const { folder, token } = await requested(w);
      const { uploadId, key } = await stranded(w, token);
      const left = { id: "evt_left0004", source: "adm://accounts", type: "com.admetos.accounts.member.removed", orgid: ORG, data: { org: ORG, memberId: "mem_ada00001", userId: ADA, role: "member", reason: "left", by: ADA } };
      expect(await applyAccountsEvent(w.drive, left)).toBe(true);
      await expectNothingLanded(w, folder.id, uploadId, key);
    });
  });

  it("is made only by a person who may put a link on the folder, never by an agent or a viewer", async () => {
    const w = world();
    const folder = await createFolder(w.drive, person(ADA), { parentId: null, name: "Shared" });
    await expect(requestFiles(w.drive, agent(), folder.id, {})).rejects.toMatchObject({ code: "forbidden" });
    // Bob's private folder: shared with Ada as a viewer, then as an editor. Neither may open it to outsiders.
    const mine = await createFolder(w.drive, person(BOB), { space: { kind: "private", userId: BOB }, parentId: null, name: "Mine" });
    const s = await share(w.drive, person(BOB), mine.id, { grantee: { kind: "person", userId: ADA }, role: "viewer" });
    await expect(requestFiles(w.drive, person(ADA), mine.id, {})).rejects.toMatchObject({ code: "forbidden" });
    await unshare(w.drive, person(BOB), s.shareId);
    await share(w.drive, person(BOB), mine.id, { grantee: { kind: "person", userId: ADA }, role: "editor" });
    await expect(requestFiles(w.drive, person(ADA), mine.id, {})).rejects.toMatchObject({ code: "forbidden" });
    await expect(requestFiles(w.drive, person(CAROL), mine.id, {})).rejects.toMatchObject({ code: "not_found" });
    // Its owner may.
    expect((await requestFiles(w.drive, person(BOB), mine.id, {})).token).toMatch(/^dfr_/);
    // The service binding is no wider than the function.
    expect(await w.service.requestFiles({ orgId: ORG, userId: CAROL, role: "member", personal: false }, mine.id, {})).toMatchObject({ ok: false, code: "not_found" });
  });

  it("refuses an end past 30 days, a long note and caps past their maxima", async () => {
    const w = world();
    const folder = await createFolder(w.drive, person(ADA), { parentId: null, name: "F" });
    const at = (days: number) => new Date(w.clock.t + days * DAY).toISOString();
    await expect(requestFiles(w.drive, person(ADA), folder.id, { expiresAt: at(31) })).rejects.toMatchObject({ code: "invalid" });
    await expect(requestFiles(w.drive, person(ADA), folder.id, { expiresAt: at(-1) })).rejects.toMatchObject({ code: "invalid" });
    await expect(requestFiles(w.drive, person(ADA), folder.id, { note: "x".repeat(201) })).rejects.toMatchObject({ code: "invalid" });
    await expect(requestFiles(w.drive, person(ADA), folder.id, { note: "two\nlines" })).rejects.toMatchObject({ code: "invalid" });
    await expect(requestFiles(w.drive, person(ADA), folder.id, { maxFiles: DRIVE_REQUEST.files.max + 1 })).rejects.toMatchObject({ code: "invalid" });
    await expect(requestFiles(w.drive, person(ADA), folder.id, { maxBytes: DRIVE_REQUEST.bytes.max + 1 })).rejects.toMatchObject({ code: "invalid" });
    await expect(requestFiles(w.drive, person(ADA), folder.id, { maxFiles: 0 })).rejects.toMatchObject({ code: "invalid" });
    expect((await requestFiles(w.drive, person(ADA), folder.id, { expiresAt: at(30) })).expiresAt).toBe(at(30));
  });

  it("scans what is sent, blocks it, and says so to the holder and nobody else", async () => {
    const w = world();
    const { folder, token, shareId } = await requested(w);
    const { receipt } = await send(w.drive, token, "e.txt", EICAR);
    expect(receipt).toEqual({ name: "e.txt", bytes: EICAR.length, blocked: true });
    const [f] = (await listFolder(w.drive, person(ADA), { folderId: folder.id })).files;
    expect(f).toMatchObject({ scan: "blocked", createdBy: { type: "link", id: shareId } });
    await expect(readContent(w.drive, person(ADA, "owner"), f!.id)).rejects.toMatchObject({ code: "blocked" });
    expect(w.outbox().map((e) => e.type)).toContain("com.admetos.drive.file.blocked");
  });

  it("counts against the space's quota", async () => {
    const w = world();
    await setQuota(w.drive, person(ADA, "admin"), 100);
    const { token, shareId } = await requested(w);
    await startRequestUpload(w.drive, token, { name: "a", bytes: 60 });
    await expect(startRequestUpload(w.drive, token, { name: "b", bytes: 60 })).rejects.toMatchObject({ code: "quota_exceeded" });
    // The refusal gave back what it took from the request.
    expect(w.raw.prepare("SELECT used_files, used_bytes FROM share WHERE id = ?").get(shareId)).toEqual({ used_files: 1, used_bytes: 60 });
  });

  it("takes a file in parts through the request's routes, and revoking ends what is still open", async () => {
    const w = world();
    const { token, shareId } = await requested(w);
    const t = await startRequestUpload(w.drive, token, { name: "big.bin", bytes: DRIVE_PART_BYTES + 3 });
    expect(t).toMatchObject({ parts: 2, url: `https://drive.test/r/${token}/uploads/${t.uploadId}` });
    await requestPutPart(w.drive, token, t.uploadId, t.token, 1, new Uint8Array(DRIVE_PART_BYTES));
    expect((await requestUploadStatus(w.drive, token, t.uploadId, t.token)).received).toEqual([1]);
    expect(w.usageRow()).toMatchObject({ reserved_bytes: DRIVE_PART_BYTES + 3 });
    await unshare(w.drive, person(ADA), shareId);
    expect(w.usageRow()).toMatchObject({ reserved_bytes: 0 });
    expect((w.raw.prepare("SELECT status FROM upload WHERE id = ?").get(t.uploadId) as { status: string }).status).toBe("aborted");
  });

  it("serves the holder over HTTP with CORS, no caching, and a rate limit per request and per address", async () => {
    const w = world();
    const { token } = await requested(w, { note: "Hi" });
    const app = createApp({
      drive: w.drive,
      verifyAgent: () => Promise.reject(new Error("no")),
      verifyAccess: () => Promise.reject(new Error("no")),
      limiter: memoryLimiter({ now: () => w.clock.t }),
      requestLimits: { token: 6, address: 100 },
    });
    const req = (path: string, init: RequestInit = {}, ip = "203.0.113.5") => app.request(`https://drive.test${path}`, { ...init, headers: { "cf-connecting-ip": ip, ...(init.headers ?? {}) } });
    const info = await req(`/r/${token}`);
    expect(info.status).toBe(200);
    expect(info.headers.get("cache-control")).toBe("no-store");
    expect(info.headers.get("access-control-allow-origin")).toBeTruthy();
    expect(await info.json()).toMatchObject({ folderName: "Receipts", note: "Hi" });
    const start = await req(`/r/${token}/uploads`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "a.txt", bytes: 2 }) });
    expect(start.status).toBe(201);
    const t = (await start.json()) as { uploadId: string; token: string };
    const auth = { authorization: `Bearer ${t.token}` };
    expect((await req(`/r/${token}/uploads/${t.uploadId}/parts/1`, { method: "PUT", headers: auth, body: "hi" })).status).toBe(200);
    expect((await req(`/r/${token}/uploads/${t.uploadId}`, { headers: auth })).status).toBe(200);
    const done = await req(`/r/${token}/uploads/${t.uploadId}/complete`, { method: "POST", headers: auth });
    expect(await done.json()).toEqual({ name: "a.txt", bytes: 2, blocked: false });
    // Five calls so far; the sixth fits, the seventh waits, and so does a wrong token from another address once that one is spent.
    expect((await req(`/r/${token}`)).status).toBe(200);
    const limited = await req(`/r/${token}`, {}, "198.51.100.7");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    w.clock.t += 60_000;
    expect((await req(`/r/${token}`)).status).toBe(200);
    // The service binding counts the same way.
    const svc = driveService(w.drive, { limiter: memoryLimiter({ now: () => w.clock.t }), requestLimits: { token: 100, address: 1 } });
    expect(await svc.fileRequest({ token, address: "192.0.2.1" })).toMatchObject({ ok: true });
    expect(await svc.fileRequest({ token: "dfr_" + "z".repeat(40), address: "192.0.2.1" })).toMatchObject({ ok: false, code: "rate_limited" });
  });
});

describe("submission inspection",()=>{
  const owner={orgId:ORG,userId:ADA,role:"owner" as const,personal:false};
  it("holds submissions before publication, never downgrades an inspection, and retries under fresh access",async()=>{
    const w=world(),{folder,token}=await requested(w);
    w.drive.requireScanner=true;
    const {receipt,ticket}=await send(w.drive,token,"Invoice.pdf","%PDF-1.7\nprivate submission");
    expect(receipt).toMatchObject({pending:true,blocked:false});
    const id=ticket.uploadId;
    expect(await completeRequestUpload(w.drive,token,id,ticket.token)).toEqual(receipt);
    expect((await listFolder(w.drive,person(ADA),{folderId:folder.id})).files).toHaveLength(0);
    for (const table of ["file","file_version","file_text","preview"]) expect(w.raw.prepare("SELECT count(*) n FROM "+table).get()).toEqual({n:0});
    expect(await w.service.command(owner,{op:"quarantine"})).toMatchObject({ok:true,value:{engine:"required",items:[{id,attempts:1}]}});
    expect(await w.service.command({...owner,role:"member",userId:BOB},{op:"quarantine"})).toMatchObject({ok:true,value:{items:[]}});
    const retry=()=>w.service.command(owner,{op:"inspectUpload",id,action:"retry"});
    w.drive.requireScanner=false;
    expect(await retry()).toMatchObject({ok:false});
    let scanned="";
    w.drive.scanner={managed:true,async scan({open}){scanned=await new Response(await open!()).text();return "clean";}};
    expect(await retry()).toMatchObject({ok:true});
    expect(scanned).toBe("%PDF-1.7\nprivate submission");
    expect(await retry()).toMatchObject({ok:false});
    expect((await listFolder(w.drive,person(ADA),{folderId:folder.id})).files).toHaveLength(1);
    expect(w.raw.prepare("SELECT inspection FROM file_version").get()).toEqual({inspection:"managed"});
    expect((await w.service.usage(owner)).reservedBytes).toBe(0);
  });
  it("discards a held object and releases the reservation while keeping other accounts isolated",async()=>{
    const w=world(),{token}=await requested(w);
    w.drive.requireScanner=true;
    const {ticket}=await send(w.drive,token,"Unknown.bin","data");
    const reject=(userId:string,role:"member"|"owner")=>w.service.command({...owner,userId,role},{op:"inspectUpload",id:ticket.uploadId,action:"discard"});
    expect(await reject(BOB,"member")).toMatchObject({ok:false});
    expect(await reject(ADA,"owner")).toMatchObject({ok:true});
    expect((await w.service.usage(owner)).reservedBytes).toBe(0);
    expect(w.raw.prepare("SELECT status FROM upload").get()).toEqual({status:"aborted"});
  });
  it("finds a test signature beyond the old prefix, and publishes no excerpt from a blocked submission",async()=>{
    const w=world(),{token}=await requested(w);
    const {receipt}=await send(w.drive,token,"Receipt.bin","\0"+"n".repeat(35000)+EICAR);
    expect(receipt.blocked).toBe(true);
    expect(w.raw.prepare("SELECT excerpt FROM file").get()).toEqual({excerpt:null});
    const file=w.raw.prepare("SELECT id FROM file").get() as {id:string};
    expect(await w.service.command(owner,{op:"inspectUpload",id:file.id,action:"retry"})).toMatchObject({ok:false});
    expect(await w.service.command(owner,{op:"inspectUpload",id:file.id,action:"discard"})).toMatchObject({ok:true});
    expect((await w.service.usage(owner)).bytes).toBe(0);
  });
});

describe("upload link management", () => {
  async function review(maxFiles = 3, maxBytes = 100) {
    const w = world(),
      d = w.drive;
    const q = await requested(w, { maxFiles, maxBytes, note: "Send receipts" });
    const overview = (as = person(ADA)) =>
      command(d, as, { op: "uploadLinks", folder: q.folder.id }) as Promise<ReceiptReplies["uploadLinks"]>;
    const history = (as = person(ADA), folder = q.folder.id) =>
      command(d, as, { op: "uploadReceipts", folder, request: q.shareId }) as Promise<ReceiptReplies["uploadReceipts"]>;
    return { ...q, ...w, d, overview, history };
  }
  it("uses enforced caps including reservations, counts a completion only once and keeps its receipt on close", async () => {
    const { d, token, shareId, overview, history } = await review(2, 20);
    expect((await overview()).items).toMatchObject([{ state: "open", remainingFiles: 2, remainingBytes: 20, received: 0, mine: true }]);
    const part = await startRequestUpload(d, token, { name: "Hold", bytes: 18 });
    expect((await history()).request).toMatchObject({
      remainingFiles: 1,
      remainingBytes: 2,
      received: 0,
      reservedFiles: 1,
      reservedBytes: 18,
    });
    await abortRequestUpload(d, token, part.uploadId, part.token);
    const { ticket } = await send(d, token, "Fare.txt", "Airport");
    await completeRequestUpload(d, token, ticket.uploadId, ticket.token);
    expect((await history()).items).toMatchObject([{ bytes: 7, result: "delivered", file: { name: "Fare.txt" } }]);
    const hold = await startRequestUpload(d, token, { name: "Wait", bytes: 1 });
    expect((await history()).request).toMatchObject({
      state: "full",
      remainingFiles: 0,
      remainingBytes: 12,
      reservedFiles: 1,
      reservedBytes: 1,
      received: 1,
      receivedBytes: 7,
      blocked: 0,
    });
    await unshare(d, person(ADA), shareId);
    await expect(fileRequest(d, token)).rejects.toThrow();
    await expect(requestUploadStatus(d, token, hold.uploadId, hold.token)).rejects.toThrow();
    const result = await history();
    expect(result.request).toMatchObject({ state: "closed", received: 1 });
    expect(result.items).toHaveLength(1);
    expect(JSON.stringify(result)).not.toMatch(/Send receipts|dfr_|link_hash|Wait/);
  });
  it("checks current authority for every page and separates other workspace editors' requests", async () => {
    const { d, folder, overview, history } = await review();
    const bob = person(BOB);
    const their = await requestFiles(d, bob, folder.id, {});
    expect((await overview()).items).toHaveLength(1);
    expect((await overview(bob)).items).toMatchObject([{ id: their.shareId }]);
    expect((await overview(person(CAROL, "admin"))).items).toHaveLength(2);
    await expect(history(bob)).rejects.toThrow();
    await expect(overview(agent())).rejects.toThrow();
    await expect(overview(appP())).rejects.toThrow();
    await expect(history(person(ADA, "owner", "org_other"))).rejects.toThrow();
    const another = await createFolder(d, person(ADA), { parentId: null, name: "Other" });
    await expect(history(person(ADA), another.id)).rejects.toThrow();
    await trash(d, person(ADA), folder.id);
    await expect(history()).rejects.toThrow();
  });
  it("conceals blocked, moved and deleted filenames and never exposes a new location", async () => {
    const { d, token, history } = await review(4, 500);
    await send(d, token, "Blocked.exe", EICAR);
    await send(d, token, "Move.txt", "A");
    await send(d, token, "Trash.txt", "B");
    const before = await history();
    expect(before.request).toMatchObject({ blocked: 1, received: 3 });
    expect(JSON.stringify(before)).not.toContain("Blocked.exe");
    const id = (name: string) => before.items.find((e) => e.file?.name === name)!.file!.id;
    await moveFile(d, person(ADA), id("Move.txt"), null);
    await trash(d, person(ADA), id("Trash.txt"));
    const hidden = await history();
    expect(hidden.items.filter((e) => e.result === "unavailable")).toHaveLength(2);
    expect(JSON.stringify(hidden.items)).not.toMatch(/fil_|\.exe|\.txt/);
    await purge(d, person(ADA, "owner"), id("Trash.txt"));
    expect((await history()).items).toEqual(hidden.items);
  });
  it("uses stable page cursors and removes history after the retention period", async () => {
    const { d, folder, shareId, history, overview, clock, raw } = await review(100, 1000);
    for (let i = 0; i < 13; i++) await requestFiles(d, person(ADA), folder.id, {});
    const first = await overview();
    expect(first.items).toHaveLength(12);
    const rest = (await command(d, person(ADA), {
      op: "uploadLinks",
      folder: folder.id,
      before: first.next,
    })) as ReceiptReplies["uploadLinks"];
    expect(new Set([...first.items, ...rest.items].map((i) => i.id)).size).toBe(14);
    const insert = raw.prepare("INSERT INTO files_receipt(id,request,at,bytes,blocked) VALUES(?,?,?,?,0)");
    for (let i = 0; i < 52; i++) insert.run(String(i).padStart(24, "0"), shareId, clock.t, i);
    const page = await history();
    expect(page.items).toHaveLength(50);
    const tail = (await command(d, person(ADA), {
      op: "uploadReceipts",
      request: shareId,
      folder: folder.id,
      before: page.next,
    })) as ReceiptReplies["uploadReceipts"];
    expect(tail.items.map((i) => i.bytes)).toEqual([1, 0]);
    clock.t += 8 * DAY;
    expect((await history()).request.state).toBe("expired");
    clock.t += 30 * DAY;
    await expect(history()).rejects.toThrow();
    await sweep(d);
    await sweep(d);
    expect(raw.prepare("SELECT count(*) AS n FROM files_receipt").get()).toEqual({ n: 0 });
  });
});
