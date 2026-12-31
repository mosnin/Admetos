import { describe, expect, it, vi } from "vitest";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js/index-native.js";
import { ClientError, type AdmetosClient } from "../src/client/port";
import { uploadFile } from "../src/lib/upload";
import { reviewExport } from "../src/pages/files/import-plan";
import { readExport, zipMemberBytes, type InputSet } from "../src/pages/files/import-reader";
import { startRun, transferExport } from "../src/pages/files/import-run";
import { ChangedMember, checkedMember, reviewMember, type ReadMember } from "../src/pages/files/import-stream";
import { partBytes as block } from "../src/pages/files/storage-digest";

const actor = { person: "usr_ada", workspace: "org_studio" };
const noop = () => {};
const signal = new AbortController().signal;
const options = { includeOthers: false, skipKnown: false, links: false };
const path = "Notes.dat";
const type = "application/octet-stream";
const first = new Uint8Array(block).fill(5);
const last = new Uint8Array([82, 57, 93]);
const chunks =
  (...parts: Uint8Array[]): ReadMember =>
  async (_, write) => {
    for (const bytes of parts) await write(bytes);
  };
const hashes = async (data: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest("SHA-256", data));
const hex = (data: Uint8Array) => Array.from(data, (b) => b.toString(16).padStart(2, "0")).join("");
const source = (read: ReadMember, bytes = block + last.length): InputSet => ({
  entries: [{ path, folder: false, bytes, stream: read }],
  outside: 0,
  close: async () => {},
});
function store() {
  const operations = {
    driveUsage: async () => ({ maxFileBytes: 4 * block }),
    files: vi.fn(async (a: { op: string; items: unknown[] }) => a.items.map(() => (a.op === "compareImport" ? false : "verified"))),
    driveNewFolder: vi.fn(async () => ({ id: "fld_123456789012345678901234" })),
    driveStartUpload: vi.fn(async () => ({ handle: "handle", partBytes: block, parts: 2 })),
    driveSendPart: vi.fn(async (_handle: string, _n: number, _b: Blob) => {}),
    driveUploadStatus: vi.fn(async () => ({ state: "open", received: [1] })),
    driveAbortUpload: vi.fn(async () => {}),
    driveFinishUpload: vi.fn(async () => ({ id: "fl_123456789012345678901234", versionId: "ver_123456789012345678901234" })),
  };
  const client = operations as unknown as AdmetosClient;
  return { ...operations, client, review: (input: InputSet) => reviewExport(client, input, actor, "ada@example.test", signal, noop) };
}
async function archive(damaged = false) {
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  const bytes = new Uint8Array(block + last.length);
  bytes.set(first);
  bytes.set(last, block);
  await zip.add("Takeout/Drive/" + path, new Uint8ArrayReader(bytes), { level: 0 });
  const data = await zip.close();
  if (damaged) {
    // Flip one stored byte, keeping the ZIP's declared size and CRC.
    const header = new DataView(data.buffer, data.byteOffset);
    const start = 30 + header.getUint16(26, true) + header.getUint16(28, true);
    expect(data[start + block]).toBe(last[0]);
    data[start + block] = 0;
  }
  return readExport([new File([data], "Drive.zip")], "archive", signal);
}

describe("large Takeout entries", () => {
  it("joins uneven decoder output, keeps ordinary and composite digests distinct and writes immutable exact parts", async () => {
    const bytes = new Uint8Array(2 * block);
    bytes.set(first);
    bytes.fill(42, block);
    const read = chunks(bytes.subarray(0, 11), new Uint8Array(), bytes.subarray(11, block - 1), bytes.subarray(block - 1));
    const progress = vi.fn();
    const got = await reviewMember(read, bytes.length, signal, progress);
    const digests = await Promise.all([hashes(first), hashes(bytes.subarray(block))]);
    expect(got).toEqual({
      source: hex(await hashes(bytes)),
      storage: hex(await hashes(new Uint8Array([...digests[0], ...digests[1]]))),
      parts: digests.map(hex),
    });
    expect(progress.mock.calls).toEqual([[block], [2 * block]]);
    const sent: Blob[] = [];
    await checkedMember(path, type, bytes.length, read, got.parts, signal).streamParts(block, async (b) => {
      sent.push(b);
    });
    expect(sent.map((p) => p.size)).toEqual([block, block]);
    expect(hex(await hashes(new Uint8Array(await new Blob(sent).arrayBuffer())))).toBe(got.source);
  });
  it("rejects impossible declarations and scanner limits before decompressing, then rejects short or long output", async () => {
    const read = vi.fn(chunks(first, last));
    for (const size of [NaN, block + 0.5, block, zipMemberBytes + 1])
      await expect(reviewMember(read, size, signal, noop)).rejects.toBeInstanceOf(ChangedMember);
    const api = store();
    expect((await api.review(source(read, 4 * block + 1))).rows[0]?.reason).toMatch(/limit/);
    expect(api.files).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    for (const size of [block + 2, block + 4]) await expect(reviewMember(read, size, signal, noop)).rejects.toBeInstanceOf(ChangedMember);
  });
  it("skips a damaged real ZIP on the private dry run", async () => {
    const input = await archive(true);
    const api = store();
    try {
      expect(input.entries[0]?.open).toBeUndefined();
      expect(input.entries[0]?.stream).toBeTypeOf("function");
      const plan = await api.review(input);
      expect(plan.rows[0]).toMatchObject({ state: "skipped", reason: expect.stringMatching(/verify/) });
      expect(api.files).not.toHaveBeenCalled();
      expect(api.driveStartUpload).not.toHaveBeenCalled();
    } finally {
      await input.close();
    }
  });
  it("waits for an in-flight compressed part before pausing and checks it again locally before resuming", async () => {
    const input = await archive();
    const api = store();
    const controller = new AbortController();
    try {
      const plan = await api.review(input);
      expect(plan.rows[0]?.partDigests).toHaveLength(2);
      const job = startRun("Import", false, options);
      const order: string[] = [];
      api.driveSendPart.mockImplementationOnce(async () => {
        controller.abort();
        await new Promise((resolve) => setTimeout(resolve, 15));
        order.push("confirmed");
      });
      await expect(transferExport(api.client, plan, job, controller.signal, noop)).rejects.toMatchObject({ name: "AbortError" });
      order.push("paused");
      expect(order).toEqual(["confirmed", "paused"]);
      expect(job.handles.size).toBe(1);
      expect(api.driveFinishUpload).not.toHaveBeenCalled();
      await transferExport(api.client, plan, job, signal, noop);
      expect(api.driveSendPart.mock.calls.map(([, n, b]) => [n, b.size])).toEqual([
        [1, block],
        [2, last.length],
      ]);
      expect(api.driveStartUpload).toHaveBeenCalledTimes(1);
      expect(api.driveFinishUpload).toHaveBeenCalledOnce();
      expect(plan.rows[0]?.state).toBe("verified");
      expect(job.handles.size).toBe(0);
    } finally {
      await input.close();
    }
  });
  it("refuses a changed part, even if the server already has it", async () => {
    const api = store();
    const input = source(chunks(first, last));
    const plan = await api.review(input);
    input.entries[0]!.stream = chunks(new Uint8Array(block), last);
    const job = startRun("Import", false, options);
    job.handles.set(plan.rows[0]!, "handle");
    await transferExport(api.client, plan, job, signal, noop);
    expect(plan.rows[0]?.reason).toMatch(/changed/);
    expect(api.driveSendPart).not.toHaveBeenCalled();
    expect(api.driveFinishUpload).not.toHaveBeenCalled();
    expect(api.driveAbortUpload).toHaveBeenCalledWith("handle");
    expect(job.handles.size).toBe(0);
  });
  it("releases the reservation when the reader fails its final checksum, even after the last part was sent", async () => {
    const api = store();
    const input = source(chunks(first, last));
    const plan = await api.review(input);
    input.entries[0]!.stream = async (s, consume) => {
      await chunks(first, last)(s, consume);
      throw new Error("CRC");
    };
    await transferExport(api.client, plan, startRun("Import", false, options), signal, noop);
    expect(plan.rows[0]?.state).toBe("failed");
    expect(api.driveSendPart).toHaveBeenCalledTimes(2);
    expect(api.driveFinishUpload).not.toHaveBeenCalled();
    expect(api.driveAbortUpload).toHaveBeenCalledWith("handle");
  });
  it("validates the ticket and held part numbers before decoding, then retries a dropped reply without decoding twice", async () => {
    const api = store();
    const read = vi.fn(chunks(first, last));
    const digests = await Promise.all([hashes(first), hashes(last)]);
    const file = checkedMember(path, type, block + last.length, read, digests.map(hex), signal);
    const target = { folder: null };
    api.driveStartUpload.mockResolvedValueOnce({ handle: "h", partBytes: block, parts: 3 });
    await expect(uploadFile(api.client, file, target)).rejects.toThrow(/details/);
    api.driveUploadStatus.mockResolvedValueOnce({ state: "open", received: [1, 3] });
    await expect(uploadFile(api.client, file, target, { handle: "h" })).rejects.toThrow(/details/);
    expect(read).not.toHaveBeenCalled();
    const progress = vi.fn();
    api.driveSendPart.mockRejectedValueOnce(new ClientError("offline"));
    await uploadFile(api.client, file, target, { handle: "h", onProgress: progress, sleep: async () => {} });
    expect(read).toHaveBeenCalledOnce();
    expect(api.driveSendPart.mock.calls.map(([, n]) => n)).toEqual([2, 2]);
    expect(progress.mock.calls).toEqual([[block], [block + last.length]]);
    expect(api.driveFinishUpload).toHaveBeenCalledOnce();
  });
});
