import { DRIVE_MAX_FILE_BYTES, DRIVE_PART_BYTES, DRIVE_UPLOAD_TTL_SECONDS } from "@admetos/contracts";
import { describe, expect, it, vi } from "vitest";
import { abortUpload, completeUpload, putPart, readContent, startUpload, sweep } from "../src/drive.js";
import { ADA, person, text, world } from "./harness.js";
import { r2BlobStore } from "../src/blob.js";
import { storedSize } from "../src/storage/objects.js";

const owner = person(ADA, "owner");
const later = 6 * 60 * 1000;

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

describe("Immutable uploaded bytes", () => {
  it("checks a large R2 object, zero bytes and confirmed absence without downloading the payload", async () => {
    const head = vi
      .fn()
      .mockResolvedValueOnce({ size: DRIVE_MAX_FILE_BYTES })
      .mockResolvedValueOnce({ size: 0 })
      .mockResolvedValueOnce(null);
    const store = r2BlobStore({ head } as unknown as R2Bucket);
    expect(await storedSize(store, "large", DRIVE_MAX_FILE_BYTES)).toBe(DRIVE_MAX_FILE_BYTES);
    expect(await storedSize(store, "empty", 0)).toBe(0);
    expect(await storedSize(store, "missing", 0)).toBeNull();
    expect(head.mock.calls).toEqual([["large"], ["empty"], ["missing"]]);
  });

  it("supports a get-only metadata adapter and cancels its probe", async () => {
    const { blobs } = world();
    const cancel = vi.fn();
    const get = vi.fn(async () => ({ size: DRIVE_MAX_FILE_BYTES, body: new ReadableStream<Uint8Array>({ cancel }) }));
    const { size: _size, ...store } = blobs;
    expect(await storedSize({ ...store, get }, "large", DRIVE_MAX_FILE_BYTES)).toBe(DRIVE_MAX_FILE_BYTES);
    expect(get).toHaveBeenCalledWith("large", { offset: 0, length: 1 });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("requires a stored object even for a completed zero-byte part", async () => {
    const { drive, blobs, usageRow } = world();
    const t = await startUpload(drive, owner, { name: "empty.txt", bytes: 0 });
    await putPart(drive, t.uploadId, t.token, 1, new Uint8Array());
    blobs.objects.clear();
    await expect(completeUpload(drive, t.uploadId, t.token)).rejects.toMatchObject({ code: "unavailable" });
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 0 });
  });
  it.each(["complete", "cancel"] as const)("isolates a late writer when a replacement wins and goes on to %s", async (action) => {
    const { drive, blobs, raw, clock, usageRow } = world();
    const t = await startUpload(drive, owner, { name: "notes.txt", bytes: 3 });
    const started = gate(),
      resume = gate();
    const put = blobs.put.bind(blobs);
    vi.spyOn(blobs, "put").mockImplementationOnce(async (...args) => {
      started.open();
      await resume.wait;
      await put(...args);
    });
    const late = putPart(drive, t.uploadId, t.token, 1, text("old"));
    await started.wait;
    clock.t += later;
    let id: string | undefined;
    try {
      await putPart(drive, t.uploadId, t.token, 1, text("new"));
      if (action === "complete") id = (await completeUpload(drive, t.uploadId, t.token)).id;
      else await abortUpload(drive, t.uploadId, t.token);
    } finally {
      resume.open();
      await expect(late).rejects.toMatchObject({ code: "upload_closed" });
    }
    await sweep(drive);
    if (id) expect(await new Response((await readContent(drive, owner, id)).object.body).text()).toBe("new");
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: id ? 3 : 0 });
    expect(blobs.objects.size).toBe(id ? 1 : 0);
    expect(raw.prepare("SELECT * FROM file_cleanup").all()).toEqual([]);
  });

  it.each(["cancel", "replace"] as const)("reclaims a PUT that commits after an ambiguous failure and %s", async (action) => {
    const { drive, blobs, raw, clock, usageRow, outbox } = world();
    const t = await startUpload(drive, owner, { name: "notes.txt", bytes: 3 });
    const put = blobs.put.bind(blobs);
    let land!: () => Promise<void>;
    vi.spyOn(blobs, "put").mockImplementationOnce(async (...args) => {
      land = () => put(...args);
      throw new Error("R2 result unknown");
    });
    await expect(putPart(drive, t.uploadId, t.token, 1, text("old"))).rejects.toThrow("R2 result unknown");
    let id: string | undefined;
    if (action === "cancel") await abortUpload(drive, t.uploadId, t.token);
    else {
      await putPart(drive, t.uploadId, t.token, 1, text("new"));
      id = (await completeUpload(drive, t.uploadId, t.token)).id;
    }
    const expected = id ? 1 : 0;
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: expected * 3 });
    await sweep(drive);
    expect(blobs.objects.size).toBe(expected);
    // No callback to the original Worker. Even its eager delete or a
    // scheduler tick before R2 actually writes must leave a second pass.
    clock.t += later;
    await land();
    expect(blobs.objects.size).toBe(expected + 1);
    clock.t += DRIVE_UPLOAD_TTL_SECONDS * 1000;
    await sweep(drive);
    expect(blobs.objects.size).toBe(expected);
    if (id) expect(await new Response((await readContent(drive, owner, id)).object.body).text()).toBe("new");
    expect(raw.prepare("SELECT * FROM file_cleanup").all()).toEqual([]);
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: expected * 3 });
    expect(outbox()).toHaveLength(expected);
  });

  it("does not retire the delayed check when an interrupted PUT fails after cancellation", async () => {
    const { drive, blobs, raw, clock, usageRow } = world();
    const t = await startUpload(drive, owner, { name: "late.txt", bytes: 3 });
    const put = blobs.put.bind(blobs);
    let land!: () => Promise<void>;
    vi.spyOn(blobs, "put").mockImplementationOnce(async (...args) => {
      land = () => put(...args);
      await abortUpload(drive, t.uploadId, t.token);
      throw new Error("R2 outcome unknown");
    });
    await expect(putPart(drive, t.uploadId, t.token, 1, text("old"))).rejects.toThrow("R2 outcome unknown");
    const check = raw.prepare("SELECT retry_at,attempts FROM file_cleanup");
    expect(check.get()).toEqual({ retry_at: clock.t + DRIVE_UPLOAD_TTL_SECONDS * 1000, attempts: 0 });
    await land();
    clock.t += DRIVE_UPLOAD_TTL_SECONDS * 1000;
    await sweep(drive);
    expect(check.get()).toBeUndefined();
    expect(blobs.objects.size).toBe(0);
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 0 });
  });

  it("keeps a durable delete for a superseded attempt if R2 is interrupted", async () => {
    const { drive, blobs, raw, usageRow } = world();
    const t = await startUpload(drive, owner, { name: "changes.txt", bytes: 3 });
    await putPart(drive, t.uploadId, t.token, 1, text("one"));
    const previous = [...blobs.objects.keys()][0]!;
    vi.spyOn(blobs, "delete").mockRejectedValueOnce(new Error("R2 interrupted"));
    await putPart(drive, t.uploadId, t.token, 1, text("two"));
    const saved = await completeUpload(drive, t.uploadId, t.token);
    expect(raw.prepare("SELECT ref FROM file_cleanup").all()).toEqual([{ ref: previous }]);
    await sweep(drive);
    expect(blobs.objects.has(previous)).toBe(false);
    expect(blobs.objects.size).toBe(1);
    expect(await new Response((await readContent(drive, owner, saved.id)).object.body).text()).toBe("two");
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 3 });
  });
});

async function multi() {
  const w = world(),
    d = w.drive;
  const t = await startUpload(d, owner, { name: "movie.bin", bytes: DRIVE_PART_BYTES + 4 });
  await putPart(d, t.uploadId, t.token, 1, new Uint8Array(DRIVE_PART_BYTES).fill(23));
  await putPart(d, t.uploadId, t.token, 2, text("tail"));
  return { ...w, d, t, finish: () => completeUpload(d, t.uploadId, t.token) };
}

describe("Multipart completion evidence", () => {
  it("keeps an interrupted HEAD recoverable without publishing unverified metadata", async () => {
    const { blobs, d, raw, clock, outbox, usageRow, finish } = await multi();
    vi.spyOn(blobs, "size").mockRejectedValueOnce(new Error("R2_HEAD unavailable"));
    await expect(finish()).rejects.toMatchObject({ code: "unavailable" });
    expect(outbox()).toEqual([]);
    expect(raw.prepare("SELECT status FROM upload").get()).toEqual({ status: "completing" });
    expect(usageRow()).toMatchObject({ reserved_bytes: DRIVE_PART_BYTES + 4, used_bytes: 0 });
    clock.t += later;
    await sweep(d);
    expect((await finish()).bytes).toBe(DRIVE_PART_BYTES + 4);
    expect(outbox()).toHaveLength(1);
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: DRIVE_PART_BYTES + 4 });
  });
  it("rejects a displaced part even if the late writer sent the right length", async () => {
    const { blobs, raw, usageRow, outbox, finish } = await multi();
    const { object_key, store_upload_id } = raw.prepare("SELECT * FROM upload").get() as { object_key: string; store_upload_id: string };
    await blobs.uploadPart(object_key, store_upload_id, 2, text("late"));
    await expect(finish()).rejects.toMatchObject({ code: "unavailable" });
    expect(raw.prepare("SELECT status FROM upload").get()).toEqual({ status: "aborted" });
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 0 });
    expect(blobs.pending.size).toBe(0);
    expect(outbox()).toEqual([]);
  });

  it.each(["absent", "short"] as const)(
    "prevents publication and billing when the object is %s after multipart completion",
    async (caseName) => {
      const { blobs, raw, usageRow, outbox, finish } = await multi();
      blobs.pending.clear();
      if (caseName === "short") {
        const row = raw.prepare("SELECT object_key AS key FROM upload").get() as { key: string };
        blobs.objects.set(row.key, text("short"));
      }
      await expect(finish()).rejects.toMatchObject({ code: "unavailable" });
      expect(raw.prepare("SELECT status FROM upload").get()).toEqual({ status: "aborted" });
      expect(raw.prepare("SELECT * FROM file").all()).toEqual([]);
      expect(raw.prepare("SELECT * FROM file_version").all()).toEqual([]);
      expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 0 });
      expect(outbox()).toEqual([]);
      expect(blobs.objects.size).toBe(0);
    },
  );

  it("recovers a lost acknowledgement once from a complete immutable object", async () => {
    const { blobs, raw, usageRow, outbox, finish, d } = await multi();
    const complete = blobs.completeMultipart.bind(blobs);
    vi.spyOn(blobs, "completeMultipart").mockImplementationOnce(async (...args) => {
      await complete(...args);
      throw new Error("NoSuchUpload");
    });
    const file = await finish();
    expect((await finish()).id).toBe(file.id);
    expect(raw.prepare("SELECT id FROM file_version").all()).toHaveLength(1);
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: DRIVE_PART_BYTES + 4 });
    expect(outbox()).toHaveLength(1);
    const tail = await readContent(d, owner, file.id, { range: { offset: DRIVE_PART_BYTES, length: 4 } });
    expect(await new Response(tail.object.body).text()).toBe("tail");
  });

  it("leaves a transient multipart error recoverable, including a message mentioning a missing dependency", async () => {
    const { blobs, d, raw, clock, usageRow, finish } = await multi();
    vi.spyOn(blobs, "completeMultipart").mockRejectedValueOnce(new Error("R2 dependency missing from this request"));
    await expect(finish()).rejects.toThrow();
    expect(raw.prepare("SELECT status FROM upload").get()).toEqual({ status: "completing" });
    expect(usageRow()).toMatchObject({ reserved_bytes: DRIVE_PART_BYTES + 4, used_bytes: 0 });
    clock.t += later;
    await sweep(d);
    expect(raw.prepare("SELECT status FROM upload").get()).toEqual({ status: "completed" });
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: DRIVE_PART_BYTES + 4 });
  });

  it("returns the reservation after expiry when R2 still reports no completed object", async () => {
    const { blobs, d, raw, clock, usageRow, finish } = await multi();
    vi.spyOn(blobs, "completeMultipart").mockRejectedValue(new Error("R2 temporarily unavailable"));
    await expect(finish()).rejects.toMatchObject({ code: "unavailable" });
    raw.prepare("UPDATE upload SET expires_at=?").run(clock.t);
    clock.t += later;
    await expect(sweep(d)).rejects.toThrow();
    expect(raw.prepare("SELECT status FROM upload").get()).toEqual({ status: "aborted" });
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 0 });
    expect(blobs.pending.size).toBe(0);
  });
});
