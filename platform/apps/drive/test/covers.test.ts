import { describe, it, expect, vi } from "vitest";
import { posterExtension, validateCover, validatePhoto, THUMBNAIL_MAX_BYTES, previewKey } from "../src/preview.js";
import { servesInline, sniff } from "../src/sniff.js";
import { command } from "../src/commands.js";
import { privateRenderer } from "../src/renditions.js";
import { streamContent, writeFile, readThumbnail, sweep, search, share, unshare, getFile } from "../src/drive.js";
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
  it("uses verified photo types and rejects oversize or metadata-bearing results", async () => {
    expect(sniff(Uint8Array.of(0x49, 0x49, 0x2a, 0))).toBe("image/tiff");
    expect(sniff(Uint8Array.of(0x4d, 0x4d, 0, 0x2a))).toBe("image/tiff");
    expect(sniff(text("not a TIFF"), "image/tiff")).not.toBe("image/tiff");
    for (const ext of ["tiff", "avif", "heic"]) expect(posterExtension("image/" + ext)).toBe(ext);
    const photo = image(),
      v = new DataView(photo.buffer);
    v.setUint16(26, 4096, true);
    expect(validatePhoto(photo)).toBe(true);
    expect(validateCover(photo)).toBe(false);
    v.setUint16(26, 4097, true);
    expect(validatePhoto(photo)).toBe(false);
    v.setUint16(26, 100, true);
    photo.set(text("VP8X"), 12);
    expect(validatePhoto(photo)).toBe(false);
  });
  it("uses the sniffed PSD signature for private composites and serves originals only as downloads", async () => {
    const { drive: d } = world();
    const owner = person(ADA, "owner");
    const bytes = Uint8Array.of(0x38, 0x42, 0x50, 0x53, 0, 1, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 16, 0, 0, 0, 16, 0, 8, 0, 3);
    const mime = "image/vnd.adobe.photoshop";
    expect(sniff(bytes, "text/plain")).toBe(mime);
    expect(servesInline(mime)).toBe(false);
    expect(sniff(text("8BPS"), mime)).not.toBe(mime);
    const psb = bytes.slice();
    psb[5] = 2;
    expect(sniff(psb)).not.toBe(mime);
    expect(posterExtension(mime)).toBe("psd");
    const file = await writeFile(d, owner, { name: "Image.bin", bytes });
    const convert = vi.fn().mockResolvedValue(image());
    d.renderer = { convert };
    expect(
      await command(d, owner, { op: "rendition", format: "photo", id: file.id, version: file.versionId, prepare: true }),
    ).toMatchObject({ state: "ready" });
    expect(convert.mock.calls[0]?.slice(1)).toEqual([bytes.length, "photo", "psd"]);
    const fake = await writeFile(d, owner, { name: "Illustration.psd", bytes: text("no composite") });
    expect(
      await command(d, owner, { op: "rendition", format: "photo", id: fake.id, version: fake.versionId, prepare: true }),
    ).toMatchObject({ state: "unavailable" });
    expect(convert).toHaveBeenCalledOnce();
  });
  it("stores photos by checked version, protects the original and checks current membership on every request", async () => {
    const { drive: d } = world(),
      owner = person(ADA, "owner"),
      viewer = person(BOB);
    const input = { space: { kind: "private" as const, userId: ADA }, name: "Photo.heic", bytes: text("0000ftypheic native image") };
    const file = await writeFile(d, owner, input);
    const convert = vi.fn(async (_body: ReadableStream<Uint8Array>, _size: number, _format: string, _extension: string) => image());
    d.renderer = { convert };
    const req = { op: "rendition" as const, format: "photo" as const, id: file.id, version: file.versionId, prepare: true };
    const photo = { rendition: "photo" as const, versionId: file.versionId };
    const rule = await share(d, owner, file.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    expect(await command(d, viewer, req)).toMatchObject({ state: "ready" });
    expect(await command(d, viewer, req)).toMatchObject({ state: "ready" });
    expect(convert).toHaveBeenCalledTimes(1);
    expect(convert.mock.calls[0]?.slice(1)).toEqual([input.bytes.length, "photo", "heic"]);
    const response = await streamContent(d, viewer, file.id, photo);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(image());
    expect(new Uint8Array(await (await streamContent(d, viewer, file.id, { download: true })).arrayBuffer())).toEqual(input.bytes);
    await unshare(d, owner, rule.shareId);
    await expect(streamContent(d, viewer, file.id, photo)).rejects.toThrow();
    await expect(streamContent(d, owner, file.id, { ...photo, download: true })).rejects.toThrow();
    const other = await writeFile(d, owner, { ...input, replaceFileId: file.id, bytes: text("not an image") });
    expect(await command(d, owner, { ...req, version: other.versionId })).toMatchObject({ state: "unavailable" });
    expect(convert).toHaveBeenCalledTimes(1);
    await expect(streamContent(d, owner, file.id, { ...photo, versionId: other.versionId })).rejects.toThrow();
    const bad = await writeFile(d, owner, { ...input, replaceFileId: file.id, bytes: text("0000ftypavif next") });
    convert.mockResolvedValue(text("RIFFxxxxWEBPVP8Lnot valid"));
    expect(await command(d, owner, { ...req, version: bad.versionId })).toMatchObject({ state: "unavailable" });
  });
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
    expect(posterExtension("video/x-msvideo", "test.zip")).toBe("avi");
    expect(posterExtension("video/x-matroska", "test.avi")).toBe("mkv");
    expect(posterExtension("application/octet-stream", "test.avi")).toBeUndefined();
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
  it("tries the private image renderer when the Images binding rejects a supported source", async () => {
    const { drive: d } = world();
    const owner = person(ADA);
    const source = text("0000ftypheic image data");
    const thumbnail = vi.fn().mockRejectedValue(new Error("No decoder"));
    const poster = vi.fn(async (_body: ReadableStream<Uint8Array>, _size: number, ext: string) => {
      expect(ext).toBe("heic");
      return image();
    });
    d.thumbnailer = { thumbnail };
    d.renderer = { convert: vi.fn(), poster };
    const file = await writeFile(d, owner, { name: "Photo.heic", bytes: source });
    await sweep(d);
    await sweep(d);
    expect(thumbnail).toHaveBeenCalledOnce();
    expect(poster).toHaveBeenCalledOnce();
    expect((await readThumbnail(d, owner, file.id, file.versionId)).object.size).toBe(64);
  });
  it("preserves preview retries when neither image service returns usable bytes", async () => {
    const { drive: d, clock } = world();
    const owner = person(ADA);
    d.thumbnailer = { thumbnail: vi.fn().mockRejectedValue(new Error("No decoder")) };
    const poster = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(image());
    d.renderer = { convert: vi.fn(), poster };
    const file = await writeFile(d, owner, { name: "Map.tif", bytes: Uint8Array.of(0x49, 0x49, 0x2a, 0, 1) });
    await sweep(d);
    expect((await getFile(d, owner, file.id)).file.thumbnail).toBe(false);
    clock.t += 60 * 60 * 1000;
    await sweep(d);
    expect(poster).toHaveBeenCalledTimes(2);
    expect((await getFile(d, owner, file.id)).file.thumbnail).toBe(true);
  });
  it("preserves extracted text across renderer upgrades, including failed rendering", async () => {
    const { drive: d, raw } = world();
    const bytes = text("%PDF-1.5\n%%EOF"),
      owner = person(ADA);
    d.ocr = { extract: vi.fn(async () => "Coastal survey") };
    const { recognitionSettings } = await import("../src/recognition.js");
    const admin = person(ADA, "owner");
    if (admin.kind !== "person") throw new Error();
    await recognitionSettings(d, admin, { automatic: true, revision: 0 });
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
