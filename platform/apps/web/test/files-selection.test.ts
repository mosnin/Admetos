import type { FilesSelection } from "@admetos/contracts";
import { describe, it, expect, vi } from "vitest";
import { ClientError, type AdmetosClient } from "../src/client/port";
import type { DriveItem } from "../src/client/types";
import { collectSelection, runSelection } from "../src/pages/files/selection";

const plan: FilesSelection = {
  id: "sel_test",
  total: 4,
  files: 3,
  folders: 1,
  confirmed: true,
  excluded: 0,
  trash: false,
  pages: 2,
  expiresAt: "2030-01-01T00:00:00Z",
  bytes: 4,
};
const items = [
  { id: "a", kind: "folder" },
  { id: "b", kind: "code" },
  { id: "c", kind: "code" },
  { id: "d", kind: "code", readOnly: true },
] as DriveItem[];
function fixture() {
  const drive = vi.fn(async ({ selection }: any) => ({ selection: plan, items: items.slice(selection.page * 2, selection.page * 2 + 2) }));
  const trash = vi.fn(),
    restore = vi.fn();
  const prepare = vi.fn(async ({ files }: any) => ({ plan: files[0], digest: "digest", count: 1, refused: 0, unchanged: 0 }));
  const apply = vi.fn(async ({ plan }: any) => ({ applied: 1, skipped: 0, undo: { plan: "undo:" + plan } }));
  const client = { drive, driveTrash: trash, driveRestore: restore, drivePlanBulk: prepare, driveApplyPlan: apply } as unknown as AdmetosClient;
  return { client, drive, trash, restore, prepare, apply };
}
describe("reviewed multi-page selection", () => {
  it("fails closed on duplicate rows, a different receipt or an unconfirmed plan", async () => {
    const { client, drive } = fixture();
    expect(
      await collectSelection(
        client,
        plan,
        () => true,
        () => {},
      ),
    ).toEqual(items);
    drive.mockResolvedValue({ selection: plan, items: items.slice(2) });
    await expect(
      collectSelection(
        client,
        plan,
        () => true,
        () => {},
      ),
    ).rejects.toThrow("conflict");
    drive.mockResolvedValue({ selection: { ...plan, id: "sel_other" }, items: items.slice(2) });
    await expect(
      collectSelection(
        client,
        plan,
        () => true,
        () => {},
      ),
    ).rejects.toThrow("conflict");
    await expect(
      runSelection(
        client,
        { ...plan, confirmed: false },
        "trash",
        () => true,
        () => {},
      ),
    ).rejects.toThrow();
  });
  it("deletes only eligible targets and reverses each applied plan", async () => {
    const { client, trash, restore, prepare, apply } = fixture();
    const result = await runSelection(
      client,
      plan,
      "trash",
      () => true,
      () => {},
    );
    expect(result).toMatchObject({ applied: 3, skipped: 1, stopped: false });
    expect(trash).toHaveBeenCalledWith("a");
    expect(prepare.mock.calls.map(([p]) => p.files)).toEqual([["b"], ["c"]]);
    await result.undo!();
    expect(restore).toHaveBeenCalledWith("a");
    expect(apply.mock.calls.map(([p]) => p.plan)).toEqual(["b", "c", "undo:c", "undo:b"]);
  });
  it("stops at a stale group and preserves undo for completed groups", async () => {
    const { client, drive, apply } = fixture();
    drive.mockResolvedValueOnce({ selection: plan, items: items.slice(0, 2) }).mockRejectedValueOnce(new ClientError("conflict"));
    const result = await runSelection(
      client,
      plan,
      "trash",
      () => true,
      () => {},
    );
    expect(result).toMatchObject({ applied: 2, stopped: true });
    expect(result.error).toMatch(/changed/);
    await result.undo!();
    expect(apply.mock.calls.map(([p]) => p.plan)).toEqual(["b", "undo:b"]);
  });
  it("issues no further work after cancellation", async () => {
    const { client, drive } = fixture();
    let live = true;
    const result = await runSelection(
      client,
      plan,
      "trash",
      () => live,
      () => {
        live = false;
      },
    );
    expect(drive).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ applied: 2, stopped: true });
  });
});
