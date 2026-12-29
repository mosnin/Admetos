import { it, expect, vi, describe } from "vitest";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { SavedParts } from "../src/pages/files/saved-parts";
import { partBytes } from "../src/pages/files/storage-digest";
import { downloadFolder, ProgressProblem } from "../src/lib/transfer-folder";
import { checkSources } from "../src/lib/file-drop";
import { pathIssue } from "../src/pages/files/import-reader";
import { excluded } from "../src/pages/files/sync/plan";

const sha = (b: Uint8Array<ArrayBuffer>) => crypto.subtle.digest("SHA-256", b);
const digest = async (b: Uint8Array<ArrayBuffer>) => bytesToHex(new Uint8Array(await sha(b)));
const bytes = new TextEncoder().encode("last part");
async function fixture(n = 2) {
  const progressKey = "ae".repeat(32);
  const progressId = (await digest(new TextEncoder().encode(progressKey))).slice(0, 16);
  const contents = await digest(bytes);
  const parts = [...Array(n - 1).fill("9f".repeat(32)), contents] as string[];
  const receipt = {
    progressId,
    progressKey,
    bytes: (n - 1) * partBytes + bytes.length,
    partBytes,
    version: "one",
    current: true,
    number: 1,
    storage: await digest(new Uint8Array(hexToBytes(parts.join("")))),
    parts,
  };
  const name = downloadFolder(progressId);
  const leaf = "part-" + String(n).padStart(4, "0") + ".admetos-part";
  let file: File | undefined;
  const chunks: BlobPart[] = [];
  const writer = {
    write: vi.fn(async (b: BlobPart) => {
      chunks.push(b);
    }),
    abort: vi.fn(async () => {
      chunks.length = 0;
    }),
    close: vi.fn(async () => {
      file = new File(chunks, leaf, { lastModified: 4 });
    }),
  };
  const child = {
    createWritable: vi.fn(async () => writer),
    getFile: vi.fn(async () => file),
  };
  const dir = {
    name,
    resolve: vi.fn(async (): Promise<string[] | null> => null),
    getFileHandle: vi.fn(async (s: string, options?: { create: true }) => {
      expect(s).toBe(leaf);
      if (!file && !options?.create) throw new DOMException("missing", "NotFoundError");
      file ??= new File([], leaf, { lastModified: 3 });
      return child;
    }),
  };
  const parent = {
    name: "Chosen",
    getDirectoryHandle: vi.fn(async (s: string) => {
      expect(s).toBe(name);
      return dir;
    }),
  };
  const control = new AbortController();
  const open = (value = receipt) =>
    SavedParts.open(value, parent as unknown as FileSystemDirectoryHandle, {} as FileSystemFileHandle, control.signal);
  const keep = async (s: SavedParts, b = bytes) => s.keep(n - 1, b.buffer, await sha(b), control.signal);
  const read = (s: SavedParts) => s.read(n - 1, bytes.byteLength, control.signal);
  const replace = (b: BlobPart) => (file = new File([b], leaf, { lastModified: 5 }));
  return { dir, writer, child, parent, receipt, open, read, keep, control, replace, leaf, name, current: () => file! };
}
describe("Device progress for large downloads", () => {
  it.each([2, 640])("round trips the final encrypted part of %i without needing a browser cache", async (n) => {
    const f = await fixture(n);
    const opened = await f.open();
    await expect(f.read(opened)).resolves.toBeUndefined();
    expect(await f.keep(opened)).toBe(true);
    expect(f.current().size).toBe(bytes.byteLength + 28);
    expect(f.writer.close).toHaveBeenCalledOnce();
    const resumed = await f.open();
    expect(new Uint8Array((await f.read(resumed))!)).toEqual(bytes);
    const packet = new Uint8Array(await f.current().arrayBuffer());
    packet[2] = packet[2]! ^ 64;
    f.replace(packet);
    await expect(f.read(resumed)).resolves.toBeNull();
    expect(await f.keep(resumed)).toBe(false);
    expect(f.writer.close).toHaveBeenCalledOnce();
    expect(new Uint8Array(await f.current().arrayBuffer())).toEqual(packet);
  });
  it("rejects a mismatched index, length, key or identifier before any directory read or write", async () => {
    const f = await fixture();
    for (const invalid of [
      { parts: f.receipt.parts.slice(0, 1) },
      { parts: [...f.receipt.parts].reverse() },
      { progressKey: "11".repeat(32) },
      { storage: "44".repeat(32) },
      { progressId: "../test" },
      { bytes: 0 },
      { bytes: 5 * 1024 ** 3 + 1 },
    ]) {
      await expect(f.open({ ...f.receipt, ...invalid })).rejects.toThrow(ProgressProblem);
    }
    expect(f.parent.getDirectoryHandle).not.toHaveBeenCalled();
  });
  it("never writes to an unrelated folder or puts the finished copy among temporary parts", async () => {
    const f = await fixture();
    f.parent.name = downloadFolder("ab".repeat(8));
    await expect(f.open()).rejects.toThrow(/different download/);
    expect(f.parent.getDirectoryHandle).not.toHaveBeenCalled();
    f.parent.name = "Device";
    f.dir.resolve.mockResolvedValue(["keep.bin"]);
    await expect(f.open()).rejects.toThrow(/outside/);
    expect(f.dir.getFileHandle).not.toHaveBeenCalled();
  });
  it("requires a matching upload digest and aborts a write on cancellation or concurrent changes", async () => {
    const a = await fixture();
    const data = await a.open();
    await expect(a.keep(data, new Uint8Array([0]))).rejects.toThrow(/match/);
    expect(a.dir.getFileHandle).not.toHaveBeenCalled();
    a.writer.write.mockImplementationOnce(async () => {
      a.control.abort();
    });
    await expect(a.keep(data)).rejects.toMatchObject({ name: "AbortError" });
    expect(a.writer.abort).toHaveBeenCalledOnce();
    expect(a.writer.close).not.toHaveBeenCalled();
    const b = await fixture();
    b.writer.write.mockImplementationOnce(async () => {
      b.replace("my file");
    });
    expect(await b.keep(await b.open())).toBe(false);
    expect(await b.current().text()).toBe("my file");
    expect(b.writer.abort).toHaveBeenCalledOnce();
    expect(b.writer.close).not.toHaveBeenCalled();
  });
  it("keeps partial files out of device sync, folder uploads and imports", async () => {
    const f = await fixture();
    for (const part of [f.name, f.leaf]) {
      expect(excluded(part, [])).toBe(true);
      expect(pathIssue("files/" + part)).toMatch(/download progress/);
      expect(() => checkSources([{ file: new File([], part), path: ["files"] }])).toThrow(/download progress/);
    }
    expect(() => checkSources([{ file: new File([], "other.part"), path: ["library"] }])).not.toThrow();
  });
});
