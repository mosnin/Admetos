import { describe, expect, it } from "vitest";
import { DRIVE_PART_BYTES, DRIVE_UPLOAD_TTL_SECONDS, type DriveCaller } from "@admetos/contracts";
import {
  abortUpload,
  completeUpload,
  createFolder,
  discardTransfer,
  moveFolder,
  pendingTransfers,
  putPart,
  readContent,
  rememberFolder,
  resumeTransfer,
  renameFolder,
  type Principal,
  share,
  startUpload,
  sweep,
  unshare,
  uploadStatus,
} from "../src/drive.js";
import { reviewDrop } from "../src/drop.js";
import { sha256Hex } from "../src/util.js";
import { ADA, BOB, CAROL, ORG, OTHER_ORG, person, text, world } from "./harness.js";
const who = person(ADA);
const ada: DriveCaller = { orgId: ORG, userId: ADA, personal: false, role: "member" };
const args = { name: "Clip.txt", bytes: 5, resumable: true };

describe("In-flight uploads from the earlier Drive Web client", () => {
  const signed = { ...ada, filesSession: "x".repeat(43) };
  const input = { name: "Original.txt", bytes: 5 };
  it("requires the original workspace, person, signed-in session and upload credential without enrolling in recovery", async () => {
    const { drive, service, usageRow } = world();
    const t = await startUpload(drive, who, input);
    const check = (c: DriveCaller, token = t.token) => service.confirmLegacyUpload!(c, t.uploadId, token);
    expect(await check(signed)).toEqual({ ok: true, value: true });
    expect((await pendingTransfers(drive, who)).items).toHaveLength(0);
    for (const caller of [ada, { ...signed, userId: BOB }, { ...signed, orgId: OTHER_ORG }]) {
      expect(await check(caller)).toEqual({ ok: true, value: false });
    }
    expect(await check(signed, "different")).toMatchObject({ ok: false, code: "not_found" });
    expect(usageRow()?.reserved_bytes).toBe(5);
    const current = await startUpload(drive, who, args);
    expect(await service.confirmLegacyUpload!(signed, current.uploadId, current.token)).toEqual({ ok: true, value: false });
    await abortUpload(drive, t.uploadId, t.token);
    expect(await check(signed)).toEqual({ ok: true, value: false });
  });

  it("permits a lost completion response for that exact current version and never adopts a replacement", async () => {
    const { drive, service } = world();
    const check = (t: { uploadId: string; token: string }) => service.confirmLegacyUpload!(signed, t.uploadId, t.token);
    const t = await startUpload(drive, who, input);
    await putPart(drive, t.uploadId, t.token, 1, text("hello"));
    const file = await completeUpload(drive, t.uploadId, t.token);
    expect(await check(t)).toEqual({ ok: true, value: true });
    const next = await startUpload(drive, who, { ...input, replaceFileId: file.id, baseVersionId: file.versionId });
    expect(await check(next)).toEqual({ ok: true, value: false });
    await putPart(drive, next.uploadId, next.token, 1, text("newer"));
    await completeUpload(drive, next.uploadId, next.token);
    expect(await check(t)).toEqual({ ok: true, value: false });
  });

  it("does not publish an earlier tab's bytes to a reader added to a parent just before publication", async () => {
    const { drive, service, clock, raw, usageRow } = world();
    const space = { kind: "private", userId: ADA } as const;
    const parent = await createFolder(drive, who, { name: "Private", space, parentId: null });
    const child = await createFolder(drive, who, { name: "Notes", space, parentId: parent.id });
    const t = await startUpload(drive, who, { ...input, folderId: child.id });
    await putPart(drive, t.uploadId, t.token, 1, text("hello"));
    expect(await service.confirmLegacyUpload!(signed, t.uploadId, t.token)).toEqual({ ok: true, value: true });
    const batch = drive.db.batch.bind(drive.db);
    let changed = false;
    drive.db.batch = (async (statements: D1PreparedStatement[]) => {
      if (!changed && statements.some((s) => (s as unknown as { sql: string }).sql.includes("INSERT INTO file_upload_guard"))) {
        changed = true;
        clock.t++;
        await share(drive, who, parent.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
      }
      return batch(statements);
    }) as D1Database["batch"];
    expect(await service.completeUpload(t.uploadId, t.token)).toMatchObject({ ok: false, code: "conflict" });
    expect(changed).toBe(true);
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 0 });
    expect(raw.prepare("SELECT id FROM file").all()).toHaveLength(0);
    expect(raw.prepare("SELECT id FROM file_version").all()).toHaveLength(0);
  });

  it.each(["move", "link", "invitation", "index"])(
    "blocks a same-millisecond %s that would expand an unreviewed upload",
    async (change) => {
      const { drive, service, clock, usageRow } = world();
      const space = { kind: "private", userId: ADA } as const;
      const shared = await createFolder(drive, who, { space, name: "Shared", parentId: null });
      await share(drive, who, shared.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
      const parent = await createFolder(drive, who, { space, name: "Personal", parentId: null });
      const child = await createFolder(drive, who, { space, name: "Notes", parentId: parent.id });
      clock.t++;
      const t = await startUpload(drive, who, { ...input, folderId: child.id, resumable: true });
      await putPart(drive, t.uploadId, t.token, 1, text("hello"));
      const expiresAt = new Date(clock.t + 3600000).toISOString();
      if (change === "move") await moveFolder(drive, who, parent.id, shared.id);
      if (change === "link") await share(drive, who, parent.id, { grantee: { kind: "link" }, role: "viewer", expiresAt });
      if (change === "index") await rememberFolder(drive, who, parent.id, true);
      if (change === "invitation") {
        const result = await service.command(
          signed,
          { op: "invite", id: parent.id, role: "viewer", email: "new-reader@example.test", note: "", expiresAt },
          { verifiedEmail: "ada@example.test" },
        );
        expect(result).toMatchObject({ ok: true });
      }
      expect(await service.completeUpload(t.uploadId, t.token)).toMatchObject({ ok: false, code: "conflict" });
      expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 0 });
    },
  );

  it("rechecks membership, live folder access and expiry without modifying the reservation", async () => {
    const { drive, service, clock, usageRow } = world();
    const bob = person(BOB);
    const folder = await createFolder(drive, bob, { name: "Inbox", parentId: null, space: { kind: "private", userId: BOB } });
    const grant = await share(drive, bob, folder.id, { grantee: { kind: "person", userId: ADA }, role: "editor" });
    const t = await startUpload(drive, who, { ...input, folderId: folder.id });
    const check = () => service.confirmLegacyUpload!(signed, t.uploadId, t.token);
    expect(await check()).toEqual({ ok: true, value: true });
    await unshare(drive, bob, grant.shareId);
    expect(await check()).toEqual({ ok: true, value: false });
    await share(drive, bob, folder.id, { grantee: { kind: "person", userId: ADA }, role: "editor" });
    expect(await check()).toEqual({ ok: true, value: true });
    const original = drive.filePrincipal;
    drive.filePrincipal = async () => null;
    expect(await check()).toEqual({ ok: true, value: false });
    drive.filePrincipal = async () => {
      throw new Error("Accounts unavailable");
    };
    expect(await check()).toMatchObject({ ok: false, code: "unavailable" });
    drive.filePrincipal = original;
    clock.t += DRIVE_UPLOAD_TTL_SECONDS * 1000;
    expect(await check()).toEqual({ ok: true, value: false });
    expect(usageRow()?.reserved_bytes).toBe(5);
    await sweep(drive);
    expect(usageRow()?.reserved_bytes).toBe(0);
  });
});

describe("Resuming Files uploads with a fresh browser session", () => {
  it("lists only that person's browser transfers, refuses mismatched bytes and rotates the handle once", async () => {
    const { drive, service, usageRow } = world();
    const t = await startUpload(drive, who, args);
    await putPart(drive, t.uploadId, t.token, 1, text("hello"));
    const hidden = await startUpload(drive, who, { name: "From SDK", bytes: 5 });
    const own = await pendingTransfers(drive, who);
    const transfer = own.items[0]!;
    expect(own.items).toHaveLength(1);
    const delegated = person(ADA, "member", ORG, { consent: "delegated-app" });
    await expect(pendingTransfers(drive, delegated)).rejects.toMatchObject({ code: "forbidden" });
    await expect(discardTransfer(drive, delegated, t.uploadId, transfer.revision)).rejects.toMatchObject({ code: "forbidden" });
    expect(transfer).toMatchObject({
      id: t.uploadId,
      received: [1],
      receivedBytes: 5,
      bytes: 5,
      destination: "Workspace",
      name: args.name,
    });
    expect(JSON.stringify(own)).not.toMatch(/token|sha256|object_key|dut_/);
    expect(await service.pendingTransfers({ ...ada, userId: BOB, role: "owner" })).toMatchObject({ ok: true, value: { items: [] } });
    expect((await pendingTransfers(drive, person(ADA, "owner", OTHER_ORG))).items).toEqual([]);
    const proof = await sha256Hex("1=" + (await sha256Hex("hello")));
    const input = { id: t.uploadId, revision: transfer.revision, review: transfer.review!.proof, proof };
    expect(await service.resumeTransfer({ ...ada, userId: BOB }, input)).toMatchObject({ ok: false, code: "not_found" });
    expect(await service.resumeTransfer(ada, { ...input, id: hidden.uploadId })).toMatchObject({ ok: false, code: "not_found" });
    expect(await service.resumeTransfer(ada, { ...input, proof: await sha256Hex("1=" + (await sha256Hex("world"))) })).toMatchObject({
      ok: false,
      code: "invalid",
    });
    const resumed = await resumeTransfer(drive, who, input);
    expect(resumed.token).not.toBe(t.token);
    await expect(abortUpload(drive, t.uploadId, t.token)).rejects.toMatchObject({ code: "not_found" });
    await expect(putPart(drive, t.uploadId, t.token, 1, text("wrong"))).rejects.toMatchObject({ code: "not_found" });
    expect(await service.discardTransfer(ada, input.id, input.revision)).toMatchObject({ ok: false, code: "conflict" });
    await expect(resumeTransfer(drive, who, input)).rejects.toMatchObject({ code: "conflict" });
    const saved = await completeUpload(drive, resumed.uploadId, resumed.token);
    expect(await new Response((await readContent(drive, who, saved.id)).object.body).text()).toBe("hello");
    expect(usageRow()).toMatchObject({ reserved_bytes: 5, used_bytes: 5 });
    await abortUpload(drive, hidden.uploadId, hidden.token);
    expect((await pendingTransfers(drive, who)).items).toEqual([]);
  });
  it("keeps private ancestors hidden, binds the session and checks inherited access before resuming and publishing", async () => {
    const { drive, usageRow } = world();
    const bob = person(BOB);
    const parent = await createFolder(drive, bob, { name: "Restricted parent", parentId: null, space: { kind: "private", userId: BOB } });
    const child = await createFolder(drive, bob, { name: "Writable destination", parentId: parent.id });
    await share(drive, bob, child.id, { grantee: { kind: "person", userId: ADA }, role: "editor" });
    const t = await startUpload(drive, who, { ...args, folderId: child.id });
    const session = (filesSession: string) => ({ ...who, filesSession }) as Principal;
    const personA = session("new-session");
    const current = async () => (await pendingTransfers(drive, personA)).items[0]!;
    const first = await current();
    expect(first).toMatchObject({
      destination: child.name,
      review: { audience: "shared", access: [{ kind: "person", role: "editor", count: 1 }] },
    });
    for (const hidden of [parent.id, parent.name, child.id, BOB, ADA, t.token]) expect(JSON.stringify(first)).not.toContain(hidden);
    const req = { id: t.uploadId, revision: first.revision, proof: await sha256Hex(""), review: first.review!.proof };
    await expect(resumeTransfer(drive, session("another-session"), req)).rejects.toMatchObject({ code: "conflict" });
    await share(drive, bob, parent.id, { grantee: { kind: "person", userId: CAROL }, role: "viewer" });
    await expect(resumeTransfer(drive, personA, req)).rejects.toMatchObject({ code: "conflict" });
    const next = await current();
    expect(next.review!.access.map((a) => a.role).sort()).toEqual(["editor", "viewer"]);
    expect(JSON.stringify(next)).not.toContain(CAROL);
    const ticket = await resumeTransfer(drive, personA, { ...req, review: next.review!.proof });
    await putPart(drive, ticket.uploadId, ticket.token, 1, text("hello"));
    await renameFolder(drive, bob, parent.id, "Changed ancestor");
    expect(await current()).toMatchObject({ destination: null });
    await expect(completeUpload(drive, ticket.uploadId, ticket.token)).rejects.toMatchObject({ code: "conflict" });
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 0 });
  });
  it("does not refresh a stale original upload approval during recovery or use a review for another reservation", async () => {
    if (who.kind !== "person") throw new Error("Requires a person");
    const { drive, usageRow } = world();
    const root = await createFolder(drive, who, { name: "Notes", parentId: null, space: { kind: "private", userId: ADA } });
    const review = await reviewDrop(drive, who, { op: "reviewDrop", space: "private", folder: root.id });
    const first = await startUpload(drive, who, { ...args, folderId: root.id, drop: review.approval });
    const second = await startUpload(drive, who, { ...args, folderId: root.id });
    const jobs = (await pendingTransfers(drive, who)).items;
    const item = jobs.find((r) => r.id === first.uploadId)!;
    const other = jobs.find((r) => r.id === second.uploadId)!;
    const req = { id: first.uploadId, revision: item.revision, proof: await sha256Hex(""), review: item.review!.proof };
    await expect(resumeTransfer(drive, who, { ...req, review: other.review!.proof })).rejects.toMatchObject({ code: "conflict" });
    await share(drive, who, root.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    const changed = (await pendingTransfers(drive, who)).items;
    expect(changed.find((r) => r.id === first.uploadId)!.review).toBeUndefined();
    expect(changed.find((r) => r.id === second.uploadId)!.review?.access).toHaveLength(1);
    await expect(resumeTransfer(drive, who, req)).rejects.toMatchObject({ code: "forbidden" });
    await discardTransfer(drive, who, req.id, req.revision);
    await discardTransfer(drive, who, other.id, other.revision);
    expect(usageRow()?.reserved_bytes).toBe(0);
  });
  it("matches non-contiguous parts and refuses a stale snapshot", async () => {
    const { drive, usageRow } = world();
    const t = await startUpload(drive, who, { ...args, bytes: DRIVE_PART_BYTES + 3 });
    const [first] = (await pendingTransfers(drive, who)).items;
    await putPart(drive, t.uploadId, t.token, 2, text("end"));
    await expect(discardTransfer(drive, who, t.uploadId, first!.revision)).rejects.toMatchObject({ code: "conflict" });
    const [item] = (await pendingTransfers(drive, who)).items;
    expect(item).toMatchObject({ received: [2], receivedBytes: 3 });
    const fresh = await resumeTransfer(drive, who, {
      id: t.uploadId,
      revision: item!.revision,
      review: item!.review!.proof,
      proof: await sha256Hex("2=" + (await sha256Hex("end"))),
    });
    expect((await uploadStatus(drive, fresh.uploadId, fresh.token)).received).toEqual([2]);
    await abortUpload(drive, fresh.uploadId, fresh.token);
    expect(usageRow()?.reserved_bytes).toBe(0);
  });
  it("hides a revoked destination, still lets its uploader reclaim the reservation and expires other transfers", async () => {
    const { drive, usageRow, clock } = world();
    const bob = person(BOB);
    const folder = await createFolder(drive, bob, { name: "Review", parentId: null, space: { kind: "private", userId: BOB } });
    const grant = await share(drive, bob, folder.id, { grantee: { kind: "person", userId: ADA }, role: "editor" });
    const t = await startUpload(drive, who, { ...args, folderId: folder.id });
    expect((await pendingTransfers(drive, who)).items[0]?.destination).toBe("Review");
    await unshare(drive, bob, grant.shareId);
    const [item] = (await pendingTransfers(drive, who)).items;
    expect(item?.destination).toBeNull();
    await expect(
      resumeTransfer(drive, who, { id: t.uploadId, revision: item!.revision, review: "0".repeat(64), proof: await sha256Hex("") }),
    ).rejects.toMatchObject({
      code: "forbidden",
    });
    await discardTransfer(drive, who, t.uploadId, item!.revision);
    expect(usageRow()?.reserved_bytes).toBe(0);
    await startUpload(drive, who, args);
    clock.t += DRIVE_UPLOAD_TTL_SECONDS * 1000 + 1;
    expect((await pendingTransfers(drive, who)).items).toEqual([]);
    await sweep(drive);
    expect(usageRow()?.reserved_bytes).toBe(0);
  });
});

describe("recover a lost initial upload response", () => {
  it("serializes two overlapping initial requests, reserves once and closes replay as soon as a part arrives", async () => {
    const { drive, usageRow } = world();
    const input = { ...args, startIntent: crypto.randomUUID(), bytes: DRIVE_PART_BYTES + 5 };
    const [first, next] = await Promise.all([startUpload(drive, who, input), startUpload(drive, who, input)]);
    expect(next).toEqual(first);
    expect(usageRow()?.reserved_bytes).toBe(input.bytes);
    expect((await pendingTransfers(drive, who)).items).toHaveLength(1);
    await putPart(drive, first.uploadId, next.token, 2, text("hello"));
    await expect(startUpload(drive, who, input)).rejects.toMatchObject({ code: "conflict" });
    expect(usageRow()?.reserved_bytes).toBe(input.bytes);
    await abortUpload(drive, first.uploadId, first.token);
    expect(usageRow()?.reserved_bytes).toBe(0);
    await expect(startUpload(drive, who, input)).rejects.toMatchObject({ code: "conflict" });
  });
  it("binds a start to the person, role, workspace and exact destination, file properties and deadline", async () => {
    const { drive, clock, usageRow } = world();
    const input = { ...args, startIntent: crypto.randomUUID(), mediaType: "text/plain" };
    await expect(startUpload(drive, who, { ...input, startIntent: "guess" })).rejects.toMatchObject({ code: "invalid" });
    await expect(startUpload(drive, who, { ...input, resumable: false })).rejects.toMatchObject({ code: "invalid" });
    const t = await startUpload(drive, who, input);
    for (const change of [
      { name: "Another.dat" },
      { bytes: 6 },
      { mediaType: "video/mp4" },
      { space: { kind: "private" as const, userId: ADA } },
    ])
      await expect(startUpload(drive, who, { ...input, ...change })).rejects.toMatchObject({ code: "conflict" });
    await expect(startUpload(drive, person(ADA, "admin"), input)).rejects.toMatchObject({ code: "conflict" });
    const other = await startUpload(drive, person(BOB), input);
    const team = await startUpload(drive, person(ADA, "member", OTHER_ORG), input);
    expect(new Set([t.token, other.token, team.token]).size).toBe(3);
    expect(usageRow()?.reserved_bytes).toBe(10);
    clock.t += 7000;
    expect(await startUpload(drive, who, input)).toEqual(t);
    clock.t += DRIVE_UPLOAD_TTL_SECONDS * 1000;
    await expect(startUpload(drive, who, input)).rejects.toMatchObject({ code: "conflict" });
    expect((await pendingTransfers(drive, who)).items).toEqual([]);
    await sweep(drive);
    expect(usageRow()?.reserved_bytes).toBe(0);
  });
  it("never revives a stale browser after the reservation was reclaimed", async () => {
    const { drive } = world();
    const input = { ...args, startIntent: crypto.randomUUID() };
    const prior = await startUpload(drive, who, input);
    const [item] = (await pendingTransfers(drive, who)).items;
    const resumed = await resumeTransfer(drive, who, {
      id: prior.uploadId,
      revision: item!.revision,
      review: item!.review!.proof,
      proof: await sha256Hex(""),
    });
    await expect(startUpload(drive, who, input)).rejects.toMatchObject({ code: "conflict" });
    await expect(uploadStatus(drive, prior.uploadId, prior.token)).rejects.toMatchObject({ code: "not_found" });
    await putPart(drive, resumed.uploadId, resumed.token, 1, text("hello"));
    await completeUpload(drive, resumed.uploadId, resumed.token);
    await expect(startUpload(drive, who, input)).rejects.toMatchObject({ code: "conflict" });
  });
});
