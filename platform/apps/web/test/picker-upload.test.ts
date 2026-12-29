import { describe, it, expect, vi } from "vitest";
import { fakeClient } from "../src/client/fake";
import { TransferQueue } from "../src/components/file-transfers";
import { sourceFiles } from "../src/lib/file-drop";
import { uploadFile } from "../src/lib/upload";
import { currentUploads, privatePlan, readPickerDrop, selectionError } from "../src/pages/files/picker-plan";

const make = (name = "Minutes.txt") => new File(["hello"], name, { type: "text/plain" });
async function session(personal = false) {
  const client = fakeClient(personal ? "new" : "org");
  const viewer = await client.viewer();
  const actor = { workspace: viewer.workspace.id, person: viewer.person.id, personal };
  return { client, actor };
}
describe("private device uploads in the embedded picker", () => {
  it("rejects directory entries, partial drops, names, count, size and wrong types locally", () => {
    const filter = { extension: "ics", maximumBytes: 5, name: "Invitations" };
    expect(selectionError([make("hello.ICS")], 1, filter)).toBeUndefined();
    expect(selectionError([make("hello.ics")], 1, { ...filter, maximumBytes: 4 })).toMatch(/4 B/);
    expect(selectionError([make()], 1, filter)).toMatch(/ics/);
    expect(selectionError([make("..")], 1)).toMatch(/name/);
    expect(selectionError([make(), make()], 1)).toMatch(/1 more/);
    expect(selectionError([make()], 0)).toMatch(/selection/);
    const entry = { kind: "file" };
    const folder = { ...entry, webkitGetAsEntry: () => ({ isDirectory: true }) };
    const files = [make()];
    expect(readPickerDrop({ files, items: [entry, entry] } as never)).toBeUndefined();
    expect(readPickerDrop({ files, items: [folder] } as never)).toBeUndefined();
    expect(readPickerDrop({ files, items: [entry] } as never)).toEqual(files);
    Object.defineProperty(files[0]!, "webkitRelativePath", { value: "Album/Minutes.txt" });
    expect(selectionError(files, 2)).toMatch(/individual/);
  });
  it.each([true, false])("chooses the real account root without replacing same-name originals (personal %s)", async (personal) => {
    const { client, actor } = await session(personal);
    const space = personal ? "workspace" : "private";
    const original = await uploadFile(client, make(), { space, folder: null });
    const start = vi.spyOn(client, "driveStartUpload");
    const plan = await privatePlan(client, actor, [make(), make()]);
    expect(plan.sources.map((s) => s.file?.name)).toEqual(["Minutes (2).txt", "Minutes (3).txt"]);
    expect(plan.target).toMatchObject({ space, folder: null, drop: { root: null } });
    expect(plan.blocked).toBeUndefined();
    expect(start).not.toHaveBeenCalled();
    const queue = new TransferQueue(client, { person: actor.person, workspace: actor.workspace });
    const keys = queue.add(plan.sources, plan.target);
    expect(keys).toHaveLength(2);
    await vi.waitFor(() => expect(queue.hasUnfinished()).toBe(false));
    const { rows } = queue.snapshot();
    expect(rows.map((r) => r.key)).toEqual(keys);
    const done = rows.map((r) => {
      expect(r).not.toHaveProperty("file");
      expect(r).not.toHaveProperty("handle");
      expect(r.saved?.id).not.toBe(original.id);
      return { name: r.name, size: r.size, saved: r.saved! };
    });
    expect((await currentUploads(client, actor, done)).map((r) => r.id)).toEqual(done.map((r) => r.saved.id));
    expect((await client.driveFile(original.id)).item.versionId).toBe(original.versionId);
    expect(start.mock.calls.every(([r]) => !r.replace && !!r.drop)).toBe(true);
    queue.clear(new Set([keys[0]!]));
    expect(queue.snapshot().rows.map((r) => r.key)).toEqual(keys.slice(1));
    queue.dispose();
    expect(queue.snapshot().rows).toHaveLength(0);
    expect(queue.add(sourceFiles([make()]), plan.target)).toEqual([]);
  });
  it("includes existing reservations in projected capacity, writes held and per-file ceilings", async () => {
    const { client, actor } = await session();
    const usage = { bytes: 4, reservedBytes: 2, quota: 10 };
    const query = vi.spyOn(client, "driveUsage").mockResolvedValue(usage);
    expect((await privatePlan(client, actor, [make()])).blocked).toMatch(/storage limit/);
    query.mockResolvedValue({ ...usage, quota: 15, freeBytes: 10, writesHeld: true });
    expect((await privatePlan(client, actor, [make()])).blocked).toMatch(/paused/);
    query.mockResolvedValue({ ...usage, quota: 15, maxFileBytes: 4 });
    expect((await privatePlan(client, actor, [make()])).blocked).toMatch(/per-file/);
  });
  it("never preflights another account's names or accepts an unexpected audience", async () => {
    const { client, actor } = await session();
    const files = vi.spyOn(client, "files");
    await expect(privatePlan(client, { ...actor, workspace: "other" }, [make()])).rejects.toThrow("Account changed");
    await expect(privatePlan(client, { ...actor, personal: true }, [make()])).rejects.toThrow("Account changed");
    expect(files).not.toHaveBeenCalled();
    files.mockResolvedValueOnce({ audience: "workspace", approval: { root: null }, access: [] } as never);
    await expect(privatePlan(client, actor, [make()])).rejects.toThrow("location unavailable");
  });
  it("rechecks identity after reads and skips offline, changed, trashed or moved results", async () => {
    const { client, actor } = await session();
    const original = await uploadFile(client, make(), { space: "private", folder: null });
    const row = { saved: { id: original.id, version: original.versionId! }, name: original.name, size: 5 };
    const detail = await client.driveFile(original.id);
    const load = vi.spyOn(client, "driveFile");
    for (const changed of [
      { name: "Moved.txt" },
      { folder: "folder" },
      { trashedAt: "today" },
      { space: "workspace" as const },
      { versionId: "new" },
      { sizeBytes: 0 },
    ]) {
      load.mockResolvedValueOnce({ ...detail, item: { ...detail.item, ...changed } });
      expect(await currentUploads(client, actor, [row])).toEqual([]);
    }
    load.mockRejectedValueOnce(Error("offline"));
    expect(await currentUploads(client, actor, [row])).toEqual([]);
    const viewer = await client.viewer();
    vi.spyOn(client, "viewer")
      .mockResolvedValueOnce(viewer)
      .mockResolvedValueOnce({ ...viewer, person: { ...viewer.person, id: "another" } });
    await expect(currentUploads(client, actor, [row])).rejects.toThrow("Account changed");
  });
});
