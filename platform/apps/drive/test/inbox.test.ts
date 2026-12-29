import { describe, it, expect } from "vitest";
import type { DriveCaller, DriveResult, FilesCommand, FilesReplies, DriveRole } from "@admetos/contracts";
import { world, ADA, BOB, CAROL, ORG, OTHER_ORG, person, text } from "./harness.js";
import { createFolder, writeFile, trash, moveFile, sweep } from "../src/drive.js";
const owner: DriveCaller = { userId: ADA, orgId: ORG, role: "owner", personal: true };
const bob: DriveCaller = { userId: BOB, orgId: OTHER_ORG, role: "owner", personal: false };
const carol = { ...bob, userId: CAROL };
const emails: Record<string, string> = { [ADA]: "ada@example.test", [BOB]: "bob@example.test", [CAROL]: "carol@example.test" };
function good<T>(v: DriveResult<T>): T {
  if (!v.ok) throw new Error(v.code + " " + v.message);
  return v.value;
}
async function setup() {
  const w = world(),
    d = w.drive,
    s = w.service;
  const p = person(ADA, "owner", ORG, { personal: true });
  const folder = await createFolder(d, p, { name: "Trip", parentId: null });
  const child = await createFolder(d, p, { name: "Draft", parentId: folder.id });
  const file = await writeFile(d, p, { name: "Notes.md", bytes: text("before"), folderId: child.id });
  const outside = await writeFile(d, p, { name: "Classified", bytes: text("private") });
  const run =
    (who: DriveCaller) =>
    async <T extends FilesCommand>(a: T) =>
      good(await s.command(who, a, { verifiedEmail: emails[who.userId]! })) as FilesReplies[T["op"]];
  const A = run(owner),
    B = run(bob),
    C = run(carol);
  const expiresAt = new Date(d.now() + 3600000).toISOString();
  const invite = (role: DriveRole = "viewer", id = file.id) =>
    A({ op: "invite", id, role, expiresAt, email: "Bob@example.test", note: "Please review" });
  const accept = async (role: DriveRole = "viewer", target = file.id) => {
    const { id } = await invite(role, target);
    await B({ op: "inviteDecision", action: "accept", id });
    return id;
  };
  const edit = async () => {
    const current = good(await s.get(bob, file.id));
    const plan = good(
      await s.startUpload(bob, {
        space: { kind: "workspace" },
        folderId: null,
        replaceFileId: file.id,
        baseVersionId: current.versionId,
        name: file.name,
        bytes: 7,
      }),
    );
    good(await s.putPart(plan.uploadId, plan.token, 1, text("changed")));
    return () => s.completeUpload(plan.uploadId, plan.token);
  };
  return { ...w, folder, child, file, outside, s, p, run, A, B, C, invite, expiresAt, accept, edit };
}
const editable = { external: true, externalEdits: true, links: true, privateStart: false };
describe("named Files invitations", () => {
  it("requires a matching verified address and positive consent, and binds to one subject and receiving workspace", async () => {
    const { s, A, B, C, invite, file, outside, clock } = await setup();
    const { id } = await invite();
    const accept = { op: "inviteDecision" as const, action: "accept" as const, id };
    expect((await B({ op: "inbox" })).incoming[0]).toMatchObject({ id, email: emails[ADA], state: "pending", note: "Please review" });
    expect((await B({ op: "inbox" })).incoming[0]?.target).toBeUndefined();
    expect((await C({ op: "inbox" })).incoming).toEqual([]);
    expect((await s.get(bob, file.id)).ok).toBe(false);
    expect((await s.command(bob, accept)).ok).toBe(false);
    expect((await s.command(bob, { ...accept, verifiedEmail: emails[BOB] } as FilesCommand)).ok).toBe(false);
    await expect(C(accept)).rejects.toThrow();
    await B(accept);
    await expect(B(accept)).rejects.toThrow();
    expect((await B({ op: "inbox" })).incoming[0]?.target?.name).toBe(file.name);
    expect((await A({ op: "invitations", id: file.id }))[0]?.state).toBe("accepted");
    expect((await s.get(carol, file.id)).ok).toBe(false);
    expect((await s.get({ ...bob, orgId: "org_elsewhere" }, file.id)).ok).toBe(false);
    expect((await s.get(bob, outside.id)).ok).toBe(false);
    const detail = good(await s.get(bob, file.id));
    expect(detail).toMatchObject({ folderId: null, writable: false, shares: [], external: { invitation: id, role: "viewer" } });
    expect(await good(await s.content(bob, file.id, {})).text()).toBe("before");
    expect((await s.contentUrl(bob, file.id, {})).ok).toBe(false);
    expect((await s.trash(bob, file.id)).ok).toBe(false);
    clock.t += 3600001;
    expect((await s.content(bob, file.id, {})).ok).toBe(false);
    expect((await B({ op: "inbox" })).incoming).toEqual([]);
  });
  it("rechecks folder inheritance for moves, trash and replacement versions, without exposing history", async () => {
    const { accept, B, file, child, folder, outside, s, p, drive } = await setup();
    const id = await accept("viewer", folder.id);
    expect((await B({ op: "inviteFolder", id, folder: folder.id })).items).toEqual([{ id: child.id, name: child.name, folder: true }]);
    expect((await B({ op: "inviteFolder", id, folder: child.id })).items[0]?.id).toBe(file.id);
    await expect(B({ op: "inviteFolder", id, folder: outside.id })).rejects.toThrow();
    await writeFile(drive, p, { name: file.name, bytes: text("second"), replaceFileId: file.id });
    expect(good(await s.get(bob, file.id)).versions).toHaveLength(1);
    expect((await s.content(bob, file.id, { versionId: file.versionId })).ok).toBe(false);
    await moveFile(drive, p, file.id, null);
    expect((await s.get(bob, file.id)).ok).toBe(false);
    await trash(drive, p, folder.id);
    await expect(B({ op: "inviteFolder", id, folder: child.id })).rejects.toThrow();
  });
  it("rejects a guest change based on a stale role or expiration", async () => {
    const { A, file, accept, expiresAt, audit, clock } = await setup();
    const id = await accept();
    const edit = { op: "inviteUpdate" as const, id, role:"commenter" as const, expiresAt };
    await A({ ...edit, expected: { role:"viewer", expiresAt } });
    const before = audit();
    await expect(A({ ...edit, role:"viewer", expected: { role:"viewer", expiresAt } })).rejects.toThrow(/conflict/);
    await expect(A({ ...edit, role:"viewer", expected:{ role:"commenter", expiresAt:new Date(clock.t+20000).toISOString() } })).rejects.toThrow(/conflict/);
    expect(audit()).toEqual(before);
    expect((await A({op:"invitations",id:file.id}))[0]).toMatchObject({role:"commenter",expiresAt});
  });
  it("keeps review conversations scoped to one invitation and the current version", async () => {
    const { A, B, C, file, accept, expiresAt } = await setup();
    const id = await accept();
    const comment = { op: "review" as const, id, file: file.id, post: { version: file.versionId, body: "Check the dates" } };
    await expect(B(comment)).rejects.toThrow();
    await A({ op: "inviteUpdate", id, role: "commenter", expiresAt });
    expect((await B(comment)).items).toHaveLength(1);
    expect((await A({ op: "review", id, file: file.id })).items[0]?.mine).toBe(false);
    await expect(C({ op: "review", id, file: file.id })).rejects.toThrow();
    await expect(B({ ...comment, post: { ...comment.post, version: "ver_12345678901234567890" } })).rejects.toThrow();
    await A({ op: "inviteDecision", id, action: "revoke" });
    await expect(B(comment)).rejects.toThrow();
  });
  it("delivers nested review notes to both parties and removes the conversation after a move", async () => {
    const { A, B, C, accept, folder, file, p, drive, clock } = await setup();
    const id = await accept("commenter", folder.id);
    const read = { op: "review" as const, id, file: file.id };
    const post = { ...read, post: { version: file.versionId, body: "Question" } };
    const first = (await B(post)).items[0]!;
    expect((await A({ op: "inbox" })).conversations).toMatchObject([{ name: file.name, email: emails[BOB], unread: 1, writable: true }]);
    expect((await C({ op: "inbox" })).conversations).toHaveLength(0);
    expect((await B({ op: "inbox" })).conversations[0]!.unread).toBe(0);
    clock.t++;
    const answer = (await A({ ...post, post: { ...post.post, body: "Answer" } })).items[1]!;
    expect((await A({ op: "inbox" })).conversations[0]!.unread).toBe(0);
    expect((await B({ op: "inbox" })).conversations[0]!.unread).toBe(1);
    expect((await B({ ...read, before: answer.id })).items[0]?.id).toBe(first.id);
    expect((await B({ op: "inbox" })).conversations[0]!.unread).toBe(1);
    await B(read);
    expect((await B({ op: "inbox" })).conversations[0]!.unread).toBe(0);
    await moveFile(drive, p, file.id, null);
    for (const user of [A, B]) {
      expect((await user({ op: "inbox" })).conversations).toEqual([]);
      await expect(user(read)).rejects.toThrow();
    }
  });
  it("forces an explicit edit policy, charges the source org, and drops revoked in-flight writes", async () => {
    const { A, s, invite, accept, edit, file, usageRow } = await setup();
    await expect(invite("editor")).rejects.toThrow();
    await A({ op: "policy", value: editable });
    const id = await accept("editor");
    expect(good(await s.get(bob, file.id)).writable).toBe(true);
    const before = usageRow()!.used_bytes;
    const publish = await edit();
    expect(usageRow()!.reserved_bytes).toBe(7);
    expect(good(await publish()).version).toBe(2);
    expect(usageRow()!.used_bytes).toBe(before + 7);
    expect(usageRow(OTHER_ORG)?.used_bytes ?? 0).toBe(0);
    const revoked = await edit();
    await A({ op: "inviteDecision", id, action: "revoke" });
    expect((await revoked()).ok).toBe(false);
    expect(usageRow()!.reserved_bytes).toBe(0);
    expect(good(await s.get(owner, file.id)).version).toBe(2);
    expect((await s.get(bob, file.id)).ok).toBe(false);
  });
});

describe("requests and moderation", () => {
  it("answers unknown, duplicate and real requests identically, requires management and limits the accepted role", async () => {
    const { A, B, C, s, file, run } = await setup();
    const ask = { op: "askAccess" as const, id: file.id, note: "Review the draft", role: "commenter" as const };
    expect(await B({ ...ask, id: "fil_123456789012345678901234" })).toBe(null);
    expect(await B(ask)).toBe(null);
    expect(await B(ask)).toBe(null);
    expect((await C({ op: "inbox" })).requests).toEqual([]);
    const requests = (await A({ op: "inbox" })).requests;
    expect(requests).toHaveLength(1);
    const id = requests[0]!.id;
    const allow = { op: "decideAccess" as const, id, role: "commenter" as const };
    await expect(C(allow)).rejects.toThrow();
    await expect(run({ ...owner, userId: CAROL, role: "member" })(allow)).rejects.toThrow();
    await expect(A({ ...allow, role: "editor" })).rejects.toThrow();
    await A(allow);
    await expect(A(allow)).rejects.toThrow();
    expect(good(await s.get(bob, file.id)).external?.role).toBe("commenter");
    expect((await B({ op: "inbox" })).decisions[0]?.approved).toBe(true);
    for (let i = 0; i < 9; i++) await B(ask);
    await expect(B(ask)).rejects.toThrow(/hour/);
  });
  it("blocks repeat prompts and leaves accepted grants closed after unblocking", async () => {
    const { A, B, s, file, accept, outside, invite } = await setup();
    const id = await accept();
    await B({ op: "inviteDecision", id, action: "report" });
    expect((await B({ op: "inbox" })).blocked).toEqual([{ email: emails[ADA], reported: true, id: ADA }]);
    expect((await s.get(bob, file.id)).ok).toBe(false);
    const second = await invite("viewer", outside.id);
    expect((await B({ op: "inbox" })).incoming).toEqual([]);
    await expect(B({ op: "inviteDecision", id: second.id, action: "accept" })).rejects.toThrow();
    await B({ op: "unblock", user: ADA });
    expect((await s.get(bob, file.id)).ok).toBe(false);
    expect(await A({ op: "invitations", id: file.id })).toEqual([]);
  });
  it("revokes links and invitations immediately and does not silently revive them", async () => {
    const { A, B, s, file, accept, invite, expiresAt, raw, run } = await setup();
    const input = { grantee: { kind: "link" as const }, role: "viewer" as const, expiresAt };
    const grant = good(await s.share(owner, file.id, input));
    await accept();
    await expect(run({ ...owner, role: "member" })({ op: "policy", value: editable })).rejects.toThrow();
    await A({ op: "policy", value: { ...editable, external: false, links: false } });
    expect(raw.prepare("SELECT id FROM share WHERE id=?").get(grant.shareId)).toBeUndefined();
    expect((await s.share(owner, file.id, input)).ok).toBe(false);
    await expect(invite()).rejects.toThrow();
    await A({ op: "policy", value: editable });
    expect((await s.get(bob, file.id)).ok).toBe(false);
    expect((await B({ op: "inbox" })).incoming).toEqual([]);
  });
});

describe("quarantined external invitations", () => {
  const decision = (id: string, action: "accept" | "spam" | "decline" | "restore" | "report" | "revoke") => ({
    op: "inviteDecision" as const,
    id,
    action,
  });
  it("masks pending invitations, excludes stale acceptance and restores only to review", async () => {
    const { A, B, C, s, invite, file, clock, expiresAt, audit } = await setup();
    const { id } = await invite();
    await expect(C(decision(id, "spam"))).rejects.toThrow();
    expect((await s.command(bob, decision(id, "spam"))).ok).toBe(false);
    await B(decision(id, "spam"));
    expect((await B({ op: "inbox" })).incoming).toEqual([]);
    expect((await B({ op: "spamInvitations" })).items).toEqual([
      { id, sender: emails[ADA], role: "viewer", moved: new Date(clock.t).toISOString(), until: expiresAt },
    ]);
    expect((await C({ op: "spamInvitations" })).items).toEqual([]);
    expect(good(await s.command(bob, { op: "spamInvitations" }))).toEqual({ items: [] });
    await expect(C(decision(id, "restore"))).rejects.toThrow();
    await expect(B(decision(id, "accept"))).rejects.toThrow();
    await expect(B(decision(id, "spam"))).rejects.toThrow();
    await expect(invite()).rejects.toThrow();
    expect((await A({ op: "invitations", id: file.id }))[0]!.state).toBe("pending");
    await B(decision(id, "restore"));
    expect((await B({ op: "spamInvitations" })).items).toEqual([]);
    await expect(B(decision(id, "restore"))).rejects.toThrow();
    expect((await B({ op: "inbox" })).incoming).toMatchObject([{ id, state: "pending", note: "Please review" }]);
    expect((await s.get(bob, file.id)).ok).toBe(false);
    await B(decision(id, "accept"));
    expect((await s.get(bob, file.id)).ok).toBe(true);
    expect(
      audit()
        .filter((a) => a.target === id)
        .map((a) => a.action),
    ).toEqual(["invitation.quarantined", "invitation.restored"]);
  });
  it("ends folder reads and comments and keeps the former recipient bound through a recovery", async () => {
    const { A, B, s, file, folder, child, accept } = await setup();
    const id = await accept("commenter", folder.id);
    const post = { op: "review" as const, id, file: file.id, post: { version: file.versionId, body: "Not public" } };
    await B(post);
    await B(decision(id, "spam"));
    expect((await B({ op: "inbox" })).conversations).toEqual([]);
    expect((await A({ op: "inbox" })).conversations).toEqual([]);
    expect((await s.get(bob, file.id)).ok).toBe(false);
    expect((await s.content(bob, file.id, {})).ok).toBe(false);
    await expect(B({ op: "inviteFolder", id, folder: child.id })).rejects.toThrow();
    await expect(B(post)).rejects.toThrow();
    const verified = { verifiedEmail: emails[BOB]! };
    expect((await s.command({ ...bob, orgId: "org_else" }, decision(id, "restore"), verified)).ok).toBe(false);
    await B(decision(id, "restore"));
    const recycled = good(await s.command(carol, { op: "inbox" }, verified)) as FilesReplies["inbox"];
    expect(recycled.incoming).toEqual([]);
    expect((await s.command(carol, decision(id, "accept"), verified)).ok).toBe(false);
    expect((await s.get(bob, file.id)).ok).toBe(false);
    await B(decision(id, "accept"));
    expect((await B({ op: "review", id, file: file.id })).items[0]?.body).toBe("Not public");
  });
  it("cancels a guest commit and releases its reservation", async () => {
    const { A, B, s, accept, file, edit, usageRow } = await setup();
    await A({ op: "policy", value: editable });
    const id = await accept("editor");
    const complete = await edit();
    await B(decision(id, "spam"));
    expect((await complete()).ok).toBe(false);
    expect(usageRow()!.reserved_bytes).toBe(0);
    expect(good(await s.get(owner, file.id)).version).toBe(1);
  });
  it.each(["revoke", "policy", "report", "decline", "expiration"])("does not revive access after %s", async (reason) => {
    const { A, B, accept, clock, s, file } = await setup();
    const id = await accept();
    await B(decision(id, "spam"));
    if (reason === "revoke") await A(decision(id, "revoke"));
    if (reason === "policy") await A({ op: "policy", value: { ...editable, external: false } });
    if (reason === "decline") await B(decision(id, "decline"));
    if (reason === "expiration") clock.t += 3600000;
    if (reason === "report") {
      await B(decision(id, "report"));
      expect((await B({ op: "inbox" })).blocked[0]?.reported).toBe(true);
      await B({ op: "unblock", user: ADA });
    }
    await expect(B(decision(id, "restore"))).rejects.toThrow();
    expect((await B({ op: "spamInvitations" })).items).toEqual([]);
    expect((await s.get(bob, file.id)).ok).toBe(false);
  });
  it("honors the recovery window before and after a scheduled sweep", async () => {
    const { A, B, file, clock, drive, raw } = await setup();
    const day = 86400000;
    const { id } = await A({
      op: "invite",
      role: "viewer",
      id: file.id,
      email: emails[BOB]!,
      expiresAt: new Date(clock.t + 60 * day).toISOString(),
      note: "",
    });
    await B(decision(id, "spam"));
    expect((await B({ op: "spamInvitations" })).items[0]!.until).toBe(new Date(clock.t + 30 * day).toISOString());
    clock.t += 30 * day;
    await expect(B(decision(id, "restore"))).rejects.toThrow();
    expect((await B({ op: "spamInvitations" })).items).toEqual([]);
    await sweep(drive);
    expect(raw.prepare("SELECT state,spam_at,spam_by FROM file_invitation WHERE id=?").get(id)).toEqual({
      state: "declined",
      spam_at: null,
      spam_by: null,
    });
  });
  it("pages equal timestamps without showing other accounts or duplicating entries", async () => {
    const { B, clock, raw } = await setup();
    const add = raw.prepare(
      "INSERT INTO file_invitation (id,org_id,target_id,sender_id,sender_email,recipient_email,role,state,created_at,updated_at,expires_at,spam_by,spam_at) VALUES (?,?,?,?,?,?,'viewer','pending',?,?,?,?,?)",
    );
    for (let n = 0; n < 44; n++) {
      const key = String(n).padStart(20, "0");
      add.run("inv_" + key, ORG, "fil_" + key, ADA, emails[ADA]!, emails[BOB]!, clock.t, clock.t, clock.t + 5000, BOB, clock.t);
    }
    const first = await B({ op: "spamInvitations" });
    expect(first.items).toHaveLength(40);
    const second = await B({ op: "spamInvitations", before: first.next });
    expect(second.items).toHaveLength(4);
    expect(second.next).toBeUndefined();
    expect(new Set([...first.items, ...second.items].map((r) => r.id)).size).toBe(44);
  });
});
