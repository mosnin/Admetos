import { DRIVE_SIGNED_URL_SECONDS, renditionFormat, type DriveReadOptions } from "@admetos/contracts";
import { fileFor, fileRow } from "../access/authority.js";
import { enforce, forRecipient } from "../access/delivery.js";
import { isLimited } from "../access/policy.js";
import { VIEWER } from "../access/roles.js";
import { contentResponse, parseRange } from "../content.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, type Principal } from "../core/identity.js";
import { iso } from "../core/journal.js";
import type { BlobObject } from "../core/ports.js";
import type { FileRow } from "../core/rows.js";
import { constantTimeEqual, hmacSha256Hex } from "../util.js";

/** Whether `p` may have this file's bytes: never when blocked; while a scan is pending, only its uploader. */
export function servable(p: Principal, f: FileRow): void {
  if (f.scan === "blocked") throw new DriveError("blocked", "This file was blocked by the scan");
  const a = actorOf(p);
  if (f.scan === "pending" && !(a.type === f.created_by_type && a.id === f.created_by))
    throw new DriveError("blocked", "This file is still being scanned");
}

export async function readContent(
  d: Drive,
  p: Principal,
  id: string,
  opts: { versionId?: string; range?: { offset: number; length: number } } = {},
): Promise<{ file: FileRow; object: BlobObject; mediaType: string; bytes: number }> {
  const { file } = await fileFor(d, p, id, VIEWER);
  servable(p, file);
  await enforce(d, p, file.org_id, id, p.kind === "person" ? ["download"] : ["apps", "download"]);
  return contentOf(d, file, opts);
}

export async function contentOf(
  d: Drive,
  file: FileRow,
  opts: { versionId?: string | undefined; range?: { offset: number; length: number } | undefined },
): Promise<{ file: FileRow; object: BlobObject; mediaType: string; bytes: number }> {
  const v = await d.db
    .prepare("SELECT object_key, media_type, bytes, scan FROM file_version WHERE file_id = ? AND id = ?")
    .bind(file.id, opts.versionId ?? file.version_id)
    .first<{ object_key: string; media_type: string; bytes: number; scan: string }>();
  if (!v || v.scan === "blocked") throw new DriveError("not_found", "No such version");
  const object = await d.blobs.get(v.object_key, opts.range);
  if (!object) throw new DriveError("unavailable", "The file's bytes are not readable right now");
  return { file, object, mediaType: v.media_type, bytes: v.bytes };
}

/** Keep the version fixed while a media player seeks. The app checks the
 * session and we check the file grant on every request, even after a long pause.
 * Read only the requested R2 range and stream it across the Worker binding. */
export async function streamContent(d: Drive, p: Principal, id: string, opts: DriveReadOptions): Promise<Response> {
  const { file } = await fileFor(d, p, id, VIEWER);
  servable(p, file);
  await enforce(d, p, file.org_id, id, p.kind !== "person" ? ["apps", "download"] : opts.offline ? ["offline", "download"] : ["download"]);
  if (p.kind === "person" && p.guest && opts.versionId && opts.versionId !== file.version_id)
    throw new DriveError("not_found", "No such version");
  const v = await d.db
    .prepare("SELECT object_key, media_type, bytes FROM file_version WHERE file_id = ? AND id = ? AND scan = 'clean'")
    .bind(id, opts.versionId ?? file.version_id)
    .first<{ object_key: string; media_type: string; bytes: number }>();
  if (!v) throw new DriveError("not_found", "No such version");
  if (opts.rendition) {
    if (
      !d.renderer ||
      p.kind !== "person" ||
      p.guest ||
      opts.download ||
      !opts.versionId ||
      !renditionFormat.safeParse(opts.rendition).success
    )
      throw new DriveError("not_found", "Preview unavailable");
    const preview = await d.db
      .prepare("SELECT object_key,bytes FROM files_rendition WHERE version_id=? AND org_id=? AND format=? AND bytes>0 AND expires_at>?")
      .bind(opts.versionId, p.orgId, opts.rendition, d.now())
      .first<{ object_key: string; bytes: number }>();
    if (!preview) throw new DriveError("not_found", "Preview unavailable");
    const types = {
      paper: ["Preview.pdf", "application/pdf"],
      mobile: ["Preview.mp4", "video/mp4"],
      compact: ["Preview.mp4", "video/mp4"],
      photo: ["Preview.webp", "image/webp"],
    } as const satisfies Record<NonNullable<DriveReadOptions["rendition"]>, readonly [string, string]>;
    const [name, media_type] = types[opts.rendition];
    return streamVersion(d, { name }, { ...preview, media_type }, opts);
  }
  return streamVersion(d, file, v, opts);
}

/** Called only after authorizing this exact version for the current request. */
export async function streamVersion(
  d: Drive,
  file: { name: string },
  v: { bytes: number; media_type: string; object_key: string },
  opts: DriveReadOptions,
) {
  const range = parseRange(opts.range, v.bytes);
  if (opts.range && !range)
    return new Response(null, {
      status: 416,
      headers: { "content-range": `bytes */${v.bytes}`, "accept-ranges": "bytes", "cache-control": "no-store" },
    });
  // A browser can ask for an entire video just to read its metadata. Let
  // the store start small for playback. Explicit downloads keep one GET.
  const playback = !opts.download && v.bytes > 0 && /^(audio|video)\//.test(v.media_type);
  const span = playback ? { offset: range?.offset ?? 0, length: range?.length ?? v.bytes, playback: true } : (range ?? undefined);
  const object = await d.blobs.get(v.object_key, span);
  if (!object) throw new DriveError("unavailable", "File content unavailable");
  return contentResponse({ file, object, mediaType: v.media_type, bytes: v.bytes }, range, {
    cache: "private, no-store",
    download: opts.download,
  });
}

/** A URL anyone holding it may read for five minutes: `<img src>`, a download button, a product's page. */
export async function signedUrl(
  d: Drive,
  p: Principal,
  id: string,
  opts: { download?: boolean } = {},
): Promise<{ url: string; expiresAt: string }> {
  const { file } = await fileFor(d, p, id, VIEWER);
  servable(p, file);
  if (await isLimited(d, id)) throw new DriveError("forbidden", "Use the signed-in viewer for limited files");
  await enforce(d, forRecipient(p), file.org_id, id, ["download", "external"]);
  const exp = Math.floor(d.now() / 1000) + DRIVE_SIGNED_URL_SECONDS;
  const disp = opts.download ? "a" : "i";
  const sig = await hmacSha256Hex(
    d.urlSecret,
    `${file.id}.${file.version_id}.${exp}.${disp}` + (file.delivery_epoch ? "." + file.delivery_epoch : ""),
  );
  return { url: `${d.publicUrl}/c/${file.id}/${file.version_id}?exp=${exp}&d=${disp}&sig=${sig}`, expiresAt: iso(exp * 1000) };
}

export async function readSigned(
  d: Drive,
  fileId: string,
  versionId: string,
  exp: number,
  disp: string,
  sig: string,
  range?: { offset: number; length: number },
) {
  const file = await fileRow(d, fileId);
  const want = await hmacSha256Hex(
    d.urlSecret,
    `${fileId}.${versionId}.${exp}.${disp}` + (file?.delivery_epoch ? "." + file.delivery_epoch : ""),
  );
  if (!constantTimeEqual(want, sig) || exp * 1000 < d.now()) throw new DriveError("not_found", "This link has expired");
  if (!file || file.scan === "blocked" || (await isLimited(d, fileId))) throw new DriveError("not_found", "No such file");
  await enforce(d, forRecipient(null), file.org_id, file.id, ["download", "external"]);
  return { ...(await contentOf(d, file, { versionId, range })), download: disp === "a" };
}
