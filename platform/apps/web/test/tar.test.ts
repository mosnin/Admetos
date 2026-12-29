import { describe, expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import { tarIndex } from "../src/pages/files/tar-index";
import { readTarData } from "../src/pages/files/tar-data";
import { tarListing } from "../src/pages/files/browse-archive";
import { maxArchiveMemory, maxTar, streamType } from "../src/pages/files/archive-path";
import { archiveDirectory, top } from "../src/pages/files/archive-directory";
import { planUnpack, unpack } from "../src/pages/files/unpack";
import { family, previewAdvisory } from "../src/pages/files/support";
import type { DriveUsageView } from "../src/client/types";
function item(path: string, text = "", type = "0", prefix = "") {
  const body = Buffer.from(text),
    head = Buffer.alloc(512);
  Buffer.from(path).copy(head, 0, 0, 100);
  head.write(body.length.toString(8).padStart(11, "0"), 124);
  head.fill(32, 148, 156);
  head.write(type, 156);
  head.write("ustar\0" + "00", 257);
  head.write(prefix, 345);
  const sum = head.reduce((n, v) => n + v, 0);
  head.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([head, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}
const tar = (...items: Uint8Array[]) => Buffer.concat([...items, Buffer.alloc(1024)]);
function record(field: string) {
  const base = " " + field + "\n";
  let n = 1;
  while (Buffer.byteLength(n + base) !== n) n = Buffer.byteLength(n + base);
  return n + base;
}
const read = (data: Uint8Array, name = "data.tar", remaining = maxArchiveMemory) =>
  readTarData({ name, bytes: new Uint8Array(data).buffer, remaining });

describe("bounded local TAR and gzip readers", () => {
  it("opens USTAR, PAX and GNU long names and copies just the chosen bytes", async () => {
    const long = "Trip/" + "局".repeat(48) + ".txt";
    const data = tar(
      item("./", "", "5"),
      item("Empty/", "", "5"),
      item("Today.txt", "one", "0", "Trip"),
      item("Pax", record("mtime=1.3") + record("path=" + long), "x"),
      item(long, "二"),
      item("././@LongLink", "Trip/More/info.txt\0", "L"),
      item("ignored", "three"),
    );
    const listing = tarListing(await read(gzipSync(data), "Map.tar.gz"), "TAR.GZ");
    expect([...listing.entries.keys()]).toEqual(["Empty/", "Trip/Today.txt", long, "Trip/More/info.txt"]);
    expect(archiveDirectory(listing, { ...top, query: "today" }, 0).map((e) => e.path)).toEqual(["Trip/Today.txt"]);
    const bytes = await listing.read(long);
    expect(bytes.buffer.byteLength).toBe(3);
    expect(new TextDecoder().decode(bytes)).toBe("二");
    bytes[0] = 0;
    expect(new TextDecoder().decode(await listing.read(long))).toBe("二");
    await expect(listing.read(long, 2)).rejects.toThrow();
    const plan = planUnpack(listing, "Map.tar.gz", new Set(["Empty/", long]));
    expect(plan).toMatchObject({ folder: "Map", files: [long], bytes: 3, empty: ["Empty"] });
    const saved = await unpack(listing, plan, () => {});
    expect(saved.map((e) => e.path)).toEqual([
      ["Map", "Empty"],
      ["Map", "Trip"],
    ]);
    expect(await saved[1]?.file?.text()).toBe("二");
    const stop = new AbortController();
    stop.abort();
    await expect(listing.read(long, undefined, stop.signal)).rejects.toThrow();
    await listing.close();
    await expect(listing.read(long)).rejects.toThrow();
  });
  it("displays duplicates, links and special files but never reads or extracts them", async () => {
    const data = tar(item("a", "first"), item("a", "second"), item("b", "", "1"), item("c", "", "2"), item("d", "", "6"), item("e", "ok"));
    const listing = tarListing(await read(data), "TAR");
    const rows = archiveDirectory(listing, top, 0);
    expect(rows.map((x) => x.issue)).toEqual(["Duplicate path", "Hard link", "Symbolic link", "Special file", undefined]);
    for (const f of ["a", "b", "c", "d"]) {
      await expect(listing.read(f)).rejects.toThrow();
      expect(() => planUnpack(listing, "Data.tar", new Set([f]))).toThrow();
    }
    expect((await listing.read("e")).length).toBe(2);
    expect(() => planUnpack(listing, "Data.tar")).toThrow();
  });
  it("rejects invalid checksums, missing blocks, appended bytes and truncated payloads", () => {
    const sample = tar(item("report.txt", "hello"));
    const bad = Buffer.from(sample);
    bad[5] = 1;
    expect(() => tarIndex(bad)).toThrow("checksum");
    for (const broken of [sample.subarray(0, -1), sample.subarray(0, -512), sample.subarray(0, 512), Buffer.concat([sample, sample])])
      expect(() => tarIndex(broken)).toThrow();
  });
  it("checks the final path and byte lengths of extended records, rejecting ambiguity", () => {
    for (const name of ["..", "../ok", "/abs", "a/../x", "a//b", "a\\b", "O:backup", "a/\u202eexe", "ok/ file", "a/".repeat(31) + "b"]) {
      for (const data of [
        tar(item(name)),
        tar(item("meta", record("path=" + name), "x"), item("ok")),
        tar(item("name", name + "\0", "L"), item("ok")),
      ])
        expect(() => tarIndex(data)).toThrow();
    }
    for (const field of ["1 x\n", "0 key=val\n", record("size=123"), record("GNU.sparse.size=30"), record("path=a") + record("path=b")]) {
      expect(() => tarIndex(tar(item("meta", field, "x"), item("ok")))).toThrow();
    }
    expect(() => tarIndex(tar(item("meta", record("path=one"), "x")))).toThrow();
    expect(() => tarIndex(tar(item("sparse", "", "S")))).toThrow();
  });
  it("limits metadata and entry counts before rendering or expansion", async () => {
    const many = Buffer.alloc(10001 * 512 + 1024);
    many.fill(item("x"), 0, 10001 * 512);
    expect(() => tarIndex(many)).toThrow("10,000");
    expect(() => tarIndex(tar(item("meta", "x".repeat(65537), "x")))).toThrow();
    await expect(read(tar(item("a")), "sample.tar", 128)).rejects.toThrow("memory");
    await expect(read(gzipSync("hello"), "sample.txt.gz", 4)).rejects.toThrow("memory");
  });
  it("validates gzip size and checksum and names its member after the Files item", async () => {
    const blob = gzipSync("Notes");
    const data = await read(blob, "Notes.md.GZ");
    expect(data.items).toEqual([{ filename: "Notes.md", directory: false, size: 5, offset: 0 }]);
    expect(new TextDecoder().decode(data.bytes)).toBe("Notes");
    const bad = Buffer.from(blob);
    bad[bad.length - 8] = bad[bad.length - 8]! ^ 1;
    await expect(read(bad, "a.gz")).rejects.toThrow("damaged");
    bad.writeUInt32LE(maxTar + 1, bad.length - 4);
    await expect(read(bad, "a.gz")).rejects.toThrow("memory");
    const short = Buffer.from(blob);
    short.writeUInt32LE(1, short.length - 4);
    await expect(read(short, "a.gz")).rejects.toThrow("damaged");
    await expect(read(Buffer.concat([blob, blob]), "a.gz")).rejects.toThrow();
    await expect(read(blob, "a.tar.gz")).rejects.toThrow();
  });
  it("tells the user about limits before uploading large archives", () => {
    for (const [name, size] of [
      ["A.tar", 64],
      ["A.TAR.GZ", 32],
      ["A.tgz", 32],
      ["A.md.GZ", 32],
    ] as const) {
      expect(streamType(name)).toBeTruthy();
      expect(family({ kind: "other", name })).toBe("tar");
      expect(previewAdvisory({ name, size: size * 1024 * 1024 + 1, type: "" }, {} as DriveUsageView)).toContain(size + " MiB");
    }
  });
});
