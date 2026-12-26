import { describe, expect, it } from "vitest";
import { DRIVE_PART_BYTES, DRIVE_UPLOAD_TTL_SECONDS, type DriveCaller } from "@admetos/contracts";
import {
  abortUpload,
  completeUpload,
  createFolder,
  discardTransfer,
  pendingTransfers,
  putPart,
  readContent,
  resumeTransfer,
  share,
  startUpload,
  sweep,
  unshare,
  uploadStatus,
} from "../src/drive.js";
import { sha256Hex } from "../src/util.js";
import { ADA, BOB, ORG, OTHER_ORG, person, text, world } from "./harness.js";
const who = person(ADA);
const ada: DriveCaller = { orgId: ORG, userId: ADA, personal: false, role: "member" };
const args = { name: "Clip.txt", bytes: 5, resumable: true };

describe("Resuming Files uploads with a fresh browser session", () => {
  it("lists only that person's browser transfers, refuses mismatched bytes and rotates the handle once", async () => {
    const { drive, service, usageRow } = world();
    const t = await startUpload(drive, who, args);
    await putPart(drive, t.uploadId, t.token, 1, text("hello"));
    const hidden = await startUpload(drive, who, { name: "From SDK", bytes: 5 });
    const own = await pendingTransfers(drive, who);
    const transfer = own.items[0]!;
    expect(own.items).toHaveLength(1);
    expect(transfer).toMatchObject({ id: t.uploadId, received: [1], receivedBytes: 5, bytes: 5, destination: "Workspace", name: args.name });
    expect(JSON.stringify(own)).not.toMatch(/token|sha256|object_key|dut_/);
    expect(await service.pendingTransfers({ ...ada, userId: BOB, role: "owner" })).toMatchObject({ ok: true, value: { items: [] } });
    expect((await pendingTransfers(drive, person(ADA, "owner", OTHER_ORG))).items).toEqual([]);
    const proof = await sha256Hex("1=" + (await sha256Hex("hello")));
    const input = { id: t.uploadId, revision: transfer.revision, proof };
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
    await expect(resumeTransfer(drive, who, { id: t.uploadId, revision: item!.revision, proof: await sha256Hex("") })).rejects.toMatchObject({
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
