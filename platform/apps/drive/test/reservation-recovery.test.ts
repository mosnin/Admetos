import { DRIVE_PART_BYTES } from "@admetos/contracts";
import { describe, expect, it, vi } from "vitest";
import { abortUpload, completeUpload, putPart, startUpload, sweep } from "../src/drive.js";
import { migrate, migrationFiles } from "./d1.js";
import { ADA, ORG, person, text, world, type World } from "./harness.js";

const owner = person(ADA, "owner");
const size = DRIVE_PART_BYTES + 4;

function interrupt(w: World, when: "before" | "after" | "late") {
  const d = w.drive;
  const batch = d.db.batch.bind(d.db);
  let skip = false;
  d.db.batch = (async (stmts: D1PreparedStatement[]) => {
    if (skip || !stmts.some((s) => (s as unknown as { sql: string }).sql.includes("INSERT INTO upload ("))) return batch(stmts);
    skip = true;
    if (when === "before") throw new Error("D1_ERROR request lost before commit");
    if (when === "late") {
      w.clock.t += 6 * 60_000;
      await sweep(d);
      return batch(stmts);
    }
    await batch(stmts);
    throw new Error("D1_ERROR lost response after commit");
  }) as D1Database["batch"];
}

describe("Files multipart reservation recovery", () => {
  it("takes over abandoned handles from 0090 without cancelling open transfers", async () => {
    const w = world({ stopBefore: "0091" });
    const now = w.clock.t;
    for (const status of ["open", "aborted"]) {
      const key = `o/legacy/${status}`;
      const handle = await w.blobs.createMultipart(key, "application/octet-stream");
      w.raw
        .prepare(
          `INSERT INTO upload
        (id,org_id,token_hash,space_kind,space_ref,name,bytes,parts,file_id,version_id,object_key,
         store_upload_id,status,by_type,by_id,created_at,expires_at)
        VALUES(?,?,?,'workspace','','legacy',?,2,?,?,?,?,?,'user',?,?,?)`,
        )
        .run(`upl_${status}`, ORG, status, size, `fil_${status}`, `ver_${status}`, key, handle, status, ADA, now, now + 3600000);
    }
    const usage = w.usageRow();
    migrate(
      w.raw,
      migrationFiles().filter((name) => name >= "0091"),
    );
    expect(w.raw.prepare("SELECT ticket,phase FROM files_multipart_cleanup").all()).toEqual([{ ticket: "upl_aborted", phase: "release" }]);
    const abort = vi.spyOn(w.blobs, "abortMultipart");
    await sweep(w.drive);
    expect(abort).toHaveBeenCalledExactlyOnceWith("o/legacy/aborted", expect.any(String));
    expect(w.blobs.pending.size).toBe(1);
    expect(w.raw.prepare("SELECT status, store_upload_id IS NULL AS cleared FROM upload ORDER BY status").all()).toEqual([
      { status: "aborted", cleared: 1 },
      { status: "open", cleared: 0 },
    ]);
    expect(w.raw.prepare("SELECT count(*) n FROM files_multipart_cleanup").get()).toEqual({ n: 0 });
    expect(w.usageRow()).toEqual(usage);
    expect(w.outbox()).toEqual([]);
    expect(w.raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it.each(["plain", "resumable"] as const)("preserves a committed %s ticket when D1 loses its reply", async (mode) => {
    const w = world(),
      d = w.drive;
    interrupt(w, "after");
    const input = {
      name: "recovery.bin",
      bytes: size,
      ...(mode === "resumable" ? { resumable: true, startIntent: crypto.randomUUID() } : {}),
    };
    const abort = vi.spyOn(w.blobs, "abortMultipart");
    const t = await startUpload(d, owner, input);
    if (mode === "resumable") expect(await startUpload(d, owner, input)).toEqual(t);
    expect(abort).not.toHaveBeenCalled();
    expect(w.blobs.pending.size).toBe(1);
    expect(w.usageRow()).toMatchObject({ reserved_bytes: size, used_bytes: 0 });
    await putPart(d, t.uploadId, t.token, 1, new Uint8Array(DRIVE_PART_BYTES).fill(4));
    await putPart(d, t.uploadId, t.token, 2, text("done"));
    expect((await completeUpload(d, t.uploadId, t.token)).bytes).toBe(size);
    expect(w.usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: size });
    expect(w.outbox()).toHaveLength(1);
    expect(w.blobs.pending.size).toBe(0);
  });

  it("cleans unreserved multipart handles even when the first abort fails", async () => {
    const w = world(),
      d = w.drive;
    interrupt(w, "before");
    vi.spyOn(w.blobs, "abortMultipart").mockRejectedValueOnce(new Error("R2_ABORT temporarily unavailable"));
    await expect(startUpload(d, owner, { name: "pending.bin", bytes: size })).rejects.toThrow();
    expect(w.blobs.pending.size).toBe(1);
    expect(w.raw.prepare("SELECT id FROM upload").all()).toEqual([]);
    expect(w.usageRow()?.reserved_bytes ?? 0).toBe(0);
    w.clock.t += 6 * 60_000;
    await sweep(d);
    expect(w.blobs.pending.size).toBe(0);
    expect(w.outbox()).toEqual([]);
  });

  it("refuses a delayed D1 reservation after its abandoned multipart handle was reclaimed", async () => {
    const w = world();
    interrupt(w, "late");
    await expect(startUpload(w.drive, owner, { name: "late.bin", bytes: size })).rejects.toMatchObject({ code: "conflict" });
    expect(w.blobs.pending.size).toBe(0);
    expect(w.raw.prepare("SELECT * FROM upload").all()).toEqual([]);
    expect(w.usageRow()?.reserved_bytes ?? 0).toBe(0);
  });

  it("keeps unsettled aborts durable and distinguishes a missing dependency from a missing handle", async () => {
    const w = world(),
      d = w.drive;
    const t = await startUpload(d, owner, { name: "cancel.bin", bytes: size });
    const abort = vi.spyOn(w.blobs, "abortMultipart").mockRejectedValue(new Error("R2_ABORT missing dependency"));
    await abortUpload(d, t.uploadId, t.token);
    await expect(sweep(d)).rejects.toMatchObject({ failures: [{ step: "multipart", source: "storage" }] });
    expect(w.usageRow()?.reserved_bytes).toBe(0);
    await sweep(d);
    expect(abort).toHaveBeenCalledTimes(2);
    w.clock.t += 5 * 60_000;
    abort.mockRestore();
    await sweep(d);
    expect(w.blobs.pending.size).toBe(0);
    expect(w.raw.prepare("SELECT store_upload_id FROM upload").get()).toEqual({ store_upload_id: null });
  });
});
