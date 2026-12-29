import { describe, expect, it, vi } from "vitest";
import { ClientError, type AdmetosClient } from "../src/client/port";
import type { DriveFolderView, DriveItem } from "../src/client/types";
import { offlineLimits, offlineBytes, type OfflineState } from "../src/lib/offline-files";
import { fittingChoices, offlineChoices, offlineReviewLimit, offlineSpace, reviewOffline } from "../src/lib/offline-plan";

const actor = { workspace: "org_a", person: "a" };
const file = (n: number, size = 8) =>
  ({ kind: "document", app: "drive", id: "fil_" + n, name: "Minute.txt", versionId: "version" + n, sizeBytes: size }) as DriveItem;
const dir = (n: number) =>
  ({ ...file(n), kind: "folder", id: "fld_" + n, name: "Shelf " + n, versionId: undefined, sizeBytes: null }) as DriveItem;
const empty: OfflineState = { entries: [], bytes: 0, online: true, locked: false, notice: "", pending: undefined };
function fake() {
  const drive = vi.fn(
    async ({ folder }: { folder: string }) =>
      ({ folder: { id: folder, name: "Shelf " + folder.slice(4) }, items: [], path: [] }) as DriveFolderView,
  );
  const viewer = vi.fn(async () => ({ workspace: { id: actor.workspace }, person: { id: actor.person } }));
  const bytes = vi.fn();
  const files = vi.fn(async (_request: { ids: string[] }) => ({}) as Record<string, unknown>);
  const client = { drive, viewer, files, driveRead: bytes } as unknown as AdmetosClient;
  const plan = (selection: DriveItem[], signal = new AbortController().signal) => reviewOffline(client, actor, selection, signal, () => {});
  return { drive, viewer, files, plan, bytes };
}
describe("reviewing offline folders and selections", () => {
  it("lists nested and paged items exactly once, without touching any content", async () => {
    const { plan, drive, bytes } = fake();
    drive
      .mockResolvedValueOnce({ folder: dir(1), path: [], items: [dir(2), file(1), file(2)], cursor: "next" })
      .mockResolvedValueOnce({ folder: dir(1), path: [], items: [file(2), file(3)] })
      .mockResolvedValueOnce({ folder: dir(2), path: [], items: [file(4), dir(1)] });
    const result = await plan([dir(1), file(2), dir(1)]);
    expect(result).toMatchObject({ folders: 2, skipped: 0, partial: false });
    expect(result.entries.map((c) => [c.item.id, c.path])).toEqual([
      ["fil_2", ""],
      ["fil_1", "Shelf 1"],
      ["fil_3", "Shelf 1"],
      ["fil_4", "Shelf 1 / Shelf 2"],
    ]);
    expect(drive.mock.calls[1]?.[0]).toMatchObject({ cursor: "next", folder: "fld_1" });
    expect(bytes).not.toHaveBeenCalled();
  });
  it("leaves out blocked and unreadable branches and explains per-item restrictions", async () => {
    const { plan, drive, files } = fake();
    drive.mockRejectedValueOnce(new ClientError("not_found"));
    files.mockResolvedValue({ fld_2: { denied: ["copy"] }, fil_2: { denied: ["download"] }, fil_3: { denied: ["offline"] } });
    const result = await plan([
      dir(1),
      dir(2),
      { ...dir(3), limited: "root" },
      file(1),
      file(2),
      file(3),
      file(4, offlineLimits.single + 1),
      { ...file(5), app: "other" },
    ]);
    expect(drive).toHaveBeenCalledTimes(1);
    expect(result.skipped).toBe(3);
    expect(result.entries.map((r) => r.reason)).toEqual([
      undefined,
      "Offline access restricted",
      "Offline access restricted",
      expect.stringContaining("Above"),
      "Unavailable offline",
    ]);
    expect([...fittingChoices(empty, result.entries)]).toEqual(["fil_1"]);
  });
  it("reports partial scope at both review limits and never sends more than 100 IDs at a time", async () => {
    const { plan, drive, files } = fake();
    const a = await plan(Array.from({ length: offlineReviewLimit.entries + 1 }, (_, i) => file(i)));
    expect(a.partial).toBe(true);
    expect(a.entries.length).toBe(offlineReviewLimit.entries);
    expect(files.mock.calls.every(([r]) => r.ids.length <= 100)).toBe(true);
    const b = await plan(Array.from({ length: offlineReviewLimit.pages + 1 }, (_, i) => dir(i)));
    expect(b.partial).toBe(true);
    expect(drive).toHaveBeenCalledTimes(offlineReviewLimit.pages);
  });
  it("stops on a repeated cursor, changed account, lost permission check or cancellation", async () => {
    const { plan, drive, viewer, files } = fake();
    drive.mockResolvedValue({ folder: dir(1), items: [file(2)], path: [], cursor: "repeat" });
    expect((await plan([dir(1)])).partial).toBe(true);
    expect(drive).toHaveBeenCalledTimes(2);
    viewer
      .mockResolvedValueOnce({ workspace: { id: "org_a" }, person: { id: "a" } })
      .mockResolvedValueOnce({ workspace: { id: "org_b" }, person: { id: "a" } });
    await expect(plan([file(1)])).rejects.toThrow("unauthenticated");
    files.mockRejectedValueOnce(new ClientError("offline"));
    await expect(plan([dir(1)])).rejects.toThrow("offline");
    const controller = new AbortController();
    files.mockImplementationOnce(async () => {
      controller.abort();
      return {};
    });
    await expect(plan([dir(1)], controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(drive).toHaveBeenCalledTimes(2);
  });
  it("counts encryption overhead and drafts, skips existing copies and fits smaller files after a large one", async () => {
    const { plan } = fake();
    const known = (n: number) => ({
      item: file(n),
      size: offlineBytes(8),
      hasDraft: n === 1,
      revision: 1,
      writable: true,
      version: 1,
      expiresAt: 12345,
      newer: false,
    });
    const state = { ...empty, bytes: offlineLimits.total - offlineBytes(8), entries: [known(1), known(2), known(3)] };
    const result = await plan([file(1), file(2), { ...file(3), versionId: "changed" }, file(4, 9), file(5, 8)]);
    const choices = offlineChoices(result, state);
    expect(choices.map((c) => c.reason).slice(0, 3)).toEqual([
      "Changes queued in this tab",
      "Already saved",
      "Review update in Offline files",
    ]);
    expect([...fittingChoices(state, choices)]).toEqual(["fil_5"]);
    expect(offlineSpace(state, [file(5)])).toMatchObject({ fits: true, total: offlineLimits.total });
    expect(offlineSpace(state, [file(4, 9)]).fits).toBe(false);
    expect(fittingChoices(empty, (await plan(Array.from({ length: 25 }, (_, i) => file(i)))).entries).size).toBe(24);
    const hidden = [file(50), file(51)];
    const large = (await plan(Array.from({ length: 25 }, (_, i) => file(i)))).entries;
    const selected = [...fittingChoices(empty, large, hidden)];
    expect(selected).toHaveLength(24);
    expect(selected.slice(0, 2)).toEqual(["fil_50", "fil_51"]);
    expect(selected.at(-1)).toBe("fil_21");
    expect([...fittingChoices(state, choices, [file(5)])]).toEqual(["fil_5"]);
  });
});
