import { describe, it, expect } from "vitest";
import type { DropReplies, CitationRefs } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { completeUpload, putPart, share, unshare, writeFile, startUpload, createFolder, copyFile } from "../src/drive.js";
import { ADA, BOB, CAROL, person, text, world } from "./harness.js";
const stale = { code: "conflict" };
async function setup(audio = false) {
  const w = world(),
    d = w.drive;
  const owner = person(ADA),
    reader = person(BOB);
  const file = await writeFile(d, owner, {
    name: audio ? "Music.ogg" : "Members.txt",
    space: { kind: "private", userId: ADA },
    bytes: text(audio ? "OggSOpus" : "June roster"),
  });
  const { shareId } = await share(d, owner, file.id, { role: "viewer", grantee: { kind: "person", userId: BOB } });
  const ref = { id: file.id, version: file.versionId };
  const space = { kind: "private" as const, userId: BOB };
  const to = await createFolder(d, reader, { name: "Notes", space, parentId: null });
  const approval = async () =>
    ((await command(d, reader, { op: "reviewDrop", folder: to.id, space: "private" })) as DropReplies["reviewDrop"]).approval;
  const drop = await approval();
  const shareFolder = () => share(d, reader, to.id, { role: "viewer", grantee: { kind: "person", userId: CAROL } });
  const withdraw = () => unshare(d, owner, shareId);
  const prepare = async (sources: CitationRefs = [ref]) => {
    const bytes = text("June · excerpt");
    const t = await startUpload(d, reader, {
      space,
      folderId: to.id,
      name: "From my files.md",
      bytes: bytes.length,
      resumable: true,
      drop: { ...drop, sources },
    });
    await putPart(d, t.uploadId, t.token, 1, bytes);
    const inspect = () =>
      w.raw.prepare("SELECT status,excerpt_refs,web_resume FROM upload WHERE id=?").get(t.uploadId) as {
        status: string;
        excerpt_refs: string | null;
        web_resume: number;
      };
    const finish = () => completeUpload(d, t.uploadId, t.token);
    return { finish, inspect };
  };
  const count = () => w.raw.prepare("SELECT id FROM file WHERE folder_id=?").all(to.id).length;
  return { ...w, d, owner, reader, ref, space, to, approval, drop, shareFolder, withdraw, prepare, count };
}

describe("Save excerpts and embedded copies", () => {
  it("stores just reference checks during inspection and clears them on publication", async () => {
    const { ref, prepare, usageRow, count } = await setup();
    const { finish, inspect } = await prepare();
    expect(inspect().web_resume).toBe(0);
    expect(JSON.parse(inspect().excerpt_refs!)).toEqual({ files: [ref], personal: false });
    const file = await finish();
    expect((await finish()).versionId).toBe(file.versionId);
    expect(count()).toBe(1);
    expect(inspect()).toMatchObject({ status: "completed", excerpt_refs: null });
    expect(usageRow()?.reserved_bytes).toBe(0);
  });
  it("denies unknown, doubled and replaced source versions before retaining bytes", async () => {
    const { ref, prepare, usageRow } = await setup();
    await expect(prepare([{ ...ref, version: "ver_" + "a".repeat(32) }])).rejects.toMatchObject(stale);
    await expect(prepare([ref, ref])).rejects.toMatchObject({ code: "invalid" });
    expect(usageRow()?.reserved_bytes).toBe(0);
  });
  for (const change of ["source", "destination"])
    it("withdraws the save when the " + change + " changes during scanning", async () => {
      const { d, prepare, withdraw, shareFolder, usageRow, count } = await setup();
      const { finish, inspect } = await prepare();
      let ran = false;
      d.scanner = {
        scan: async () => {
          ran = true;
          if (change === "source") await withdraw();
          else await shareFolder();
          return "clean";
        },
      };
      await expect(finish()).rejects.toMatchObject(stale);
      expect(ran).toBe(true);
      expect(inspect()).toMatchObject({ status: "aborted", excerpt_refs: null });
      expect(usageRow()?.reserved_bytes).toBe(0);
      expect(count()).toBe(0);
    });
  it("atomically cancels publication on a last-moment change to a caption", async () => {
    const { d, owner, ref, prepare, usageRow, count, raw } = await setup(true);
    const first = (await command(d, owner, {
      op: "updateTrack",
      ...ref,
      language: "fr",
      revision: 0,
      track: { label: "French", cues: [{ start: 0, end: 1200, text: "Plage." }] },
    })) as { stamp: string };
    const { finish } = await prepare([{ ...ref, tracks: [{ language: "fr", revision: 1, stamp: first.stamp }] }]);
    const batch = d.db.batch.bind(d.db);
    let updated = false;
    d.db.batch = (async (stmts: D1PreparedStatement[]) => {
      if (!updated && stmts.some((s) => (s as unknown as { sql: string }).sql.includes("files_upload_guard"))) {
        raw.prepare("UPDATE files_track SET stamp=lower(hex(randomblob(16))) WHERE version_id=?").run(ref.version);
        updated = true;
      }
      return batch(stmts);
    }) as D1Database["batch"];
    await expect(finish()).rejects.toMatchObject(stale);
    expect(updated).toBe(true);
    expect(usageRow()?.reserved_bytes).toBe(0);
    expect(count()).toBe(0);
  });
  it("checks the folder a person reviewed before copying a linked attachment", async () => {
    const { d, reader, ref, to, space, drop, approval, shareFolder, count } = await setup();
    const input = { space, folderId: to.id, versionId: ref.version, drop };
    await shareFolder();
    await expect(copyFile(d, reader, ref.id, input)).rejects.toMatchObject(stale);
    expect(count()).toBe(0);
    const copy = await copyFile(d, reader, ref.id, { ...input, drop: await approval() });
    expect(copy.id).not.toBe(ref.id);
    expect(count()).toBe(1);
  });
});
