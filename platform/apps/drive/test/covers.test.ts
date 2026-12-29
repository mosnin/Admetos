import { describe, it, expect, vi } from "vitest";
import { posterExtension, validateCover, THUMBNAIL_MAX_BYTES, previewKey } from "../src/preview.js";
import { privateRenderer } from "../src/renditions.js";
import { writeFile, readThumbnail, sweep, search, share, unshare, getFile } from "../src/drive.js";
import { ADA, BOB, person, world, text } from "./harness.js";
function image() {
  const bytes = new Uint8Array(64);
  bytes.set(text("RIFF"));
  bytes.set(text("WEBPVP8 "), 8);
  const view = new DataView(bytes.buffer);
  view.setUint32(4, bytes.length - 8, true);
  view.setUint32(16, bytes.length - 20, true);
  view.setUint16(26, 512, true);
  view.setUint16(28, 175, true);
  bytes.set([0x9d, 1, 0x2a], 23);
  return bytes;
}
describe("first page and video covers", () => {
  it("accepts bounded single-frame WebP from its private binding only", async () => {
    expect(validateCover(image())).toBe(true);
    for (const [offset, value] of [
      [4, 0],
      [8, 0],
      [15, 90],
      [27, 12],
      [28, 0],
      [23, 0],
    ] as const) {
      const data = image();
      data[offset] = value;
      expect(validateCover(data)).toBe(false);
    }
    expect(validateCover(new Uint8Array(THUMBNAIL_MAX_BYTES + 1))).toBe(false);
    expect(posterExtension("image/svg+xml", "a.png")).toBeUndefined();
    expect(posterExtension("application/zip", "test.xlsm")).toBeUndefined();
    expect(posterExtension("application/zip", "test.DOCX")).toBe("docx");
    expect(posterExtension("video/quicktime", "test.zip")).toBe("mov");
    const fetch = vi.fn(async (url: string, opts: RequestInit) => {
      expect(url).toBe("https://files-renderer.internal/render");
      expect(opts.headers).toEqual({
        "x-files-extension": "pdf",
        "x-files-format": "poster",
        "content-type": "application/octet-stream",
        "x-files-length": "7",
      });
      return new Response(image(), { headers: { "x-files-length": "64", "content-type": "image/webp" } });
    });
    const renderer = privateRenderer({ fetch } as unknown as Pick<Fetcher, "fetch">);
    expect(await renderer.poster!(new Response("example").body!, 7, "pdf")).toEqual(image());
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("backfills once for existing copies, does not charge again and rejects stale or revoked requests", async () => {
    const { drive: d, usageRow } = world();
    const owner = person(ADA),
      member = person(BOB);
    const bytes = text("%PDF-1.5\n%%EOF");
    const input = { space: { kind: "private" as const, userId: ADA }, bytes, name: "One.pdf" };
    const file = await writeFile(d, owner, input);
    const other = await writeFile(d, owner, { ...input, name: "Two.pdf" });
    await sweep(d);
    const cost = usageRow()!.used_bytes;
    expect((await getFile(d, owner, file.id)).file.thumbnail).toBe(false);
    const poster = vi.fn(async (_body: ReadableStream<Uint8Array>, _size: number, ext: string) => {
      expect(ext).toBe("pdf");
      return image();
    });
    d.renderer = { convert: vi.fn(), poster };
    await sweep(d);
    await sweep(d);
    expect((await getFile(d, owner, other.id)).file.thumbnail).toBe(true);
    expect(poster).toHaveBeenCalledOnce();
    expect(usageRow()!.used_bytes).toBe(cost);
    const grant = await share(d, owner, file.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    expect((await readThumbnail(d, member, file.id, file.versionId)).object.size).toBe(64);
    await unshare(d, owner, grant.shareId);
    await expect(readThumbnail(d, member, file.id, file.versionId)).rejects.toMatchObject({ code: "not_found" });
    const updated = await writeFile(d, owner, { ...input, bytes: text("%PDF-1.7\n%%EOF"), replaceFileId: file.id });
    await sweep(d);
    await expect(readThumbnail(d, owner, file.id, file.versionId)).rejects.toMatchObject({ code: "not_found" });
    expect((await readThumbnail(d, owner, file.id, updated.versionId)).object.size).toBe(64);
  });
  it("preserves extracted text across renderer upgrades, including failed rendering", async () => {
    const { drive: d, raw } = world();
    const bytes = text("%PDF-1.5\n%%EOF"),
      owner = person(ADA);
    d.ocr = { extract: vi.fn(async () => "Coastal survey") };
    const { recognitionSettings }=await import("../src/recognition.js");
    const admin=person(ADA,"owner");
    if(admin.kind!=="person")throw new Error();
    await recognitionSettings(d,admin,{automatic:true,revision:0});
    const item = await writeFile(d, owner, { name: "Scan.pdf", bytes });
    await sweep(d);
    const key = (raw.prepare("SELECT object_key FROM preview").get() as { object_key: string }).object_key;
    const read = async () => new Response((await d.blobs.get(previewKey(key, "text")))!.body).text();
    expect(await read()).toBe("Coastal survey");
    d.renderer = { convert: vi.fn(), poster: vi.fn().mockRejectedValue(new Error("unavailable")) };
    await sweep(d);
    await sweep(d);
    expect(d.ocr.extract).toHaveBeenCalledOnce();
    expect(d.renderer.poster).toHaveBeenCalledOnce();
    expect(await read()).toBe("Coastal survey");
    expect((await search(d, owner, "Coastal")).map((i) => i.id)).toContain(item.id);
  });
});
