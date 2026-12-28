import { describe, it, expect } from "vitest";
import type { ProjectCommand, ProjectReplies, MeetingProject, FilesContext } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { deleteTrash, getFile, writeFile, share, unshare, trash, purge } from "../src/drive.js";
import { world, person, ADA, BOB, CAROL, ORG, text } from "./harness.js";
const members = [BOB, CAROL].map((userId) => ({ userId, role: "member" as const }));
const actor = { person: ADA, workspace: ORG };
const space = { kind: "private" as const, userId: ADA };
async function fixture() {
  const w = world(),
    d = w.drive,
    me = person(ADA);
  const run = <A extends ProjectCommand>(a: A, user = ADA, ctx: FilesContext = { members }) =>
    command(d, person(user), a, ctx) as Promise<ProjectReplies[A["op"]]>;
  const note = await writeFile(d, me, { space, name: "Sensitive notes.txt", bytes: text("Sensitive") });
  const deck = await writeFile(d, me, { space, name: "Public version.md", bytes: text("Shared text") });
  const project: MeetingProject = {
    actor,
    request: crypto.randomUUID(),
    name: "Planning",
    date: "2027-01-29",
    days: 7,
    files: [
      { id: note.id, version: note.versionId, copy: false },
      { id: deck.id, version: deck.versionId, copy: true },
    ],
    participants: [{ userId: BOB, role: "viewer" }],
  };
  const review = async (input = project) => {
    const { items, ...confirm } = await run({ op: "reviewProject", project: input });
    return { items, create: { op: "createProject" as const, project: input, ...confirm } };
  };
  const create = async () => (await run((await review()).create)).id;
  return { w, d, me, run, project, review, create, note, deck };
}
describe("Meeting folders", () => {
  it("gives the selected audience an independent copy and an opaque link, once", async () => {
    const { run, review, w, d, note, deck, me } = await fixture();
    const { items, create } = await review();
    expect(items[0]?.missing).toEqual([BOB]);
    expect(items[1]?.missing).toBeUndefined();
    const used = w.usageRow()?.used_bytes;
    const { id: folder } = await run(create);
    expect(await run(create)).toEqual({ id: folder });
    expect(w.usageRow()?.used_bytes).toBe(used);
    const statement = { op: "projectLinks" as const, folder };
    expect(await run(statement)).toMatchObject({ editable: true, date: "2027-01-29", items: [{ file: { id: note.id, changed: false } }] });
    const other = await run(statement, BOB);
    expect(other).toMatchObject({ editable: false, items: [{ link: expect.stringMatching(/^prf_/) }] });
    expect(other?.items[0]).toEqual({ link: expect.any(String) });
    expect(JSON.stringify(other)).not.toContain(note.id);
    expect(w.raw.prepare("SELECT target_id FROM files_notice").all()).toEqual([{ target_id: folder }]);
    expect(w.raw.prepare("SELECT target_id FROM share").all()).toEqual([{ target_id: folder }]);
    await expect(run(statement, CAROL)).rejects.toMatchObject({ code: "not_found" });
    const [copy] = w.raw.prepare("SELECT id FROM file WHERE folder_id=?").all(folder) as { id: string }[];
    const recipient = person(BOB);
    for (const id of [note.id, deck.id]) await expect(getFile(d, recipient, id)).rejects.toMatchObject({ code: "not_found" });
    await trash(d, me, deck.id);
    await purge(d, me, deck.id);
    expect((await getFile(d, recipient, copy!.id)).file.sha256).toBe(deck.sha256);
    w.clock.t += 7 * 86400000;
    await expect(run(statement, BOB)).rejects.toMatchObject({ code: "not_found" });
    await expect(getFile(d, recipient, copy!.id)).rejects.toMatchObject({ code: "not_found" });
  });
  it("sees new versions while rights last and forgets permanently removed references", async () => {
    const { run, create, d, me, note } = await fixture();
    const folder = await create(),
      op = { op: "projectLinks" as const, folder };
    const { shareId } = await share(d, me, note.id, { role: "viewer", grantee: { kind: "person", userId: BOB } });
    expect((await run(op, BOB))?.items[0]?.file).toMatchObject({ name: note.name, changed: false });
    await writeFile(d, me, { space, name: note.name, bytes: text("Newer"), replaceFileId: note.id });
    expect((await run(op, BOB))?.items[0]?.file?.changed).toBe(true);
    await unshare(d, me, shareId);
    expect((await run(op, BOB))?.items[0]?.file).toBeUndefined();
    await trash(d, me, note.id);
    await purge(d, me, note.id);
    expect((await run(op))?.items).toHaveLength(0);
  });
  it("protects the actor, current membership, versions, chosen copies and audience before publication", async () => {
    const { run, review, w, d, me, note, project } = await fixture();
    const { create } = await review();
    await expect(run(create, BOB)).rejects.toMatchObject({ code: "forbidden" });
    await expect(run(create, ADA, {})).rejects.toMatchObject({ code: "not_found" });
    await expect(run({ ...create, project: { ...project, days: 0 } })).rejects.toMatchObject({ code: "conflict" });
    await expect(run({ ...create, project: { ...project, files: project.files.map((f) => ({ ...f, copy: true })) } })).rejects.toMatchObject({
      code: "conflict",
    });
    await share(d, me, note.id, { role: "viewer", grantee: { kind: "person", userId: BOB } });
    await expect(run(create)).rejects.toMatchObject({ code: "conflict" });
    const fresh = await review();
    expect(fresh.items[0]?.missing).toEqual([]);
    w.clock.t += 600000;
    await expect(run(fresh.create)).rejects.toMatchObject({ code: "conflict" });
    await writeFile(d, me, { space, name: note.name, bytes: text("Newer"), replaceFileId: note.id });
    await expect(review()).rejects.toMatchObject({ code: "conflict" });
    expect(w.raw.prepare("SELECT * FROM folder").all()).toHaveLength(0);
  });
  it("rolls back the folder, link, grant, audit and copies together on a late conflict", async () => {
    const { w, review, run } = await fixture();
    const { create } = await review();
    const before = w.audit();
    w.raw.exec("CREATE TRIGGER reject_notice BEFORE INSERT ON files_notice BEGIN SELECT RAISE(ABORT,'files_product_changed'); END;");
    await expect(run(create)).rejects.toMatchObject({ code: "conflict" });
    for (const t of ["folder", "share", "files_project", "files_project_ref", "files_notice"])
      expect(w.raw.prepare("SELECT * FROM " + t).all()).toHaveLength(0);
    expect(w.audit()).toEqual(before);
    expect(w.raw.prepare("SELECT id FROM file").all()).toHaveLength(2);
  });
  it("editors can add deduplicated live links or remove them without touching originals", async () => {
    const { run, create, d, me, deck } = await fixture();
    const folder = await create(),
      f = { id: deck.id, version: deck.versionId };
    const op = { op: "addProjectLinks" as const, actor, folder, files: [f, f] };
    await expect(run({ ...op, actor: { ...actor, person: BOB } }, BOB)).rejects.toMatchObject({ code: "forbidden" });
    expect(await run(op)).toEqual({ count: 1 });
    expect(await run(op)).toEqual({ count: 0 });
    const links = await run({ op: "projectLinks", folder });
    expect(links?.items).toHaveLength(2);
    const link = links!.items.find((t) => t.file?.id === deck.id)!.link;
    await run({ op: "removeProjectLink", folder, actor, link });
    expect((await getFile(d, me, deck.id)).file.id).toBe(deck.id);
    await trash(d, me, folder);
    await deleteTrash(d, me, [{ id: folder, trashedAt: new Date(d.now()).toISOString() }]);
    expect(await run({ op: "projectLinks", folder })).toBeNull();
  });
});
