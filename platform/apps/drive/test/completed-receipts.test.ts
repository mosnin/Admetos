import { describe, expect, it } from "vitest";
import {
  completeUpload,
  createFolder,
  getFile,
  moveFile,
  putPart,
  share,
  startUpload,
  trash,
  unshare,
  uploadStatus,
  writeFile,
} from "../src/drive.js";
import { ADA, BOB, person, text, world } from "./harness.js";

async function saved() {
  const w = world();
  const d = w.drive;
  const owner = person(ADA);
  const author = person(BOB);
  const space = { kind: "private" as const, userId: ADA };
  const folder = await createFolder(d, owner, { parentId: null, name: "Inbox", space });
  const { shareId } = await share(d, owner, folder.id, { grantee: { kind: "person", userId: BOB }, role: "editor" });
  const t = await startUpload(d, author, { folderId: folder.id, name: "Notes.txt", bytes: 3 });
  await putPart(d, t.uploadId, t.token, 1, text("one"));
  const finish = () => completeUpload(d, t.uploadId, t.token, "reject");
  const status = () => uploadStatus(d, t.uploadId, t.token);
  const receipt = await finish();
  return { ...w, d, owner, author, space, folder, shareId, t, finish, status, receipt };
}

describe("Replaying a completed upload", () => {
  it.each(["finish", "status"] as const)("rechecks ticket expiry after Accounts responds to %s", async (action) => {
    const w = await saved();
    w.d.filePrincipal = async () => {
      w.clock.t = Date.parse(w.t.expiresAt);
      return { kind: "person", role: "member", personal: false };
    };
    await expect(w[action]()).rejects.toMatchObject({ code: "not_found" });
  });

  it("preserves the receipt across temporary authority failures", async () => {
    const { d, finish, status, receipt } = await saved();
    d.filePrincipal = async () => {
      throw new Error("Offline");
    };
    await expect(status()).rejects.toMatchObject({ code: "unavailable" });
    await expect(finish()).rejects.toMatchObject({ code: "unavailable" });
    d.filePrincipal = async () => ({ kind: "person", role: "member", personal: false });
    expect((await status()).versionId).toBe(receipt.versionId);
    expect((await finish()).versionId).toBe(receipt.versionId);
  });

  it("returns the original revision without publishing, reserving or billing again", async () => {
    const { finish, status, receipt, usageRow, outbox } = await saved();
    const events = outbox();
    const usage = usageRow();
    expect(await status()).toMatchObject({ status: "completed", fileId: receipt.id, versionId: receipt.versionId });
    expect(await finish()).toMatchObject({ id: receipt.id, versionId: receipt.versionId, sha256: receipt.sha256 });
    expect(outbox()).toEqual(events);
    expect(usageRow()).toEqual(usage);
  });

  it("keeps the receipt ID stable but never reports a later revision as this upload", async () => {
    const { d, owner, finish, status, receipt, outbox } = await saved();
    const next = await writeFile(d, owner, { name: "Notes.txt", bytes: text("two"), replaceFileId: receipt.id });
    const events = outbox();
    expect(await status()).toMatchObject({ status: "completed", fileId: receipt.id, versionId: receipt.versionId });
    await expect(finish()).rejects.toMatchObject({ code: "conflict" });
    expect((await getFile(d, owner, receipt.id)).file.versionId).toBe(next.versionId);
    expect(outbox()).toEqual(events);
  });

  it.each(["moved", "revoked", "trashed", "expired", "departed"] as const)("retires both lookups when %s", async (event) => {
    const { d, owner, space, author, finish, status, receipt, shareId, t, clock, usageRow, outbox } = await saved();
    if (event === "moved") {
      const restricted = await createFolder(d, owner, { name: "Personal", space, parentId: null });
      await moveFile(d, owner, receipt.id, restricted.id);
      await expect(getFile(d, author, receipt.id)).rejects.toMatchObject({ code: "not_found" });
    }
    if (event === "revoked") await unshare(d, owner, shareId);
    if (event === "trashed") await trash(d, owner, receipt.id);
    if (event === "expired") clock.t = Date.parse(t.expiresAt);
    if (event === "departed") d.filePrincipal = async () => null;
    const events = outbox();
    const usage = usageRow();
    await expect(finish()).rejects.toMatchObject({ code: "not_found" });
    await expect(status()).rejects.toMatchObject({ code: "not_found" });
    expect(outbox()).toEqual(events);
    expect(usageRow()).toEqual(usage);
  });
});
