import { describe, it, expect } from "vitest";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js/index-native.js";
import { archiveDirectory, top } from "../src/pages/files/archive-directory";
import { openArchive, entryIssue, safePath } from "../src/pages/files/archive";
import { planUnpack, unpack } from "../src/pages/files/unpack";

async function pack(files: Record<string, string | Uint8Array>) {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { level: 0, useWebWorkers: false });
  for (const [path, value] of Object.entries(files)) {
    const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
    if (path.endsWith("/")) await writer.add(path, undefined, { directory: true });
    else await writer.add(path, new Uint8ArrayReader(bytes));
  }
  return (await writer.close()).slice();
}
describe("ZIP directory and safe subsets", () => {
  it("searches virtual folders, matches normalized Unicode, sorts naturally and plans only the chosen paths", async () => {
    const data = await pack({
      "Field/File 10.txt": "ten",
      "Field/File 2.txt": "two",
      "Extra/Café.txt": "caf",
      "Field/Empty/": "",
      "Other.txt": "longer",
    });
    const a = await openArchive(data.buffer);
    try {
      expect(archiveDirectory(a, top, 0).map((e) => e.path)).toEqual(["Extra/", "Field/", "Other.txt"]);
      expect(archiveDirectory(a, { ...top, query: "fILe" }, 0).map((e) => e.path)).toEqual(["Field/File 2.txt", "Field/File 10.txt"]);
      expect(archiveDirectory(a, { ...top, query: "CAFE\u0301" }, 0)[0]?.path).toBe("Extra/Café.txt");
      expect(archiveDirectory(a, { ...top, at: "Field/", sort: "reverse" }, 0).map((e) => e.name)).toEqual([
        "Empty",
        "File 10.txt",
        "File 2.txt",
      ]);
      const plan = planUnpack(a, "Folder.zip", new Set(["Field/", "Field/File 2.txt", "Extra/Café.txt"]));
      expect(plan).toEqual({
        folder: "Folder",
        files: ["Field/File 10.txt", "Field/File 2.txt", "Extra/Café.txt"],
        bytes: 9,
        empty: ["Field/Empty"],
      });
      const selected = await unpack(a, plan, () => {});
      expect(selected.map((e) => [...e.path, e.file?.name])).toContainEqual(["Folder", "Extra", "Café.txt"]);
      expect(() => planUnpack(a, "Folder.zip", new Set(["Field"]))).toThrow();
    } finally {
      await a.close();
    }
  });
  it("blocks duplicate payloads without hiding unrelated entries or changing strict structured readers", async () => {
    const raw = await pack({ "one.txt": "uno", "two.txt": "dos", "safe.txt": "yes" });
    const bad = Buffer.from(raw).toString("latin1").replaceAll("two.txt", "one.txt");
    const bytes = Uint8Array.from(Buffer.from(bad, "latin1"));
    await expect(openArchive(bytes.buffer)).rejects.toThrow("Duplicate");
    const a = await openArchive(bytes.buffer, undefined, { browse: true });
    try {
      expect(a.duplicates).toEqual(new Set(["one.txt"]));
      expect(archiveDirectory(a, top, 0)[0]?.issue).toBe("Duplicate path");
      await expect(a.read("one.txt")).rejects.toThrow();
      expect(() => planUnpack(a, "Example.zip")).toThrow("Multiple entries");
      const plan = planUnpack(a, "Example.zip", new Set(["safe.txt"]));
      expect(plan.files).toEqual(["safe.txt"]);
      expect(new TextDecoder().decode(await a.read("safe.txt"))).toBe("yes");
    } finally {
      await a.close();
    }
  });
  it("does not automatically expand inner archives or expose unsupported formats", async () => {
    const inner = await pack({ "hello.txt": "hello" });
    const bytes = await pack({ "Archive.zip": inner, "Outer/Photo.png": "picture", "Outer/Unknown.dmg": "other" });
    const a = await openArchive(bytes.buffer);
    try {
      expect(archiveDirectory(a, top, 1).find((r) => r.nested)?.canPreview).toBe(true);
      expect(archiveDirectory(a, top, 2).find((r) => r.nested)?.canPreview).toBe(false);
      expect(archiveDirectory(a, { ...top, query: "hello" }, 0)).toEqual([]);
      expect(archiveDirectory(a, { ...top, at: "Outer/" }, 0).map((e) => e.canPreview)).toEqual([true, false]);
      const item = a.entries.get("Archive.zip")!;
      expect(entryIssue("Archive.zip", { ...item, compressionMethod: 88 })).toBe("Unsupported compression");
      expect(entryIssue("Archive.zip", { ...item, symlink: true })).toBe("Symbolic link");
      expect(entryIssue("Archive.zip", { ...item, encrypted: true })).toBe("Encrypted");
      expect(safePath("img\u202eexe.png")).toBe(false);
    } finally {
      await a.close();
    }
  });
});
