import type { DriveFileDetail, DriveItem } from "../src/client/types";
import { checkArchive } from "../src/pages/files/archive-access";
import { describe, expect, it, vi } from "vitest";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js/index-native.js";
import { openRangedArchive } from "../src/pages/files/archive";
import { ZipRanges } from "../src/pages/files/archive-range";
import { MiB } from "../src/pages/files/formats";

async function sparse(options: { base?: number; corrupt?: boolean; compressed?: boolean } = {}) {
  const offset = options.base ?? (5 * 1024 - 1) * MiB;
  const writer = new ZipWriter(new Uint8ArrayWriter(), { offset, zip64: true, useWebWorkers: false, level: options.compressed ? 6 : 0 });
  const path = "Notes/Café.txt";
  const item = new TextEncoder().encode("Selected bytes from the end of an archive.".repeat(17));
  await writer.add(path, new Uint8ArrayReader(item));
  await writer.add("empty", new Uint8ArrayReader(new Uint8Array()));
  const end = (await writer.close()).slice();
  if (options.corrupt) {
    const at = Buffer.from(end).indexOf(item);
    expect(at).toBeGreaterThan(0);
    end[at] = 0;
  }
  const calls: { from: number; length: number }[] = [];
  const source = {
    size: end.length + offset,
    async read(from: number, length: number) {
      calls.push({ from, length });
      const result = new Uint8Array(length);
      const start = Math.max(offset, from);
      if (start < from + length) result.set(end.subarray(start - offset, from + length - offset), start - from);
      return result.buffer;
    },
  };
  return { source, calls, path, item };
}

describe("ZIP range browsing", () => {
  it.each([true, false])("reads ZIP64 offsets past 4 GiB including a zero-length file. Deflated %s", async (compressed) => {
    const { source, calls, path, item } = await sparse({ compressed });
    const a = await openRangedArchive(source);
    expect(a.ranged).toBe(true);
    expect(a.entries.get(path)?.offset).toBeGreaterThan(2 ** 32);
    expect([...a.entries.keys()]).toEqual([path, "empty"]);
    expect(calls.reduce((t, c) => t + c.length, 0)).toBeLessThan(100 * 1024);
    const before = calls.length;
    await expect(a.read(path, 4)).rejects.toThrow("unavailable");
    expect(calls.length).toBe(before);
    expect(await a.read(path)).toEqual(item);
    expect(await a.read("empty")).toHaveLength(0);
    expect(calls.some((c) => c.from > 2 ** 32)).toBe(true);
    expect(calls.reduce((t, c) => t + c.length, 0)).toBeLessThan(110 * 1024);
    await a.close();
    await expect(a.read(path)).rejects.toMatchObject({ name: "AbortError" });
  });
  it("stops an individual transfer without dropping the directory or mixing the next read", async () => {
    const { source, path, item } = await sparse();
    const task = new AbortController();
    let received: AbortSignal | undefined;
    let started!: () => void;
    const inFlight = new Promise<void>((resolve) => {
      started = resolve;
    });
    const a = await openRangedArchive({
      size: source.size,
      read: (offset, length, signal) => {
        if (!signal) return source.read(offset, length);
        received = signal;
        started();
        return new Promise<ArrayBuffer>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      },
    });
    const pending = a.read(path, undefined, task.signal);
    await inFlight;
    await expect(a.read(path)).rejects.toThrow("Finish");
    task.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(received?.aborted).toBe(true);
    expect(await a.read(path)).toEqual(item);
    await a.close();
  });
  it("rejects corruption and never reuses earlier data when a subsequent read is denied", async () => {
    const { source, path } = await sparse({ corrupt: true });
    const a = await openRangedArchive(source);
    await expect(a.read(path)).rejects.toThrow();
    await a.close();
    const other = await sparse();
    const b = await openRangedArchive(other.source);
    expect(await b.read(other.path)).toEqual(other.item);
    other.source.read = async () => {
      throw new Error("No longer shared");
    };
    await expect(b.read(other.path)).rejects.toThrow("No longer shared");
    await b.close();
  });
  it("rejects impossible and oversized seeks before allocation, splits larger ranges and caps re-reads", async () => {
    const { source, calls } = await sparse();
    for (const size of [-1, 1, Number.MAX_SAFE_INTEGER, 5 * 1024 * MiB + 1]) expect(() => new ZipRanges({ ...source, size })).toThrow();
    const r = new ZipRanges(source);
    for (const [from, length] of [
      [-1, 1],
      [0, 8 * MiB + 1],
      [1, NaN],
      [0.1, 1],
      [source.size - 1, 2],
      [source.size, 1],
      [Infinity, 1],
    ] as const) {
      await expect(r.readUint8Array(from, length)).rejects.toThrow();
    }
    expect(calls).toHaveLength(0);
    await r.readUint8Array(7, 8 * MiB);
    expect(calls.map((c) => c.from)).toEqual([7, 7 + 2 * MiB, 7 + 4 * MiB, 7 + 6 * MiB]);
    await r.readUint8Array(0, 8 * MiB);
    await expect(r.readUint8Array(0, 1)).rejects.toThrow("complex");
    expect(calls).toHaveLength(8);
    const tooMany = new ZipRanges(source);
    for (let i = 0; i < 48; i++) await tooMany.readUint8Array(0, 1);
    await expect(tooMany.readUint8Array(0, 1)).rejects.toThrow("complex");
    expect(calls).toHaveLength(56);
  });
  it("discards incomplete and cancelled responses before decoding or requesting more", async () => {
    const { source, calls } = await sparse();
    await expect(openRangedArchive({ ...source, read: async () => new ArrayBuffer(1) })).rejects.toThrow("requested part");
    const abort = new AbortController();
    const r = new ZipRanges(
      {
        ...source,
        read: async (from, n) => {
          abort.abort();
          return source.read(from, n);
        },
      },
      abort.signal,
    );
    await expect(r.readUint8Array(0, 6 * MiB)).rejects.toMatchObject({ name: "AbortError" });
    await expect(r.readUint8Array(0, 1)).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toHaveLength(1);
  });
});

describe("ZIP access after a preview is open", () => {
  const file = { id: "one", versionId: "v1", sizeBytes: 121 } as DriveItem;
  const client = (denied: string[] = [], item: DriveItem = file) => ({
    driveFile: async () => ({ item, versions: [{ id: "v1" }], delivery: { denied } }) as DriveFileDetail,
    driveRead: vi.fn(async () => new ArrayBuffer(1)),
  });
  it("checks the same item and an accessible version before saving buffered data", async () => {
    await expect(checkArchive(client(), file, true)).resolves.toBeUndefined();
    await expect(checkArchive(client(["copy"]), file, false)).resolves.toBeUndefined();
    await expect(checkArchive(client(["copy"]), file, true)).rejects.toMatchObject({ code: "forbidden" });
    await expect(checkArchive(client(["download"]), file, false)).rejects.toMatchObject({ code: "forbidden" });
    await expect(checkArchive(client([], { ...file, id: "other" }), file, false)).rejects.toMatchObject({ code: "not_found" });
    await expect(checkArchive(client([], { ...file, trashedAt: "2026-02-02" }), file, false)).rejects.toMatchObject({ code: "not_found" });
    await expect(checkArchive(client([], { ...file, versionId: "v2" }), file, true)).resolves.toBeUndefined();
    await expect(checkArchive(client(), { ...file, versionId: "deleted" }, true)).rejects.toMatchObject({ code: "not_found" });
  });
  it("uses only an exact, minimal public range on a folder link and never offers an anonymous account copy", async () => {
    const api = client();
    api.driveFile = async () => {
      throw new Error("must not touch the personal endpoint");
    };
    await checkArchive(api, file, false, "folder");
    expect(api.driveRead).toHaveBeenCalledWith("one", {
      version: "v1",
      folderToken: "folder",
      range: { offset: 0, length: 1, total: 121 },
      limit: 1,
      signal: undefined,
    });
    await expect(checkArchive(api, file, true, "folder")).rejects.toMatchObject({ code: "forbidden" });
    expect(api.driveRead).toHaveBeenCalledTimes(1);
  });
});
