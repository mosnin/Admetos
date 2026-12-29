import { describe, it, expect, vi } from "vitest";
import type { DropApproval, FolderTransferReview } from "@admetos/contracts";
import { folderManifest, folderRoot, entryApproval, remainingFolder } from "../src/lib/folder-transfer";
import { destinations, TransferQueue } from "../src/components/file-transfers";
import { fakeClient } from "../src/client/fake";
import type { SourceEntry } from "../src/lib/file-drop";

const picked = (group = "Notes", name = "Plan.txt", body = "North", modified = 1337) => ({
  path: group.split("/"),
  file: new File([body], name, { lastModified: modified }),
});
const sources = () =>
  [picked("Notes/Two"), picked("Notes/One"), { path: ["Notes", "Empty"] }, picked("Notes/Drafts", "Agenda.txt")] as SourceEntry[];
const drop: DropApproval = {
  root: null,
  nonce: crypto.randomUUID(),
  expires: Date.now() + 86400000,
  proof: "a".repeat(64),
  tree: { id: "trq_" + "a".repeat(24), revision: 1, slot: 0 },
};
const actor = { workspace: "org_example", person: "usr_1" };
describe("Recoverable folder selection", () => {
  it("uses stable positions across enumeration order, nested duplicate names and a user-reviewed root rename", async () => {
    const a = await folderManifest(sources(), drop.nonce, { destinationRoot: "Notes (2)" });
    const b = await folderManifest(
      sources()
        .reverse()
        .map((s) => ({ ...s, path: ["Notes (2)", ...s.path.slice(1)] })),
      drop.nonce,
      { originalRoot: "Notes" },
    );
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.slots.folders.get("Notes (2)")).toBe(0);
    expect(a.slots.folders.get("Notes (2)/Empty")).toBe(2);
    expect(a.slots.files.get(a.sources[0]!.file!)).toBe(2);
    expect(a.files.map((f) => f.path[1])).toEqual(["Drafts", "One", "Two"]);
    expect(entryApproval(drop, 2)?.tree?.slot).toBe(2);
    expect(() => entryApproval(drop, undefined)).toThrow();
  });
  it("rejects ambiguous locations, mismatched samples and changes to exact modification times", async () => {
    const value = async (src: SourceEntry[], salt = "a") => (await folderManifest(src, salt)).fingerprint;
    const orig = await value([picked()]);
    expect(folderRoot([picked("One"), picked("Two")])).toBeUndefined();
    expect(folderRoot([picked()], 2)).toBeUndefined();
    expect(folderRoot([{ path: ["One"] }])).toBeUndefined();
    await expect(value([picked(), picked()])).rejects.toThrow();
    for (const source of [
      picked("Notes", "Plan.txt", "South"),
      picked("Notes", "Plan.txt", "North", 1338),
      picked("Notes/Two"),
      picked("Notes", "Plan.md"),
      picked("Other"),
    ]) {
      expect(await value([source])).not.toBe(orig);
    }
    expect(await value([picked()], "b")).not.toBe(orig);
    const long = "a".repeat(12000);
    const large = picked("Notes", "Long.txt", long);
    const read = vi.spyOn(large.file, "arrayBuffer");
    expect(await value([large])).not.toBe(await value([picked("Notes", "Long.txt", long.slice(1) + "b")]));
    expect(read).not.toHaveBeenCalled();
    const control = new AbortController();
    control.abort();
    await expect(folderManifest(sources(), drop.nonce, { signal: control.signal })).rejects.toThrow();
  });
  it("never treats a deleted, discarded or unavailable item as an unstarted file", async () => {
    const manifest = await folderManifest(sources(), drop.nonce);
    const review: FolderTransferReview = {
      destination: { levels: 31, rootLevels: 31, audience: "self", access: [] },
      root: null,
      space: "private",
      proof: "proof",
      folders: [0],
      files: [
        { slot: 0, state: "saved" },
        { slot: 1, state: "discarded" },
        { slot: 2, state: "unavailable" },
      ],
    };
    const plan = remainingFolder(manifest, review);
    expect(plan).toMatchObject({ saved: 1, skipped: 2, missing: [{ path: ["Notes", "Empty"] }], freshBytes: 0 });
    expect(remainingFolder(manifest, { ...review, folders: [0, 2] }).missing).toHaveLength(0);
  });
  it("removes only chosen unfinished positions, keeps paused jobs and surfaces a dropped cancellation", async () => {
    const client = fakeClient("new");
    const call = vi.spyOn(client, "files").mockResolvedValue(null);
    const queue = new TransferQueue(client, actor);
    queue.connection(false);
    const manifest = await folderManifest(sources(), drop.nonce);
    expect(manifest.empty).toEqual([2]);
    const target = { folder: null, space: "private" as const, drop, slots: manifest.slots };
    const keys = queue.add(manifest.sources, target);
    queue.pause(keys[0]!);
    expect(call).not.toHaveBeenCalled();
    queue.remove(keys[1]!);
    expect(call.mock.calls[0]?.[0]).toEqual({ op: "cancelFolderEntries", id: drop.tree!.id, revision: 1, files: [1], empty: [] });
    call.mockRejectedValueOnce(new Error("offline"));
    queue.cancelAll();
    expect(call.mock.calls[1]?.[0]).toEqual({ op: "cancelFolderEntries", id: drop.tree!.id, revision: 1, files: [2, 0], empty: [2] });
    await vi.waitFor(() => expect(queue.snapshot().warning).toContain("Storage"));
    expect(queue.snapshot().rows).toEqual([]);
    queue.clearWarning();
    expect(queue.snapshot().warning).toBeUndefined();
    queue.add(manifest.sources, target);
    queue.dispose();
    expect(call).toHaveBeenCalledTimes(2);
  });
  it("gives reused directory lookups and each new upload its own stable position", async () => {
    const c = fakeClient("new");
    const manifest = await folderManifest(sources(), drop.nonce);
    const target = { folder: null, space: "private" as const, drop, slots: manifest.slots };
    const create = vi.spyOn(c, "driveNewFolder");
    const load = destinations(c, target);
    await Promise.all([load(["Notes", "Two"]), load(["Notes", "One"])]);
    expect(create.mock.calls.map(([v]) => v.drop?.tree?.slot).sort()).toEqual([0, 3, 4]);
    const upload = vi.spyOn(c, "driveStartUpload");
    const queue = new TransferQueue(c, actor);
    queue.add(manifest.sources, target);
    await vi.waitFor(() => expect(upload.mock.calls.length).toBe(3), { timeout: 5000 });
    expect(upload.mock.calls.map(([v]) => v.drop?.tree?.slot).sort()).toEqual([0, 1, 2]);
    queue.dispose();
  });
});
