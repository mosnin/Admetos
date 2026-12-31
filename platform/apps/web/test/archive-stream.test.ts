import { describe, expect, it, vi } from "vitest";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js/index-native.js";
import type { AdmetosClient } from "../src/client/port";
import type { DriveItem } from "../src/client/types";
import { openRangedArchive, transferableMember, type ListedEntry } from "../src/pages/files/archive";
import { ZipRanges } from "../src/pages/files/archive-range";
import {
  reviewCopy,
  saveCopy,
  streamingMember,
  validMemberName,
  type MemberSource,
  type MemberTarget,
} from "../src/pages/files/archive-stream";
import type { ReadMember } from "../src/pages/files/import-stream";
import { partBytes as block } from "../src/pages/files/storage-digest";

const path = "Exports/Survey.bin",
  name = "Survey.bin",
  size = 3 * block + 317;
const entry: ListedEntry = {
  filename: path,
  compressionMethod: 0,
  compressedSize: size,
  uncompressedSize: size,
  encrypted: false,
  directory: false,
  symlink: false,
};
const sourceItem = { id: "file", versionId: "v1" } as DriveItem;
const target: MemberTarget = { space: "private", actor: { person: "person", workspace: "studio" }, workspace: "Studio", saved: () => {} };
const signal = new AbortController().signal;
const base = new Uint8Array(block);
for (let i = 0; i < block; i += 65_536) crypto.getRandomValues(base.subarray(i, i + 65_536));
// Include offsets well above 32-bit arithmetic. Split decoded blocks at odd boundaries.
const chunks: ReadMember = async (_, consume) => {
  await consume(base.subarray(0, block - 7));
  await consume(base);
  await consume(base);
  await consume(base.subarray(0, 324));
};
function context(read: ReadMember = chunks) {
  const account = { person: { id: target.actor.person }, workspace: { id: target.actor.workspace, personal: false } };
  const usage = {
    bytes: block,
    reservedBytes: block,
    quota: block * 8,
    freeBytes: block * 4,
    peakToday: block,
    maxFileBytes: size,
    microsPerGiBMonth: 20000,
    writesHeld: false,
  };
  const access = { item: sourceItem, versions: [], delivery: { denied: [] as string[] } };
  const state = { budget: null as { available: number } | null, conflicts: [] as string[] };
  const ops = {
    viewer: vi.fn(async () => account),
    driveFile: vi.fn(async () => access),
    driveUsage: vi.fn(async () => usage),
    files: vi.fn(async (a: { op: string }) => (a.op === "preflight" ? state.conflicts : state.budget)),
    driveStartUpload: vi.fn(async () => ({ handle: "h", partBytes: block, parts: 4 })),
    driveSendPart: vi.fn(async (_h: string, _index: number, _bytes: Blob) => {}),
    driveFinishUpload: vi.fn(async () => ({ id: "copy" })),
    driveAbortUpload: vi.fn(async () => {}),
  };
  const source: MemberSource = {
    path,
    item: sourceItem,
    archive: { entries: new Map([[path, entry]]), duplicates: new Set(), stream: () => read },
  };
  const client = ops as unknown as AdmetosClient;
  return { ops, client, account, usage, access, state, source };
}

describe("saving a large ZIP member", () => {
  it("limits expansion, formats, metadata paths and ambiguous names without inflating", () => {
    const valid = (patch: Partial<ListedEntry>) => transferableMember(path, { ...entry, ...patch });
    expect(valid({})).toBe(true);
    expect(valid({ compressionMethod: 8, compressedSize: Math.ceil(size / 256) })).toBe(true);
    expect(valid({ compressionMethod: 8, compressedSize: Math.floor(size / 256) })).toBe(false);
    for (const patch of [
      { compressedSize: size + 1 },
      { compressedSize: -1 },
      { uncompressedSize: 24 * 1024 ** 2 },
      { compressedSize: NaN },
      { uncompressedSize: 5 * 1024 ** 3 + 1, compressedSize: 5 * 1024 ** 3 + 1 },
      { encrypted: true },
      { symlink: true },
      { compressionMethod: 12 },
      { blocked: "special file" },
      { directory: true },
      { filename: "file" },
    ])
      expect(valid(patch)).toBe(false);
    expect(transferableMember(path, entry, new Set([path]))).toBe(false);
    for (const file of ["..", " file", "x:stream", "part-0012.admetos-part", "x \u202e.png", "a/../x", "x\u0000x"]) {
      expect(validMemberName(file)).toBe(false);
      expect(transferableMember(file, { ...entry, filename: file })).toBe(false);
    }
  });
  it("compares reserved bytes, quotas, active identity, budgets and same-name items before reading any data", async () => {
    const read = vi.fn(chunks);
    const { client, account, usage, state, source, ops } = context(read);
    const inspect = () => reviewCopy(client, target, source, name, signal);
    const ready = await inspect();
    expect(ready.blocked).toBeUndefined();
    expect(ready.cost.amount).toBe(2 * block + size);
    expect(ready.cost.increase).toBeGreaterThan(0);
    usage.quota = 5 * block;
    expect((await inspect()).blocked).toMatch(/enough space/);
    usage.quota = 8 * block;
    usage.maxFileBytes = size - 1;
    expect((await inspect()).blocked).toMatch(/upload limit/);
    usage.maxFileBytes = size;
    usage.writesHeld = true;
    expect((await inspect()).blocked).toMatch(/paused/);
    usage.writesHeld = false;
    state.conflicts.push("Survey.bin");
    expect((await inspect()).blocked).toMatch(/name is taken/);
    state.conflicts = [];
    const personal = { ...target, space: "workspace" as const };
    await expect(reviewCopy(client, personal, source, name, signal)).rejects.toMatchObject({ code: "forbidden" });
    account.workspace.personal = true;
    state.budget = { available: size - 1 };
    expect((await reviewCopy(client, personal, source, name, signal)).blocked).toMatch(/budget/);
    account.workspace.personal = false;
    usage.microsPerGiBMonth *= 2;
    await expect(saveCopy(client, target, source, ready, signal, () => {})).rejects.toThrow(/increased/);
    account.person.id = "switched";
    await expect(saveCopy(client, target, source, ready, signal, () => {})).rejects.toMatchObject({ code: "forbidden" });
    expect(ops.driveStartUpload).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });
  it("binds a review to the account, destination and exact ZIP revision", async () => {
    const { client, ops, source } = context();
    const quote = await reviewCopy(client, target, source, name, signal);
    for (const patch of [
      { version: "v2" },
      { path: "Other/Survey.bin" },
      { file: "another" },
      { space: "workspace" as const },
      { actor: { ...target.actor, person: "different" } },
      { actor: { ...target.actor, workspace: "different" } },
    ]) {
      await expect(saveCopy(client, target, source, { ...quote, ...patch }, signal, () => {})).rejects.toThrow(/Review this file/);
    }
    expect(ops.driveStartUpload).not.toHaveBeenCalled();
  });
  it("keeps the last part local until verification and rechecks copy permission after the final part", async () => {
    const log: string[] = [];
    const input = streamingMember(
      name,
      size,
      async (s, consume) => {
        await chunks(s, consume);
        log.push("verified");
      },
      signal,
      async () => {
        log.push("access");
      },
    );
    await input.streamParts(block, async (part) => {
      log.push(String(part.size));
    });
    expect(log).toEqual([String(block), String(block), String(block), "verified", "access", "317", "access"]);
  });
  it.each(["crc", "revoked", "stopped", "short", "excess", "afterLast"] as const)(
    "never publishes incomplete or revoked data when %s",
    async (why) => {
      const controller = new AbortController();
      const { client, ops, source, access } = context(async (s, consume) => {
        if (why === "short") return consume(base);
        await chunks(s, consume);
        if (why === "crc") throw new Error("CRC mismatch");
        if (why === "excess") await consume(base);
        if (why === "revoked") access.delivery.denied = ["copy"];
        if (why === "stopped") controller.abort();
      });
      const review = await reviewCopy(client, target, source, name, signal);
      await expect(
        saveCopy(client, target, source, review, controller.signal, (sent) => {
          if (why === "afterLast" && sent === size) access.delivery.denied = ["download"];
        }),
      ).rejects.toThrow();
      expect(ops.driveFinishUpload).not.toHaveBeenCalled();
      expect(ops.driveAbortUpload).toHaveBeenCalledExactlyOnceWith("h");
      expect(ops.driveSendPart).toHaveBeenCalledTimes(why === "afterLast" ? 4 : why === "short" ? 1 : 3);
    },
  );
  it("binds the private root and never sends a replacement request", async () => {
    const { client, ops, source } = context();
    const review = await reviewCopy(client, target, source, name, signal);
    await expect(saveCopy(client, target, source, review, signal, () => {})).resolves.toMatchObject({ id: "copy" });
    expect(ops.driveStartUpload).toHaveBeenCalledExactlyOnceWith({
      name,
      bytes: size,
      mediaType: "application/octet-stream",
      space: "private",
      folder: null,
      actor: target.actor,
    });
    expect(ops.driveFinishUpload).toHaveBeenCalledExactlyOnceWith("h");
    expect(ops.driveAbortUpload).not.toHaveBeenCalled();
  });
});

describe("bounded remote ZIP reads", () => {
  it.each([true, false])(
    "streams exact ZIP64 data beyond 4 GiB and detects modified bytes, deflated %s",
    async (compressed) => {
      const offset = 4 * 1024 ** 3 + 77;
      const writer = new ZipWriter(new Uint8ArrayWriter(), { offset, level: compressed ? 6 : 0, useWebWorkers: false, zip64: true });
      const data = new Uint8Array(size);
      // Repeat a window smaller than DEFLATE's history, plus 256 KiB
      // of fresh bytes. This exercises actual back pressure on both paths.
      for (let i = 0; i < size; i += 16384) data.set(base.subarray(0, Math.min(size - i, 16384)), i);
      data.set(base.subarray(0, 262144));
      const item = await writer.add(path, new Uint8ArrayReader(data));
      const stored = await writer.close();
      let seen = 0;
      const reads: number[] = [];
      const archive = await openRangedArchive({
        size: offset + stored.length,
        async read(from, n) {
          expect(from).toBeGreaterThanOrEqual(offset);
          reads.push(n);
          return stored.slice(from - offset, from - offset + n).buffer as ArrayBuffer;
        },
      });
      expect(archive.stream).toBeDefined();
      const read = archive.stream!(path);
      const input = streamingMember(name, size, read, signal, async () => {});
      await expect(archive.read(path, size)).rejects.toThrow("unavailable");
      reads.length = 0;
      await input.streamParts(block, async (part) => {
        expect(Buffer.compare(Buffer.from(await part.arrayBuffer()), data.subarray(seen, seen + part.size))).toBe(0);
        seen += part.size;
      });
      expect(seen).toBe(size);
      expect(Math.max(...reads)).toBeLessThanOrEqual(block);
      expect(reads.reduce((s, n) => s + n, 0)).toBeLessThan(item.compressedSize + 1024);
      expect(reads.length).toBeLessThanOrEqual(10);
      stored[2115] = stored[2115]! ^ 1;
      const accepted: number[] = [];
      await expect(
        input.streamParts(block, async (part) => {
          accepted.push(part.size);
        }),
      ).rejects.toThrow();
      expect(accepted.length).toBeLessThanOrEqual(3);
      expect(accepted).not.toContain(317);
      await archive.close();
    },
    20000,
  );

  it("rejects inconsistent ranges and any attempt to use a previous transfer", async () => {
    const read = vi.fn(async (_offset: number, n: number) => new ArrayBuffer(n));
    const r = new ZipRanges({ size: size + 200, read });
    r.listed();
    await expect(r.extract(async () => {}, signal, NaN)).rejects.toThrow("length");
    await expect(r.extract(async () => {}, signal, size + 201)).rejects.toThrow("length");
    await r.extract(
      async () => {
        expect(() => r.createReadable({ size, offset: 201 })).toThrow("range");
        expect(() => r.createReadable({ size: size - 1 })).toThrow("range");
      },
      signal,
      size,
    );
    expect(read).not.toHaveBeenCalled();
    const controller = new AbortController();
    await r
      .extract(
        async () => {
          const stream = r.createReadable({ size, offset: 10 }).getReader();
          expect((await stream.read()).value?.length).toBe(65536);
          controller.abort();
          await stream.cancel();
        },
        controller.signal,
        size,
      )
      .catch((e) => expect(e.name).toBe("AbortError"));
    expect(read).toHaveBeenCalledOnce();
    expect(read.mock.calls[0]?.[1]).toBe(block);
    await r.extract(async () => {
      await expect(r.readUint8Array(0, block + 1)).rejects.toThrow("complex");
    });
  });
});
