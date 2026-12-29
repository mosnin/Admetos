import { describe, expect, it, vi } from "vitest";
import { DRIVE_PART_BYTES } from "@admetos/contracts";
import { ADA, BOB, ORG, OTHER_ORG, person, world, text, agent } from "./harness.js";
import { completeUpload, copyFile, purge, putPart, share, startUpload, unshare, trash, writeFile } from "../src/drive.js";
import { command } from "../src/commands.js";

async function setup() {
  const { drive: d } = world();
  const owner = person(ADA);
  const reader = person(BOB);
  const file = await writeFile(d, owner, { space: { kind: "private", userId: ADA }, name: "private.txt", bytes: text("abc") });
  const check = { op: "verifyBytes" as const, id: file.id, version: file.versionId, actor: { workspace: ORG, person: BOB } };
  const grant = () => share(d, owner, file.id, { role: "viewer", grantee: { kind: "person", userId: BOB } });
  return { owner, reader, d, file, check, grant };
}

describe("verify saved version", () => {
  it("keeps the last accepted part checksums once per retained object and removes them with the last reference", async () => {
    const { drive: d } = world();
    const owner = person(ADA);
    const reader = person(BOB);
    const first = new Uint8Array(DRIVE_PART_BYTES).fill(9);
    const last = text("last");
    const upload = async (name: string) => {
      const t = await startUpload(d, owner, { name, space: { kind: "private", userId: ADA }, bytes: first.length + last.length });
      await putPart(d, t.uploadId, t.token, 2, text("lost"));
      await putPart(d, t.uploadId, t.token, 2, last);
      await putPart(d, t.uploadId, t.token, 1, first);
      return completeUpload(d, t.uploadId, t.token);
    };
    const file = await upload("one.bin");
    const same = await upload("same.bin");
    const other = await copyFile(d, owner, file.id, { folderId: null, space: { kind: "private", userId: ADA } });
    const count = () => d.db.prepare("SELECT count(*) AS n FROM files_download_parts").first();
    expect(await count()).toEqual({ n: 1 });
    const parts = await Promise.all(
      [first, last].map(async (b) =>
        Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b)), (v) => v.toString(16).padStart(2, "0")).join(""),
      ),
    );
    const actor = { workspace: ORG, person: BOB };
    const check = { op: "verifyBytes" as const, id: file.id, version: file.versionId, actor };
    const full = { ...check, includeParts: true as const };
    await expect(command(d, reader, full)).rejects.toMatchObject({ code: "not_found" });
    const { shareId } = await share(d, owner, file.id, { role: "viewer", grantee: { kind: "person", userId: BOB } });
    const get = vi.spyOn(d.blobs, "get");
    const summary = await command(d, reader, check);
    expect(summary).toMatchObject({ progressId: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(summary).not.toHaveProperty("parts");
    expect(summary).not.toHaveProperty("progressKey");
    const saved = await command(d, reader, full);
    expect(saved).toEqual({ ...summary, parts, progressKey: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(await command(d, reader, full)).toEqual(saved);
    const own = await command(d, owner, { ...full, actor: { ...actor, person: ADA } });
    if (!own || !("progressKey" in own) || !saved || !("progressKey" in saved)) throw Error();
    expect(own.progressKey).not.toEqual(saved.progressKey);
    expect(own.progressId).not.toEqual(saved.progressId);
    const duplicate = await command(d, owner, { ...full, id: same.id, version: same.versionId, actor: { ...actor, person: ADA } });
    expect(duplicate).toMatchObject({ parts });
    expect(duplicate).not.toMatchObject({ progressId: own.progressId });
    const secret = d.urlSecret;
    d.urlSecret = "rotated-local-test";
    expect(await command(d, reader, full)).not.toMatchObject({ progressKey: saved.progressKey });
    d.urlSecret = secret;
    expect(get).not.toHaveBeenCalled();
    await unshare(d, owner, shareId);
    await expect(command(d, reader, full)).rejects.toMatchObject({ code: "not_found" });
    for (const item of [file, same]) {
      await trash(d, owner, item.id);
      await purge(d, owner, item.id);
      expect(await count()).toEqual({ n: 1 });
    }
    expect(await command(d, owner, { ...full, id: other.id, version: other.versionId, actor: { ...actor, person: ADA } })).toMatchObject({
      parts,
    });
    await trash(d, owner, other.id);
    await purge(d, owner, other.id);
    expect(await count()).toEqual({ n: 0 });
  });
  it("looks up a pinned version without reading the bucket, including an earlier version", async () => {
    const { owner, reader, d, file, check, grant } = await setup();
    await grant();
    const get = vi.spyOn(d.blobs, "get");
    const expected = {
      version: file.versionId,
      number: 1,
      current: true,
      bytes: 3,
      storage: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      partBytes: DRIVE_PART_BYTES,
    };
    expect(await command(d, reader, check)).toEqual(expected);
    expect(get).not.toHaveBeenCalled();
    const current = await writeFile(d, owner, { replaceFileId: file.id, name: file.name, bytes: text("version two") });
    expect(await command(d, reader, check)).toEqual({ ...expected, current: false });
    expect(await command(d, reader, { ...check, version: current.versionId })).toMatchObject({
      number: 2,
      bytes: 11,
      current: true,
      storage: current.sha256,
    });
    await trash(d, owner, file.id);
    await expect(command(d, reader, check)).rejects.toMatchObject({ code: "not_found" });
  });
  it("requires the live member, correct workspace, clean version, and a current grant", async () => {
    const { owner, reader, d, check, grant } = await setup();
    await expect(command(d, reader, check)).rejects.toMatchObject({ code: "not_found" });
    const { shareId } = await grant();
    const other = await writeFile(d, owner, { space: { kind: "private", userId: ADA }, name: "another.txt", bytes: text("other") });
    await expect(command(d, reader, { ...check, version: other.versionId })).rejects.toMatchObject({ code: "not_found" });
    for (const actor of [
      { person: ADA, workspace: ORG },
      { person: BOB, workspace: OTHER_ORG },
    ]) {
      await expect(command(d, reader, { ...check, actor })).rejects.toMatchObject({ code: "not_found" });
    }
    await expect(command(d, agent(), check)).rejects.toMatchObject({ code: "invalid" });
    await expect(command(d, person(BOB, "member", ORG, { consent: "share" }), check)).rejects.toMatchObject({ code: "not_found" });
    await d.db.prepare("UPDATE file_version SET scan='blocked' WHERE id=?").bind(check.version).run();
    await expect(command(d, reader, check)).rejects.toMatchObject({ code: "not_found" });
    await d.db.prepare("UPDATE file_version SET scan='clean' WHERE id=?").bind(check.version).run();
    await unshare(d, owner, shareId);
    await expect(command(d, reader, check)).rejects.toMatchObject({ code: "not_found" });
    await grant();
    d.filePrincipal = async () => null;
    await expect(command(d, reader, check)).rejects.toMatchObject({ code: "not_found" });
  });
  it.each(["download", "offline", "copy"] as const)("honors a %s restriction", async (action) => {
    const { owner, reader, d, check, file, grant } = await setup();
    await grant();
    await command(d, owner, { op: "delivery", id: file.id, set: { scope: "readers", actions: [action], revision: 0 } });
    await expect(command(d, reader, check)).rejects.toMatchObject({ code: "forbidden" });
    await expect(command(d, reader, { ...check, includeParts: true })).rejects.toMatchObject({ code: "forbidden" });
  });
});
