import { DRIVE_MAX_VERSIONS } from "@admetos/contracts";
import { describe, expect, it, vi } from "vitest";
import { getFile, purge, restoreVersion, sweep, trash, versionAction, writeFile } from "../src/drive.js";
import { interceptBatch } from "./d1.js";
import { ADA, person, text, world } from "./harness.js";
import { drainHistory } from "../src/items/retention.js";

const owner = person(ADA, "owner");

async function history(n = DRIVE_MAX_VERSIONS) {
  const w = world();
  const d = w.drive;
  const name = "Sheet.csv";
  const first = await writeFile(d, owner, { name, bytes: text("1") });
  const save = (version: number) => writeFile(d, owner, { name, bytes: text(String(version)), replaceFileId: first.id });
  const versions = [first];
  for (let i = 2; i <= n; i++) versions.push(await save(i));
  const pending = () =>
    w.raw
      .prepare("SELECT kind FROM file_cleanup ORDER BY kind")
      .all()
      .map((r) => r.kind);
  const retained = () =>
    w.raw
      .prepare("SELECT version FROM file_version ORDER BY version")
      .all()
      .map((r) => r.version);
  return { ...w, d, first, save, versions, pending, retained };
}

describe("Files receipts after commit", () => {
  it("keeps remaining pages durable and moves interrupted history jobs behind waiting files", async () => {
    const w = world();
    for (let i = 1; i <= 5; i++) w.raw.prepare("INSERT INTO files_hold_prune(file_id) VALUES(?)").run(`fil_private${i}`);
    const visited: string[] = [];
    await expect(
      drainHistory(w.drive, async (_d, file) => {
        visited.push(file);
        throw new Error("D1_ERROR fil_private");
      }),
    ).rejects.toThrow("Files history cleanup delayed");
    expect(new Set(visited)).toEqual(new Set(["fil_private1", "fil_private2", "fil_private3", "fil_private4"]));
    await sweep(w.drive);
    const jobs = w.raw.prepare("SELECT file_id FROM files_hold_prune").all();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.file_id).not.toBe("fil_private5");
    await sweep(w.drive);
    expect(w.raw.prepare("SELECT * FROM files_hold_prune").all()).toEqual([]);
  });

  it("rolls back a failed user decision together with its audit and quota", async () => {
    const w = await history(2);
    const audit = w.audit();
    const usage = w.usageRow();
    w.raw.exec(`CREATE TRIGGER reject_test_delete BEFORE DELETE ON file_version BEGIN SELECT RAISE(ABORT,'test stop'); END`);
    await expect(versionAction(w.d, owner, w.first.id, w.first.versionId, "delete")).rejects.toThrow("test stop");
    expect(w.pending()).toEqual([]);
    expect(w.retained()).toEqual([1, 2]);
    expect(w.audit()).toEqual(audit);
    expect(w.usageRow()).toEqual(usage);
    expect(w.blobs.objects.size).toBe(2);
  });
  it("returns a saved version when an obsolete object cannot be reclaimed yet", async () => {
    const w = await history();
    vi.spyOn(w.blobs, "delete").mockRejectedValueOnce(new Error("R2_DELETE interrupted"));
    const f = await w.save(DRIVE_MAX_VERSIONS + 1);
    expect(f.version).toBe(DRIVE_MAX_VERSIONS + 1);
    expect(w.outbox().at(-1)?.data.versionId).toBe(f.versionId);
    expect(w.pending()).toEqual(["object"]);
    expect(w.retained()).toHaveLength(DRIVE_MAX_VERSIONS);
    expect(w.retained()[0]).toBe(2);
    expect(w.blobs.objects.size).toBe(DRIVE_MAX_VERSIONS + 1);
    const usage = w.usageRow();
    await sweep(w.drive);
    expect(w.pending()).toEqual([]);
    expect(w.blobs.objects.size).toBe(DRIVE_MAX_VERSIONS);
    expect(w.usageRow()).toEqual(usage);
  });

  it.each(["save", "restore"] as const)("recovers a failed history transaction after %s without another user write", async (action) => {
    const w = await history();
    const fired = interceptBatch(w.d.db, /DELETE FROM file_version WHERE id/, async () => {
      throw new Error("D1_ERROR unavailable");
    });
    const last = w.versions.at(-1)!;
    const receipt = action === "save" ? await w.save(DRIVE_MAX_VERSIONS + 1) : await restoreVersion(w.d, owner, last.id, last.versionId);
    expect(fired()).toBe(true);
    expect(receipt.version).toBe(DRIVE_MAX_VERSIONS + 1);
    expect(w.retained()).toHaveLength(DRIVE_MAX_VERSIONS + 1);
    const events = w.outbox();
    await sweep(w.d);
    expect(w.retained()).toHaveLength(DRIVE_MAX_VERSIONS);
    expect(w.retained()[0]).toBe(2);
    expect(w.outbox()).toEqual(events);
    expect(w.raw.prepare("SELECT * FROM files_hold_prune").all()).toEqual([]);
  });

  it("rechecks the rolling window if another deletion moves an old version back inside it", async () => {
    const w = await history();
    const fired = interceptBatch(w.d.db, /DELETE FROM file_version WHERE id/, async (commit) => {
      await versionAction(w.d, owner, w.first.id, w.versions[1]!.versionId, "delete");
      return commit();
    });
    await w.save(DRIVE_MAX_VERSIONS + 1);
    await sweep(w.d);
    expect(fired()).toBe(true);
    expect(w.retained()).toHaveLength(DRIVE_MAX_VERSIONS);
    expect(w.retained()[0]).toBe(1);
    expect(w.retained()).not.toContain(2);
  });

  it("acknowledges a user deletion after commit and replays only its pending storage work", async () => {
    const w = await history(2);
    vi.spyOn(w.blobs, "delete").mockRejectedValueOnce(new Error("R2_DELETE failed"));
    await versionAction(w.d, owner, w.first.id, w.first.versionId, "delete");
    expect(w.retained()).toEqual([2]);
    expect(w.pending()).toEqual(["object"]);
    expect(w.usageRow()?.used_bytes).toBe(1);
    const audit = w.audit();
    await sweep(w.d);
    expect(w.blobs.objects.size).toBe(1);
    expect(w.audit()).toEqual(audit);
    expect(w.pending()).toEqual([]);
  });

  it.each(["storage", "search"] as const)("completes a purge and independently retries %s", async (outage) => {
    const w = await history(1);
    await trash(w.d, owner, w.first.id);
    if (outage === "storage") vi.spyOn(w.blobs, "delete").mockRejectedValueOnce(new Error("R2_DELETE failed"));
    else vi.spyOn(w.d.text, "remove").mockRejectedValueOnce(new Error("index unavailable"));
    await expect(purge(w.d, owner, w.first.id)).resolves.toEqual({ lastCopy: true });
    expect(w.pending()).toEqual([outage === "storage" ? "object" : "index"]);
    await expect(getFile(w.d, owner, w.first.id)).rejects.toMatchObject({ code: "not_found" });
    expect(w.usageRow()?.used_bytes).toBe(0);
    const events = w.outbox();
    await sweep(w.d);
    expect(w.blobs.objects.size).toBe(0);
    expect(w.pending()).toEqual([]);
    expect(w.outbox()).toEqual(events);
  });
});
