import type { FilesCommand, ReaderReplies, Rendition } from "@admetos/contracts";
import { DriveError, visibleItem, type Drive, type Principal } from "./drive.js";
import { PHOTO_MAX_BYTES, THUMBNAIL_MAX_BYTES, THUMBNAIL_TYPE, posterExtension, validateCover, validatePhoto } from "./preview.js";
import { enforce } from "./delivery.js";
import { throttle } from "./inbox.js";
import { sniff } from "./sniff.js";

type Person = Extract<Principal, { kind: "person" }>;
type RequestAction = Extract<FilesCommand, { op: "rendition" }>;
type Status = ReaderReplies["rendition"];
const MiB = 1024 ** 2;
const maxOutput = 24 * MiB;
const reserve = 256 * MiB;
const lifetime = 6 * 3600000;
const unavailable = (): Status => ({ state: "unavailable" });
const denied = () => new DriveError("not_found", "Preview unavailable");
const mime = (format: Rendition) => ({ paper: "application/pdf", mobile: "video/mp4", compact: "video/mp4", photo: "image/webp" })[format];
const outputLimit = (format: Rendition | "poster") =>
  format === "poster" ? THUMBNAIL_MAX_BYTES : format === "photo" ? PHOTO_MAX_BYTES : maxOutput;
const extensions = /^(docx|pptx|xlsx|odt|odp|ods|doc|xls|ppt|rtf)$/;
export interface Renderer {
  poster?(body: ReadableStream<Uint8Array>, bytes: number, extension: string): Promise<Uint8Array | null>;
  convert(body: ReadableStream<Uint8Array>, bytes: number, format: Rendition, extension: string): Promise<Uint8Array>;
}
export function privateRenderer(binding: Pick<Fetcher, "fetch">): Renderer {
  async function request(body: ReadableStream<Uint8Array>, bytes: number, format: Rendition | "poster", extension: string) {
    const response = await binding.fetch("https://files-renderer.internal/render", {
      method: "POST",
      redirect: "manual",
      body,
      headers: {
        "content-type": "application/octet-stream",
        "x-files-length": String(bytes),
        "x-files-extension": extension,
        "x-files-format": format,
      },
      signal: AbortSignal.timeout(105000),
    });
    const size = Number(response.headers.get("x-files-length") ?? response.headers.get("content-length"));
    if (
      !response.ok ||
      !response.body ||
      !Number.isInteger(size) ||
      size < 12 ||
      size > outputLimit(format) ||
      response.headers.get("content-type") !== (format === "poster" ? THUMBNAIL_TYPE : mime(format))
    ) {
      await response.body?.cancel();
      throw new Error("Unsupported rendition");
    }
    const out = new Uint8Array(size);
    let offset = 0;
    const stream = response.body.getReader();
    try {
      for (;;) {
        const result = await stream.read();
        if (result.done) break;
        if (offset + result.value.byteLength > size) throw new Error("Unexpected output length");
        out.set(result.value, offset);
        offset += result.value.byteLength;
      }
    } finally {
      await stream.cancel();
    }
    if (offset !== size) throw new Error("Incomplete rendition");
    return out;
  }
  return {
    convert: request,
    async poster(body, bytes, ext) {
      const image = await request(body, bytes, "poster", ext);
      return validateCover(image) ? image : null;
    },
  };
}

/** Temporary previews have a separate small cache budget per workspace.
 * Their only public identity is (authorized file, clean revision, format).
 * Reserve a unique object before the first byte, including on a retry. */
export async function rendition(d: Drive, p: Person, a: RequestAction): Promise<Status> {
  if (p.guest) throw denied();
  const item = await visibleItem(d, p, a.id);
  if (!item?.file) throw denied();
  if (!d.renderer) return unavailable();
  await enforce(d, p, p.orgId, a.id, ["download"]);
  const v = await d.db
    .prepare("SELECT bytes,object_key,media_type FROM file_version WHERE id=? AND file_id=? AND org_id=? AND scan='clean'")
    .bind(a.version, a.id, p.orgId)
    .first<{ bytes: number; object_key: string; media_type: string }>();
  if (!v) throw denied();
  const paper = a.format === "paper";
  const photo = a.format === "photo";
  // Derive the photo codec from the saved revision, never a renamed extension.
  let ext = "video";
  if (paper) {
    ext = (item.file.name.split(".").at(-1) ?? "").toLowerCase();
    if (!extensions.test(ext) || v.bytes > 24 * MiB) return unavailable();
  } else if (photo) {
    const codec = posterExtension(v.media_type);
    if (!codec || !["heic", "tiff", "avif", "psd"].includes(codec) || v.bytes > 24 * MiB) return unavailable();
    ext = codec;
  } else {
    if (v.bytes > 128 * MiB) return unavailable();
    if (!v.media_type.startsWith("video/")) {
      // Older AVI uploads were stored as generic bytes. Check only the
      // signature on that exact clean revision, without changing metadata
      // or using the current filename as permission to run a decoder.
      if (v.media_type !== "application/octet-stream" || v.bytes < 12 || !/\.avi$/i.test(item.file.name)) return unavailable();
      const header = await d.blobs.get(v.object_key, { offset: 0, length: 12 });
      if (!header || sniff(new Uint8Array(await new Response(header.body).arrayBuffer())) !== "video/x-msvideo") return unavailable();
    }
  }
  const state = async (): Promise<Status> => {
    const row = await d.db
      .prepare("SELECT bytes FROM files_rendition WHERE version_id=? AND org_id=? AND format=? AND expires_at>?")
      .bind(a.version, p.orgId, a.format, d.now())
      .first<{ bytes: number }>();
    return !row ? { state: "available" } : row.bytes ? { state: "ready", bytes: row.bytes } : { state: "working" };
  };
  const status = await state();
  if (!a.prepare || status.state !== "available") return status;
  await throttle(d, p, "render", 30);
  const key = "renders/" + p.orgId + "/" + crypto.randomUUID();
  const now = d.now();
  const [, won] = await d.db.batch([
    d.db
      .prepare("DELETE FROM files_rendition WHERE rowid IN (SELECT rowid FROM files_rendition WHERE org_id=? AND expires_at<=? LIMIT 128)")
      .bind(p.orgId, now),
    d.db
      .prepare(
        `INSERT OR IGNORE INTO files_rendition(version_id,format,org_id,object_key,expires_at)
    SELECT ?1,?2,?3,?4,?5 WHERE EXISTS(SELECT 1 FROM file_version WHERE id=?1 AND org_id=?3 AND scan='clean')
    AND (SELECT count(*) FROM files_rendition WHERE org_id=?3)<200
    AND COALESCE((SELECT SUM(CASE WHEN bytes=0 THEN ?6 ELSE bytes END) FROM files_rendition WHERE org_id=?3),0)+?6<=?7`,
      )
      .bind(a.version, a.format, p.orgId, key, now + 180000, maxOutput, reserve),
  ]);
  if (!won?.meta.changes) {
    const result = await state();
    if (result.state === "available") throw new DriveError("rate_limited", "Preview capacity reached");
    return result;
  }
  let stored = false;
  try {
    const object = await d.blobs.get(v.object_key);
    if (!object) throw denied();
    const converted = await d.renderer.convert(object.body, v.bytes, a.format, ext);
    const header = new TextDecoder().decode(converted.subarray(0, 9));
    const valid = photo ? validatePhoto(converted) : paper ? header.startsWith("%PDF-") : header.slice(4, 8) === "ftyp";
    if (converted.length < 12 || converted.length > outputLimit(a.format) || !valid) throw new Error("Unexpected file type");
    if (!(await visibleItem(d, p, a.id))?.file) throw denied();
    await enforce(d, p, p.orgId, a.id, ["download"]);
    await d.blobs.put(key, converted, mime(a.format));
    stored = true;
    const published = await d.db
      .prepare(
        `UPDATE files_rendition SET bytes=?,expires_at=? WHERE object_key=? AND expires_at>?
       AND EXISTS(SELECT 1 FROM file_version WHERE id=? AND file_id=? AND scan='clean')`,
      )
      .bind(converted.length, d.now() + lifetime, key, d.now(), a.version, a.id)
      .run();
    if (!published.meta.changes) throw denied();
    return { state: "ready", bytes: converted.length };
  } catch (e) {
    await d.db.prepare("DELETE FROM files_rendition WHERE object_key=?").bind(key).run();
    if (stored) await d.blobs.delete([key]);
    if (e instanceof DriveError) throw e;
    return unavailable();
  }
}
