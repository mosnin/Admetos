import { describe, expect, it } from "vitest";
import type { RecoveryPreview, RecoveryProgress, RecoveryReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { applyBulkPlan, copyFile, getFile, planBulk, share, sweep, unshare, versionAction, writeFile } from "../src/drive.js";
import { ADA, BOB, person, text, world } from "./harness.js";

const day = 86400000;
async function fixture() {
  const w = world(),
    d = w.drive,
    owner = person(ADA, "owner"),
    bob = person(BOB);
  const create = async (name: string, privateFile = false) =>
    writeFile(d, owner, { name, bytes: text("Source " + name), ...(privateFile ? { space: { kind: "private" as const, userId: ADA } } : {}) });
  const change = async (file: { id: string; name: string }, prefix = "Edited ") =>
    writeFile(d, owner, { name: file.name, bytes: text(prefix + file.name), replaceFileId: file.id });
  const files = await Promise.all(Array.from({ length: 7 }, (_, i) => create("Log " + i + ".txt")));
  w.clock.t += day;
  const at = new Date(w.clock.t).toISOString();
  w.clock.t += day;
  const updated = await Promise.all(files.map((file) => change(file)));
  const preview = async (who = owner, ids?: string[]) =>
    (await command(d, who, { op: "previewRecovery", at, ...(ids ? { files: ids } : { space: "workspace" }) })) as RecoveryPreview;
  const restore = async (plan: string, files?: string[]) => (await command(d, owner, { op: "runRecovery", plan, files })) as RecoveryProgress;
  const undo = async (plan: string) => (await command(d, owner, { op: "undoRecovery", plan })) as RecoveryProgress;
  const history = async (who = owner) => (await command(d, who, { op: "operations" })) as RecoveryReplies["operations"];
  const version = async (id: string) => (await getFile(d, owner, id)).file;
  return { ...w, d, owner, bob, files, updated, at, preview, restore, undo, version, change, create, history };
}
describe("recover versions by time", () => {
  it("previews current access and available history and freezes a selected subset only", async () => {
    const { d, files, updated, at, preview, create, restore, owner, version, clock } = await fixture();
    const late = await create("New.txt");
    const secret = await create("Private.txt", true);
    await command(d, owner, { op: "lockContent", id: updated[3]!.id, version: updated[3]!.versionId, mode: "freeze", reason: "Approved" });
    const result = await preview();
    expect(Date.parse(at)).toBeLessThan(clock.t);
    expect(result.items).toHaveLength(8);
    expect(result.items.find((x) => x.id === late.id)?.issue).toBe("createdLater");
    expect(result.items.find((x) => x.id === updated[3]!.id)?.issue).toBe("locked");
    expect(result.items.find((x) => x.id === files[1]!.id)).toMatchObject({ current: 2, version: 1, versionId: files[1]!.versionId });
    expect(result.items.find((x) => x.id === secret.id)).toBeUndefined();
    const plan = result.plan!;
    await expect(restore(plan, [late.id])).rejects.toMatchObject({ code: "invalid" });
    const selected = [files[1]!.id];
    expect(await restore(plan, selected)).toMatchObject({ done: 1, applied: 1, total: 1 });
    expect((await version(selected[0]!)).sha256).toBe(files[1]!.sha256);
    expect((await version(files[2]!.id)).sha256).toBe(updated[2]!.sha256);
    await expect(restore(plan, [files[2]!.id])).rejects.toMatchObject({ code: "conflict" });
    expect(await restore(plan, selected)).toMatchObject({ applied: 1 });
    expect((await version(selected[0]!)).version).toBe(3);
  });
  it("resumes a partial plan and undoes once without overwriting another edit or charging quota twice", async () => {
    const { d, owner, files, updated, preview, history, restore, undo, change, version, usageRow, bob, clock } = await fixture();
    const used = usageRow()?.used_bytes;
    const plan = (await preview()).plan!;
    await expect(command(d, bob, { op: "runRecovery", plan, files: [files[0]!.id] })).rejects.toMatchObject({ code: "not_found" });
    expect(
      await restore(
        plan,
        files.map((x) => x.id),
      ),
    ).toMatchObject({ done: 5, total: 7 });
    expect((await history()).items[0]).toMatchObject({ state: "running", applied: 5, total: 7 });
    expect((await history(bob)).items).toEqual([]);
    await expect(undo(plan)).rejects.toMatchObject({ code: "conflict" });
    expect(await restore(plan)).toMatchObject({ done: 7, total: 7, applied: 7 });
    expect(usageRow()?.used_bytes).toBe(used);
    expect((await history()).items[0]?.canUndo).toBe(true);
    const held = updated[1]!;
    await expect(versionAction(d, owner, held.id, held.versionId, "delete")).rejects.toMatchObject({ code: "conflict" });
    expect((await getFile(d, owner, held.id)).versions[1]?.retained?.undo).toBe(true);
    clock.t += 5000;
    const late = await change(files[0]!, "Later ");
    const reverse = await undo(plan);
    expect(reverse.done).toBe(5);
    const end = await restore(reverse.plan);
    expect(end).toMatchObject({ done: 7, total: 7, applied: 6, issues: [{ issue: "changed", count: 1 }] });
    expect((await version(late.id)).sha256).toBe(late.sha256);
    expect((await version(held.id)).sha256).toBe(held.sha256);
    expect((await undo(plan)).plan).toBe(reverse.plan);
    expect((await version(held.id)).version).toBe(4);
    expect((await history()).items.find((r) => r.id === plan)?.canUndo).toBeFalsy();
    clock.t += 31 * day;
    await sweep(d);
    expect((await history()).items).toEqual([]);
    await expect(restore(plan)).rejects.toMatchObject({ code: "not_found" });
  });
  it("skips a newer version and a permission revoked between preview and commit", async () => {
    const { d, owner, bob, files, preview, clock, at, create, change, version } = await fixture();
    const saved = clock.t;
    clock.t = Date.parse(at) - 100;
    const restricted = await create("Commission.txt", true);
    clock.t = saved;
    const head = await change(restricted);
    const grant = await share(d, owner, restricted.id, { role: "editor", grantee: { kind: "person", userId: BOB } });
    const ids = [restricted.id, files[0]!.id, files[1]!.id];
    const plan = (await preview(bob, ids)).plan!;
    await unshare(d, owner, grant.shareId);
    await change(files[1]!, "After ");
    const result = (await command(d, bob, { op: "runRecovery", plan, files: ids })) as RecoveryProgress;
    expect(result).toMatchObject({ done: 3, applied: 1 });
    expect(result.issues.map((i) => i.issue).sort()).toEqual(["changed", "unavailable"]);
    expect((await version(head.id)).sha256).toBe(head.sha256);
    expect((await preview(bob, ids)).hidden).toBe(1);
  });
  it("resolves a saved bulk undo receipt after a reload and never returns another actor's operation", async () => {
    const { d, owner, bob, files, history } = await fixture();
    const plan = await planBulk(d, owner, { op: "trash", files: files.slice(0, 2).map((f) => f.id) });
    await applyBulkPlan(d, owner, plan);
    const row = (await history()).items[0]!;
    expect(row).toMatchObject({ total: 2, applied: 2, skipped: 0, undo: { count: 2 } });
    expect((await history(bob)).items).toEqual([]);
    const restored = await applyBulkPlan(d, owner, row.undo!);
    expect(restored.applied.length).toBe(2);
    expect((await history()).items.find((r) => r.id === row.id)?.undo).toBeUndefined();
  });
  it("distinguishes physical usage, expires a timed pin, and never exposes another user’s private drafts", async () => {
    const { d, owner, files, clock, updated } = await fixture();
    const file = updated[0]!,
      ref = { id: file.id, version: file.versionId };
    const estimate = async () => (await command(d, owner, { op: "versionStorage", ...ref })) as RecoveryReplies["versionStorage"];
    expect((await estimate()).exclusive).toBe(file.bytes);
    await copyFile(d, owner, file.id, { folderId: null, space: { kind: "workspace" } });
    expect((await estimate()).exclusive).toBe(0);
    await command(d, owner, { op: "retention", ...ref, days: 1, reason: "Final draft" });
    expect(await estimate()).toMatchObject({ pinned: true, reason: "Final draft", drafts: 0 });
    await versionAction(d, owner, files[0]!.id, files[0]!.versionId, "keep");
    clock.t += day + 1;
    await sweep(d);
    expect((await estimate()).pinned).toBe(false);
    expect((await getFile(d, owner, file.id)).versions[1]?.retained).toBeDefined();
  });
});
