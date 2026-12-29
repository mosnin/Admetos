import { describe, expect, it } from "vitest";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js/index-native.js";
import { readIwork } from "../src/pages/files/iwork";
import { format, MiB } from "../src/pages/files/formats";
import { family, previewAdvisory } from "../src/pages/files/support";

const marker = { "Index/Document.iwa": "local" };
const preview = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc2, 0, 8, 8, 0, 48, 0, 80, 3);
const pdf = "%PDF-1.4\n";
const saved = { "preview.jpg": preview };
async function pack(files: Record<string, string | Uint8Array>, offset = 0) {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level: 6, offset, zip64: offset > 0 });
  for (const [name, body] of Object.entries(files)) {
    await writer.add(name, new Uint8ArrayReader(typeof body === "string" ? new TextEncoder().encode(body) : body));
  }
  return (await writer.close()).slice().buffer;
}
const read = async (files: Record<string, string | Uint8Array>) => readIwork(await pack(files), new AbortController().signal);
describe("Saved Apple previews", () => {
  it.each([
    ["KEY", "slides"],
    ["numbers", "sheet"],
    ["pages", "document"],
  ])("treats %s as a package before ZIP", (ext, kind) => {
    const item = { name: "New." + ext, kind: "other" as const, mediaType: "application/zip" };
    expect(format(item)).toMatchObject({ kind, reader: "iwork" });
    expect(family(item)).toBe("iwork");
    expect(previewAdvisory({ name: item.name, size: 50 * MiB, type: "" }, { bytes: 1, quota: 1024 ** 3 })).toMatch(/if included/);
  });
  it("uses the saved PDF before the thumbnail and returns just that entry", async () => {
    const result = await read({ "index.apxl": "ignored", "QuickLook/Preview.pdf": pdf, ...saved, "Data/private.html": "private" });
    expect(result?.type).toBe("application/pdf");
    expect(new TextDecoder().decode(result?.bytes)).toBe(pdf);
  });
  it("allows a bounded progressive JPEG and saved PNG with their own media types", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000080000000300806000000ca7ecc3400", "hex");
    expect(await read({ ...marker, ...saved })).toEqual({ path: "preview.jpg", type: "image/jpeg", bytes: preview.buffer });
    expect(await read({ "index.xml.gz": "a", "QuickLook/Thumbnail.png": png })).toMatchObject({ type: "image/png" });
  });
  it("does not promote arbitrary entries or protected documents", async () => {
    for (const data of [
      saved,
      { ...marker, "Data/preview.jpg": preview },
      { ...marker, ...saved, ".iwph": "private" },
      { ...marker, ...saved, "file.iwph": "private" },
      { "Index/Document.iwa": "", ...saved },
    ]) {
      expect(await read(data)).toBeNull();
    }
  });
  it("rejects mislabeled, truncated, malformed and extreme content before drawing", async () => {
    const tooBig = preview.slice();
    tooBig.set([0x21, 0, 0x21, 0], 13);
    const huge = Buffer.from("89504e470d0a1a0a0000000d494844527fffffff000000300806000000ca7ecc3400", "hex");
    expect(await read({ ...marker, "preview.png": huge })).toBeNull();
    expect(await read({ ...marker, "QuickLook/Preview.pdf": "<svg/>", ...saved })).toBeNull();
    for (const bad of [
      "<script>",
      preview.slice(0, -1),
      preview.slice(1),
      tooBig,
      Uint8Array.of(255, 216, 255, 224, 0, 0, ...preview),
      new Uint8Array(8 * MiB + 1),
    ]) {
      expect(await read({ ...marker, "preview.jpg": bad })).toBeNull();
    }
  });
  it("seeks past private media and stops when authorization changes", async () => {
    const offset = 4 * 1024 * MiB;
    const data = await pack({ ...marker, ...saved }, offset);
    let readBytes = 0,
      allowed = true;
    const source = {
      size: offset + data.byteLength,
      async read(start: number, length: number) {
        if (!allowed) throw new Error("withdrawn");
        readBytes += length;
        const result = new Uint8Array(length);
        const low = Math.max(start, offset);
        if (low < start + length) result.set(new Uint8Array(data).subarray(low - offset, start + length - offset), low - start);
        return result.buffer;
      },
    };
    expect((await readIwork(source, new AbortController().signal))?.bytes).toEqual(preview.buffer);
    expect(readBytes).toBeLessThan(128 * 1024);
    readBytes = 0;
    // Denial on the first read must fail before the ZIP lookup.
    allowed = false;
    await expect(readIwork(source, new AbortController().signal)).rejects.toThrow("withdrawn");
    expect(readBytes).toBe(0);
    const controller = new AbortController();
    controller.abort();
    await expect(readIwork(data, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});
