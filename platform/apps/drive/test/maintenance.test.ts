import { describe, expect, it, vi } from "vitest";
import { putPart, startUpload, sweep, writeFile } from "../src/drive.js";
import { releaseObjects } from "../src/storage/release.js";
import { migrate, migrationFiles } from "./d1.js";
import { ADA, ORG, person, text, world, type World } from "./harness.js";

const owner = person(ADA, "owner");
const tick = 5 * 60 * 1000;

function queue(w: World, kind: "object" | "index", ref: string, org = ORG) {
  w.raw.prepare("INSERT OR REPLACE INTO file_cleanup(kind,ref,org_id) VALUES (?,?,?)").run(kind, ref, org);
}

function pending(w: World) {
  return w.raw.prepare("SELECT ref FROM file_cleanup ORDER BY ref").all();
}

describe("Files maintenance isolation", () => {
  it("keeps index cleanup and reindexing moving when storage fails and redacts the failure", async () => {
    const w = world(),
      d = w.drive;
    const file = await writeFile(d, owner, { name: "note.txt", bytes: text("fresh") });
    w.raw.prepare("UPDATE file SET indexed_version=NULL WHERE id=?").run(file.id);
    const key = "o/sensitive-tenant/private-name/version";
    queue(w, "object", key);
    queue(w, "index", "retired");
    const remove = vi.spyOn(d.text, "remove");
    vi.spyOn(w.blobs, "delete").mockRejectedValueOnce(new TypeError("R2_DELETE " + key));
    const error = await sweep(d).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(String(error) + JSON.stringify(error)).not.toContain("private-name");
    expect(error).toMatchObject({ failures: [{ step: "objects", count: 1, source: "storage", errorName: "TypeError" }] });
    expect(remove).toHaveBeenCalledWith(["retired"]);
    expect(w.raw.prepare("SELECT indexed_version FROM file").get()).toEqual({ indexed_version: file.versionId });
    expect(pending(w)).toEqual([{ ref: key }]);
    await sweep(d);
    expect(pending(w)).toHaveLength(1);
    w.clock.t += tick;
    await sweep(d);
    expect(pending(w)).toEqual([]);
  });

  it("continues another workspace's index cleanup and processes new keys before failed work is due", async () => {
    const w = world(),
      d = w.drive;
    queue(w, "index", "one", "org_first001");
    queue(w, "index", "two", "org_second01");
    d.semantic = {
      query: async () => [],
      put: async () => {},
      remove: async (org) => {
        if (org === "org_first001") throw new Error("refused");
      },
    };
    await expect(sweep(d)).rejects.toThrow();
    expect(pending(w)).toEqual([{ ref: "one" }]);
    queue(w, "index", "three", "org_second01");
    await sweep(d);
    expect(pending(w)).toEqual([{ ref: "one" }]);
    d.semantic = undefined;
    w.clock.t += tick;
    await sweep(d);
    expect(pending(w)).toEqual([]);
  });

  it("isolates a failing key on retry and backs off without blocking fresh work", async () => {
    const w = world();
    const key = "o/example/failed/v1";
    queue(w, "object", key);
    queue(w, "object", "o/example/normal/v2");
    const remove = vi.spyOn(w.blobs, "delete").mockImplementation(async (keys) => {
      if (keys.includes(key)) throw new Error("R2_DELETE");
    });
    await expect(sweep(w.drive)).rejects.toThrow();
    expect(pending(w)).toHaveLength(2);
    queue(w, "object", "o/example/new/v3");
    await sweep(w.drive);
    expect(pending(w)).toHaveLength(2);
    w.clock.t += tick;
    await expect(sweep(w.drive)).rejects.toThrow();
    expect(pending(w)).toEqual([{ ref: key }]);
    expect(w.raw.prepare("SELECT attempts,retry_at FROM file_cleanup").get()).toEqual({ attempts: 2, retry_at: w.clock.t + 2 * tick });
    w.clock.t += tick;
    await sweep(w.drive);
    expect(pending(w)).toEqual([{ ref: key }]);
    remove.mockRestore();
    w.clock.t += tick;
    await sweep(w.drive);
    expect(pending(w)).toEqual([]);
  });

  it("cannot use an early R2 reply to retire a delayed check claimed in the meantime", async () => {
    const w = world();
    const key = "o/example/unconfirmed/v1";
    queue(w, "object", key);
    w.raw.prepare("UPDATE file_cleanup SET retry_at=?").run(w.clock.t + tick);
    const remove = vi.spyOn(w.blobs, "delete");
    remove.mockImplementationOnce(async () => {
      // Delete happened first. Then the late object landed, the scheduler
      // claimed its second pass and R2 failed that delete.
      await w.blobs.put(key, text("late"), "application/octet-stream");
      w.clock.t += tick;
      remove.mockRejectedValueOnce(new Error("R2 interrupted"));
      await expect(sweep(w.drive)).rejects.toThrow();
    });
    await releaseObjects(w.drive, [key]);
    expect(pending(w)).toEqual([{ ref: key }]);
    expect(w.blobs.objects.has(key)).toBe(true);
    w.clock.t += tick;
    await sweep(w.drive);
    expect(w.blobs.objects.has(key)).toBe(false);
    expect(pending(w)).toEqual([]);
  });

  it("claims a cleanup batch once across overlapping cron invocations", async () => {
    const w = world();
    queue(w, "object", "o/example/large/v");
    const remove = vi.spyOn(w.blobs, "delete");
    await Promise.all([sweep(w.drive), sweep(w.drive)]);
    expect(remove).toHaveBeenCalledOnce();
    expect(pending(w)).toEqual([]);
  });

  it("cannot acknowledge a replacement cleanup created by a delayed write", async () => {
    const w = world();
    const key = "o/example/late/v";
    queue(w, "object", key);
    const remove = w.blobs.delete.bind(w.blobs);
    vi.spyOn(w.blobs, "delete").mockImplementationOnce(async (keys) => {
      await remove(keys);
      w.blobs.objects.set(key, text("late"));
      queue(w, "object", key);
    });
    await releaseObjects(w.drive, [key]);
    expect(pending(w)).toEqual([{ ref: key }]);
    await sweep(w.drive);
    expect(w.blobs.objects.size).toBe(0);
    expect(pending(w)).toEqual([]);
  });

  it("finishes the next transfer when one metadata check is unavailable", async () => {
    const w = world(),
      d = w.drive;
    for (const name of ["first", "later"]) {
      const t = await startUpload(d, owner, { name, bytes: 5 });
      await putPart(d, t.uploadId, t.token, 1, text(name));
    }
    w.raw.prepare("UPDATE upload SET status='completing',completing_at=?").run(w.clock.t);
    w.clock.t += tick;
    vi.spyOn(w.blobs, "size").mockRejectedValueOnce(new Error("R2_HEAD"));
    await expect(sweep(d)).rejects.toThrow();
    expect(w.usageRow()).toMatchObject({ used_bytes: 5, reserved_bytes: 5 });
    expect(w.outbox()).toHaveLength(1);
    w.clock.t += tick;
    await sweep(d);
    expect(w.usageRow()).toMatchObject({ used_bytes: 10, reserved_bytes: 0 });
    expect(w.outbox()).toHaveLength(2);
  });

  it("starts the age clock on upgrade without renewing a claim or losing its receipt", () => {
    const w = world({ stopBefore: "0092" });
    queue(w, "object", "o/claimed");
    const db = w.raw;
    db.exec(`UPDATE file_cleanup SET attempts=2,retry_at=123;
      INSERT INTO files_multipart_cleanup(ticket,object_key,handle,phase,retry_at)
        VALUES ('staged','o/staged','pending','starting',456)`);
    const old = db.prepare("SELECT generation FROM file_cleanup").get();
    const at = db.prepare("SELECT unixepoch()*1000 t").get()!.t as number;
    migrate(db, ["0092_recovery_age.sql"]);
    const job = db.prepare("SELECT generation,attempts,retry_at,queued_at FROM file_cleanup");
    expect(job.get()).toEqual({ ...old, attempts: 2, retry_at: 123, queued_at: expect.any(Number) });
    expect(job.get()!.queued_at).toBeGreaterThanOrEqual(at);
    expect(db.prepare("SELECT ticket,phase,retry_at FROM files_multipart_cleanup WHERE queued_at>=?").get(at))
      .toEqual({ ticket: "staged", phase: "starting", retry_at: 456 });
    // A duplicate request must not hide old work. A replacement is a new
    // deletion even when it addresses the same key.
    db.exec("UPDATE file_cleanup SET queued_at=1");
    db.prepare("INSERT OR IGNORE INTO file_cleanup(kind,ref,org_id) VALUES ('object','o/claimed',?)").run(ORG);
    expect(job.get()).toEqual({ ...old, attempts: 2, retry_at: 123, queued_at: 1 });
    queue(w, "object", "o/claimed");
    const replacement = job.get()!;
    expect(replacement.generation).not.toBe(old!.generation);
    expect(replacement.queued_at).toBeGreaterThanOrEqual(at);
    expect(replacement).toMatchObject({ attempts: 0, retry_at: 0 });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("recovers pending jobs across an upgrade from migration 0089", async () => {
    const w = world({ stopBefore: "0090" });
    queue(w, "object", "o/legacy/old/v");
    queue(w, "index", "old");
    migrate(
      w.raw,
      migrationFiles().filter((name) => name >= "0090"),
    );
    expect(w.raw.prepare("SELECT attempts,retry_at FROM file_cleanup").all()).toEqual([
      { attempts: 0, retry_at: 0 },
      { attempts: 0, retry_at: 0 },
    ]);
    await sweep(w.drive);
    expect(pending(w)).toEqual([]);
  });
});
