import { describe, expect, it, vi } from "vitest";
import { httpClient } from "../src/client/http";
import { ClientError, type AdmetosClient, type ReadOptions } from "../src/client/port";
import { CheckedDownload, CopyProblem, type CopyProgress } from "../src/pages/files/checked-download";
import { partBytes } from "../src/pages/files/storage-digest";

const actor = { person: "person", workspace: "team" };
const target = { name: "Audio.wav", id: "file", versionId: "initial" };
const hash = async (b: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest("SHA-256", b));
const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

async function fixture(size = 73, name = "Recording.wav") {
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i += 67) data[i] = (i % 127) + 1;
  const root = await hash(data);
  const parts = new Uint8Array(Math.ceil(size / partBytes) * 32);
  for (let offset = 0; offset < size; offset += partBytes)
    parts.set(await hash(data.slice(offset, offset + partBytes)), (offset / partBytes) * 32);
  const receipt = {
    version: target.versionId,
    number: 3,
    current: false,
    partBytes,
    bytes: size,
    storage: hex(size > partBytes ? await hash(parts) : root),
  };
  let disk = new File([], name, { lastModified: 9 });
  const written: ArrayBuffer[] = [];
  const replace = (content: string, stamp = 10) => (disk = new File([content], name, { lastModified: stamp }));
  const writer = {
    write: vi.fn(async (b: ArrayBuffer) => {
      written.push(b);
    }),
    close: vi.fn(async () => {
      disk = new File(written, name, { lastModified: 12 });
    }),
    abort: vi.fn(async () => {
      written.length = 0;
    }),
  };
  const picker = { name, createWritable: vi.fn(async () => writer), getFile: vi.fn(async () => disk) };
  const read = vi.fn(async (id: string, o: ReadOptions) => {
    expect(id).toEqual(target.id);
    expect(o).toMatchObject({ actor, version: receipt.version, download: true, offline: true, range: { total: size } });
    expect(o.limit).toEqual(o.range?.length);
    return data.slice(o.range!.offset, o.range!.offset + o.limit).buffer;
  });
  const verify = vi.fn(async () => receipt);
  const client = { driveRead: read, files: verify } as unknown as Pick<AdmetosClient, "driveRead" | "files">;
  const reports = vi.fn<(x: CopyProgress) => void>();
  const task = new CheckedDownload(reports);
  const save = () => task.save(client, actor, target, receipt, picker as unknown as FileSystemFileHandle);
  return { data, source: hex(root), read, writer, picker, replace, receipt, verify, task, save, reports };
}
describe("Resumable, checked downloads", () => {
  it.each([0, 3, partBytes, partBytes + 1, 2 * partBytes])(
    "verifies the staged copy and reads back %i bytes",
    async (size) => {
      const f = await fixture(size);
      await expect(f.save()).resolves.toEqual({ receipt: f.receipt, source: f.source });
      expect(f.picker.createWritable).toHaveBeenCalledWith({ mode: "exclusive" });
      expect(f.writer.close).toHaveBeenCalledTimes(1);
      expect(f.writer.abort).not.toHaveBeenCalled();
      expect(f.read).toHaveBeenCalledTimes(Math.ceil(size / partBytes));
      expect(f.verify).toHaveBeenCalledTimes(3);
      expect(f.verify).toHaveBeenCalledWith({ op: "verifyBytes", actor, id: target.id, version: "initial" }, expect.any(AbortSignal));
      expect(f.reports).toHaveBeenLastCalledWith({ phase: "checking", bytes: size });
      await expect(f.save()).rejects.toThrow();
    },
    15000,
  );
  it("pauses on a failed range, reauthorizes and only repeats the uncommitted part", async () => {
    const f = await fixture(partBytes + 47);
    const first = f.read.getMockImplementation()!;
    f.read.mockImplementationOnce(first).mockRejectedValueOnce(new TypeError("network lost"));
    const interrupted = new Promise<void>((resolve) => {
      f.reports.mockImplementation((p) => {
        if (p.phase === "interrupted") resolve();
      });
    });
    const result = f.save();
    await interrupted;
    expect(f.writer.close).not.toHaveBeenCalled();
    expect(f.reports).toHaveBeenLastCalledWith({ phase: "interrupted", bytes: partBytes });
    f.task.resume();
    await expect(result).resolves.toHaveProperty("source", f.source);
    expect(f.verify).toHaveBeenCalledTimes(4);
    expect(f.read.mock.calls.map(([, input]) => input.range!.offset)).toEqual([0, partBytes, partBytes]);
    expect(f.writer.write).toHaveBeenCalledTimes(2);
  });
  it("a paused or canceled download never publishes the partial copy", async () => {
    const f = await fixture();
    f.read.mockRejectedValueOnce(new ClientError("unavailable", undefined, 503));
    f.reports.mockImplementation((s) => {
      if (s.phase === "interrupted") f.task.cancel();
    });
    await expect(f.save()).rejects.toMatchObject({ name: "AbortError" });
    expect(f.writer.abort).toHaveBeenCalledTimes(1);
    expect(f.writer.close).not.toHaveBeenCalled();
  });
  it.each(["skip.exe", "Budget.pdf", "COM1.wav", "a\u202E.wav", ".hidden.wav", "bad/.wav", "file.wav "])(
    "refuses unsafe or mismatched names %s",
    async (name) => {
      const f = await fixture(31, name);
      await expect(f.save()).rejects.toThrow(CopyProblem);
      expect(f.picker.createWritable).not.toHaveBeenCalled();
      expect(f.read).not.toHaveBeenCalled();
    },
  );
  it("checks the original target on either side of staging", async () => {
    const old = await fixture();
    old.replace("existing");
    await expect(old.save()).rejects.toThrow(/existing/);
    expect(old.picker.createWritable).not.toHaveBeenCalled();
    const f = await fixture();
    f.writer.write.mockImplementation(async () => {
      f.replace("");
    });
    await expect(f.save()).rejects.toThrow(/existing/);
    expect(f.writer.abort).toHaveBeenCalledOnce();
    expect(f.writer.close).not.toHaveBeenCalled();
  });
  it.each(["corrupt", "short", "extra", "denied", "revoked", "revision", "disk", "quick pause"])(
    "rejects %s before writing a committed file",
    async (mode) => {
      const f = await fixture();
      if (mode === "corrupt") f.data[0] = f.data[0]! ^ 42;
      if (mode === "short") f.read.mockResolvedValue(new ArrayBuffer(f.receipt.bytes - 1));
      if (mode === "extra") f.read.mockResolvedValue(new ArrayBuffer(f.receipt.bytes + 1));
      if (mode === "denied") f.read.mockRejectedValue(new ClientError("forbidden"));
      if (mode === "revoked") f.verify.mockResolvedValueOnce(f.receipt).mockRejectedValueOnce(new ClientError("not_found"));
      if (mode === "revision") f.verify.mockResolvedValueOnce(f.receipt).mockResolvedValueOnce({ ...f.receipt, version: "new" });
      if (mode === "disk") f.writer.write.mockRejectedValueOnce(new Error("full"));
      if (mode === "quick pause")
        f.verify
          .mockResolvedValueOnce(f.receipt)
          .mockImplementationOnce(async () => {
            f.task.pause();
            f.task.resume();
            return f.receipt;
          })
          .mockRejectedValueOnce(new ClientError("forbidden"));
      await expect(f.save()).rejects.toThrow(CopyProblem);
      expect(f.writer.abort).toHaveBeenCalledOnce();
      expect(f.writer.close).not.toHaveBeenCalled();
    },
  );
  it("distinguishes a changed file on disk after a successful write", async () => {
    const f = await fixture();
    f.writer.close.mockImplementationOnce(async () => {
      f.replace("0".repeat(f.receipt.bytes));
    });
    await expect(f.save()).rejects.toThrow(/device has changed/);
    expect(f.writer.abort).not.toHaveBeenCalled();
  });
  it("sends both identities and a private, versioned range only to the account endpoint", async () => {
    const fetcher = vi.fn(
      async (_url: string, _opts: RequestInit) =>
        new Response(new Uint8Array(2), { status: 206, headers: { "content-range": "bytes 5-6/10" } }),
    );
    const client = httpClient(fetcher as unknown as typeof fetch);
    const opts: ReadOptions = { version: "v1", offline: true, download: true, actor, range: { offset: 5, length: 2, total: 10 }, limit: 2 };
    await client.driveRead(target.id, opts);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toContain("/api/drive/files/file/content?v=v1");
    expect(url).toContain("offline=1");
    expect(url).toContain("download=1");
    expect(url).not.toContain(actor.person);
    expect(init).toMatchObject({
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: { "x-files-person": "person", "x-files-workspace": "team", Range: "bytes=5-6" },
    });
    for (const extra of [
      { folderToken: "x" },
      { range: undefined },
      { version: undefined },
      { offline: false },
      { download: false },
      { actor: { person: "", workspace: "team" } },
    ])
      await expect(client.driveRead(target.id, { ...opts, ...extra })).rejects.toMatchObject({ code: "invalid" });
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("pins an online preview to the same session without granting a download or mixing in a public link", async () => {
    const fetcher = vi.fn(
      async (_url: string, _opts: RequestInit) =>
        new Response(new Uint8Array(2), { status: 206, headers: { "content-range": "bytes 5-6/10" } }),
    );
    const client = httpClient(fetcher as unknown as typeof fetch);
    const opts: ReadOptions = { version: "v1", previewActor: actor, range: { offset: 5, length: 2, total: 10 }, limit: 2 };
    await client.driveRead(target.id, opts);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("/api/drive/files/file/content?v=v1");
    expect(init).toMatchObject({
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: { "x-files-person": "person", "x-files-workspace": "team", Range: "bytes=5-6" },
    });
    for (const extra of [
      { folderToken: "x" },
      { range: undefined },
      { version: undefined },
      { offline: true },
      { download: true },
      { offline: true, download: true, actor },
      { previewActor: { workspace: "", person: "person" } },
    ])
      await expect(client.driveRead(target.id, { ...opts, ...extra })).rejects.toMatchObject({ code: "invalid" });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
