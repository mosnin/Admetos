import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import records from "./packed-samples.json";
import { unpackData } from "../src/pages/files/packed-data";
import { tarListing } from "../src/pages/files/browse-archive";
import { maxArchiveMemory, packedLimit, streamLimit, streamType } from "../src/pages/files/archive-path";
import { planUnpack } from "../src/pages/files/unpack";
import { family, previewAdvisory } from "../src/pages/files/support";
import { filesCalculation } from "../worker/files-calculation";
import type { DriveUsageView } from "../src/client/types";

const binary = readFileSync(new URL("../src/pages/files/packed.wasm", import.meta.url));
const wasm = new WebAssembly.Module(Uint8Array.from(binary));
type Example = keyof typeof records;
const data = (name: Example) => Uint8Array.from(atob(records[name]), (c) => c.charCodeAt(0));
const open = (name: Example, remaining = maxArchiveMemory, bytes = data(name)) => {
  const decoded = unpackData(wasm, { name, remaining, bytes: bytes.buffer });
  return tarListing(decoded, streamType(name)!, undefined);
};
const payload = "Field report\n\nTuesday\nThe sun came up before six.\n";
const text = new TextDecoder();
describe("local compressed archive reader", () => {
  it("uses the reproducible decoder with only stubbed imports and a finite memory ceiling", () => {
    expect(createHash("sha256").update(binary).digest("hex")).toBe("f06b751b29c49126707eccd4d5f3583b06c4fdeef4809c61fc4c11a8b7cb73ac");
    const names = WebAssembly.Module.imports(wasm);
    expect(names.every((n) => n.kind === "function" && n.module === "wasi_snapshot_preview1")).toBe(true);
    expect(names.map((i) => i.name).sort()).toEqual([
      "environ_get",
      "environ_sizes_get",
      "fd_close",
      "fd_prestat_dir_name",
      "fd_prestat_get",
      "fd_seek",
      "fd_write",
      "proc_exit",
    ]);
    const m = new WebAssembly.Instance(wasm, { wasi_snapshot_preview1: Object.fromEntries(names.map((n) => [n.name, () => 8])) });
    const memory = m.exports.memory as WebAssembly.Memory;
    expect(() => memory.grow(2048)).toThrow();
  });
  it("keeps memory-only worker execution narrowly scoped and never forwards login information", async () => {
    const response = await filesCalculation(
      new Request("https://app.admetos.org/api/drive/calculation/packed.worker-9kJPfg5.js", { headers: { cookie: "test" } }),
      {
        async fetch(request) {
          expect([...request.headers]).toEqual([]);
          expect(new URL(request.url).pathname).toBe("/assets/packed.worker-9kJPfg5.js");
          return new Response("const safe=1", { headers: { "Content-Type": "text/javascript" } });
        },
      },
    );
    const policy = response.headers.get("content-security-policy")!;
    expect(policy).toContain("script-src 'wasm-unsafe-eval'");
    expect(policy).toContain("connect-src 'none'");
    expect(policy).not.toContain("'unsafe-eval'");
  });
  it.each([
    ["Guide.7z", "Research/Report.txt"],
    ["Research.rar", "Notes/Report.txt"],
    ["Research5.rar", "Report.txt"],
    ["Field.tbz2", "Notes/Report.txt"],
    ["Field.txz", "Notes/Report.txt"],
    ["Report.txt.bz2", "Report.txt"],
    ["Report.txt.xz", "Report.txt"],
  ] as const)("reads the expected bytes in %s and plans an ordinary private folder", async (name, file) => {
    const view = open(name);
    expect(text.decode(await view.read(file))).toBe(payload);
    const plan = planUnpack(view, name);
    expect(plan.files).toContain(file);
    expect(plan.folder).toBe(name.replace(/\.\w+$/, ""));
    const bounded = new AbortController();
    bounded.abort();
    await expect(view.read(file, 500, bounded.signal)).rejects.toThrow();
    await expect(view.read(file, 2)).rejects.toThrow();
    await view.close();
    await expect(view.read(file)).rejects.toThrow();
  });
  it("preserves UTF-8 names, empty members and oversized blocks without sharing their backing storage", async () => {
    const view = open("Guide.7z");
    const row = await view.read("Map/日本語.md");
    expect(text.decode(row)).toBe("# Notes\n\nFerry at nine.");
    row.fill(0);
    expect(text.decode(await view.read("Map/日本語.md"))).toContain("Notes");
    expect((await view.read("Empty.txt")).length).toBe(0);
    const records = open("Records.7z", 450000);
    expect(text.decode(await records.read("Monthly.txt"))).toBe(payload.repeat(9000));
    expect(() => open("Records.7z", 449999)).toThrow("64 MiB");
  });
  it("rejects a protected entry, an invalid path and a duplicate name without publishing bytes", () => {
    expect(() => open("Protected.rar")).toThrow("Protected");
    expect(() => open("Invalid.rar")).toThrow("unsafe");
    expect(() => open("Duplicate.rar")).toThrow();
  });
  it("requires a matching signature and rejects truncated data and trailing stream garbage", () => {
    expect(() => open("Guide.7z", maxArchiveMemory, data("Report.txt.xz"))).toThrow();
    for (const key of ["Report.txt.xz", "Report.txt.bz2", "Guide.7z", "Records.7z", "Field.txz"] as const) {
      const source = data(key);
      expect(() => open(key, maxArchiveMemory, source.slice(0, Math.floor(source.length / 2)))).toThrow();
      if (key.endsWith(".7z")) continue;
      const extra = Uint8Array.from([...source, 1, 2, 3, 4]);
      expect(() => open(key, maxArchiveMemory, extra)).toThrow();
    }
  });
  it("warns before a large upload while preserving the original-file path", () => {
    const usage = {} as DriveUsageView;
    for (const suffix of ["tar.bz2", "tar.xz", "tBz2", "tbz", "TXZ", "xz", "bz2", "7Z", "rar"]) {
      const name = "Map." + suffix;
      expect(streamLimit(name)).toBe(packedLimit);
      expect(family({ name, kind: "other" })).toBe("packed");
      expect(previewAdvisory({ name, type: "", size: packedLimit }, usage)).toContain("64 MiB");
      expect(previewAdvisory({ name, type: "", size: packedLimit + 1 }, usage)).toContain("24 MiB");
    }
    expect(() => open("Records.7z", maxArchiveMemory, new Uint8Array(packedLimit + 1))).toThrow("24 MiB");
  });
});
