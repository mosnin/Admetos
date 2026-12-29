import { describe, expect, it, vi } from "vitest";
import { DRIVE_PART_BYTES } from "@admetos/contracts";
import { ADA, BOB, ORG, OTHER_ORG, person, world, text, agent } from "./harness.js";
import { share, unshare, trash, writeFile } from "../src/drive.js";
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
  });
});
